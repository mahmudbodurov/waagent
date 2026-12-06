const { SELF_DEV_AUTO_PROMOTE, SELF_DEV_WATCH_INTERVAL_MS } = require('../config');
const {
  addMessageToHistory: addMessageToHistoryBase,
  addBotMessage,
  getMessageHistory,
  getDueScheduledJobs,
  claimScheduledJob,
  markScheduledJobDelivered,
  markScheduledJobFailed,
  getDueWatchers,
  updateWatcherSchedule,
  recordWatchObservation,
  recordWatchAlert,
  getLastWatchAlert,
  reclaimStaleScheduledJobs,
  addToolResult
} = require('../history');
const { resolveScheduledChatJid, buildScheduledPayload } = require('../scheduled-delivery');
const { showTyping, hideTyping, sendResultWithMedia } = require('../chat-effects');
const { getPersonaPrompt, callLLMWithTools, askLLMSummary } = require('../llm');
const {
  evaluateWatchCondition,
  observeWatcher,
  summarizeObservation
} = require('../services/watchers');
const { listGroupConfigs } = require('../group-config');
const { runDueFeedChecks } = require('../feeds');
const { fetchAllNews } = require('../services/news');
const { reminders } = require('./formatters');
const persistentState = require('../persistent-state');
const {
  beginLlmContinuation,
  completeLlmContinuation,
  failLlmContinuation
} = require('./llm-continuation');
const { selfDevManager } = require('./handlers/kernel-command');
const { chainPerKey } = require('../chat-turn-lock');
const { logger } = require('../logger');

let schedulersStarted = false;
let watchersChecking = false;
let selfDevChecking = false;
let feedsChecking = false;
let schedulerSock = null;

// Per-chat serialization for scheduled task jobs. Multiple jobs for the same
// chat (e.g. a 09:00 news task and a 09:00 philosophy task) share the same
// DB-backed history; running them concurrently lets each LLM agent see the
// other's pending instruction but not its delivered output yet, so both agents
// execute both instructions and we get duplicate combined messages. Chaining
// jobs per chatKey makes each one fully complete (and record its output) before
// the next begins.
//
// This is a separate lock space from the shared per-chat lock that
// callLLMWithTools acquires: a scheduled task holds this chain for its whole
// body (instruction write + LLM turn + delivery) and only acquires the shared
// lock inside callLLMWithTools, so the two never nest on the same map and
// cannot deadlock. The shared lock additionally keeps a scheduled task from
// overlapping a live inbound turn.
const scheduledTaskChains = new Map();

function enqueueScheduledTaskJob(job, targetJid, globalSock) {
  return chainPerKey(scheduledTaskChains, job.chatKey || 'default', () =>
    executeScheduledTaskJob(job, targetJid, globalSock).catch((e) => {
      markScheduledJobFailed(job.id, e.message);
      logger.error('Scheduled task failed:', e.message);
    })
  );
}

function formatNewsItems(newsItems, limit = 8) {
  return (newsItems || [])
    .slice(0, limit)
    .map(
      (n) =>
        `- [${n.source}] ${n.title}${n.description ? `: ${n.description.substring(0, 100)}` : ''}${n.link ? ` (${n.link})` : ''}`
    )
    .join('\n');
}

function buildNewsToolContextMessage(newsItems, idSuffix = Date.now()) {
  const lines = formatNewsItems(newsItems);
  const toolCallId = `call_get_news_auto_${idSuffix}`;
  return {
    role: 'tool',
    sender: 'tool',
    text: 'get_news',
    toolCallId,
    toolCallJson: JSON.stringify({
      id: toolCallId,
      type: 'function',
      function: { name: 'get_news', arguments: '{}' }
    }),
    quotedText: JSON.stringify({ params: {}, result: `Latest news:\n${lines}` })
  };
}

