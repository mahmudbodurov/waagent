const { rememberParticipantName } = require('../history');
const { updateGroupName } = require('../group-config');
const { logger } = require('../logger');

function getMessageContextInfo(msg) {
  const message = msg?.message || msg || {};
  return (
    message.extendedTextMessage?.contextInfo ||
    message.imageMessage?.contextInfo ||
    message.videoMessage?.contextInfo ||
    message.audioMessage?.contextInfo ||
    message.documentMessage?.contextInfo ||
    message.stickerMessage?.contextInfo ||
    message.buttonsResponseMessage?.contextInfo ||
    message.listResponseMessage?.contextInfo ||
    null
  );
}

function getTextFromMessageContent(message) {
  if (!message) return '';
  const selectedRowId = message.listResponseMessage?.singleSelectReply?.selectedRowId;
  const selectedButtonId = message.buttonsResponseMessage?.selectedButtonId;
  const selectedTemplateButtonId = message.templateButtonReplyMessage?.selectedId;
  return (
    selectedRowId ||
    selectedButtonId ||
    selectedTemplateButtonId ||
    message.conversation ||
    message.extendedTextMessage?.text ||
    message.imageMessage?.caption ||
    message.videoMessage?.caption ||
    message.documentMessage?.caption ||
    message.editedMessage?.message?.conversation ||
    message.editedMessage?.message?.extendedTextMessage?.text ||
    message.editedMessage?.message?.imageMessage?.caption ||
    ''
  );
}

function describeQuotedMessage(message) {
  const text = getTextFromMessageContent(message);
  if (text) return text;
  if (message?.imageMessage) return '[quoted image message]';
  if (message?.videoMessage) return '[quoted video message]';
  if (message?.audioMessage?.ptt) return '[quoted voice message]';
  if (message?.audioMessage) return '[quoted audio message]';
  if (message?.stickerMessage) return '[quoted sticker]';
  if (message?.documentMessage) return '[quoted document]';
  return null;
}

function getQuotedMessageInfo(msg) {
  const contextInfo = getMessageContextInfo(msg);
  if (!contextInfo) return { text: null, key: null };
  const quotedRemoteJid = contextInfo.remoteJid || msg.key?.remoteJid || null;
  const quotedId = contextInfo.stanzaId || null;
  const quotedParticipant = contextInfo.participant || null;
  const key =
    quotedId || quotedRemoteJid || quotedParticipant
      ? {
          remoteJid: quotedRemoteJid,
          id: quotedId,
          participant: quotedParticipant,
          fromMe: false
        }
      : null;
  return {
    text: describeQuotedMessage(contextInfo.quotedMessage),
    key
  };
}

function historyMetadataForMessage(msg, quotedInfo) {
  return {
    messageKey: msg.key,
    quotedKey: quotedInfo?.key || null,
    senderName: msg.pushName || null,
    timestamp: msg.messageTimestamp
  };
}

function historyMetadataForSentMessage(sentMessage) {
  return {
    messageKey: sentMessage?.key || null,
    timestamp: sentMessage?.messageTimestamp || Date.now()
  };
}

function cacheGroupMetadata(gid, metadata) {
  if (!gid || !metadata) return;
  updateGroupName(gid, metadata.subject);
  for (const p of metadata.participants || []) {
    const jid = p.id || p.jid;
    if (!jid) continue;
    const name = p.notify || p.name || p.subject || jid.replace(/@.*$/, '').slice(-4);
    rememberParticipantName(jid, name);
  }
}

async function refreshGroupMetadataCache(sock, gid) {
  try {
    cacheGroupMetadata(gid, await sock.groupMetadata(gid));
  } catch (err) {
    logger.warn(`[GROUP] Failed to refresh metadata for ${gid}: ${err.message}`);
  }
}

function cacheGroupListMetadata(chats) {
  for (const chat of chats || []) {
    cacheGroupMetadata(chat.id, chat);
  }
}

async function refreshParticipatingGroupNames(sock) {
  try {
    cacheGroupListMetadata(Object.values(await sock.groupFetchAllParticipating()));
  } catch (err) {
    logger.warn(`[GROUP] Failed to refresh participating group names: ${err.message}`);
  }
}

function getDmHistoryKey(sender) {
  return 'dm_' + String(sender || '').replace(/@.*$/, '');
}

module.exports = {
  getMessageContextInfo,
  getTextFromMessageContent,
  describeQuotedMessage,
  getQuotedMessageInfo,
  historyMetadataForMessage,
  historyMetadataForSentMessage,
  cacheGroupMetadata,
  refreshGroupMetadataCache,
  cacheGroupListMetadata,
  refreshParticipatingGroupNames,
  getDmHistoryKey
};
