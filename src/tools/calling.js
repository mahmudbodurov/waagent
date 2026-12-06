const { logger } = require('../logger');
const {
  addToolResult,
  buildAgentContextBlockAsync,
  isToolCallMessage,
  getToolMessageResultText,
  getToolMessageParamsText,
  formatMsgWithMeta
} = require('../history');
const {
  buildToolDiscoveryInstruction,
  getMergedTools,
  getToolDiscoveryTools,
  getToolName,
  TOOL_DISCOVERY_NAME
} = require('./definitions');
const { callProvider } = require('../providers/router');
const { toolHooks } = require('./hooks');
const { executeToolCall, buildToolResultMessages } = require('./executor');
const { mcpManager } = require('../mcp/mcp-client');
const { runExclusive } = require('../chat-turn-lock');

const MAX_TOOL_CALL_DEPTH = 32;
const MAX_READ_ONLY_DATA_TOOL_CALLS = Math.min(
  Math.max(Number.parseInt(process.env.MAX_READ_ONLY_DATA_TOOL_CALLS, 10) || 6, 1),
  300
);
const MAX_ACTIVE_DISCOVERED_TOOLS = 12;

// Idempotent fetch tools whose identical repeat calls within a single loop can
// safely reuse a cached result. Action/side-effecting tools are intentionally
// excluded so they always re-execute.
const READ_ONLY_CACHEABLE_TOOLS = new Set([
  TOOL_DISCOVERY_NAME,
  'get_news',
  'get_weather',
  'get_currency',
  'convert_currency',
  'search_web',
  'fetch_url',
  'read_webpage',
  'get_chat_history'
]);
const READ_ONLY_DATA_TOOLS = new Set(
  [...READ_ONLY_CACHEABLE_TOOLS].filter((name) => name !== TOOL_DISCOVERY_NAME)
);

function readOnlyToolCacheKey(toolCall) {
  const name = toolCall?.function?.name;
  if (!name || !READ_ONLY_CACHEABLE_TOOLS.has(name)) return null;
  try {
    return `${name}:${JSON.stringify(toolCall.function.arguments || {})}`;
  } catch {
    return null;
  }
}

function makeToolCall(name, args) {
  return { function: { name, arguments: args || {} } };
}

function normalizeToolCall(toolCall, index) {
  const fn = toolCall?.function || {};
  const name = fn.name || toolCall?.name || `tool_${index}`;
  return {
    id: toolCall?.id || `call_${name}_${Date.now()}_${index}`,
    type: toolCall?.type || 'function',
    function: {
      name,
      arguments: normalizeToolArguments(fn.arguments || toolCall?.arguments || {})
    }
  };
}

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

// Some models emit tool calls as inline `_call: name {…}` text instead of a
// native tool_calls array. Each entry pairs a matcher regex with a builder that
// turns the captured groups into a tool call. Order is significant — the first
// match wins — so keep entries in the same order they are listed.
const TEXT_TOOL_CALL_PATTERNS = [
  {
    re: /_call:\s*get_weather\s*\{[^}]*"(?:city|location)"\s*:\s*"([^"]+)"/i,
    build: (m) => makeToolCall('get_weather', { city: m[1] })
  },
  { re: /_call:\s*get_currency/i, build: () => makeToolCall('get_currency') },
  { re: /_call:\s*get_news/i, build: () => makeToolCall('get_news') },
  {
    re: /_call:\s*convert_currency\s*\{[^}]*"amount"\s*:\s*([\d.]+)[^}]*"from"\s*:\s*"([^"]+)"[^}]*"to"\s*:\s*"([^"]+)"/i,
    build: (m) =>
      makeToolCall('convert_currency', { amount: parseFloat(m[1]) || 1, from: m[2], to: m[3] })
  },
  {
    re: /_call:\s*search_web\s*\{[^}]*"query"\s*:\s*"([^"]+)"/i,
    build: (m) => makeToolCall('search_web', { query: m[1] })
  },
  {
    re: /_call:\s*send_image\s*\{[^}]*"query"\s*:\s*"([^"]+)"/i,
    build: (m) => makeToolCall('send_image', { query: m[1] })
  },
  {
    re: /_call:\s*get_chat_history\s*(\{[\s\S]*\})?/i,
    build: (m) => makeToolCall('get_chat_history', normalizeToolArguments(m[1] || '{}'))
  },
  {
    re: /_call:\s*fetch_url\s*\{[^}]*"url"\s*:\s*"([^"]+)"/i,
    build: (m) => makeToolCall('fetch_url', { url: m[1] })
  },
  {
    re: /_call:\s*read_webpage\s*\{[^}]*"url"\s*:\s*"([^"]+)"/i,
    build: (m) => makeToolCall('read_webpage', { url: m[1] })
  },
  {
    re: /_call:\s*ask_gemini\s*\{[^}]*"question"\s*:\s*"((?:[^"\\]|\\.)*)"/i,
    build: (m) => makeToolCall('ask_gemini', { question: m[1] })
  },
  {
    re: /_call:\s*ask_gemini\s*\{[^}]*question\s*:\s*['"]((?:[^'"\\]|\\.)*)['"]/i,
    build: (m) => makeToolCall('ask_gemini', { question: m[1] })
  },
  {
    re: /_call:\s*ask_codex\s*\{[^}]*"question"\s*:\s*"((?:[^"\\]|\\.)*)"/i,
    build: (m) => makeToolCall('ask_codex', { question: m[1] })
  },
  {
    re: /_call:\s*ask_opinion\s*\{[^}]*"question"\s*:\s*"((?:[^"\\]|\\.)*)"/i,
    build: (m) => makeToolCall('ask_opinion', { question: m[1] })
  }
];

