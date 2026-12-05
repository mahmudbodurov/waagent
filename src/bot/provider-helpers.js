const {
    PROVIDER_NAMES,
    OLLAMA_MODEL_OPTIONS,
    GEMINI_CLI_MODEL_OPTIONS,
    OPENCODE_MODEL_OPTIONS,
    DEEPSEEK_MODEL_OPTIONS,
    LMSTUDIO_MODEL_OPTIONS
} = require('../config');
const {getModelForGid} = require('../providers/router');
const {generateWAMessageFromContent, proto} = require('@whiskeysockets/baileys');
const {logger} = require('../logger');

const PROVIDER_MODEL_OPTIONS = {
    ollama: OLLAMA_MODEL_OPTIONS,
    gemini_cli: GEMINI_CLI_MODEL_OPTIONS,
    deepseek: DEEPSEEK_MODEL_OPTIONS,
    opencode: OPENCODE_MODEL_OPTIONS,
    lmstudio: LMSTUDIO_MODEL_OPTIONS
};

function providerOptionsText() {
    return PROVIDER_NAMES.join(', ');
}

function modelOptionsText(provider) {
    const options = PROVIDER_MODEL_OPTIONS[provider] || [];
    return options.length > 0 ? options.join(', ') : 'set with env';
}

function parseModelCommand(text, currentProvider) {
    const raw = text.replace(/^!bot\s+model\s*/i, '').trim();
    if (!raw || raw === 'show' || raw === 'list') {
        return {showOnly: true, provider: currentProvider};
    }
    const parts = raw.split(/\s+/);
    const maybeProvider = parts[0].toLowerCase();
    if (PROVIDER_NAMES.includes(maybeProvider)) {
        return {
            provider: maybeProvider,
            model: parts.slice(1).join(' ').trim()
        };
    }
    return {
        provider: currentProvider,
        model: raw
    };
}

function isBotModeCommand(commandText) {
    return /^!bot\s+mode(?:\s|$)/i.test(commandText.trim());
}

function providerDisplayName(provider) {
    const names = {
        ollama: 'Ollama',
        gemini: 'Gemini',
        gemini_cli: 'Gemini CLI',
        deepseek: 'DeepSeek',
        codex: 'Codex',
        opencode: 'OpenCode',
        lmstudio: 'LM Studio'
    };
    return names[provider] || provider;
}

function providerModelSelectionText(scope, provider, model) {
    return `🤖 ${scope} AI selection\n\nProvider: ${providerDisplayName(provider)}\nModel: ${model}\n\nTap Select to change provider or the ${providerDisplayName(provider)} model.`;
}

function providerModelFallbackText(scope, provider, model) {
    const providerLines = PROVIDER_NAMES.map((name) => `- !bot provider ${name}`).join('\n');
    const modelLines = (PROVIDER_MODEL_OPTIONS[provider] || [])
        .map((name) => `- !bot model ${provider} ${name}`)
        .join('\n');
    const models = modelLines || `- !bot model ${provider} <model>`;
    return `${providerModelSelectionText(scope, provider, model)}\n\nProviders:\n${providerLines}\n\n${providerDisplayName(provider)} models:\n${models}`;
}

function parseDeepSeekThinkingCommand(text) {
    const raw = text.replace(/^!bot\s+deepseek\s+thinking\s*/i, '').trim();
    const parts = raw.split(/\s+/).filter(Boolean);
    const mode = (parts[0] || 'show').toLowerCase();
    if (['show', 'list', ''].includes(mode)) {
        return {showOnly: true};
    }
    if (!['enabled', 'disabled', 'default'].includes(mode)) {
        return {error: 'Use enabled, disabled, or default.'};
    }
    return {
        thinking: mode === 'default' ? '' : mode,
        reasoningEffort: parts.slice(1).join(' ').trim(),
        clear: mode === 'default'
    };
}

function deepSeekThinkingText(scope, config) {
    const mode = config?.thinking || 'default';
    const effort = config?.reasoningEffort || 'env default';
    return `🧠 ${scope} DeepSeek thinking\n\nMode: ${mode}\nReasoning effort: ${effort}\n\nCommands:\n- !bot deepseek thinking enabled high\n- !bot deepseek thinking disabled\n- !bot deepseek thinking default`;
}

function listRowTitle(text) {
    return text.length <= 24 ? text : `${text.slice(0, 21)}...`;
}

async function sendProviderModelSelection(sock, jid, quoted, scope, provider, gid) {
    const currentModel = getModelForGid(provider, gid);
    const modelRows = (PROVIDER_MODEL_OPTIONS[provider] || []).map((model) => ({
        title: listRowTitle(model),
        rowId: `!bot model ${provider} ${model}`,
        description: model === currentModel ? 'Current model' : `${providerDisplayName(provider)} model`
    }));
    const sections = [
        {
            title: 'Providers',
            rows: PROVIDER_NAMES.map((name) => ({
                title: providerDisplayName(name),
                rowId: `!bot provider ${name}`,
                description:
                    name === provider
                        ? `Current provider, model ${getModelForGid(name, gid)}`
                        : `Switch to ${providerDisplayName(name)}`
            }))
        }
    ];
    if (modelRows.length > 0) {
        sections.push({
            title: `${providerDisplayName(provider)} models`,
            rows: modelRows
        });
    }
    const text = providerModelSelectionText(scope, provider, currentModel);
    await sock.sendMessage(
        jid,
        {text: providerModelFallbackText(scope, provider, currentModel)},
        {quoted}
    );
    try {
        const listMessage = generateWAMessageFromContent(
            jid,
            {
                listMessage: {
                    title: 'Provider and model',
                    description: text,
                    footerText: 'You can also type the command manually.',
                    buttonText: 'Select',
                    listType: proto.Message.ListMessage.ListType.SINGLE_SELECT,
                    sections
                }
            },
            {quoted}
        );
        await sock.relayMessage(jid, listMessage.message, {messageId: listMessage.key.id});
    } catch (err) {
        logger.warn(
            `[PROVIDER] Interactive selector failed after text fallback was sent: ${err.message}`
        );
    }
}

module.exports = {
    PROVIDER_MODEL_OPTIONS,
    providerOptionsText,
    modelOptionsText,
    parseModelCommand,
    isBotModeCommand,
    providerDisplayName,
    providerModelSelectionText,
    providerModelFallbackText,
    parseDeepSeekThinkingCommand,
    deepSeekThinkingText,
    listRowTitle,
    sendProviderModelSelection
};
