const {
    createLlmContinuationRun,
    completeLlmContinuationRun,
    failLlmContinuationRun,
    listRecoverableLlmContinuationRuns,
    claimLlmContinuationRun,
    getMessageHistory,
    addBotMessage
} = require('../history');
const {resolveScheduledChatJid} = require('../scheduled-delivery');
const {showTyping, hideTyping, sendResultWithMedia} = require('../chat-effects');
const {callLLMWithTools} = require('../llm');
const {logger} = require('../logger');

const LLM_CONTINUATION_RECOVERY_HOURS = Math.min(
    Math.max(Number.parseInt(process.env.LLM_CONTINUATION_RECOVERY_HOURS, 10) || 24, 1),
    168
);
const PROCESS_STARTED_AT = Date.now();
let llmContinuationsResumed = false;

function beginLlmContinuation({gid, targetJid, prompt, temperature, source}) {
    const run = createLlmContinuationRun({
        gid,
        targetJid,
        prompt,
        temperature,
        source
    });
    if (run) {
        logger.info(
            `[LLM-CONTINUITY] Started run #${run.id} source=${run.source || 'unknown'} gid=${run.gid}`
        );
    }
    return run;
}

function completeLlmContinuation(run) {
    if (!run?.id) return;
    completeLlmContinuationRun(run.id);
    logger.info(`[LLM-CONTINUITY] Completed run #${run.id}`);
}

function failLlmContinuation(run, err) {
    if (!run?.id) return;
    const message = err?.message || err || 'unknown failure';
    failLlmContinuationRun(run.id, message);
    logger.warn(`[LLM-CONTINUITY] Failed run #${run.id}: ${message}`);
}

function historyMetadataForSentMessage(sentMessage) {
    return {
        messageKey: sentMessage?.key || null,
        timestamp: sentMessage?.messageTimestamp || Date.now()
    };
}

async function resumePendingLlmContinuations(sock) {
    if (llmContinuationsResumed) return;
    llmContinuationsResumed = true;
    const since = Date.now() - LLM_CONTINUATION_RECOVERY_HOURS * 60 * 60 * 1000;
    const runs = listRecoverableLlmContinuationRuns({
        before: PROCESS_STARTED_AT,
        since,
        limit: 10
    });
    if (runs.length === 0) return;
    logger.warn(`[LLM-CONTINUITY] Resuming ${runs.length} interrupted LLM run(s)`);
    for (const staleRun of runs) {
        const run = claimLlmContinuationRun(staleRun.id);
        if (!run) continue;
        try {
            const targetJid = resolveScheduledChatJid(run.gid) || run.targetJid;
            if (!targetJid) throw new Error('No sendable chat JID for continuation run');
            await showTyping(sock, targetJid);
            const ctx = getMessageHistory(run.gid);
            const result = await callLLMWithTools(
                run.prompt,
                Number(run.temperature) || 0.4,
                ctx,
                run.gid,
                (t) => sock.sendMessage(targetJid, {text: t}).catch(() => {
                })
            );
            if (
                !result?.text &&
                !(result?.images && result.images.length > 0) &&
                !(result?.files && result.files.length > 0) &&
                !(result?.audio && result.audio.length > 0)
            ) {
                throw new Error('Interrupted LLM run produced no response');
            }
            const sentMessages = await sendResultWithMedia(sock, targetJid, result, null, '↩️ ');
            if (result.text) {
                addBotMessage(run.gid, result.text, historyMetadataForSentMessage(sentMessages[0]));
            }
            completeLlmContinuation(run);
        } catch (err) {
            failLlmContinuation(run, err);
            logger.error(`[LLM-CONTINUITY] Resume failed for run #${run.id}: ${err.message}`);
        } finally {
            await hideTyping(sock, run.targetJid).catch(() => {
            });
        }
    }
}

module.exports = {
    LLM_CONTINUATION_RECOVERY_HOURS,
    PROCESS_STARTED_AT,
    beginLlmContinuation,
    completeLlmContinuation,
    failLlmContinuation,
    resumePendingLlmContinuations
};
