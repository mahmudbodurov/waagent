const crypto = require('node:crypto');
const {
    PLAYBOOK_ROUTER_ENABLED,
    PLAYBOOK_ROUTER_PROVIDER,
    PLAYBOOK_ROUTER_MODEL,
    PLAYBOOK_ROUTER_TIMEOUT_MS,
    PLAYBOOK_ROUTER_FAILURE_COOLDOWN_MS,
    PLAYBOOK_ROUTER_MAX_CANDIDATES,
    PLAYBOOK_ROUTER_MAX_SELECTED,
    PLAYBOOK_ROUTER_MIN_CONFIDENCE
} = require('./config');
const {logger} = require('./logger');

const ROUTER_CACHE_LIMIT = 200;
const routerCache = new Map();
let semanticUnavailableUntil = 0;

function cleanWhitespace(text) {
    return String(text || '')
        .replace(/\s+/g, ' ')
        .trim();
}

function normalizePrompt(prompt) {
    return cleanWhitespace(prompt).toLowerCase().slice(0, 2000);
}

function skillVersion(skills) {
    return (skills || [])
        .map((skill) => `${skill.name}:${skill.updatedAt || 0}:${skill.enabled !== false ? 1 : 0}`)
        .sort()
        .join('|');
}

function cacheKeyFor(prompt, skills, options) {
    return crypto
        .createHash('sha256')
        .update(
            JSON.stringify({
                prompt: normalizePrompt(prompt),
                skills: skillVersion(skills),
                model: options.model,
                maxCandidates: options.maxCandidates,
                maxSelected: options.maxSelected,
                minConfidence: options.minConfidence
            })
        )
        .digest('hex');
}

function rememberCache(key, value) {
    routerCache.set(key, value);
    if (routerCache.size > ROUTER_CACHE_LIMIT) {
        routerCache.delete(routerCache.keys().next().value);
    }
}

function tokenize(text) {
    return String(text || '')
        .toLowerCase()
        .split(/[^a-z0-9əğıöşüçа-яё]+/i)
        .filter((word) => word.length >= 3);
}

function scoreTextMatch(text, query) {
    const words = tokenize(query);
    if (words.length === 0) return 0;
    const haystack = String(text || '').toLowerCase();
    return words.reduce((score, word) => score + (haystack.includes(word) ? 1 : 0), 0);
}

function skillSearchText(skill) {
    return `${skill.name} ${skill.description} ${skill.instructions} ${skill.toolHints || ''}`;
}

function getLexicalRelevantPlaybooks(prompt, skills, limit = PLAYBOOK_ROUTER_MAX_SELECTED) {
    return (skills || [])
        .filter((skill) => skill && skill.enabled !== false)
        .map((skill) => ({
            skill,
            score: scoreTextMatch(skillSearchText(skill), prompt)
        }))
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score || a.skill.name.localeCompare(b.skill.name))
        .slice(0, Math.max(1, limit))
        .map((item) => item.skill);
}

function shortlistPlaybooks(prompt, skills, maxCandidates = PLAYBOOK_ROUTER_MAX_CANDIDATES) {
    const enabled = (skills || []).filter((skill) => skill && skill.enabled !== false);
    const scored = enabled
        .map((skill) => ({
            skill,
            score: scoreTextMatch(skillSearchText(skill), prompt)
        }))
        .sort(
            (a, b) =>
                b.score - a.score ||
                Number(b.skill.updatedAt || 0) - Number(a.skill.updatedAt || 0) ||
                a.skill.name.localeCompare(b.skill.name)
        );
    return scored.slice(0, Math.max(1, maxCandidates)).map((item) => item.skill);
}

function summarizeSkill(skill) {
    return {
        name: skill.name,
        description: cleanWhitespace(skill.description).slice(0, 280),
        toolHints: cleanWhitespace(skill.toolHints || '').slice(0, 180),
        activationHint: cleanWhitespace(skill.instructions).slice(0, 320)
    };
}

function buildRouterMessages(prompt, candidates, maxSelected) {
    return [
        {
            role: 'system',
            content:
                'You route reusable bot playbooks. Select only playbooks that materially help answer the current user task. Return no playbooks when none fit. Do not select by keyword overlap alone.'
        },
        {
            role: 'user',
            content: JSON.stringify({
                userTask: cleanWhitespace(prompt).slice(0, 3000),
                maxSelected,
                playbooks: candidates.map(summarizeSkill)
            })
        }
    ];
}

