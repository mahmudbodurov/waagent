const https = require('node:https');
const {OLLAMA_MODEL, OLLAMA_CHAT_URL, OLLAMA_API_KEY} = require('../config');
const {logger} = require('../logger');
const {getMergedTools} = require('../tools/definitions');
const {mcpManager} = require('../mcp/mcp-client');
const {normalizeTokenUsage} = require('./token-usage');

const REQUEST_TIMEOUT = 300000;

function httpPost(url, body, headers) {
    return new Promise((resolve, reject) => {
        const req = https.request(url, {method: 'POST', headers}, resolve);
        req.setTimeout(REQUEST_TIMEOUT, () => {
            req.destroy(new Error(`Ollama request timed out after ${REQUEST_TIMEOUT}ms`));
        });
        req.on('error', reject);
        req.write(body);
        req.end();
    });
}

async function callOllamaChat(messages, temperature, options = {}) {
    const tools = Array.isArray(options.tools)
        ? options.tools
        : getMergedTools(mcpManager.getMcpTools());
    const body = JSON.stringify({
        model: options.model || OLLAMA_MODEL,
        messages,
        stream: false,
        options: {temperature},
        tools
    });
    logger.info('[LLM] callLLMWithTools request length', body.length);
    const res = await httpPost(OLLAMA_CHAT_URL, body, {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        Authorization: 'Bearer ' + OLLAMA_API_KEY
    });
    let data = '';
    for await (const chunk of res) data += chunk;
    if (res.statusCode >= 400) {
        throw new Error(`Ollama chat failed with ${res.statusCode}: ${data}`);
    }
    const json = JSON.parse(data);
    json.provider = 'ollama';
    json.usage = normalizeTokenUsage('ollama', json);
    return json;
}

module.exports = {callOllamaChat};
