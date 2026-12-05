const http = require('node:http');
const https = require('node:https');
const {URL} = require('url');
const {
    OPENCODE_API_URL,
    OPENCODE_MODEL,
    OPENCODE_API_KEY,
    OPENCODE_AUTH_HEADER
} = require('../config');
const {logger} = require('../logger');
const {getMergedTools} = require('../tools/definitions');
const {mcpManager} = require('../mcp/mcp-client');
const {normalizeTokenUsage} = require('./token-usage');

const REQUEST_TIMEOUT = 300000;

function httpRequest(url, body, headers) {
    return new Promise((resolve, reject) => {
        const parsed = new URL(url);
        const mod = parsed.protocol === 'https:' ? https : http;
        const req = mod.request(url, {method: 'POST', headers}, resolve);
        req.setTimeout(REQUEST_TIMEOUT, () => {
            req.destroy(new Error(`OpenCode request timed out after ${REQUEST_TIMEOUT}ms`));
        });
        req.on('error', reject);
        req.write(body);
        req.end();
    });
}

function ollamaToolsToOpenAI(tools) {
    return tools.map((t) => {
        const fn = t.function || {};
        const params = fn.parameters || {};
        return {
            type: 'function',
            function: {
                name: fn.name,
                description: fn.description || '',
                parameters: {
                    type: params.type || 'object',
                    properties: params.properties || {},
                    required: params.required || []
                }
            }
        };
    });
}

function formatAssistantToolCalls(toolCalls) {
    return toolCalls
        .map((tc) => {
            const fn = tc.function || {};
            const args =
                typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments || {});
            return `_call: ${fn.name} ${args}`;
        })
        .join('\n');
}

function toOpenAIToolCall(tc, index) {
    const fn = tc.function || {};
    return {
        id: tc.id || `call_${fn.name || 'tool'}_${index}`,
        type: tc.type || 'function',
        function: {
            name: fn.name,
            arguments:
                typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments || {})
        }
    };
}

function ollamaMessagesToOpenAI(messages) {
    return messages.map((msg) => {
        if (msg.role === 'assistant') {
            if (msg.tool_calls && msg.tool_calls.length > 0) {
                return {
                    role: 'assistant',
                    content: msg.content || null,
                    tool_calls: msg.tool_calls.map(toOpenAIToolCall)
                };
            }
            return {role: 'assistant', content: msg.content || null};
        }
        if (msg.role === 'tool') {
            return {
                role: 'tool',
                tool_call_id:
                    msg.tool_call_id || msg.toolCallId || `call_${msg.tool_name || msg.name || 'tool'}_0`,
                content: msg.content || ''
            };
        }
        if (msg.role === 'system') {
            return {role: 'system', content: msg.content || ''};
        }
        return {role: 'user', content: msg.content || ''};
    });
}

function findJsonObject(text, startIndex) {
    const start = text.indexOf('{', startIndex);
    if (start === -1) return null;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
        const ch = text[i];
        if (escaped) {
            escaped = false;
            continue;
        }
        if (ch === '\\') {
            escaped = true;
            continue;
        }
        if (ch === '"') {
            inString = !inString;
            continue;
        }
        if (inString) continue;
        if (ch === '{') depth++;
        if (ch === '}') {
            depth--;
            if (depth === 0) {
                return {raw: text.slice(start, i + 1), end: i + 1};
            }
        }
    }
    return null;
}

function parseTextToolCalls(text, allowedToolNames) {
    const toolCalls = [];
    const marker = /(?:^|\n)_call:\s*([A-Za-z_][\w]*)/g;
    let match;
    while ((match = marker.exec(text))) {
        const name = match[1];
        if (!allowedToolNames.has(name)) continue;
        const jsonObject = findJsonObject(text, marker.lastIndex);
        if (!jsonObject) continue;
        try {
            toolCalls.push({
                function: {
                    name,
                    arguments: JSON.parse(jsonObject.raw)
                }
            });
            marker.lastIndex = jsonObject.end;
        } catch {
            // Ignore malformed text-mode tool attempts and let the final text pass through.
        }
    }
    return toolCalls;
}

function parseOpenAICompatibleResponse(json, allowedToolNames, provider = 'opencode') {
    const choice = json.choices?.[0];
    if (!choice) {
        throw new Error(`${provider} returned no choices: ${JSON.stringify(json)}`);
    }
    const message = choice.message || {};
    const finishReason = choice.finish_reason || 'stop';
    const textResponse = message.content || '';
    const toolCalls = [];

    if (message.tool_calls) {
        for (const tc of message.tool_calls) {
            if (tc.type !== 'function') continue;
            let args = {};
            try {
                args = JSON.parse(tc.function.arguments || '{}');
            } catch {
            }
            toolCalls.push({
                id: tc.id,
                type: 'function',
                function: {
                    name: tc.function.name,
                    arguments: args
                }
            });
        }
    }

    if (toolCalls.length === 0 && textResponse) {
        toolCalls.push(...parseTextToolCalls(textResponse, allowedToolNames));
    }

    return {
        message: {
            content: textResponse,
            tool_calls: toolCalls.length > 0 ? toolCalls : undefined
        },
        done_reason: finishReason,
        provider,
        usage: normalizeTokenUsage(provider, json)
    };
}

function parseOpenCodeResponse(json, allowedToolNames) {
    return parseOpenAICompatibleResponse(json, allowedToolNames, 'opencode');
}

function addAuthHeader(headers) {
    if (!OPENCODE_API_KEY) return headers;
    if (OPENCODE_AUTH_HEADER.toLowerCase() === 'authorization') {
        headers.Authorization = OPENCODE_API_KEY.startsWith('Bearer ')
            ? OPENCODE_API_KEY
            : 'Bearer ' + OPENCODE_API_KEY;
        return headers;
    }
    headers[OPENCODE_AUTH_HEADER] = OPENCODE_API_KEY;
    return headers;
}

function chatCompletionsUrl(baseUrl) {
    const clean = baseUrl.replace(/\/$/, '');
    return clean.endsWith('/chat/completions') ? clean : `${clean}/chat/completions`;
}

async function callOpenCodeChat(messages, temperature, options = {}) {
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

    const url = chatCompletionsUrl(OPENCODE_API_URL);
    const body = JSON.stringify({
        model: options.model || OPENCODE_MODEL,
        messages: openAIMessages,
        temperature,
        stream: false,
        tools: openAITools.length > 0 ? openAITools : undefined
    });
    logger.info('[LLM] callLLMWithTools request length', body.length);
    const headers = addAuthHeader({
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body)
    });

    const res = await httpRequest(url, body, headers);
    let data = '';
    for await (const chunk of res) data += chunk;
    if (res.statusCode >= 400) {
        const err = new Error(`OpenCode API failed with ${res.statusCode}: ${data}`);
        err.statusCode = res.statusCode;
        throw err;
    }
    const json = JSON.parse(data);
    return parseOpenCodeResponse(json, allowedToolNames);
}

module.exports = {
    callOpenCodeChat,
    chatCompletionsUrl,
    httpRequest,
    ollamaMessagesToOpenAI,
    ollamaToolsToOpenAI,
    parseOpenAICompatibleResponse,
    parseOpenCodeResponse,
    parseTextToolCalls
};