function parseSemanticContent(text) {
    const raw = String(text || '').trim();
    const candidates = [raw];
    const firstObject = raw.indexOf('{');
    const lastObject = raw.lastIndexOf('}');
    if (firstObject >= 0 && lastObject > firstObject) {
        candidates.push(raw.slice(firstObject, lastObject + 1));
    }
    for (const candidate of candidates) {
        try {
            const parsed = JSON.parse(candidate);
            return Array.isArray(parsed.selected) ? parsed.selected : [];
        } catch {
            // Try another candidate. The caller handles failure when nothing parses.
        }
    }
    throw new Error('Playbook router returned non-JSON');
}

function withTimeout(promise, timeoutMs) {
    if (!timeoutMs || timeoutMs <= 0) return promise;
    return Promise.race([
        promise,
        new Promise((_, reject) => {
            setTimeout(
                () => reject(new Error(`Playbook router timed out after ${timeoutMs}ms`)),
                timeoutMs
            );
        })
    ]);
}

async function selectWithProvider(prompt, candidates, options) {
    const {callProvider} = require('./providers/router');
    const messages = buildRouterMessages(prompt, candidates, options.maxSelected);
    const response = await withTimeout(
        callProvider(messages, 0, null, {
            tools: [],
            providerOverride: options.provider,
            modelOverride: options.model
        }),
        options.timeoutMs
    );
    const content = response?.message?.content || response?.response || '';
    return parseSemanticContent(content);
}

function resolveSemanticSelections(selections, candidates, options) {
    const byName = new Map(candidates.map((skill) => [skill.name, skill]));
    const selected = [];
    const seen = new Set();
    for (const item of selections || []) {
        const name = cleanWhitespace(item?.name);
        if (!name || seen.has(name)) continue;
        const confidence = Number(item?.confidence);
        if (!Number.isFinite(confidence) || confidence < options.minConfidence) continue;
        const skill = byName.get(name);
        if (!skill) continue;
        seen.add(name);
        selected.push(skill);
        if (selected.length >= options.maxSelected) break;
    }
    return selected;
}

function resolveOptions(options = {}) {
    return {
        enabled: options.enabled ?? PLAYBOOK_ROUTER_ENABLED,
        provider: options.provider || PLAYBOOK_ROUTER_PROVIDER,
        model: options.model || PLAYBOOK_ROUTER_MODEL,
        timeoutMs: options.timeoutMs || PLAYBOOK_ROUTER_TIMEOUT_MS,
        failureCooldownMs: options.failureCooldownMs ?? PLAYBOOK_ROUTER_FAILURE_COOLDOWN_MS,
        maxCandidates: options.maxCandidates || PLAYBOOK_ROUTER_MAX_CANDIDATES,
        maxSelected: options.maxSelected || PLAYBOOK_ROUTER_MAX_SELECTED,
        minConfidence: options.minConfidence ?? PLAYBOOK_ROUTER_MIN_CONFIDENCE,
        semanticSelector: options.semanticSelector || selectWithProvider
    };
}

async function selectRelevantPlaybooks(prompt, skills, options = {}) {
    const resolved = resolveOptions(options);
    const candidates = shortlistPlaybooks(prompt, skills, resolved.maxCandidates);
    if (candidates.length === 0) return [];

    if (!resolved.enabled) {
        return getLexicalRelevantPlaybooks(prompt, candidates, resolved.maxSelected);
    }

    const now = Date.now();
    if (semanticUnavailableUntil > now) {
        return getLexicalRelevantPlaybooks(prompt, candidates, resolved.maxSelected);
    }

    const key = cacheKeyFor(prompt, candidates, resolved);
    if (routerCache.has(key)) return routerCache.get(key);

    try {
        const rawSelections = await resolved.semanticSelector(prompt, candidates, resolved);
        const selected = resolveSemanticSelections(rawSelections, candidates, resolved);
        rememberCache(key, selected);
        logger.info(
            `[PLAYBOOK_ROUTER] selected=${selected.map((skill) => skill.name).join(',') || 'none'} candidates=${candidates.length} provider=${resolved.provider}/${resolved.model}`
        );
        return selected;
    } catch (err) {
        if (resolved.failureCooldownMs > 0) {
            semanticUnavailableUntil = Date.now() + resolved.failureCooldownMs;
        }
        logger.warn(
            `[PLAYBOOK_ROUTER] Semantic routing failed, using lexical fallback: ${err.message}`
        );
        return getLexicalRelevantPlaybooks(prompt, candidates, resolved.maxSelected);
    }
}

function resetPlaybookRouterState() {
    routerCache.clear();
    semanticUnavailableUntil = 0;
}

module.exports = {
    buildRouterMessages,
    getLexicalRelevantPlaybooks,
    resolveSemanticSelections,
    resetPlaybookRouterState,
    routerCache,
    scoreTextMatch,
    selectRelevantPlaybooks,
    shortlistPlaybooks
};
