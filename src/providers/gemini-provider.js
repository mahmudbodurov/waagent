const https = require('node:https');
const {GEMINI_API_KEY, GEMINI_MODEL, GEMINI_API_URL} = require('../config');
const {logger} = require('../logger');
const {getMergedTools} = require('../tools/definitions');
const {mcpManager} = require('../mcp/mcp-client');
const {normalizeTokenUsage} = require('./token-usage');

const MAX_OUTPUT_TOKENS = 8192;
const GEMINI_TOOL_PATTERN = /^(\w[\w_]*)\s*\(([^)]*)\)\s*:\s*/;

function ollamaToolsToGemini(tools) {
    return tools.map((t) => {
        const fn = t.function || {};
        const params = fn.parameters || {};
        return {
            name: fn.name,
            description: fn.description || '',
            parameters: {
                type: params.type || 'object',
                properties: params.properties || {},
                required: params.required || []
            }
        };
    });
}

function buildGeminiRequest(messages, tools, temperature) {
    const contents = [];
    for (const msg of messages) {
        if (msg.role === 'user') {
            const content = msg.content || '';
            if (content.startsWith('Tool results:\n') || content.startsWith('Tool results:\n\n')) {
                const toolParts = parseToolResultsText(content);
                if (toolParts.length > 0) {
                    contents.push({role: 'function', parts: toolParts});
                    continue;
                }
            }
            contents.push({
                role: 'user',
                parts: [{text: content}]
            });
        } else if (msg.role === 'assistant') {
            const parts = [];
            if (msg.content) {
                parts.push({text: msg.content});
            }
            if (msg.tool_calls && msg.tool_calls.length > 0) {
                for (const tc of msg.tool_calls) {
                    const fn = tc.function || {};
                    parts.push({
                        functionCall: {
                            name: fn.name,
                            args:
                                typeof fn.arguments === 'string'
                                    ? (() => {
                                        try {
                                            return JSON.parse(fn.arguments);
                                        } catch {
                                            return {};
                                        }
                                    })()
                                    : fn.arguments || {}
                        }
                    });
                }
            }
            contents.push({role: 'model', parts});
        } else if (msg.role === 'tool-result' || msg.role === 'tool') {
            const text = msg.content || '';
            if (msg.role === 'tool' && (msg.tool_name || msg.name)) {
                contents.push({
                    role: 'function',
                    parts: [
                        {
                            functionResponse: {
                                name: msg.tool_name || msg.name,
                                response: {content: text}
                            }
                        }
                    ]
                });
                continue;
            }
            const toolParts = parseToolResultsText(text);
            if (toolParts.length > 0) {
                for (const p of toolParts) {
                    contents.push({role: 'function', parts: [p]});
                }
            } else {
                contents.push({
                    role: 'function',
                    parts: [{functionResponse: {name: 'unknown', response: {content: text}}}]
                });
            }
        } else {
            contents.push({
                role: 'user',
                parts: [{text: msg.content || ''}]
            });
        }
    }
    const toolDeclarations = ollamaToolsToGemini(tools);
    return {
        contents,
        tools: toolDeclarations.length > 0 ? [{functionDeclarations: toolDeclarations}] : undefined,
        generationConfig: {
            temperature,
            maxOutputTokens: MAX_OUTPUT_TOKENS
        }
    };
}

function parseToolResultsText(text) {
    const parts = [];
    const lines = text.split('\n');
    let currentName = null;
    let currentContent = '';
    for (const line of lines) {
        const match = line.match(GEMINI_TOOL_PATTERN);
        if (match) {
            if (currentName && currentContent.trim()) {
                parts.push({
                    functionResponse: {
                        name: currentName,
                        response: {content: currentContent.trim()}
                    }
                });
            }
            currentName = match[1];
            currentContent = line.slice(match[0].length);
        } else if (currentName) {
            currentContent += '\n' + line;
        }
    }
    if (currentName && currentContent.trim()) {
        parts.push({
            functionResponse: {
                name: currentName,
                response: {content: currentContent.trim()}
            }
        });
    }
    return parts;
}

function parseGeminiResponse(json) {
    const candidates = json.candidates || [];
    if (candidates.length === 0) {
        const promptFeedback = json.promptFeedback || {};
        const blockReason = promptFeedback.blockReason || 'unknown';
        throw new Error(`Gemini blocked: ${blockReason}`);
    }
    const candidate = candidates[0];
    const content = candidate.content || {};
    const parts = content.parts || [];
    const finishReason = candidate.finishReason || 'STOP';
    if (finishReason === 'SAFETY') {
        throw new Error('Gemini response blocked by safety filters');
    }
    let textResponse = '';
    const toolCalls = [];
    for (const part of parts) {
        if (part.text !== undefined) {
            textResponse += part.text;
        }
        if (part.functionCall) {
            toolCalls.push({
                function: {
                    name: part.functionCall.name,
                    arguments: part.functionCall.args || {}
                }
            });
        }
    }
    return {
        message: {
            content: textResponse,
            tool_calls: toolCalls.length > 0 ? toolCalls : undefined
        },
        done_reason: finishReason,
        provider: 'gemini',
        usage: normalizeTokenUsage('gemini', json)
    };
}

const REQUEST_TIMEOUT = 300000;

function httpPost(url, body, headers) {
    return new Promise((resolve, reject) => {
        const req = https.request(url, {method: 'POST', headers}, resolve);
        req.setTimeout(REQUEST_TIMEOUT, () => {
            req.destroy(new Error(`Gemini request timed out after ${REQUEST_TIMEOUT}ms`));
        });
        req.on('error', reject);
        req.write(body);
        req.end();
    });
}

async function callGeminiChat(messages, temperature, options = {}) {
    const rawTools = Array.isArray(options.tools)
        ? options.tools
        : getMergedTools(mcpManager.getMcpTools());
    const requestBody = buildGeminiRequest(messages, rawTools, temperature);
    const url = `${GEMINI_API_URL}/models/${options.model || GEMINI_MODEL}:generateContent`;
    const body = JSON.stringify(requestBody);
    logger.info('[LLM] callLLMWithTools request length', body.length);
    const res = await httpPost(url, body, {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        'x-goog-api-key': GEMINI_API_KEY
    });
    let data = '';
    for await (const chunk of res) data += chunk;
    if (res.statusCode >= 400) {
        throw new Error(`Gemini API failed with ${res.statusCode}: ${data}`);
    }
    const json = JSON.parse(data);
    return parseGeminiResponse(json);
}

module.exports = {callGeminiChat, parseToolResultsText, ollamaToolsToGemini};
