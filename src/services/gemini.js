const {logger} = require('../logger');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
    CODEX_CLI_COMMAND,
    CODEX_CLI_MODEL,
    CODEX_CLI_TIMEOUT_MS,
    GEMINI_CLI_COMMAND,
    GEMINI_CLI_MODEL,
    GEMINI_CLI_TIMEOUT_MS
} = require('../config');
const {codexCliArgs, effectiveCodexModel} = require('../providers/codex-provider');
const {geminiCliArgs} = require('../providers/gemini-cli-provider');
const {runCliCommand} = require('./cli-runner');

const SUPERIOR_OPINION_PROVIDERS = ['codex', 'gemini_cli'];

async function askGeminiCLI(prompt) {
    try {
        const {stdout} = await runCliCommand(
            GEMINI_CLI_COMMAND,
            geminiCliArgs(GEMINI_CLI_MODEL),
            prompt,
            {timeoutMs: GEMINI_CLI_TIMEOUT_MS}
        );
        if (!stdout) {
            logger.warn('[GEMINI] Empty response');
            return null;
        }
        return stdout;
    } catch (error) {
        logger.error(`[GEMINI] Execution error: ${error.message}`);
        return null;
    }
}

async function askCodexCLI(prompt) {
    const outputPath = path.join(
        os.tmpdir(),
        `wpbot-ask-codex-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.txt`
    );
    try {
        const {stdout} = await runCliCommand(
            CODEX_CLI_COMMAND,
            codexCliArgs(effectiveCodexModel(CODEX_CLI_MODEL), outputPath),
            prompt,
            {timeoutMs: CODEX_CLI_TIMEOUT_MS}
        );
        const finalText = fs.existsSync(outputPath) ? fs.readFileSync(outputPath, 'utf8').trim() : '';
        if (!finalText && !stdout) {
            logger.warn('[CODEX] Empty response');
            return null;
        }
        return finalText || stdout;
    } catch (error) {
        logger.error(`[CODEX] Execution error: ${error.message}`);
        return null;
    } finally {
        try {
            fs.rmSync(outputPath, {force: true});
        } catch {
        }
    }
}

function normalizeOpinionProviders(providers) {
    const values = Array.isArray(providers)
        ? providers
        : String(providers || '')
            .split(',')
            .map((value) => value.trim())
            .filter(Boolean);
    const normalized = values
        .map((provider) => String(provider).trim().toLowerCase())
        .filter((provider) => SUPERIOR_OPINION_PROVIDERS.includes(provider));
    return normalized.length > 0 ? [...new Set(normalized)] : SUPERIOR_OPINION_PROVIDERS;
}

async function askOpinion(question, providers = SUPERIOR_OPINION_PROVIDERS) {
    const selectedProviders = normalizeOpinionProviders(providers);
    const results = [];
    for (const provider of selectedProviders) {
        const result =
            provider === 'codex' ? await askCodexCLI(question) : await askGeminiCLI(question);
        results.push({
            provider,
            response: result
        });
    }
    return results;
}

async function getSecondaryOpinion(answer, question, history) {
    const prompt = `You are a critical reviewer. Analyze the following bot answer to a user question, considering the chat history context.
If the answer is incorrect, hallucinated, rude, or ignores the context, provide a brief (1 sentence) correction or improvement.
If the answer is good, return nothing (empty response).

History:
${history}

Question: ${question}
Bot Answer: ${answer}

Correction:`;
    const opinions = await askOpinion(prompt);
    return opinions
        .filter((opinion) => opinion.response)
        .map((opinion) => `${opinion.provider}: ${opinion.response}`)
        .join('\n\n');
}

module.exports = {
    askCodexCLI,
    askGeminiCLI,
    askOpinion,
    getSecondaryOpinion,
    normalizeOpinionProviders,
    SUPERIOR_OPINION_PROVIDERS
};
