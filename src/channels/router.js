/**
 * One socket-shaped object over every connected channel. The message pipeline and schedulers
 * were written against the Baileys socket API (sendMessage, sendPresenceUpdate, …); web chat and
 * Telegram implement the same small surface, and this router picks the channel by JID:
 *   …@web → web chat, …@tg → Telegram, anything else → WhatsApp.
 */
const channels = new Map(); // name -> sock

function channelForJid(jid) {
  const value = String(jid || '');
  if (value.endsWith('@web')) return 'web';
  if (value.endsWith('@tg')) return 'telegram';
  return 'whatsapp';
}

function registerChannel(name, sock) {
  channels.set(name, sock);
}

function unregisterChannel(name) {
  channels.delete(name);
}

function channelSock(jid) {
  return channels.get(channelForJid(jid)) || null;
}

function listChannels() {
  return [...channels.keys()];
}

function unavailable(jid) {
  return new Error(`No ${channelForJid(jid)} channel is connected for ${jid}`);
}

const routerSock = {
  get user() {
    return channels.get('whatsapp')?.user || { id: 'bot@web' };
  },
  get ev() {
    return channels.get('whatsapp')?.ev;
  },
  sendMessage(jid, content, options) {
    const sock = channelSock(jid);
    if (!sock) return Promise.reject(unavailable(jid));
    return sock.sendMessage(jid, content, options);
  },
  async sendPresenceUpdate(state, jid) {
    return channelSock(jid)?.sendPresenceUpdate?.(state, jid);
  },
  async readMessages(keys) {
    return channelSock(keys?.[0]?.remoteJid)?.readMessages?.(keys);
  },
  groupMetadata(jid) {
    const sock = channels.get('whatsapp');
    if (!sock) return Promise.reject(unavailable(jid));
    return sock.groupMetadata(jid);
  },
  async groupFetchAllParticipating() {
    return channels.get('whatsapp')?.groupFetchAllParticipating?.() || {};
  },
  relayMessage(jid, ...args) {
    const sock = channels.get('whatsapp');
    if (!sock) return Promise.reject(unavailable(jid));
    return sock.relayMessage(jid, ...args);
  }
};

module.exports = {
  routerSock,
  registerChannel,
  unregisterChannel,
  channelForJid,
  listChannels
};
