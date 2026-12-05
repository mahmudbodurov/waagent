const fs = require('fs');
const os = require('os');
const path = require('path');
const {
    CODEX_CLI_COMMAND,
    CODEX_CLI_MODEL,
    CODEX_CLI_TIMEOUT_MS,
    CODEX_MODEL
} = require('../config');
const {logger} = require('../logger');
const {getMergedTools} = require('../tools/definitions');
const {mcpManager} = require('../mcp/mcp-client');
const {runCliCommand} = require('../services/cli-runner');
const {buildCliProviderPrompt, parseCliProviderResponse} = require('./cli-text-provider');

function effectiveCodexModel(model) {
    const selected = model || CODEX_CLI_MODEL || '';
    return selected && selected !== 'codex' && selected !== 'codex-cli' ? selected : '';
}

function codexCliArgs(model, outputPath) {
    const args = [
        'exec',
        '--sandbox',
        'read-only',
        '--full-auto',
        '--skip-git-repo-check',
        '--ephemeral',
        '--output-last-message',
        outputPath
    ];
    const selectedModel = effectiveCodexModel(model);
    if (selectedModel) {
        args.push('-m', selectedModel);
    }
    args.push('-');
    return args;
}

async function callCodexChat(messages, temperature, options = {}) {
    const rawTools = Array.isArray(options.tools)
        ? options.tools
        : getMergedTools(mcpManager.getMcpTools());
    const prompt = buildCliProviderPrompt(messages, rawTools, 'Codex');
    const model = options.model || CODEX_MODEL;
    const outputPath = path.join(
        os.tmpdir(),
        `wpbot-codex-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.txt`
    );
    logger.info(
        `[LLM] Codex CLI request model=${effectiveCodexModel(model) || 'default'} promptLength=${prompt.length}`
    );
    try {
        const {stdout} = await runCliCommand(
            CODEX_CLI_COMMAND,
            codexCliArgs(model, outputPath),
            prompt,
            {timeoutMs: CODEX_CLI_TIMEOUT_MS}
        );
        const finalText = fs.existsSync(outputPath) ? fs.readFileSync(outputPath, 'utf8').trim() : '';
        return parseCliProviderResponse(finalText || stdout, rawTools, 'codex');
    } finally {
        try {
            fs.rmSync(outputPath, {force: true});
        } catch {
        }
    }
}

module.exports = {
    callCodexChat,
    codexCliArgs,
    effectiveCodexModel
};
