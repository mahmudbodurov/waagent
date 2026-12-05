const {getToolName} = require('../tools/definitions');
const {parseTextToolCalls} = require('./opencode-provider');

function stringifyArgs(args) {
    if (!args) return '{}';
    if (typeof args === 'string') return args;
    try {
        return JSON.stringify(args);
    } catch {
        return '{}';
    }
}

function formatToolList(tools) {
    if (!tools || tools.length === 0) {
        return 'No bot tools are available for this turn.';
    }
    return tools
        .map((tool) => {
            const fn = tool.function || {};
            const name = getToolName(tool) || fn.name;
            const params = fn.parameters
                ? ` Parameters JSON schema: ${JSON.stringify(fn.parameters)}`
                : '';
            return `- ${name}: ${fn.description || 'No description.'}${params}`;
        })
        .join('\n');
}

function formatMessages(messages) {
    return (messages || [])
        .map((message) => {
            if (message.role === 'system') {
                return `System:\n${message.content || ''}`;
            }
            if (message.role === 'assistant') {
                const toolCalls = (message.tool_calls || [])
                    .map((toolCall) => {
                        const fn = toolCall.function || {};
                        return `_call: ${fn.name} ${stringifyArgs(fn.arguments)}`;
                    })
                    .join('\n');
                const text = message.content || '';
                return `Assistant:\n${[text, toolCalls].filter(Boolean).join('\n')}`;
            }
            if (message.role === 'tool') {
                return `Tool result (${message.tool_name || message.name || 'tool'}):\n${message.content || ''}`;
            }
            return `User:\n${message.content || ''}`;
        })
        .join('\n\n');
}

function buildCliProviderPrompt(messages, tools, providerName) {
    return `You are ${providerName}, acting as a text-only LLM backend for a WhatsApp bot.

Answer the latest user message using the conversation context below.

Tool policy:
- You cannot execute tools yourself.
- If a bot tool is needed, output exactly one tool request on its own line using this syntax:
  _call: tool_name {"arg":"value"}
- Use only the listed bot tools.
- If no tool is needed, answer directly and do not mention tool syntax.

Available bot tools:
${formatToolList(tools)}

Conversation:
${formatMessages(messages)}

Response:`;
}

function parseCliProviderResponse(text, tools, provider) {
    const allowedToolNames = new Set(
        (tools || []).map((tool) => tool.function?.name).filter(Boolean)
    );
    const content = String(text || '').trim();
    const toolCalls = parseTextToolCalls(content, allowedToolNames).map((toolCall, index) => ({
        id: toolCall.id || `call_${toolCall.function?.name || 'tool'}_${Date.now()}_${index}`,
        type: 'function',
        function: toolCall.function
    }));
    return {
        message: {
            content,
            tool_calls: toolCalls.length > 0 ? toolCalls : undefined
        },
        done_reason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
        provider
    };
}

module.exports = {
    buildCliProviderPrompt,
    formatMessages,
    formatToolList,
    parseCliProviderResponse
};