function buildScheduledNewsPrompt() {
  return (
    'Use the get_news tool result already provided in context. ' +
    'Write a casual, natural WhatsApp news update like you would when someone asks for news in normal conversation. ' +
    'Keep it concise, group the biggest items, avoid robotic bullet dumping, and do not call get_news again unless the context has no news result.'
  );
}

function buildScheduledNewsMessage(summaryText, formattedNewsItems) {
  const body = String(summaryText || '').trim() || formattedNewsItems;
  return `📰 *News Update:*\n\n${body}`;
}

function historyMetadataForSentMessage(sentMessage) {
  return {
    messageKey: sentMessage?.key || null,
    timestamp: sentMessage?.messageTimestamp || Date.now()
  };
}

function persistNewsToolContextMessage(gid, contextMessage) {
  if (!gid || !contextMessage) return;
  let payload = { params: {}, result: '' };
  let toolCallJson = null;
  try {
    payload = JSON.parse(contextMessage.quotedText || '{}');
  } catch {}
  try {
    toolCallJson = JSON.parse(contextMessage.toolCallJson || '{}');
  } catch {}
  addToolResult(
    gid,
    contextMessage.text || 'get_news',
    payload.result || '',
    payload.params || {},
    {
      toolCallId: contextMessage.toolCallId,
      toolCallJson
    }
  );
}

async function executeScheduledTaskJob(job, targetJid, globalSock) {
  if (!globalSock) throw new Error('WhatsApp socket is unavailable');
  addMessageToHistoryBase(
    job.chatKey,
    'scheduled_task',
    `Scheduled task #${job.id}: ${job.message}`,
    null,
    null,
    'user',
    { timestamp: Date.now() }
  );
  const ctx = getMessageHistory(job.chatKey);
  await showTyping(globalSock, targetJid);
  try {
    const taskKind =
      job.type === 'recurring_task' ? 'recurring scheduled bot task' : 'scheduled bot task';
    const recurringGuidance =
      job.type === 'recurring_task'
        ? ' For recurring content, use the recent chat context and call get_chat_history when needed to avoid repeating the same topic or answer in this chat.'
        : '';
    const taskPrompt = `${getPersonaPrompt(job.chatKey)} CRITICAL: A ${taskKind} is due now. Execute ONLY the single instruction labelled "Scheduled task #${job.id}" below, using the currently available tools when needed. Other "Scheduled task #..." instructions you may see in the chat history were already handled in their own runs — do NOT re-execute them or fold their output into this one. Do not turn it into a reminder. Do not schedule it again unless the instruction explicitly asks for another future schedule. If the requested action is impossible with available tools, say that clearly.${recurringGuidance}\n\nScheduled task #${job.id} instruction: ${job.message}`;
    const continuationRun = beginLlmContinuation({
      gid: job.chatKey,
      targetJid,
      prompt: taskPrompt,
      temperature: 0.2,
      source: `scheduled_task:${job.id}`
    });
    const result = await callLLMWithTools(taskPrompt, 0.2, ctx, job.chatKey, (t) =>
      globalSock.sendMessage(targetJid, { text: t }).catch(() => {})
    );
    if (
      !result?.text &&
      !(result?.images && result.images.length > 0) &&
      !(result?.audio && result.audio.length > 0)
    ) {
      failLlmContinuation(continuationRun, 'Scheduled task produced no response');
      throw new Error('Scheduled task produced no response');
    }
    const sentMessages = await sendResultWithMedia(globalSock, targetJid, result, null);
    if (result.text) {
      addBotMessage(job.chatKey, result.text, {
        messageKey: sentMessages[0]?.key || null,
        timestamp: sentMessages[0]?.messageTimestamp || Date.now()
      });
    }
    completeLlmContinuation(continuationRun);
    markScheduledJobDelivered(job.id);
  } finally {
    await hideTyping(globalSock, targetJid);
  }
}