function detectTextToolCall(textResponse) {
  for (const { re, build } of TEXT_TOOL_CALL_PATTERNS) {
    const match = textResponse.match(re);
    if (match) return build(match);
  }
  return null;
}

function fallbackAnswerFromToolResults(toolResults) {
  const usable = toolResults
    .map((result) => (result.content || '').trim())
    .filter(Boolean)
    .filter((content) => !/^image found and ready to send/i.test(content));
  if (usable.length === 0) return null;
  if (usable.every((content) => /^(no results found|empty search query)$/i.test(content))) {
    return 'Axtarışda uyğun nəticə tapmadım.';
  }
  return usable.join('\n\n').substring(0, 4096);
}

function latestUnresolvedSchedulingFailure(toolResults) {
  let failed = null;
  for (const result of toolResults) {
    if (
      ![
        'create_scheduled_message',
        'create_scheduled_task',
        'create_recurring_task',
        'reschedule_scheduled_job'
      ].includes(result.name)
    ) {
      continue;
    }
    const content = String(result.content || '');
    if (/^(Scheduled|Rescheduled) .* #\d+/i.test(content)) {
      failed = null;
      continue;
    }
    if (
      /(?:Scheduled (?:job|task)|Recurring task) was not (?:created|rescheduled)/i.test(content)
    ) {
      failed = result;
    }
  }
  return failed;
}

function countReadOnlyDataToolResults(toolResults) {
  return (toolResults || []).filter((result) => READ_ONLY_DATA_TOOLS.has(result?.name)).length;
}

function shouldForceFinalFromToolBudget(toolResults) {
  return countReadOnlyDataToolResults(toolResults) >= MAX_READ_ONLY_DATA_TOOL_CALLS;
}

async function finalAnswerWithoutMoreTools(messages, temperature, gid) {
  const finalMessages = [
    ...messages,
    {
      role: 'user',
      content:
        'Tool budget reached for this turn. Do not call more tools. Answer directly now using only the verified tool evidence already provided. Do not invent missing facts, dates, sources, or links. If the evidence is incomplete or weak, say what is missing instead of filling gaps.'
    }
  ];
  const json = await callProvider(finalMessages, temperature, gid, { tools: [] });
  const msg = json.message || {};
  return (msg.content || json.response || '').trim();
}

function mergeDiscoveredTools(activeTools, toolResults) {
  const byName = new Map(
    (activeTools || []).map((tool) => [getToolName(tool), tool]).filter(([name]) => !!name)
  );
  if (!byName.has(TOOL_DISCOVERY_NAME)) {
    for (const tool of getToolDiscoveryTools()) byName.set(getToolName(tool), tool);
  }

  let added = 0;
  for (const result of toolResults || []) {
    for (const tool of result?.discoveredTools || []) {
      const name = getToolName(tool);
      if (!name || byName.has(name) || byName.size >= MAX_ACTIVE_DISCOVERED_TOOLS + 1) continue;
      byName.set(name, tool);
      added++;
    }
  }
  return {
    tools: [...byName.values()],
    added
  };
}

function isToolResultContextMessage(message) {
  return (
    message?.role === 'tool-result' ||
    (message?.role === 'tool' && message?.sender === 'tool-result')
  );
}

