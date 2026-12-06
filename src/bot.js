const fs = require('fs');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  makeCacheableSignalKeyStore
} = require('@whiskeysockets/baileys');
const P = require('pino');
const { Boom } = require('@hapi/boom');
const qrcode = require('qrcode-terminal');
const { logger } = require('./logger');
const {
  SESSION_DIR,
  GROUPS_DIR,
  PERSONAS,
  WA_MARK_ONLINE,
  shouldAutoReadDm,
  isOwnerNumber
} = require('./config');
const { providerFailureHint } = require('./providers/failure-hint');
const {
  loadGroupConfig,
  updateGroupName,
  matchGroupTrigger,
  shouldSkipSulkReply,
  incrementGroupSulkSkippedCount
} = require('./group-config');
const {
  rememberParticipantName,
  senderName,
  addMessageToHistory: addMessageToHistoryBase,
  addBotMessage,
  editLastMessageFromSender,
  getMessageHistory,
  formatHistoryWithMeta,
  isBotMessageByMessageId
} = require('./history');
const { getAudioBuffer } = require('./media');
const { showTyping, hideTyping, sendResultWithMedia } = require('./chat-effects');
const { getPersonaPrompt, getCurrentTimeContext, callLLMWithTools } = require('./llm');
const { getStickerBufferForPath } = require('./stickers');
// Import from bot/ modules
const { initializeBotStorage } = require('./bot/initialize');
const { startSchedulers } = require('./bot/schedulers');
const { handleDmMessage } = require('./bot/handlers/dm-handler');
const { detectSecret, secretWarning } = require('./security/secret-guard');
const { handleGroupMessage } = require('./bot/handlers/group-handler');
const {
  getTextFromMessageContent,
  getQuotedMessageInfo,
  getMessageContextInfo,
  historyMetadataForMessage,
  historyMetadataForSentMessage,
  refreshGroupMetadataCache,
  refreshParticipatingGroupNames,
  getDmHistoryKey
} = require('./bot/message-utils');
const { getImageDescription, getVideoDescription } = require('./bot/vision');
const { voiceTranscriptCache, transcribeAudio } = require('./bot/transcription');
const {
  beginLlmContinuation,
  completeLlmContinuation,
  failLlmContinuation,
  resumePendingLlmContinuations
} = require('./bot/llm-continuation');
const { LlmTriggerQueue, buildQueuedTurn } = require('./llm-trigger-queue');
const { getSecondaryOpinion } = require('./services/gemini');
const reasonixService = require('./services/reasonix');
const { startChannels } = require('./channels');
const { routerSock, registerChannel } = require('./channels/router');
const { registerChoiceHandler, handlePollVote, maybeResolveChoiceReply } = require('./choices');
const { maybeHandleSleep } = require('./bot/sleep-mode');
const { applySelfDevChoice, chatChoiceHandler } = require('./tools/executor/control-handlers');
const { resolveScheduledChatJid } = require('./scheduled-delivery');

if (!fs.existsSync(GROUPS_DIR)) fs.mkdirSync(GROUPS_DIR, { recursive: true });

let globalSock = null;
const llmTriggerQueue = new LlmTriggerQueue({ logger });

/**
 * Drop messages that contain a secret (app password, API key, token) before they are
 * stored, logged or sent to the LLM, and tell the sender how to connect accounts safely.
 */
async function maybeBlockSecretMessage(sock, msg, text) {
  const kind = detectSecret(text);
  if (!kind) return false;
  const from = msg.key.remoteJid;
  const sender = msg.key.participant || from;
  if (!from || from === 'status@broadcast') return true;
  logger.warn(`[SECRET-GUARD] Ignored a message containing a ${kind} in ${from}`);
  const isGroup = from.endsWith('@g.us');
  const { isAllowedDmUser } = require('./history');
  const shouldReply = isGroup ? !!loadGroupConfig(from)?.active : isAllowedDmUser(sender);
  if (!shouldReply) return true;
  if (isGroup) {
    // Works only when the bot is a group admin; otherwise the sender must delete it.
    await sock.sendMessage(from, { delete: msg.key }).catch(() => {});
  }
  await sock.sendMessage(from, { text: secretWarning(kind) }, { quoted: msg }).catch(() => {});
  return true;
}

