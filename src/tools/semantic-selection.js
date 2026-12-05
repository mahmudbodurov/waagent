const {logger} = require('../logger');
const {callProvider} = require('../providers/router');
const {getMergedTools, getToolName} = require('./definitions');
const {mcpManager} = require('../mcp/mcp-client');
const {
    TOOL_SELECTOR_ENABLED,
    TOOL_SELECTOR_PROVIDER,
    TOOL_SELECTOR_MODEL,
    TOOL_SELECTOR_TIMEOUT_MS,
    TOOL_SELECTOR_FAILURE_COOLDOWN_MS,
    TOOL_SELECTOR_CACHE_TTL_MS
} = require('../config');

const CORE_TOOL_NAMES = ['get_chat_history'];
let selectorUnavailableUntil = 0;
const selectorCache = new Map();

function truncateText(value, maxLength = 700) {
    const text = String(value || '');
    return text.length > maxLength ? text.slice(0, maxLength) + '...' : text;
}

function parseToolSelectionResponse(text) {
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
            const names = Array.isArray(parsed?.tool_names)
                ? parsed.tool_names
                : Array.isArray(parsed?.tools)
                    ? parsed.tools
                    : [];
            return names.map((name) => String(name || '').trim()).filter(Boolean);
        } catch {
            // Try the next candidate. If none parse, the caller will fall back.
        }
    }
    return null;
}

function filterToolsBySelection(allTools, selectedNames, options = {}) {
    const available = new Map(
        (allTools || []).map((tool) => [getToolName(tool), tool]).filter(([name]) => !!name)
    );
    const orderedNames = [];
    const addName = (name) => {
        if (!name || orderedNames.includes(name) || !available.has(name)) return;
        orderedNames.push(name);
    };

    for (const name of options.coreToolNames || CORE_TOOL_NAMES) addName(name);
    for (const name of selectedNames || []) addName(name);
    return orderedNames.map((name) => available.get(name));
}

function resolveSelectorOptions(options = {}) {
    return {
        enabled: options.enabled ?? TOOL_SELECTOR_ENABLED,
        provider: options.provider || TOOL_SELECTOR_PROVIDER,
        model: options.model || TOOL_SELECTOR_MODEL,
        timeoutMs: options.timeoutMs ?? TOOL_SELECTOR_TIMEOUT_MS,
        failureCooldownMs: options.failureCooldownMs ?? TOOL_SELECTOR_FAILURE_COOLDOWN_MS,
        cacheTtlMs: options.cacheTtlMs ?? TOOL_SELECTOR_CACHE_TTL_MS,
        selector: options.selector,
        coreToolNames: options.coreToolNames || CORE_TOOL_NAMES
    };
}

function withTimeout(promise, timeoutMs) {
    if (!timeoutMs || timeoutMs <= 0) return promise;
    return Promise.race([
        promise,
        new Promise((_, reject) => {
            setTimeout(
                () => reject(new Error(`Tool selector timed out after ${timeoutMs}ms`)),
                timeoutMs
            );
        })
    ]);
}

function cacheKeyFor(messages, tools, options) {
    const toolNames = (tools || []).map(getToolName).filter(Boolean).join(',');
    const recent = (messages || [])
        .slice(-4)
        .map((message) => `${message.role || ''}:${message.content || message.text || ''}`)
        .join('\n');
    return JSON.stringify({
        provider: options.provider,
        model: options.model,
        recent: truncateText(recent, 2400),
        tools: toolNames
    });
}

function getCachedSelection(key) {
    const cached = selectorCache.get(key);
    if (!cached) return null;
    if (cached.expiresAt && cached.expiresAt < Date.now()) {
        selectorCache.delete(key);
        return null;
    }
    return cached.tools;
}

function rememberSelection(key, tools, ttlMs) {
    if (!ttlMs || ttlMs <= 0) return;
    selectorCache.set(key, {
        tools,
        expiresAt: Date.now() + ttlMs
    });
    if (selectorCache.size > 200) {
        const firstKey = selectorCache.keys().next().value;
        if (firstKey) selectorCache.delete(firstKey);
    }
}

async function selectToolsForRequest(messages, gid, options = {}) {
    const resolved = resolveSelectorOptions(options);
    const allTools = options.allTools || getMergedTools(mcpManager.getMcpTools());
    if (allTools.length === 0) return [];
    if (options.disabled || !resolved.enabled) return allTools;

    if (selectorUnavailableUntil > Date.now()) {
        logger.warn('[TOOLS] Semantic tool selector in cooldown; using full tool list');
        return allTools;
    }

    const key = cacheKeyFor(messages, allTools, resolved);
    const cachedTools = getCachedSelection(key);
    if (cachedTools) return cachedTools;

    try {
        const selectorCall = resolved.selector
            ? resolved.selector(messages, resolved)
            : await callProvider(messages, 0, gid, {
                tools: allTools,
                providerOverride: resolved.provider,
                modelOverride: resolved.model
            });
        const response = await withTimeout(selectorCall, resolved.timeoutMs);
        const msg = response.message || {};
        const textResponse = (msg.content || response.response || '').trim();
        const selectedNames = parseToolSelectionResponse(textResponse) || [];
        const nativeToolNames =
            msg.tool_calls && msg.tool_calls.length > 0
                ? msg.tool_calls
                    .map((toolCall, index) => {
                        const fn = toolCall?.function || {};
                        return fn.name || toolCall?.name || `tool_${index}`;
                    })
                    .filter(Boolean)
                : [];
        const mergedSelectedNames = [...new Set([...selectedNames, ...nativeToolNames])];
        if (!selectedNames) {
            logger.warn('[TOOLS] Semantic tool selection returned non-JSON; using full tool list');
            return allTools;
        }
        const selectedTools = filterToolsBySelection(allTools, mergedSelectedNames, resolved);
        rememberSelection(key, selectedTools, resolved.cacheTtlMs);
        logger.info(
            `[TOOLS] semantic selected via ${resolved.provider}/${resolved.model} ${selectedTools.length}/${allTools.length}: ${selectedTools.map(getToolName).join(', ') || 'none'}`
        );
        return selectedTools;
    } catch (err) {
        if (resolved.failureCooldownMs > 0) {
            selectorUnavailableUntil = Date.now() + resolved.failureCooldownMs;
        }
        logger.warn(`[TOOLS] Semantic tool selection failed: ${err.message}; using full tool list`);
        return allTools;
    }
}

function resetToolSelectorState() {
    selectorUnavailableUntil = 0;
    selectorCache.clear();
}

module.exports = {
    CORE_TOOL_NAMES,
    filterToolsBySelection,
    parseToolSelectionResponse,
    resetToolSelectorState,
    resolveSelectorOptions,
    selectToolsForRequest
};
