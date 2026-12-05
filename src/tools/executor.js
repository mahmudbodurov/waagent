const { logger } = require('../logger');
const { toolHooks } = require('./hooks');
const { createBuiltinToolHandlers } = require('./executor/builtin-handlers');
const { isFileReadTool, checkBlockedFilePaths } = require('./executor/file-guard');
const { stringifyToolParams, persistToolResult } = require('./executor/shared');
const { getMergedTools, getToolName, TOOL_DISCOVERY_NAME } = require('./definitions');
const { mcpManager } = require('../mcp/mcp-client');

const TOOL_RESULT_CHAR_LIMIT = Math.min(
  Math.max(Number.parseInt(process.env.TOOL_RESULT_CHAR_LIMIT, 10) || 8000, 1000),
  50000
);
const TOOL_RESULTS_TOTAL_CHAR_LIMIT = Math.min(
  Math.max(
    Number.parseInt(process.env.TOOL_RESULTS_TOTAL_CHAR_LIMIT, 10) || 16000,
    TOOL_RESULT_CHAR_LIMIT
  ),
  100000
);
const TOOL_RESULT_SPECIFIC_CHAR_LIMITS = {
  [TOOL_DISCOVERY_NAME]: 1000,
  get_news: 3500,
  search_web: 3500,
  deep_research: 8000,
  fetch_url: 5000,
  read_webpage: 5000,
  get_chat_history: 4000
};

const BUILTIN_TOOL_HANDLERS = createBuiltinToolHandlers();

