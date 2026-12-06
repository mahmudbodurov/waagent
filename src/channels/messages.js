// Builds Baileys-shaped incoming messages so web chat and Telegram reuse the WhatsApp pipeline.
const crypto = require('node:crypto');

function incomingTextMessage({ jid, text, pushName, id }) {
  return {
    key: { remoteJid: jid, id: id || crypto.randomUUID(), fromMe: false },
    message: { conversation: String(text || '') },
    pushName: pushName || undefined,
    messageTimestamp: Math.floor(Date.now() / 1000)
  };
}

function sentMessage(jid, text, id) {
  return {
    key: { remoteJid: jid, id: id || crypto.randomUUID(), fromMe: true },
    message: { conversation: String(text || '') },
    messageTimestamp: Math.floor(Date.now() / 1000)
  };
}

/** A short text stand-in for media a channel cannot show. */
function mediaLabel(content) {
  if (content.poll) {
    const { choiceText } = require('../choices');
    return choiceText(content.poll.name, content.poll.values || []);
  }
  if (content.document) return `📎 ${content.fileName || 'file'}`;
  if (content.audio) return '🔊 audio';
  if (content.video) return '🎬 video';
  if (content.location) return '📍 location';
  return '';
}

module.exports = { incomingTextMessage, sentMessage, mediaLabel };
