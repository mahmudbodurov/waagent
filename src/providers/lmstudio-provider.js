const {
    LMSTUDIO_API_KEY,
    LMSTUDIO_API_URL,
    LMSTUDIO_CONTEXT_LIMIT,
    LMSTUDIO_MODEL
} = require('../config');
const {logger} = require('../logger');
const {getMergedTools} = require('../tools/definitions');
const {mcpManager} = require('../mcp/mcp-client');
const {
    chatCompletionsUrl,
    httpRequest,
    ollamaMessagesToOpenAI,
    ollamaToolsToOpenAI,
    parseOpenAICompatibleResponse
} = require('./opencode-provider');

function addAuthHeader(headers) {
    if (!LMSTUDIO_API_KEY) return headers;
    headers.Authorization = LMSTUDIO_API_KEY.startsWith('Bearer ')
        ? LMSTUDIO_API_KEY
        : 'Bearer ' + LMSTUDIO_API_KEY;
    return headers;
}

async function callLMStudioChat(messages, temperature, options = {}) {
    const rawTools = Array.isArray(options.tools)
        ? options.tools
        : getMergedTools(mcpManager.getMcpTools());
    const openAITools = ollamaToolsToOpenAI(rawTools);
    const allowedToolNames = new Set(rawTools.map((tool) => tool.function?.name).filter(Boolean));
    const openAIMessages = ollamaMessagesToOpenAI(messages);

    if (openAITools.length > 0 && openAIMessages.length > 0 && openAIMessages[0].role === 'user') {
        openAIMessages[0].content +=
            '\n\nIf your API client cannot emit native tool calls, request one bot tool with exactly this syntax on its own line: _call: tool_name {"arg":"value"}';
    }

    const model = options.model || LMSTUDIO_MODEL;
    const url = chatCompletionsUrl(LMSTUDIO_API_URL);
    const body = JSON.stringify({
        model,
        messages: openAIMessages,
        temperature,
        stream: false,
        tools: openAITools.length > 0 ? openAITools : undefined
    });
    logger.info(
        `[LLM] LM Studio request model=${model} contextLimit=${LMSTUDIO_CONTEXT_LIMIT} bodyLength=${body.length}`
    );
    const headers = addAuthHeader({
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body)
    });

    const res = await httpRequest(url, body, headers);
    let data = '';
    for await (const chunk of res) data += chunk;
    if (res.statusCode >= 400) {
        throw new Error(`LM Studio API failed with ${res.statusCode}: ${data}`);
    }
    const json = JSON.parse(data);
    return parseOpenAICompatibleResponse(json, allowedToolNames, 'lmstudio');
}

module.exports = {callLMStudioChat};