function recentToolResultsFromContext(contextMessages) {
  const results = [];
  for (let i = Math.max(0, contextMessages.length - 16); i < contextMessages.length; i++) {
    const message = contextMessages[i];
    if (isToolCallMessage(message)) {
      const resultText = getToolMessageResultText(message);
      if (resultText !== null) {
        results.push({ role: 'tool', name: message.text || 'tool-result', content: resultText });
      }
      continue;
    }
    if (!isToolResultContextMessage(message)) continue;
    let name = 'tool-result';
    for (let j = i - 1; j >= 0; j--) {
      const previous = contextMessages[j];
      if (previous?.role === 'tool' && previous?.sender === 'tool') {
        name = previous.text || name;
        break;
      }
      if (isToolResultContextMessage(previous)) break;
    }
    results.push({ role: 'tool', name, content: message.text || '' });
  }
  return results;
}

function parseStoredToolCall(message) {
  if (!message?.toolCallId || !message?.toolCallJson) return null;
  try {
    const parsed = JSON.parse(message.toolCallJson);
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      ...parsed,
      id: message.toolCallId
    };
  } catch {
    return null;
  }
}

// Earlier turns' tool calls are not replayed as tool messages, so without a digest the model
// sees its own past answers ("I read the logs") with no evidence and retracts them as made up.
const TOOL_DIGEST_TURNS = 4;
const TOOL_DIGEST_MAX_TOOLS = 6;
const TOOL_DIGEST_RESULT_CHARS = 400;
const TOOL_DIGEST_PREFIX = '[Tools you really ran';
const TOOL_DIGEST_SKIP = new Set([TOOL_DISCOVERY_NAME]);

function toolDigestLine(message, resultText) {
  const name = message.text || 'tool';
  const params = getToolMessageParamsText(message);
  const result = String(resultText || '')
    .replace(/\s+/g, ' ')
    .trim();
  const short =
    result.length > TOOL_DIGEST_RESULT_CHARS
      ? `${result.slice(0, TOOL_DIGEST_RESULT_CHARS)}…`
      : result;
  return `- ${name}${params ? `(${String(params).slice(0, 160)})` : ''} → ${short || '(no output)'}`;
}

function formatToolDigest(lines) {
  return `${TOOL_DIGEST_PREFIX} before your previous reply (results shortened). That reply was based on them; do not call it made up:\n${lines.join('\n')}]`;
}

/** Index of the bot messages whose tool calls get a digest (the last few turns only). */
function digestBotIndexes(contextMessages) {
  const indexes = new Set();
  for (let i = contextMessages.length - 1; i >= 0 && indexes.size < TOOL_DIGEST_TURNS; i--) {
    const m = contextMessages[i];
    if (m?.role === 'bot' || m?.sender === 'bot') indexes.add(i);
  }
  return indexes;
}

function buildMessagesFromContextMessages(contextMessages, options = {}) {
  const includeHistoricalToolCalls = options.includeHistoricalToolCalls === true;
  const digestFor = includeHistoricalToolCalls ? new Set() : digestBotIndexes(contextMessages);
  const messages = [];
  let pendingTools = [];
  let carryDigest = null;
  contextMessages.forEach((message, index) => {
    const combinedToolResult = isToolCallMessage(message)
      ? getToolMessageResultText(message)
      : null;
    if (combinedToolResult !== null) {
      if (!includeHistoricalToolCalls) {
        if (!TOOL_DIGEST_SKIP.has(message.text)) {
          pendingTools.push(toolDigestLine(message, combinedToolResult));
        }
        return;
      }
      const storedToolCall = parseStoredToolCall(message);
      if (!storedToolCall) return;
      messages.push({
        role: 'assistant',
        content: null,
        reasoning_content: message.toolReasoningContent || undefined,
        tool_calls: [storedToolCall]
      });
      messages.push({
        role: 'tool',
        tool_call_id: message.toolCallId,
        tool_name: message.text || 'tool',
        name: message.text || 'tool',
        content: combinedToolResult
      });
      return;
    }
    if (isToolResultContextMessage(message)) {
      return;
    }
    if (message?.role === 'bot' || message?.sender === 'bot') {
      if (digestFor.has(index) && pendingTools.length) {
        const lines = pendingTools.slice(-TOOL_DIGEST_MAX_TOOLS);
        carryDigest = carryDigest
          ? `${carryDigest}\n${formatToolDigest(lines)}`
          : formatToolDigest(lines);
      }
      pendingTools = [];
      messages.push({
        role: 'assistant',
        content: message.text || ''
      });
      return;
    }
    pendingTools = [];
    const content = formatMsgWithMeta(message);
    messages.push({
      role: 'user',
      content: carryDigest ? `${carryDigest}\n${content}` : content
    });
    carryDigest = null;
  });
  if (carryDigest) messages.push({ role: 'user', content: carryDigest });
  return messages;
}

