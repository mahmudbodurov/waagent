// Anthropic Claude via the official SDK (Messages API).
const Anthropic = require('@anthropic-ai/sdk');
const config = require('../config');
const { logger } = require('../logger');
const { getMergedTools } = require('../tools/definitions');
const { mcpManager } = require('../mcp/mcp-client');

const MAX_TOKENS = 16000;
// On a policy decline the API re-runs the request on a fallback model inside the same call.
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

let client = null;
let clientKey = null;

function getClient() {
  if (!config.ANTHROPIC_API_KEY) throw new Error('Anthropic API key is not set');
  if (!client || clientKey !== config.ANTHROPIC_API_KEY) {
    client = new Anthropic({ apiKey: config.ANTHROPIC_API_KEY });
    clientKey = config.ANTHROPIC_API_KEY;
  }
  return client;
}

function toolId(id, name, index) {
  const raw = id || `call_${name || 'tool'}_${index}`;
  return String(raw)
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 64);
}

function parseArgs(args) {
  if (args && typeof args === 'object') return args;
  try {
    const parsed = JSON.parse(args || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function toAnthropicTools(tools) {
  return (tools || [])
    .map((tool) => tool.function || {})
    .filter((fn) => fn.name)
    .map((fn) => {
      const params = fn.parameters || {};
      return {
        name: fn.name,
        description: fn.description || '',
        input_schema: {
          type: 'object',
          properties: params.properties || {},
          required: params.required || []
        }
      };
    });
}

function imageBlocks(images) {
  return (images || [])
    .filter((data) => typeof data === 'string' && data.length > 0)
    .map((data) => ({
      type: 'image',
      source: { type: 'base64', media_type: 'image/jpeg', data }
    }));
}

/** Every tool_use gets a tool_result, results lead their turn, start and end on a user turn. */
function repairTurns(out) {
  // Every tool_use needs a tool_result in the next user turn.
  for (let i = 0; i < out.length; i++) {
    const ids = out[i].content.filter((b) => b.type === 'tool_use').map((b) => b.id);
    if (ids.length === 0) continue;
    const next = out[i + 1];
    const answered = new Set(
      (next?.role === 'user' ? next.content : [])
        .filter((b) => b.type === 'tool_result')
        .map((b) => b.tool_use_id)
    );
    const missing = ids
      .filter((id) => !answered.has(id))
      .map((id) => ({ type: 'tool_result', tool_use_id: id, content: '(no result)' }));
    if (missing.length === 0) continue;
    if (next?.role === 'user') next.content.unshift(...missing);
    else out.splice(i + 1, 0, { role: 'user', content: missing });
  }
  // tool_result blocks must come first in their user turn.
  for (const turn of out) {
    if (turn.role !== 'user') continue;
    turn.content.sort((a, b) => (b.type === 'tool_result') - (a.type === 'tool_result'));
  }

  if (out[0]?.role !== 'user')
    out.unshift({ role: 'user', content: [{ type: 'text', text: '(start)' }] });
  if (out[out.length - 1].role !== 'user') {
    out.push({ role: 'user', content: [{ type: 'text', text: 'Continue.' }] });
  }
}

/**
 * Converts the bot's Ollama-style history to Anthropic Messages:
 * system messages go to the top-level system prompt, tool results are grouped into one user
 * turn right after the assistant tool_use turn, same-role turns are merged, and the
 * conversation always ends on a user turn (prefill is not supported).
 */
function toAnthropicMessages(messages) {
  const system = [];
  const out = [];
  let pendingToolIds = [];

  const push = (role, blocks) => {
    const content = blocks.filter((b) => b.type !== 'text' || (b.text && b.text.trim()));
    if (content.length === 0) return;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...content);
    else out.push({ role, content });
  };

  for (const msg of messages || []) {
    if (msg.role === 'system') {
      if (msg.content) system.push(msg.content);
      continue;
    }
    if (msg.role === 'assistant') {
      const blocks = [{ type: 'text', text: msg.content || '' }];
      pendingToolIds = [];
      (msg.tool_calls || []).forEach((tc, index) => {
        const fn = tc.function || {};
        const id = toolId(tc.id, fn.name, index);
        pendingToolIds.push(id);
        blocks.push({ type: 'tool_use', id, name: fn.name, input: parseArgs(fn.arguments) });
      });
      push('assistant', blocks);
      continue;
    }
    if (msg.role === 'tool') {
      const wanted = toolId(msg.tool_call_id || msg.toolCallId, msg.tool_name || msg.name, 0);
      const id = pendingToolIds.includes(wanted) ? wanted : pendingToolIds[0];
      if (id) {
        pendingToolIds = pendingToolIds.filter((item) => item !== id);
        push('user', [{ type: 'tool_result', tool_use_id: id, content: msg.content || '(empty)' }]);
      } else {
        push('user', [{ type: 'text', text: `Tool result:\n${msg.content || ''}` }]);
      }
      continue;
    }
    push('user', [...imageBlocks(msg.images), { type: 'text', text: msg.content || '' }]);
  }

  repairTurns(out);
  return { system: system.join('\n\n'), messages: out };
}

function buildAnthropicRequest(messages, options = {}) {
  const rawTools = Array.isArray(options.tools)
    ? options.tools
    : getMergedTools(mcpManager.getMcpTools());
  const { system, messages: converted } = toAnthropicMessages(messages);
  const tools = toAnthropicTools(rawTools);
  const request = {
    model: options.model || config.ANTHROPIC_MODEL,
    max_tokens: MAX_TOKENS,
    messages: converted,
    betas: [FALLBACK_BETA],
    fallbacks: 'default'
  };
  if (system) request.system = system;
  if (tools.length > 0) request.tools = tools;
  if (config.ANTHROPIC_EFFORT) request.output_config = { effort: config.ANTHROPIC_EFFORT };
  return request;
}

function anthropicUsage(raw) {
  const usage = raw || {};
  const cacheHitTokens = usage.cache_read_input_tokens || 0;
  const inputTokens =
    (usage.input_tokens || 0) + cacheHitTokens + (usage.cache_creation_input_tokens || 0);
  const outputTokens = usage.output_tokens || 0;
  if (!inputTokens && !outputTokens) return null;
  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    cacheHitTokens,
    cacheMissTokens: inputTokens - cacheHitTokens
  };
}

function parseAnthropicResponse(response) {
  const text = [];
  const toolCalls = [];
  for (const block of response.content || []) {
    if (block.type === 'text') text.push(block.text);
    if (block.type === 'tool_use') {
      toolCalls.push({
        id: block.id,
        type: 'function',
        function: { name: block.name, arguments: block.input || {} }
      });
    }
    if (block.type === 'fallback') {
      logger.info(`[LLM] Anthropic: ${block.from?.model} declined, ${block.to?.model} answered`);
    }
  }
  let content = text.join('\n').trim();
  if (response.stop_reason === 'refusal' && !content && toolCalls.length === 0) {
    content = 'Claude declined to answer this request.';
  }
  return {
    message: { content, tool_calls: toolCalls.length > 0 ? toolCalls : undefined },
    done_reason: response.stop_reason || 'end_turn',
    provider: 'anthropic',
    usage: anthropicUsage(response.usage)
  };
}

async function callAnthropicChat(messages, temperature, options = {}) {
  const request = buildAnthropicRequest(messages, options);
  logger.info(
    `[LLM] Anthropic request model=${request.model} messages=${request.messages.length} tools=${request.tools?.length || 0}`
  );
  const response = await getClient().beta.messages.create(request);
  return parseAnthropicResponse(response);
}

module.exports = {
  callAnthropicChat,
  buildAnthropicRequest,
  parseAnthropicResponse,
  toAnthropicMessages,
  toAnthropicTools
};
