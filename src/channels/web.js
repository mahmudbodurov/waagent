/**
 * Web chat: the owner talks to the bot inside the web panel, no messaging app needed.
 * The panel's session cookie is the identity, so every web message comes from the owner.
 */
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const { incomingTextMessage, sentMessage, mediaLabel } = require('./messages');

const WEB_OWNER_JID = 'webowner@web';
const WEB_HISTORY_KEY = 'dm_webowner';
const MAX_EVENTS = 200;
const MAX_INLINE_BYTES = 3 * 1024 * 1024;
const MAX_TEXT = 8000;

const events = [];
const bus = new EventEmitter();
bus.setMaxListeners(50);
let seq = 0;
let dispatch = null;

function push(event) {
  const entry = { id: ++seq, at: Date.now(), ...event };
  events.push(entry);
  if (events.length > MAX_EVENTS) events.shift();
  bus.emit('event', entry);
  return entry;
}

function mediaBuffer(media) {
  if (Buffer.isBuffer(media)) return media;
  if (media?.url && !/^https?:/i.test(media.url) && fs.existsSync(media.url)) {
    return fs.readFileSync(media.url);
  }
  return null;
}

function inlineImage(media, mime) {
  if (media?.url && /^https?:/i.test(media.url)) return media.url;
  const buf = mediaBuffer(media);
  if (!buf || buf.length > MAX_INLINE_BYTES) return null;
  return `data:${mime};base64,${buf.toString('base64')}`;
}

const webSock = {
  user: { id: 'bot@web', name: 'bot' },
  async sendMessage(jid, content = {}) {
    if (content.delete || content.react) return sentMessage(jid, '');
    let text = content.text || content.caption || '';
    let image = null;
    if (content.image) image = inlineImage(content.image, content.mimetype || 'image/jpeg');
    if (content.sticker) image = inlineImage(content.sticker, 'image/webp');
    if (!text && !image) text = mediaLabel(content);
    const sent = sentMessage(jid, text);
    push({ type: 'message', from: 'bot', text, image, messageId: sent.key.id });
    return sent;
  },
  async sendPresenceUpdate(state) {
    push({ type: 'typing', on: state === 'composing' });
  },
  async readMessages() {},
  groupMetadata() {
    return Promise.reject(new Error('Web chat has no groups'));
  }
};

/** Called by the channel loader with the shared pipeline: (sock, { messages, type }) => … */
function attachWebChat(onMessages) {
  dispatch = onMessages;
}

/** The owner sent a message from the panel. */
function receiveWebMessage(text) {
  const clean = String(text || '').trim();
  if (!clean) throw new Error('Message is empty');
  if (clean.length > MAX_TEXT) throw new Error('Message is too long');
  if (!dispatch) throw new Error('The bot is still starting, try again in a moment');
  const msg = incomingTextMessage({ jid: WEB_OWNER_JID, text: clean, pushName: 'Owner' });
  push({ type: 'message', from: 'owner', text: clean, messageId: msg.key.id });
  Promise.resolve(dispatch(webSock, { messages: [msg], type: 'notify' })).catch(() => {});
  return { ok: true, id: msg.key.id };
}

function webEventsSince(id = 0) {
  return events.filter((e) => e.id > id);
}

function onWebEvent(listener) {
  bus.on('event', listener);
  return () => bus.off('event', listener);
}

module.exports = {
  WEB_OWNER_JID,
  WEB_HISTORY_KEY,
  webSock,
  attachWebChat,
  receiveWebMessage,
  webEventsSince,
  onWebEvent
};