// Serialize agent turns per chat: every trigger source (inbound message,
// scheduled task, continuation recovery, summary) funnels through here, so a
// per-gid lock guarantees one turn at a time against the shared history.
// Re-entrancy is safe to ignore because no tool/service path calls back into
// callLLMWithTools.
function callLLMWithTools(
  prompt,
  temperature = 0.4,
  contextMessages = [],
  gid = null,
  onIntermediate = null,
  options = {}
) {
  return runExclusive(gid, () =>
    callLLMWithToolsLocked(prompt, temperature, contextMessages, gid, onIntermediate, options)
  );
}

async function callLLMWithToolsLocked(
  prompt,
  temperature = 0.4,
  contextMessages = [],
  gid = null,
  onIntermediate = null,
  options = {}
) {
  const agentContextBlock = gid ? await buildAgentContextBlockAsync(gid, prompt) : '';

  const userContent = prompt + buildToolDiscoveryInstruction() + agentContextBlock;
  const loopContext = { prompt, temperature, gid, contextMessages, toolResults: [] };
  await toolHooks.runOnLoopStart(loopContext);
  try {
    logger.info(
      `[LLM] callLLMWithTools prompt=${userContent.substring(0, 80).replace(/\n/g, ' ')}...`
    );
    const collectedImages = [];
    const collectedFiles = [];
    const collectedAudio = [];
    const chatKey = gid || 'global';

    const messages = buildMessagesFromContextMessages(contextMessages);
    const last = messages[messages.length - 1];
    if (last?.role === 'user' && String(last.content).startsWith(TOOL_DIGEST_PREFIX)) {
      last.content = `${last.content}\n${userContent}`;
    } else {
      messages.push({
        role: 'user',
        content: userContent
      });
    }
    const allToolResults = loopContext.toolResults;
    const availableTools = getMergedTools(mcpManager.getMcpTools());
    let activeTools = getToolDiscoveryTools();
    // Cache results of read-only data tools within this loop so a model that
    // re-issues the exact same call (e.g. get_news eight times in one turn)
    // reuses the result instead of burning tokens and latency. Only idempotent
    // fetch tools are cached — action/side-effecting tools always re-execute.
    const readOnlyToolResultCache = new Map();

    for (let depth = 0; depth < MAX_TOOL_CALL_DEPTH; depth++) {
      const json = await callProvider(messages, temperature, gid, {
        tools: activeTools
      });
      logger.info('[LLM] callLLMWithTools response', json);
      logger.info(
        `[LLM] tool loop depth=${depth + 1}/${MAX_TOOL_CALL_DEPTH} raw keys=${Object.keys(json).join(',')} done_reason=${json.done_reason || 'none'}`
      );

      const msg = json.message || {};
      const textResponse = (msg.content || msg.reasoning_content || json.response || '').trim();
      const textToolCall = detectTextToolCall(textResponse);
      const toolCalls =
        msg.tool_calls && msg.tool_calls.length > 0
          ? msg.tool_calls.map(normalizeToolCall)
          : textToolCall
            ? [normalizeToolCall(textToolCall, 0)]
            : [];

      if (toolCalls.length === 0) {
        logger.info(`[LLM] Response: ${textResponse.substring(0, 100).replace(/\n/g, ' ')}`);
        const schedulingFailure = latestUnresolvedSchedulingFailure(allToolResults);
        const result = {
          text: schedulingFailure?.content || textResponse,
          images: collectedImages,
          files: collectedFiles,
          audio: collectedAudio
        };
        await toolHooks.runOnLoopEnd(result, loopContext);
        return result;
      }

      logger.info(`[LLM] Got ${toolCalls.length} tool call(s) at depth ${depth + 1}`);
      // Assistant text that accompanies a tool call is model scratch/status,
      // not a user-facing answer. Only tool results or the final no-tool
      // assistant turn should be sent to the chat.

      const toolResults = [];
      const completedToolCalls = [];
      for (const toolCall of toolCalls) {
        const cacheKey = readOnlyToolCacheKey(toolCall);
        let result;
        if (cacheKey && readOnlyToolResultCache.has(cacheKey)) {
          result = { ...readOnlyToolResultCache.get(cacheKey) };
          logger.info(`[LLM] Reusing cached result for repeated tool call ${cacheKey}`);
        } else {
          result = await executeToolCall(
            toolCall,
            gid,
            chatKey,
            collectedImages,
            contextMessages,
            collectedFiles,
            collectedAudio,
            { availableTools, sender: options.sender || null }
          );
          if (result && cacheKey) readOnlyToolResultCache.set(cacheKey, result);
        }
        if (result) {
          toolResults.push(result);
          completedToolCalls.push(toolCall);
        }
      }

      if (toolResults.length === 0) {
        const emptyResult = {
          text: textResponse || 'Bu sorğunu icra edə bilmədim.',
          images: collectedImages,
          files: collectedFiles,
          audio: collectedAudio
        };
        await toolHooks.runOnLoopEnd(emptyResult, loopContext);
        return emptyResult;
      }

      const injectedTurn =
        typeof options.consumeInjectedTurn === 'function'
          ? (
              options.consumeInjectedTurn({
                phase: 'after_tool_results',
                depth,
                toolResults,
                toolCalls: completedToolCalls
              }) || ''
            ).trim()
          : '';

      if (gid) {
        for (let index = 0; index < toolResults.length; index++) {
          const result = toolResults[index];
          const toolCall = completedToolCalls[index];
          addToolResult(
            gid,
            result.name || toolCall?.function?.name || 'tool',
            result.content || '',
            result.params || {},
            {
              toolCallId: toolCall?.id,
              toolCallJson: toolCall,
              toolReasoningContent: msg.reasoning_content || null
            }
          );
        }
      }
      allToolResults.push(...toolResults);
      const activeToolUpdate = mergeDiscoveredTools(activeTools, toolResults);
      activeTools = activeToolUpdate.tools;
      if (activeToolUpdate.added > 0) {
        logger.info(
          `[TOOLS] discovery exposed ${activeToolUpdate.added} new tool(s): ${activeTools.map(getToolName).join(', ')}`
        );
      }
      messages.push({
        role: 'assistant',
        content: msg.tool_calls && msg.tool_calls.length > 0 ? msg.content || null : null,
        tool_calls: completedToolCalls
      });
      messages.push(...buildToolResultMessages(completedToolCalls, toolResults));
      if (shouldForceFinalFromToolBudget(allToolResults)) {
        logger.info(
          `[LLM] Read-only data tool budget reached (${countReadOnlyDataToolResults(allToolResults)}/${MAX_READ_ONLY_DATA_TOOL_CALLS}); forcing final answer without more tools`
        );
        const finalText =
          (await finalAnswerWithoutMoreTools(messages, temperature, gid)) ||
          fallbackAnswerFromToolResults(allToolResults) ||
          'Tool results were fetched, but I could not produce a final answer.';
        const budgetResult = {
          text: finalText,
          images: collectedImages,
          files: collectedFiles,
          audio: collectedAudio
        };
        await toolHooks.runOnLoopEnd(budgetResult, loopContext);
        return budgetResult;
      }
      if (injectedTurn) {
        logger.info(
          `[LLM] Injecting new user message(s) into active tool loop at depth ${depth + 1}`
        );
        messages.push({
          role: 'user',
          content:
            'Additional user message(s) arrived while you were using tools. ' +
            'Use the tool result you already have and answer the latest combined intent. ' +
            'Do not call the same tool again unless the new message requires different data.\n\n' +
            injectedTurn
        });
      }
    }

    logger.warn(`[LLM] Tool call depth limit reached: ${MAX_TOOL_CALL_DEPTH}`);
    const depthResult = {
      text:
        fallbackAnswerFromToolResults(allToolResults) ||
        'Tool call limit reached before a final answer.',
      images: collectedImages,
      files: collectedFiles,
      audio: collectedAudio
    };
    await toolHooks.runOnLoopEnd(depthResult, loopContext);
    return depthResult;
  } catch (err) {
    logger.error(`[LLM] callLLMWithTools error: ${err.message}`);
    // A privacy refusal is an answer the user must see, not a silent failure.
    const errorResult = {
      text: err.privacyBlocked ? err.message : null,
      // Why every provider failed; bot.js shows it to the owner only.
      providerFailure: /All providers failed/.test(err.message || '') ? err.message : null,
      images: [],
      files: [],
      audio: []
    };
    await toolHooks.runOnLoopEnd(errorResult, loopContext);
    return errorResult;
  }
}

module.exports = {
  callLLMWithTools,
  buildMessagesFromContextMessages,
  makeToolCall,
  recentToolResultsFromContext,
  latestUnresolvedSchedulingFailure,
  readOnlyToolCacheKey,
  shouldForceFinalFromToolBudget,
  detectTextToolCall,
  MAX_TOOL_CALL_DEPTH
};