function normalizeToolArguments(args) {
  if (!args) return {};
  if (typeof args === 'object') return args;
  if (typeof args !== 'string') return {};
  try {
    const parsed = JSON.parse(args);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function resolveGatewayToolCall(name, args, context = {}) {
  if (name !== TOOL_DISCOVERY_NAME) return null;
  const action = String(args.action || '')
    .trim()
    .toLowerCase();
  const requestedName = String(args.tool_name || args.toolName || '').trim();
  if (action !== 'call' && !requestedName) return null;
  if (!requestedName || requestedName === TOOL_DISCOVERY_NAME) {
    return {
      error: {
        role: 'tool',
        name: TOOL_DISCOVERY_NAME,
        content: 'tool_discovery call failed: provide a real discovered tool_name and arguments.',
        params: args,
        error: true
      }
    };
  }

  const availableTools = context.availableTools || getMergedTools(mcpManager.getMcpTools());
  const availableNames = new Set(availableTools.map(getToolName).filter(Boolean));
  if (!availableNames.has(requestedName)) {
    return {
      error: {
        role: 'tool',
        name: TOOL_DISCOVERY_NAME,
        content: `tool_discovery call failed: tool "${requestedName}" is not available. Run action="discover" with a narrower query first.`,
        params: args,
        error: true
      }
    };
  }

  return {
    name: requestedName,
    args: normalizeToolArguments(args.arguments || args.args || args.params || {})
  };
}

function truncateToolContent(name, content, maxChars) {
  const text = String(content ?? '');
  if (text.length <= maxChars) return text;
  const marker =
    `\n\n[TRUNCATED_TOOL_RESULT tool=${name} original_chars=${text.length} shown_chars=${maxChars}. ` +
    'The omitted middle is not available in this LLM turn. Do not claim it was inspected. ' +
    'If the user needs complete output or audit evidence, call narrower tools or read specific files.]\n\n';
  const remaining = Math.max(maxChars - marker.length, 500);
  const headChars = Math.max(Math.floor(remaining * 0.65), 250);
  const tailChars = Math.max(remaining - headChars, 250);
  return `${text.slice(0, headChars)}${marker}${text.slice(-tailChars)}`;
}

function maxContentCharsForTool(name, remainingBudget, paramsText = '') {
  const specificLimit = TOOL_RESULT_SPECIFIC_CHAR_LIMITS[name] || TOOL_RESULT_CHAR_LIMIT;
  return Math.max(
    Math.min(specificLimit, TOOL_RESULT_CHAR_LIMIT, remainingBudget - paramsText.length),
    0
  );
}

function formatToolResults(toolResults) {
  const formatted = [];
  let remainingBudget = TOOL_RESULTS_TOTAL_CHAR_LIMIT;
  for (const result of toolResults) {
    const params = stringifyToolParams(result.params);
    const paramsText = params ? ` params=${params}` : '';
    const prefix = `${result.name}${paramsText}: `;
    const maxContentChars = maxContentCharsForTool(result.name, remainingBudget, prefix);
    if (maxContentChars <= 0) {
      formatted.push(
        `${result.name}: [TRUNCATED_TOOL_RESULT tool=${result.name} omitted because total tool-result budget ${TOOL_RESULTS_TOTAL_CHAR_LIMIT} chars was exhausted. Call narrower tools if needed.]`
      );
      continue;
    }
    const content = truncateToolContent(result.name, result.content || '', maxContentChars);
    const block = `${prefix}${content}`;
    formatted.push(block);
    remainingBudget -= block.length + 2;
  }
  return formatted.join('\n\n');
}

function buildToolResultMessage(toolResults) {
  return {
    role: 'user',
    content:
      'Tool results:\n' +
      formatToolResults(toolResults) +
      '\n\nAnswer directly using the tool results. If a result contains TRUNCATED_TOOL_RESULT, do not claim you inspected it; call a narrower tool/read specific files when more evidence is required. A "No stored chat history found" result only means that exact chat-history query matched nothing; it is not proof that the message is absent unless you also checked a suitable broader or date-bounded query. If the user asks for a specific field, extract that exact field from the tool result. For deep research comparisons, mark missing evidence for entities that were requested but not found. If a self/repo analysis only has allowed directories, that is not enough; use read-file tools for concrete repo files and cite the local files you inspected.'
  };
}

function buildToolResultMessages(toolCalls, toolResults) {
  const messages = [];
  let remainingBudget = TOOL_RESULTS_TOTAL_CHAR_LIMIT;
  for (let index = 0; index < toolResults.length; index++) {
    const result = toolResults[index];
    const toolCall = toolCalls[index] || {};
    const fn = toolCall.function || {};
    const id = toolCall.id || `call_${fn.name || result.name}_${index}`;
    const params = stringifyToolParams(result.params);
    const paramsText = params ? `params=${params}\n` : '';
    const maxContentChars = maxContentCharsForTool(result.name, remainingBudget, paramsText);
    const content =
      maxContentChars > 0
        ? `${paramsText}${truncateToolContent(result.name, result.content || '', maxContentChars)}`
        : `[TRUNCATED_TOOL_RESULT tool=${result.name} omitted because total tool-result budget ${TOOL_RESULTS_TOTAL_CHAR_LIMIT} chars was exhausted. Call narrower tools if needed.]`;
    messages.push({
      role: 'tool',
      tool_call_id: id,
      tool_name: result.name,
      name: result.name,
      content
    });
    remainingBudget -= content.length;
  }
  return messages;
}

async function executeToolCall(
  toolCall,
  gid,
  chatKey,
  collectedImages,
  contextMessages = [],
  collectedFiles = [],
  collectedAudio = [],
  extraContext = {}
) {
  const fn = toolCall.function || {};
  const name = fn.name;
  let args = normalizeToolArguments(fn.arguments);
  const gateway = resolveGatewayToolCall(name, args, extraContext);
  if (gateway?.error) return gateway.error;
  const effectiveName = gateway?.name || name;
  const effectiveArgs = gateway?.args || args;

  const hookContext = {
    gid,
    chatKey,
    collectedImages,
    collectedFiles,
    collectedAudio,
    contextMessages,
    ...extraContext
  };

  const preResult = await toolHooks.runPreToolExecute(effectiveName, effectiveArgs, hookContext);
  if (preResult.abort) {
    logger.info(`[HOOK] Tool ${effectiveName} aborted: ${preResult.reason}`);
    return {
      role: 'tool',
      name: effectiveName,
      content: preResult.reason,
      params: effectiveArgs,
      aborted: true
    };
  }
  args = preResult.args;

  try {
    const result = await executeToolCallInner(effectiveName, args, hookContext);
    return await toolHooks.runPostToolExecute(effectiveName, result, hookContext);
  } catch (err) {
    logger.error(`[TOOL] ${effectiveName} error: ${err.message}`);
    await toolHooks.runOnToolError(effectiveName, err, hookContext);
    const errorResult = {
      role: 'tool',
      name: effectiveName,
      content: `Error: ${err.message}`,
      params: args,
      error: true
    };
    return await toolHooks.runPostToolExecute(effectiveName, errorResult, hookContext);
  }
}

async function executeToolCallInner(name, args, context) {
  const handler = BUILTIN_TOOL_HANDLERS[name];
  if (handler) {
    return handler(args, context);
  }

  const guardedResult = handleFileReadGuard(name, args, context.gid);
  if (guardedResult) return guardedResult;

  return callMcpTool(name, args, context.gid);
}

function handleFileReadGuard(name, args, gid) {
  if (!isFileReadTool(name)) return null;
  const blocked = checkBlockedFilePaths(args);
  if (!blocked) return null;
  logger.warn(`[LLM] Blocked sensitive file access: ${name} -> ${blocked}`);
  const content = `Access denied: "${blocked}" is a restricted file and cannot be read.`;
  persistToolResult(gid, name, content, args);
  return { role: 'tool', name, content, params: args };
}

async function callMcpTool(name, args, gid) {
  try {
    const mcpResult = await mcpManager.callTool(name, args);
    const content = mcpManager.formatToolResult(mcpResult);
    logger.info(`[LLM] MCP tool call: ${name} -> ${content.substring(0, 80)}`);
    persistToolResult(gid, name, content, args);
    return { role: 'tool', name, content, params: args };
  } catch (mcpErr) {
    logger.warn(`[LLM] Unknown tool call: ${name || 'missing'} (MCP: ${mcpErr.message})`);
  }
  return null;
}

module.exports = {
  executeToolCall,
  normalizeToolArguments,
  formatToolResults,
  buildToolResultMessage,
  buildToolResultMessages
};
