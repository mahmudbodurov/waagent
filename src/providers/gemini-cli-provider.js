const {GEMINI_CLI_COMMAND, GEMINI_CLI_MODEL, GEMINI_CLI_TIMEOUT_MS} = require('../config');
const {logger} = require('../logger');
const {getMergedTools} = require('../tools/definitions');
const {mcpManager} = require('../mcp/mcp-client');
const {runCliCommand} = require('../services/cli-runner');
const {buildCliProviderPrompt, parseCliProviderResponse} = require('./cli-text-provider');

function geminiCliArgs(model = GEMINI_CLI_MODEL) {
    const args = ['--approval-mode', 'plan', '--skip-trust', '--output-format', 'text'];
    if (model) {
        args.push('-m', model);
    }
    args.push('-p', 'Answer the request from stdin.');
    return args;
}

async function callGeminiCliChat(messages, temperature, options = {}) {
    const rawTools = Array.isArray(options.tools)
        ? options.tools
        : getMergedTools(mcpManager.getMcpTools());
    const prompt = buildCliProviderPrompt(messages, rawTools, 'Gemini CLI');
    const model = options.model || GEMINI_CLI_MODEL;
    logger.info(`[LLM] Gemini CLI request model=${model || 'default'} promptLength=${prompt.length}`);
    const {stdout} = await runCliCommand(GEMINI_CLI_COMMAND, geminiCliArgs(model), prompt, {
        timeoutMs: GEMINI_CLI_TIMEOUT_MS
    });
    return parseCliProviderResponse(stdout, rawTools, 'gemini_cli');
}

module.exports = {
    callGeminiCliChat,
    geminiCliArgs
};