// Baileys' own version lookup can 404 and fall back to a stale WA version,
// which WhatsApp rejects with 405. Prefer the live WhatsApp Web version.
async function resolveWaVersion() {
  try {
    const web = await fetchLatestWaWebVersion({});
    if (web.isLatest) return web.version;
  } catch {
    // fall through
  }
  const { version } = await fetchLatestBaileysVersion();
  return version;
}

async function startBot() {
  const { state, saveCreds } = await useMultiFileAuthState(SESSION_DIR);
  const version = await resolveWaVersion();
  const sock = makeWASocket({
    version,
    logger: P({ level: 'silent' }),
    printQRInTerminal: false,
    markOnlineOnConnect: WA_MARK_ONLINE,
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, P({ level: 'silent' }))
    }
  });
  globalSock = sock;

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;
    if (qr) {
      qrcode.generate(qr, { small: true });
      logger.info('[BOT] Scan QR code above to connect');
    }
    if (connection === 'close') {
      const reason = new Boom(lastDisconnect?.error)?.output?.statusCode;
      if (reason !== DisconnectReason.loggedOut) {
        logger.info(`[BOT] Connection closed (${reason}). Reconnecting...`);
        startBot();
      } else {
        logger.info('[BOT] Logged out. Delete session and restart.');
      }
    }
    if (connection === 'open') {
      logger.info('[BOT] Connected to WhatsApp');
      registerChannel('whatsapp', sock);
      refreshParticipatingGroupNames(sock).catch(() => {});
      resumePendingLlmContinuations(routerSock).catch(() => {});
      startSchedulers(routerSock);
      // Startup auto-discovery disabled — use `!projects scan <path>` or `discover_projects` tool
    }
  });

  sock.ev.on('groups.update', (updates) => {
    for (const update of updates) {
      if (update.id && update.subject) {
        updateGroupName(update.id, update.subject);
      }
    }
  });

  sock.ev.on('group-participants.update', async (update) => {
    if (!globalSock) return;
    const gc = loadGroupConfig(update.id);
    if (!gc.active || !gc.autoGreet) return;
    if (update.action === 'add') {
      for (const participant of update.participants || []) {
        try {
          const name = participant.replace(/@.*$/, '');
          await globalSock.sendMessage(update.id, {
            text: `👋 Welcome @${name}! Send !help to see available commands.`,
            mentions: [participant]
          });
        } catch {}
      }
    }
  });

  sock.ev.on('messages.update', async (updates) => {
    for (const update of updates) {
      if (update.update?.message === null || update.update?.message === undefined) {
        // Message deleted
      }
    }
  });

  sock.ev.on('messages.upsert', (upsert) => handleIncomingMessages(sock, upsert));
}

const seenMsgIds = new Map();

function notifyReasonixDone(session) {
  const targetJid = session.targetJid || resolveScheduledChatJid(session.chatKey);
  const text =
    session.status === 'done'
      ? `✅ *Reasonix completed* on *${session.project}* (session #${session.id})\n\n${session.result || 'No output.'}${session.diff && session.diff !== 'No changes.' ? `\n\nUse \`get_reasonix_result\` to see the full diff.` : ''}`
      : `❌ *Reasonix failed* on *${session.project}* (session #${session.id}): ${session.error || 'Unknown error'}`;
  routerSock.sendMessage(targetJid, { text }).catch((err) => {
    logger.error(`[REASONIX] Failed to send completion to ${targetJid}: ${err.message}`);
  });
}