function startSchedulers(sock) {
  if (sock) schedulerSock = sock;
  require('./active-socket').setActiveSocket(sock);
  if (schedulersStarted) return;
  schedulersStarted = true;

  // Recover jobs stranded in 'sending' by a prior crash/restart before the loop
  // starts handing out new claims.
  try {
    const reclaimed = reclaimStaleScheduledJobs();
    if (reclaimed > 0) logger.warn(`[SCHEDULER] Reclaimed ${reclaimed} stuck scheduled job(s)`);
  } catch (err) {
    logger.error(`[SCHEDULER] Failed to reclaim stuck jobs: ${err.message}`);
  }

  setInterval(() => {
    const now = Date.now();
    const globalSock = schedulerSock;
    if (globalSock) {
      reclaimStaleScheduledJobs();
      for (const job of getDueScheduledJobs(now)) {
        if (!claimScheduledJob(job.id)) continue;
        const targetJid = resolveScheduledChatJid(job.chatKey);
        if (!targetJid) {
          markScheduledJobFailed(job.id, 'Scheduled job has no sendable chat JID');
          continue;
        }
        if (job.type === 'task' || job.type === 'recurring_task') {
          enqueueScheduledTaskJob(job, targetJid, globalSock);
          continue;
        }
        globalSock
          .sendMessage(targetJid, buildScheduledPayload(job))
          .then(() => markScheduledJobDelivered(job.id))
          .catch((e) => {
            markScheduledJobFailed(job.id, e.message);
            logger.error('Scheduled job send failed:', e.message);
          });
      }
    }
    while (reminders.length > 0 && reminders[0].fireAt <= now) {
      const r = reminders.shift();
      if (globalSock) {
        globalSock
          .sendMessage(r.to, {
            text: `⏰ *Reminder!* ${r.sender ? `@${r.sender} — ` : ''}${r.msg}`
          })
          .catch((e) => logger.error('Reminder send failed:', e.message));
      }
    }
    while (
      persistentState.scheduledMessages.length > 0 &&
      persistentState.scheduledMessages[0].fireAt <= now
    ) {
      const s = persistentState.scheduledMessages.shift();
      persistentState.saveSchedule();
      if (globalSock) {
        globalSock
          .sendMessage(s.to, {
            text: `📬 *Scheduled message from ${s.sender}:*\n\n${s.msg}`
          })
          .catch((e) => logger.error('Schedule send failed:', e.message));
      }
    }
  }, 10000);

  setInterval(() => {
    const globalSock = schedulerSock;
    if (!globalSock || watchersChecking) return;
    watchersChecking = true;
    (async () => {
      const now = Date.now();
      for (const watcher of getDueWatchers(now, 10)) {
        const targetJid = resolveScheduledChatJid(watcher.chatKey);
        try {
          const observed = await observeWatcher(watcher);
          const observation = recordWatchObservation(watcher.id, observed);
          updateWatcherSchedule(watcher.id, observed.checkedAt || Date.now());
          const outcome = evaluateWatchCondition(watcher, observed);
          if (!outcome.matched || !targetJid) continue;
          const lastAlert = getLastWatchAlert(watcher.id);
          if (lastAlert?.observationId === observation?.id) continue;
          recordWatchAlert(watcher.id, observation?.id, outcome.reason);
          await globalSock.sendMessage(targetJid, {
            text:
              `🔔 Watch #${watcher.id} matched: ${outcome.reason}\n` +
              `${summarizeObservation(watcher, observation || observed)}`
          });
        } catch (err) {
          updateWatcherSchedule(watcher.id, Date.now());
          logger.error(`[WATCHER] Scheduled check failed for #${watcher.id}: ${err.message}`);
        }
      }
    })()
      .catch((err) => logger.error(`[WATCHER] Scheduler failed: ${err.message}`))
      .finally(() => {
        watchersChecking = false;
      });
  }, 60000);

  // Feed polling: refresh due sources, push new posts for sources with alerts on.
  setInterval(() => {
    const globalSock = schedulerSock;
    if (!globalSock || feedsChecking) return;
    feedsChecking = true;
    (async () => {
      const notifications = await runDueFeedChecks(Date.now());
      for (const notification of notifications) {
        const targetJid = resolveScheduledChatJid(notification.chatKey);
        if (!targetJid) continue;
        const sentMessage = await globalSock.sendMessage(targetJid, { text: notification.text });
        addBotMessage(
          notification.chatKey,
          notification.text,
          historyMetadataForSentMessage(sentMessage)
        );
      }
    })()
      .catch((err) => logger.error(`[FEEDS] Scheduler failed: ${err.message}`))
      .finally(() => {
        feedsChecking = false;
      });
  }, 60000);

  if (SELF_DEV_AUTO_PROMOTE) {
    setInterval(() => {
      if (selfDevChecking) return;
      selfDevChecking = true;
      selfDevManager
        .checkDevHeadForPromotion()
        .catch((err) => logger.error(`[KERNEL] Auto-promotion check failed: ${err.message}`))
        .finally(() => {
          selfDevChecking = false;
        });
    }, SELF_DEV_WATCH_INTERVAL_MS);
  }

  // Auto-digest scheduler (checks every minute)
  const lastDigestSent = new Map();
  setInterval(() => {
    const globalSock = schedulerSock;
    if (!globalSock) return;
    const now = new Date();
    const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    for (const config of listGroupConfigs()) {
      if (!config.active || !config.digestTime || config.digestTime !== timeStr) continue;
      const lastKey = `${config.gid}-${now.toISOString().slice(0, 10)}`;
      if (lastDigestSent.has(lastKey)) continue;
      lastDigestSent.set(lastKey, true);
      const ctx = getMessageHistory(config.gid);
      if (ctx.length < 5) continue;
      askLLMSummary(ctx).then((result) => {
        if (result)
          globalSock
            .sendMessage(config.gid, { text: `📰 *Daily Digest:*\n\n${result}` })
            .catch(() => {});
      });
    }
  }, 60000);

  // Auto-news scheduler (checks every minute)
  const lastNewsSent = new Map();
  setInterval(() => {
    const globalSock = schedulerSock;
    if (!globalSock) return;
    const now = new Date();
    const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    for (const config of listGroupConfigs()) {
      if (!config.active || !config.newsTime || config.newsTime !== timeStr) continue;
      const lastKey = `news-${config.gid}-${now.toISOString().slice(0, 10)}`;
      if (lastNewsSent.has(lastKey)) continue;
      lastNewsSent.set(lastKey, true);
      fetchAllNews()
        .then(async (newsItems) => {
          if (!newsItems?.length) return;
          const lines = formatNewsItems(newsItems);
          const newsContextMessage = buildNewsToolContextMessage(
            newsItems,
            `scheduled_${Date.now()}`
          );
          persistNewsToolContextMessage(config.gid, newsContextMessage);
          const ctx = [newsContextMessage];
          await showTyping(globalSock, config.gid);
          let text;
          try {
            const summary = await callLLMWithTools(
              buildScheduledNewsPrompt(),
              0.3,
              ctx,
              config.gid,
              () => {}
            );
            text = (summary?.text || '').trim();
          } finally {
            await hideTyping(globalSock, config.gid);
          }
          const finalText = buildScheduledNewsMessage(text, lines);
          const sentMessage = await globalSock.sendMessage(config.gid, { text: finalText });
          addBotMessage(config.gid, finalText, historyMetadataForSentMessage(sentMessage));
        })
        .catch((err) => logger.error(`[NEWS] Auto-news for ${config.gid} failed: ${err.message}`));
    }
  }, 60000);
}

module.exports = {
  startSchedulers,
  formatNewsItems,
  buildNewsToolContextMessage,
  buildScheduledNewsPrompt,
  buildScheduledNewsMessage,
  historyMetadataForSentMessage,
  chainPerKey
};
