/**
 * Self-improvement loop: after a successful multi-step task the bot asks its model whether the
 * steps it took are worth keeping as a reusable playbook (or should improve an existing one),
 * and saves the answer. Learned playbooks are injected into later prompts by the playbook router.
 * SKILL_LEARNING=off disables it.
 */
const { logger } = require('./logger');
const { listAgentSkills, getAgentSkill, upsertAgentSkill } = require('./history');
const { detectSecret } = require('./security/secret-guard');

const IGNORED_TOOLS = new Set([
  'tool_discovery',
  'list_playbooks',
  'get_playbook',
  'save_playbook',
  'set_playbook_enabled',
  'read_bot_logs',
  'restart_bot',
  'get_chat_history'
]);
const COOLDOWN_MS = 10 * 60 * 1000;
const MIN_TOOL_CALLS = 3;
const MIN_DISTINCT_TOOLS = 2;

let lastRunAt = 0;
let running = false;

function enabled() {
  return !/^(off|false|0|no)$/i.test(String(process.env.SKILL_LEARNING || '').trim());
}

/** The useful tool calls of a finished loop, or null if the task is not worth learning from. */
function learnableSteps(result, toolResults) {
  if (!result?.text || !Array.isArray(toolResults)) return null;
  const steps = toolResults.filter((r) => r && r.name && !IGNORED_TOOLS.has(r.name));
  if (steps.length < MIN_TOOL_CALLS) return null;
  if (new Set(steps.map((s) => s.name)).size < MIN_DISTINCT_TOOLS) return null;
  const failed = steps.filter(
    (s) => s.error || /^(error|refused|failed)/i.test(String(s.content || ''))
  );
  if (failed.length > steps.length / 2) return null;
  return steps;
}

function buildLearningPrompt(task, steps, answer, skills) {
  const stepLines = steps
    .slice(0, 20)
    .map(
      (s, i) =>
        `${i + 1}. ${s.name}(${JSON.stringify(s.params || {}).slice(0, 200)}) -> ${String(
          s.content || ''
        )
          .replace(/\s+/g, ' ')
          .slice(0, 200)}`
    )
    .join('\n');
  const known = skills.map((s) => `- ${s.name}: ${s.description}`).join('\n') || '(none)';
  return `You maintain the reusable playbooks (skills) of a chat assistant. A task just finished.

Task: ${String(task || '').slice(0, 1500)}

Tool calls in order:
${stepLines}

Final answer (start): ${String(answer || '').slice(0, 600)}

Existing playbooks:
${known}

Decide whether this run teaches a reusable procedure for similar future requests: which tools to use, in what order, which arguments worked, and what to avoid. Skip one-off lookups, chit-chat and anything that only applies to this one request. If an existing playbook covers it, improve that one instead of creating a near duplicate.
Never include personal data, phone numbers, names of people, message contents, addresses, keys or passwords. Write general instructions.

Reply with JSON only, one of:
{"action":"none"}
{"action":"create","name":"short_snake_case","description":"when to use it (one sentence)","instructions":"numbered steps","toolHints":"comma-separated tool names"}
{"action":"update","name":"existing_name","description":"...","instructions":"full improved steps","toolHints":"..."}`;
}

function parseDecision(text) {
  const match = String(text || '').match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}

/** Validates the model's decision and saves it. Returns the saved skill or null. */
function applyDecision(decision) {
  if (!decision || !['create', 'update'].includes(decision.action)) return null;
  const name = String(decision.name || '').trim();
  const description = String(decision.description || '')
    .trim()
    .slice(0, 500);
  const instructions = String(decision.instructions || '')
    .trim()
    .slice(0, 4000);
  const toolHints = String(decision.toolHints || '')
    .trim()
    .slice(0, 500);
  if (!name || !description || instructions.length < 40) return null;
  if (detectSecret(`${name}\n${description}\n${instructions}\n${toolHints}`)) return null;
  if (/\+?\d{9,}|@s\.whatsapp\.net|@lid\b|@g\.us\b/.test(`${description}\n${instructions}`))
    return null;
  const existing = getAgentSkill(name);
  if (decision.action === 'update' && !existing) return null;
  if (decision.action === 'create' && existing) return null;
  return upsertAgentSkill({
    name,
    description: existing ? description : `${description} (learned)`,
    instructions,
    toolHints: toolHints || null,
    scope: existing?.scope || 'global',
    enabled: existing ? existing.enabled : true
  });
}

async function learnFromLoop(result, context, { callModel, now = Date.now() } = {}) {
  if (!enabled() || running || now - lastRunAt < COOLDOWN_MS) return null;
  const steps = learnableSteps(result, context?.toolResults);
  if (!steps) return null;
  running = true;
  lastRunAt = now;
  try {
    const prompt = buildLearningPrompt(context.prompt, steps, result.text, listAgentSkills());
    const reply = await callModel(prompt, context.gid);
    const saved = applyDecision(parseDecision(reply));
    if (saved) logger.info(`[SKILL-LEARN] Saved playbook ${saved.name}: ${saved.description}`);
    return saved;
  } catch (err) {
    logger.warn(`[SKILL-LEARN] Skipped: ${err.message}`);
    return null;
  } finally {
    running = false;
  }
}

async function defaultCallModel(prompt, gid) {
  const { callProvider } = require('./providers/router');
  const json = await callProvider([{ role: 'user', content: prompt }], 0.2, gid, { tools: [] });
  return json?.message?.content || '';
}

/** Hooks the learner into the end of every tool loop; runs in the background. */
function registerSkillLearning(toolHooks, HOOK_POINTS) {
  toolHooks.register(HOOK_POINTS.ON_LOOP_END, (result, context) => {
    setTimeout(() => {
      learnFromLoop(result, context, { callModel: defaultCallModel }).catch(() => {});
    }, 0);
  });
}

function resetSkillLearning() {
  lastRunAt = 0;
  running = false;
}

module.exports = {
  registerSkillLearning,
  learnFromLoop,
  learnableSteps,
  applyDecision,
  parseDecision,
  resetSkillLearning
};
