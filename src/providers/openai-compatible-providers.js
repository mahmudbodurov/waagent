// OpenAI, xAI Grok and OpenRouter all speak the OpenAI Chat Completions format.
const config = require('../config');
const { logger } = require('../logger');
const { getMergedTools } = require('../tools/definitions');
const { mcpManager } = require('../mcp/mcp-client');
const { privacyLevel } = require('./privacy');
const {
  chatCompletionsUrl,
  httpRequest,
  ollamaMessagesToOpenAI,
  ollamaToolsToOpenAI,
  parseOpenAICompatibleResponse
} = require('./opencode-provider');

const TEXT_TOOL_HINT =
  '\n\nIf your API client cannot emit native tool calls, request one bot tool with exactly this syntax on its own line: _call: tool_name {"arg":"value"}';

/** OpenRouter routing rules that keep prompts away from providers that train on or keep them. */
function openRouterProviderPrefs(level = privacyLevel()) {
  if (level === 'zdr') return { data_collection: 'deny', zdr: true };
  if (level === 'no_training') return { data_collection: 'deny' };
  return undefined;
}

const SPECS = {
  openai: {
    label: 'OpenAI',
    url: () => config.OPENAI_API_URL,
    apiKey: () => config.OPENAI_API_KEY,
    model: () => config.OPENAI_MODEL,
    // GPT-6 reasoning models reject custom temperature; function calling needs effort "none".
    body: () => ({
      store: false,
      reasoning_effort: config.OPENAI_REASONING_EFFORT || undefined
    })
  },
  grok: {
    label: 'Grok',
    url: () => config.GROK_API_URL,
    apiKey: () => config.GROK_API_KEY,
    model: () => config.GROK_MODEL,
    body: (temperature) => ({ temperature })
  },
  openrouter: {
    label: 'OpenRouter',
    url: () => config.OPENROUTER_API_URL,
    apiKey: () => config.OPENROUTER_API_KEY,
    model: () => config.OPENROUTER_MODEL,
    body: (temperature) => ({ temperature, provider: openRouterProviderPrefs() }),
    headers: { 'X-Title': 'waagent' }
  }
};

function buildRequestBody(provider, messages, temperature, options = {}) {
  const spec = SPECS[provider];
  const rawTools = Array.isArray(options.tools)
    ? options.tools
    : getMergedTools(mcpManager.getMcpTools());
  const tools = ollamaToolsToOpenAI(rawTools);
  const openAIMessages = ollamaMessagesToOpenAI(messages);
  if (tools.length > 0 && openAIMessages[0]?.role === 'user') {
    openAIMessages[0].content += TEXT_TOOL_HINT;
  }
  const body = {
    model: options.model || spec.model(),
    messages: openAIMessages,
    stream: false,
    tools: tools.length > 0 ? tools : undefined,
    ...spec.body(temperature)
  };
  return { body, rawTools };
}

async function callOpenAICompatible(provider, messages, temperature, options = {}) {
  const spec = SPECS[provider];
  const apiKey = spec.apiKey();
  if (!apiKey) throw new Error(`${spec.label} API key is not set`);
  const { body, rawTools } = buildRequestBody(provider, messages, temperature, options);
  const payload = JSON.stringify(body);
  logger.info(`[LLM] ${spec.label} request model=${body.model} bodyLength=${payload.length}`);
  const res = await httpRequest(chatCompletionsUrl(spec.url()), payload, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
    Authorization: `Bearer ${apiKey}`,
    ...(spec.headers || {})
  });
  let data = '';
  for await (const chunk of res) data += chunk;
  if (res.statusCode >= 400) {
    const err = new Error(`${spec.label} API failed with ${res.statusCode}: ${data.slice(0, 500)}`);
    err.statusCode = res.statusCode;
    throw err;
  }
  const allowed = new Set(rawTools.map((tool) => tool.function?.name).filter(Boolean));
  const result = parseOpenAICompatibleResponse(JSON.parse(data), allowed, provider);
  // xAI reports per response whether zero data retention applied.
  const zdrHeader = res.headers?.['x-zero-data-retention'];
  if (zdrHeader !== undefined) result.zeroDataRetention = zdrHeader === 'true';
  return result;
}

module.exports = {
  callOpenAIChat: (messages, temperature, options) =>
    callOpenAICompatible('openai', messages, temperature, options),
  callGrokChat: (messages, temperature, options) =>
    callOpenAICompatible('grok', messages, temperature, options),
  callOpenRouterChat: (messages, temperature, options) =>
    callOpenAICompatible('openrouter', messages, temperature, options),
  buildRequestBody,
  openRouterProviderPrefs
};