/** Starts every enabled channel (BOT_CHANNELS); WhatsApp is optional. */
async function startAllChannels() {
  registerChoiceHandler('chat', chatChoiceHandler(handleIncomingMessages));
  registerChoiceHandler('self_dev_apply', (ctx) => applySelfDevChoice(ctx));
  reasonixService.setOnSessionComplete(notifyReasonixDone);
  const channels = await startChannels({
    onMessages: handleIncomingMessages,
    startWhatsApp: startBot
  });
  if (!channels.includes('whatsapp') || !process.env.OWNER_NUMBER) {
    // No WhatsApp to wait for: schedulers deliver through web chat / Telegram right away.
    resumePendingLlmContinuations(routerSock).catch(() => {});
    startSchedulers(routerSock);
  }
  return channels;
}

/**
 * The shared message pipeline. `sock` is the channel the message came from (WhatsApp, web chat
 * or Telegram — see src/channels); replies go back through it.
 */
async function handleIncomingMessages(sock, { messages, type }) {
  if (type !== 'notify' && type !== 'append') return;
  for (const msg of messages) {
    if (msg.key.fromMe) continue;
    if (msg.message?.protocolMessage) continue;
    if (msg.message) {
      const kinds = Object.keys(msg.message).filter((k) => k !== 'messageContextInfo');
      if (kinds.length && !kinds.some((k) => /^(conversation|extendedTextMessage)$/.test(k))) {
        logger.info(`[MSG] Non-text message in ${msg.key.remoteJid}: ${kinds.join(',')}`);
      }
      // Sticker packs wrap the sticker (e.g. animated ones with sound); read the inner one.
      const wrapped = msg.message.lottieStickerMessage?.message;
      if (wrapped?.stickerMessage) msg.message = wrapped;
    }
    if (msg.message?.pollUpdateMessage) {
      await handlePollVote(sock, msg).catch((err) =>
        logger.error(`[CHOICE] Poll vote failed: ${err.message}`)
      );
      continue;
    }
    const text = getTextFromMessageContent(msg.message);
    const msgId = msg.key.id;
    if (await maybeBlockSecretMessage(sock, msg, text)) continue;
    {
      const chatJid = msg.key.remoteJid;
      const voter = msg.key.participant || chatJid;
      if (await maybeHandleSleep(sock, chatJid, text, isOwnerNumber(voter))) continue;
      if (type === 'notify' && (await maybeResolveChoiceReply(sock, chatJid, voter, text)))
        continue;
    }

    // Edit detection for append messages
    if (type === 'append' && seenMsgIds.has(msgId)) {
      const from = msg.key.remoteJid;
      const sender = msg.key.participant || msg.key.remoteJid;
      if (text.trim() && from && from !== 'status@broadcast') {
        logger.info(`[EDIT-APPEND] ${sender} in ${from}: "${text.substring(0, 80)}"`);
        const gid = from.endsWith('@g.us') ? from : getDmHistoryKey(sender);
        const gc = from.endsWith('@g.us') ? loadGroupConfig(from) : null;
        if (!from.endsWith('@g.us') || (gc && gc.active)) {
          editLastMessageFromSender(gid, sender, text + ' ✏️', msg.key);
          try {
            await showTyping(sock, from);
            const cleanText = text.replace(/^bot\s+/i, '');
            const histCtx = getMessageHistory(gid);
            const persona = from.endsWith('@g.us') ? getPersonaPrompt(from) : PERSONAS.default;
            const llmPrompt = `${persona} NEVER insult anyone's mother, sister, or family. NEVER use sexual or body-part insults. NEVER be aggressive or rude. If you don't know something, say you don't know. NEVER repeat the same sentence template or emoji pattern — vary every response. ${getCurrentTimeContext()} The user just edited their message. Respond to the updated version. CRITICAL: Respond in the EXACT SAME LANGUAGE as the question. Be concise (1-3 sentences). Never mention user IDs, phone numbers, or that you are an AI/bot.\n\nEdited question: ${cleanText}`;
            const continuationRun = beginLlmContinuation({
              gid,
              targetJid: from,
              prompt: llmPrompt,
              temperature: 0.5,
              source: 'edited_message'
            });
            const answer = await callLLMWithTools(llmPrompt, 0.5, histCtx, gid, (t) =>
              sock.sendMessage(from, { text: t }).catch(() => {})
            );
            await hideTyping(sock, from);
            if (answer) {
              const sentMessages = await sendResultWithMedia(sock, from, answer, null, '✏️ ');
              addBotMessage(gid, answer.text, historyMetadataForSentMessage(sentMessages[0]));
              completeLlmContinuation(continuationRun);
            } else {
              failLlmContinuation(continuationRun, 'Edited-message LLM run returned no answer');
            }
          } catch (err) {
            logger.error(`[EDIT-RESPOND] Error: ${err.message}`);
          }
        }
      }
      continue;
    }

    // Track seen message IDs
    if (type === 'notify' && msg.key.id) {
      seenMsgIds.set(msg.key.id, text.trim());
      if (seenMsgIds.size > 500) {
        const firstKey = seenMsgIds.keys().next().value;
        seenMsgIds.delete(firstKey);
      }
    }

    const hasImage = !!(
      msg.message?.imageMessage ||
      msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.imageMessage
    );
    const hasVoice = !!(
      msg.message?.audioMessage?.ptt ||
      msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.audioMessage?.ptt
    );

    let voiceText = '';
    if (hasVoice) {
      const cached = voiceTranscriptCache.get(msg.key.id);
      if (cached) {
        voiceText = cached;
      } else {
        const audioBuf = await getAudioBuffer(sock, msg);
        if (audioBuf) {
          try {
            const transcript = await transcribeAudio(audioBuf);
            if (transcript) {
              voiceText = transcript;
              voiceTranscriptCache.set(msg.key.id, transcript);
              if (voiceTranscriptCache.size > 200) {
                const firstKey = voiceTranscriptCache.keys().next().value;
                voiceTranscriptCache.delete(firstKey);
              }
            }
          } catch (e) {
            logger.error(`[STT] Failed: ${e.message}`);
          }
        }
      }
    }

    // Stickers are described when sent to the bot in a DM or when someone replies to one,
    // not for every sticker posted in a group.
    const hasSticker = !!(
      msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.stickerMessage ||
      (msg.message?.stickerMessage && !String(msg.key.remoteJid || '').endsWith('@g.us'))
    );

    // Videos follow the same rule: in a DM, or when someone replies to one.
    const hasVideo = !!(
      msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.videoMessage ||
      msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.ptvMessage ||
      ((msg.message?.videoMessage || msg.message?.ptvMessage) &&
        !String(msg.key.remoteJid || '').endsWith('@g.us'))
    );

    let imageDesc = '';
    if (hasImage || hasSticker) {
      imageDesc =
        (await getImageDescription(sock, msg).catch((err) => {
          logger.error(`[VISION] ${err.message}`);
          return null;
        })) || 'the image could not be read: no vision provider is working right now';
    } else if (hasVideo) {
      imageDesc =
        (await getVideoDescription(sock, msg).catch((err) => {
          logger.error(`[VISION] video: ${err.message}`);
          return null;
        })) || 'a video that could not be read';
    }

    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    if (!from) continue;
    if (from === 'status@broadcast') continue;
    const pushName = msg.pushName;
    if (pushName && sender) rememberParticipantName(sender, pushName);
    const cmd = text.trim().toLowerCase();
    const isGroup = from.endsWith('@g.us');
    if (isGroup) refreshGroupMetadataCache(sock, from);
    const quotedInfo = getQuotedMessageInfo(msg);
    const quotedText = quotedInfo.text;
    const historyMetadata = historyMetadataForMessage(msg, quotedInfo);
    const addMessageToHistory = (gid, sender, text, quotedText, imageDesc, role) =>
      addMessageToHistoryBase(gid, sender, text, quotedText, imageDesc, role, historyMetadata);

    // Auto-read
    const gc = isGroup ? loadGroupConfig(from) : null;
    if (isGroup && gc && gc.autoRead) {
      try {
        await sock.readMessages([msg.key]);
      } catch {}
    }
    if (!isGroup && shouldAutoReadDm(sender)) {
      try {
        await sock.readMessages([msg.key]);
      } catch {}
    }

    try {
      if (!isGroup) {
        // DM mode
        const handled = await handleDmMessage(
          sock,
          msg,
          text,
          cmd,
          sender,
          hasVoice,
          hasImage || hasSticker || hasVideo
        );
        if (handled) continue;

        // LLM turn for DM
        const dmKey = getDmHistoryKey(sender);
        addMessageToHistory(
          dmKey,
          sender,
          text || voiceText || `[image: ${imageDesc}]`,
          quotedText,
          imageDesc,
          'user'
        );
        llmTriggerQueue
          .enqueue(
            `dm:${dmKey}`,
            {
              text: text || '',
              voiceText,
              imageDesc,
              quotedText: null,
              msg
            },
            async (batch, turn) => {
              const last = batch[batch.length - 1] || {};
              const queuedTurn = buildQueuedTurn(batch, { label: 'user' });
              await showTyping(sock, from);
              try {
                const dmCtx = getMessageHistory(dmKey);
                const dmPrompt = `${PERSONAS.default} NEVER insult anyone's mother, sister, or family. NEVER use sexual or body-part insults. NEVER be aggressive or rude. If you don't know something, say you don't know — never make up facts, dates, numbers, or weather. When you use external data, ALWAYS mention the source in your answer. ${getCurrentTimeContext()} The user is messaging you directly in DM. CRITICAL: Respond in the EXACT SAME LANGUAGE as the user's message. If they write in Azerbaijani, respond in Azerbaijani. If Russian, respond in Russian. If Turkish, respond in Turkish. Never default to English unless the user writes in English. Answer naturally, be concise (1-3 sentences). No disclaimers about being an AI.\n\nUser: ${queuedTurn}`;
                const continuationRun = beginLlmContinuation({
                  gid: dmKey,
                  targetJid: from,
                  prompt: dmPrompt,
                  temperature: 0.5,
                  source: 'dm_turn'
                });
                const dmAnswer = await callLLMWithTools(
                  dmPrompt,
                  0.5,
                  dmCtx,
                  dmKey,
                  (t) => sock.sendMessage(from, { text: t }).catch(() => {}),
                  {
                    sender,
                    consumeInjectedTurn: () => {
                      const injected = turn.absorbInjectedItems();
                      if (injected.length === 0) return '';
                      logger.info(
                        `[LLM-QUEUE] DM tool loop absorbed ${injected.length} new message(s) for ${dmKey}`
                      );
                      return buildQueuedTurn(injected, { label: 'user' });
                    }
                  }
                );
                const injected = turn.consumeInjectedItems();
                if (injected.length > 0) {
                  logger.info(
                    `[LLM-QUEUE] DM turn absorbed ${injected.length} new message(s) for ${dmKey}`
                  );
                  failLlmContinuation(continuationRun, 'Superseded by injected queued turn');
                  return turn.retryWithInjected();
                }
                if (dmAnswer?.text) {
                  const sentMessages = await sendResultWithMedia(
                    sock,
                    from,
                    dmAnswer,
                    last.msg || msg
                  );
                  addBotMessage(
                    dmKey,
                    dmAnswer.text,
                    historyMetadataForSentMessage(sentMessages[0])
                  );
                  completeLlmContinuation(continuationRun);
                } else {
                  const ownerHint =
                    dmAnswer?.providerFailure && isOwnerNumber(sender)
                      ? providerFailureHint(dmAnswer.providerFailure)
                      : null;
                  await sock.sendMessage(
                    from,
                    {
                      text:
                        ownerHint ||
                        "⚠️ Sorry, I couldn't process that right now. Try again in a moment."
                    },
                    { quoted: last.msg || msg }
                  );
                  failLlmContinuation(continuationRun, 'DM LLM turn returned no answer');
                }
                return dmAnswer;
              } finally {
                await hideTyping(sock, from);
              }
            }
          )
          .catch((err) => {
            logger.error(`[LLM-QUEUE] DM turn failed for ${dmKey}: ${err.message}`);
          });
      } else {
        // Group mode
        const handled = await handleGroupMessage(
          sock,
          msg,
          text,
          cmd,
          sender,
          hasVoice,
          hasImage,
          imageDesc,
          voiceText,
          addMessageToHistory,
          quotedText
        );
        if (handled) continue;

        // Group: check if bot is active
        if (!gc || !gc.active) continue;

        // Group: trigger sticker (always check triggers first)
        const triggerMatch = matchGroupTrigger(from, text);
        if (triggerMatch) {
          try {
            const stickerBuf = await getStickerBufferForPath(triggerMatch.stickerPath, from);
            if (stickerBuf) {
              await sock.sendMessage(from, { sticker: stickerBuf });
            }
          } catch {}
        }

        // Group: LLM only mode (responds only when message starts with 'bot')
        if (gc.llmOnly) {
          const contextInfo = getMessageContextInfo(msg);
          const mentionedJids = contextInfo?.mentionedJid || [];
          const isBotMentioned = mentionedJids.some((j) => j === sock.user?.id);
          const botJid = sock.user?.id;
          const botNumber = botJid ? botJid.replace(/@.*$/, '').replace(/:.*$/, '') : null;
          const replyParticipant = contextInfo?.participant || null;
          const isReplyToBot =
            replyParticipant &&
            botJid &&
            (replyParticipant === botJid ||
              replyParticipant.replace(/@.*$/, '').replace(/:.*$/, '') === botNumber);
          const isReplyToBotFallback =
            !isReplyToBot &&
            contextInfo?.stanzaId &&
            isGroup &&
            isBotMessageByMessageId(from, contextInfo.stanzaId);
          if (
            !isBotMentioned &&
            !isReplyToBot &&
            !isReplyToBotFallback &&
            !(text.toLowerCase().startsWith('bot ') && text.length > 4) &&
            !(
              hasVoice &&
              (isBotMentioned ||
                isReplyToBot ||
                isReplyToBotFallback ||
                text.toLowerCase().startsWith('bot '))
            )
          )
            continue;

          addMessageToHistory(
            from,
            sender,
            text || voiceText || `[image: ${imageDesc}]`,
            quotedText,
            imageDesc,
            'user'
          );
          const cleanText = text.replace(/^bot\s+/i, '') || voiceText;

          // Image-only mention/reply: just describe it, no forced commentary
          if (hasImage && !cleanText && !voiceText) {
            if (imageDesc) {
              await sock.sendMessage(from, { text: `📷 ${imageDesc}` }, { quoted: msg });
            }
            continue;
          }

          llmTriggerQueue
            .enqueue(
              `group:${from}:directed`,
              {
                text: cleanText,
                voiceText,
                quotedText,
                imageDesc,
                senderLabel: senderName(sender),
                msg
              },
              async (batch, turn) => {
                const last = batch[batch.length - 1] || {};
                const queuedTurn = buildQueuedTurn(batch, { label: 'user' });
                const liveConfig = loadGroupConfig(from);
                if (shouldSkipSulkReply(liveConfig)) {
                  incrementGroupSulkSkippedCount(from);
                  logger.info(`[SULK] skipped directed group reply for ${from}`);
                  return { text: '', skipped: 'sulking' };
                }
                await showTyping(sock, from);
                try {
                  const answerCtx = getMessageHistory(from);
                  const answerPrompt = `${getPersonaPrompt(from)} CRITICAL: Respond in the EXACT SAME LANGUAGE as the question. If Azerbaijani, respond in Azerbaijani. If Russian, respond in Russian. If Turkish, respond in Turkish. Never default to English unless the question is in English. Be concise (1-3 sentences). Never mention user IDs, phone numbers, or that you are an AI/bot. Refer to people by their names.\n\nQuestion: ${queuedTurn}`;
                  const continuationRun = beginLlmContinuation({
                    gid: from,
                    targetJid: from,
                    prompt: answerPrompt,
                    temperature: 0.5,
                    source: 'group_directed_turn'
                  });
                  const answer = await callLLMWithTools(
                    answerPrompt,
                    0.5,
                    answerCtx,
                    from,
                    (t) => sock.sendMessage(from, { text: t }).catch(() => {}),
                    {
                      sender,
                      consumeInjectedTurn: () => {
                        const injected = turn.absorbInjectedItems();
                        if (injected.length === 0) return '';
                        logger.info(
                          `[LLM-QUEUE] group tool loop absorbed ${injected.length} new message(s) for ${from}`
                        );
                        return buildQueuedTurn(injected, { label: 'user' });
                      }
                    }
                  );
                  const injected = turn.consumeInjectedItems();
                  if (injected.length > 0) {
                    logger.info(
                      `[LLM-QUEUE] group directed turn absorbed ${injected.length} new message(s) for ${from}`
                    );
                    failLlmContinuation(continuationRun, 'Superseded by injected queued turn');
                    return turn.retryWithInjected();
                  }
                  if (answer?.text) {
                    if (gc.secondaryOpinion && answer.text) {
                      const opinion = await getSecondaryOpinion(
                        answer.text,
                        queuedTurn,
                        formatHistoryWithMeta(answerCtx.slice(-5))
                      );
                      if (opinion) {
                        logger.info(`[GEMINI-OPINION] ${opinion.substring(0, 150)}`);
                        answer.text += `\n\n🧠 *Gemini review:* ${opinion}`;
                      }
                    }
                    const sentMessages = await sendResultWithMedia(
                      sock,
                      from,
                      answer,
                      last.msg || msg
                    );
                    addBotMessage(
                      from,
                      answer.text,
                      historyMetadataForSentMessage(sentMessages[0])
                    );
                    completeLlmContinuation(continuationRun);
                  } else {
                    failLlmContinuation(
                      continuationRun,
                      'Group directed LLM turn returned no answer'
                    );
                  }
                  return answer;
                } finally {
                  await hideTyping(sock, from);
                }
              }
            )
            .catch((err) => {
              logger.error(`[LLM-QUEUE] group directed turn failed for ${from}: ${err.message}`);
            });
          continue;
        }

        // Group: auto-ask
        if (gc.autoAsk && text.includes('?')) {
          addMessageToHistory(from, sender, text, quotedText, imageDesc, 'user');
          const historyCtx = getMessageHistory(from);
          const persona = getPersonaPrompt(from);
          const llmPrompt = `${persona} ${getCurrentTimeContext()} Answer the question directly. Be concise (1-3 sentences). Respond in the EXACT SAME LANGUAGE as the question.`;
          await showTyping(sock, from);
          const result = await callLLMWithTools(
            `${llmPrompt}\n\nQuestion: ${text}`,
            0.5,
            historyCtx,
            from,
            (t) => sock.sendMessage(from, { text: t }).catch(() => {})
          );
          await hideTyping(sock, from);
          if (result?.text) {
            await sock.sendMessage(from, { text: result.text }, { quoted: msg });
          }
        }
      }
    } catch (err) {
      logger.error(`[MSG] Error: ${err.message}`);
    }
  }
}

module.exports = {
  initializeBotStorage,
  startSchedulers,
  startBot,
  startAllChannels,
  handleIncomingMessages
};
