const http = require('node:http');
const https = require('node:https');
const {URL} = require('url');
const {
    DEEPSEEK_API_KEY,
    DEEPSEEK_API_URL,
    DEEPSEEK_MODEL,
    DEEPSEEK_REASONING_EFFORT,
    DEEPSEEK_THINKING
} = require('../config');
const {logger} = require('../logger');
const {getMergedTools} = require('../tools/definitions');
const {mcpManager} = require('../mcp/mcp-client');
const {normalizeTokenUsage} = require('./token-usage');

const REQUEST_TIMEOUT = 300000;
const MAX_DEEPSEEK_TOOLS = 128;

function httpRequest(url, body, headers) {
    return new Promise((resolve, reject) => {
        const parsed = new URL(url);
        const mod = parsed.protocol === 'https:' ? https : http;
        const req = mod.request(url, {method: 'POST', headers}, resolve);
        req.setTimeout(REQUEST_TIMEOUT, () => {
            req.destroy(new Error(`DeepSeek request timed out after ${REQUEST_TIMEOUT}ms`));
        });
        req.on('error', reject);
        req.write(body);
        req.end();
    });
}

function deepSeekChatCompletionsUrl(baseUrl) {
    const clean = String(baseUrl || '').replace(/\/$/, '');
    return clean.endsWith('/chat/completions') ? clean : `${clean}/chat/completions`;
}

function toolsToDeepSeek(tools) {
    return tools.slice(0, MAX_DEEPSEEK_TOOLS).map((tool) => {
        const fn = tool.function || {};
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

function formatToolResultAsContext(message) {
    const label = message.tool_name || message.name || 'tool';
    const content = String(message.content || '');
    return {
        role: 'user',
        content: `Previous tool result (${label}):\n${content}`
    };
}

function toDeepSeekToolCall(toolCall, index) {
    const fn = toolCall.function || {};
    return {
        id: toolCall.id || `call_${fn.name || 'tool'}_${index}`,
        type: 'function',
        function: {
            name: fn.name,
            arguments:
                typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments || {})
        }
    };
}

function deepSeekMessages(messages) {
    const result = [];
    const pendingToolCallIds = [];

    for (const message of messages || []) {
        if (message.role === 'assistant') {
            const assistant = {
                role: 'assistant',
                content: message.content || null
            };
            if (message.reasoning_content) {
                assistant.reasoning_content = message.reasoning_content;
            }
            if (Array.isArray(message.tool_calls) && message.tool_calls.length > 0) {
                assistant.tool_calls = message.tool_calls.map(toDeepSeekToolCall);
                pendingToolCallIds.splice(
                    0,
                    pendingToolCallIds.length,
                    ...assistant.tool_calls.map((toolCall) => toolCall.id)
                );
            } else {
                pendingToolCallIds.splice(0, pendingToolCallIds.length);
            }
            result.push(assistant);
            continue;
        }

        if (message.role === 'tool') {
            const toolCallId = message.tool_call_id || message.toolCallId;
            if (!toolCallId || !pendingToolCallIds.includes(toolCallId)) {
                result.push(formatToolResultAsContext(message));
                continue;
            }
            result.push({
                role: 'tool',
                tool_call_id: toolCallId,
                content: String(message.content || '')
            });
            const index = pendingToolCallIds.indexOf(toolCallId);
            pendingToolCallIds.splice(index, 1);
            continue;
        }

        pendingToolCallIds.splice(0, pendingToolCallIds.length);
        if (message.role === 'system') {
            result.push({role: 'system', content: message.content || ''});
        } else if (message.role === 'user') {
            result.push({role: 'user', content: message.content || ''});
        } else {
            result.push({role: 'user', content: message.content || ''});
        }
    }

    return result;
}

function parseDeepSeekResponse(json) {
    const choice = json.choices?.[0];
    if (!choice) {
        throw new Error(`DeepSeek returned no choices: ${JSON.stringify(json)}`);
    }

    const message = choice.message || {};
    const toolCalls = [];
    for (const toolCall of message.tool_calls || []) {
        if (toolCall.type !== 'function') continue;
        let args = {};
        try {
            args = JSON.parse(toolCall.function?.arguments || '{}');
        } catch {
        }
        toolCalls.push({
            id: toolCall.id,
            type: 'function',
            function: {
                name: toolCall.function?.name,
                arguments: args
            }
        });
    }

    return {
        message: {
            content: message.content || '',
            reasoning_content: message.reasoning_content || undefined,
            tool_calls: toolCalls.length > 0 ? toolCalls : undefined
        },
        done_reason: choice.finish_reason || 'stop',
        provider: 'deepseek',
        usage: normalizeTokenUsage('deepseek', json)
    };
}

function resolveThinkingOptions(options = {}) {
    const thinking = String(options.thinking || DEEPSEEK_THINKING || '').toLowerCase();
    const reasoningEffort = options.reasoningEffort || DEEPSEEK_REASONING_EFFORT;
    return {thinking, reasoningEffort};
}

function buildDeepSeekBody(messages, temperature, tools, model = DEEPSEEK_MODEL, options = {}) {
    const {thinking, reasoningEffort} = resolveThinkingOptions(options);
    const body = {
        model,
        messages: deepSeekMessages(messages),
        temperature,
        stream: false
    };
    if (tools.length > 0) {
        body.tools = toolsToDeepSeek(tools);
        body.tool_choice = 'auto';
    }
    if (thinking === 'enabled' || thinking === 'disabled') {
        body.thinking = {type: thinking};
        if (thinking === 'enabled' && reasoningEffort) {
            body.reasoning_effort = reasoningEffort;
        }
    }
    return body;
}

async function callDeepSeekChat(messages, temperature, options = {}) {
    const rawTools = Array.isArray(options.tools)
        ? options.tools
        : getMergedTools(mcpManager.getMcpTools());
    if (rawTools.length > MAX_DEEPSEEK_TOOLS) {
        logger.warn(
            `[LLM] DeepSeek supports at most ${MAX_DEEPSEEK_TOOLS} tools; sending the first ${MAX_DEEPSEEK_TOOLS}`
        );
    }

    const url = deepSeekChatCompletionsUrl(DEEPSEEK_API_URL);
    const body = JSON.stringify(
        buildDeepSeekBody(
            messages,
            temperature,
            rawTools,
            options.model || DEEPSEEK_MODEL,
            options.deepseek || {}
        )
    );
    logger.info(
        `[LLM] DeepSeek request model=${options.model || DEEPSEEK_MODEL} bodyLength=${body.length}`
    );
    const headers = {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body)
    };
    if (DEEPSEEK_API_KEY) {
        headers.Authorization = DEEPSEEK_API_KEY.startsWith('Bearer ')
            ? DEEPSEEK_API_KEY
            : `Bearer ${DEEPSEEK_API_KEY}`;
    }

    const res = await httpRequest(url, body, headers);
    let data = '';
    for await (const chunk of res) data += chunk;
    if (res.statusCode >= 400) {
        const err = new Error(`DeepSeek API failed with ${res.statusCode}: ${data}`);
        err.statusCode = res.statusCode;
        throw err;
    }
    return parseDeepSeekResponse(JSON.parse(data));
}

module.exports = {
    buildDeepSeekBody,
    callDeepSeekChat,
    deepSeekChatCompletionsUrl,
    deepSeekMessages,
    parseDeepSeekResponse,
    toolsToDeepSeek
};
