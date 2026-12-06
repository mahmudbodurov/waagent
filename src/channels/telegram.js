/**
 * Telegram channel (Bot API, long polling: no webhook, no open port, free).
 *
 * TELEGRAM_BOT_TOKEN  from @BotFather
 * TELEGRAM_OWNER_ID   set by pairing: the owner opens the one-time t.me link from the web panel
 *                     (or sends `!bot telegram` in another channel) and the bot saves their id.
 * Private chats only. Anyone else who messages the bot is ignored until the owner allows them
 * (DM allowlist in the panel), same as WhatsApp DMs.
 */
/* global FormData, AbortSignal */
const crypto = require('node:crypto');
const { Blob } = require('node:buffer');
const fs = require('node:fs');
const { logger } = require('../logger');
const { addOwnerAlias, removeOwnerAlias } = require('../config');
const { incomingTextMessage, sentMessage, mediaLabel } = require('./messages');

const API = 'https://api.telegram.org';
const POLL_TIMEOUT_S = 50;
const PAIR_TTL_MS = 10 * 60 * 1000;
const MAX_TG_TEXT = 4000;

const pairings = new Map(); // hash(code) -> expiresAt
let state = { running: false, me: null, offset: 0, dispatch: null, token: '' };

const tgJid = (id) => `tg${id}@tg`;
const chatIdOf = (jid) =>
  String(jid || '')
    .replace(/^tg/, '')
    .replace(/@tg$/, '');
const hash = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');

function ownerId() {
  return String(process.env.TELEGRAM_OWNER_ID || '').trim();
}

async function call(method, payload, { timeoutMs = 20000 } = {}) {
  const isForm = payload instanceof FormData;
  const res = await fetch(`${API}/bot${state.token}/${method}`, {
    method: 'POST',
    headers: isForm ? undefined : { 'content-type': 'application/json' },
    body: isForm ? payload : JSON.stringify(payload || {}),
    signal: AbortSignal.timeout(timeoutMs)
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) {
    const err = new Error(`Telegram ${method}: ${data.description || res.status}`);
    err.status = data.error_code || res.status;
    throw err;
  }
  return data.result;
}

function splitText(text) {
  const parts = [];
  let rest = String(text || '');
  while (rest.length > MAX_TG_TEXT) {
    const cut =
      rest.lastIndexOf('\n', MAX_TG_TEXT) > 1000
        ? rest.lastIndexOf('\n', MAX_TG_TEXT)
        : MAX_TG_TEXT;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest.trim()) parts.push(rest);
  return parts;
}

function mediaInput(media) {
  if (Buffer.isBuffer(media)) return { blob: new Blob([media]) };
  if (media?.url && /^https?:/i.test(media.url)) return { url: media.url };
  if (media?.url && fs.existsSync(media.url))
    return { blob: new Blob([fs.readFileSync(media.url)]) };
  return null;
}

const MEDIA_METHODS = [
  ['image', 'sendPhoto', 'photo', 'image.jpg'],
  ['sticker', 'sendSticker', 'sticker', 'sticker.webp'],
  ['video', 'sendVideo', 'video', 'video.mp4'],
  ['document', 'sendDocument', 'document', 'file']
];

async function sendMedia(chatId, content, replyTo) {
  if (content.audio) {
    const input = mediaInput(content.audio);
    const method = content.ptt
      ? ['sendVoice', 'voice', 'voice.ogg']
      : ['sendAudio', 'audio', 'audio.mp3'];
    return input
      ? upload({
          chatId,
          method: method[0],
          field: method[1],
          input,
          fileName: method[2],
          content,
          replyTo
        })
      : null;
  }
  for (const [key, method, field, fallbackName] of MEDIA_METHODS) {
    if (!content[key]) continue;
    const input = mediaInput(content[key]);
    if (!input) return null;
    return upload({
      chatId,
      method,
      field,
      input,
      fileName: content.fileName || fallbackName,
      content,
      replyTo
    });
  }
  return null;
}

async function upload({ chatId, method, field, input, fileName, content, replyTo }) {
  const form = new FormData();
  form.set('chat_id', chatId);
  if (content.caption) form.set('caption', String(content.caption).slice(0, 1024));
  if (replyTo)
    form.set(
      'reply_parameters',
      JSON.stringify({ message_id: replyTo, allow_sending_without_reply: true })
    );
  if (input.url) form.set(field, input.url);
  else form.set(field, input.blob, fileName);
  return call(method, form, { timeoutMs: 120000 });
}

const telegramSock = {
  get user() {
    return { id: state.me ? `${state.me.username}@tg` : 'bot@tg', name: state.me?.first_name };
  },
  async sendMessage(jid, content = {}, options = {}) {
    const chatId = chatIdOf(jid);
    if (content.delete) {
      await call('deleteMessage', { chat_id: chatId, message_id: Number(content.delete.id) }).catch(
        () => {}
      );
      return sentMessage(jid, '');
    }
    if (content.react) return sentMessage(jid, '');
    const quotedId = Number(options?.quoted?.key?.id);
    const replyTo = Number.isInteger(quotedId) && quotedId > 0 ? quotedId : null;
    const media = await sendMedia(chatId, content, replyTo).catch((err) => {
      logger.warn(`[TELEGRAM] media send failed: ${err.message}`);
      return null;
    });
    let last = media;
    const text = content.text || (!media ? content.caption || mediaLabel(content) : '');
    const parts = splitText(text);
    for (const [i, part] of parts.entries()) {
      const buttons =
        content.choice && i === parts.length - 1
          ? {
              reply_markup: {
                inline_keyboard: content.choice.options.map((option, index) => [
                  { text: option.slice(0, 60), callback_data: `ch:${content.choice.id}:${index}` }
                ])
              }
            }
          : {};
      last = await call('sendMessage', {
        chat_id: chatId,
        text: part,
        ...buttons,
        link_preview_options: { is_disabled: false },
        ...(replyTo && !media
          ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } }
          : {})
      });
    }
    return sentMessage(jid, text, last?.message_id ? String(last.message_id) : undefined);
  },
  async sendPresenceUpdate(presence, jid) {
    if (presence !== 'composing') return;
    await call('sendChatAction', { chat_id: chatIdOf(jid), action: 'typing' }).catch(() => {});
  },
  async readMessages() {},
  groupMetadata() {
    return Promise.reject(new Error('Telegram groups are not supported yet'));
  }
};

/** One-time pairing link that makes whoever opens it the Telegram owner. */
function createTelegramPairing() {
  if (!state.running || !state.me)
    throw new Error('Telegram is not connected (set TELEGRAM_BOT_TOKEN)');
  const code = crypto.randomBytes(18).toString('base64url');
  const expiresAt = Date.now() + PAIR_TTL_MS;
  for (const [key, exp] of pairings) if (Date.now() > exp) pairings.delete(key);
  pairings.set(hash(code), expiresAt);
  return {
    url: `https://t.me/${state.me.username}?start=${code}`,
    expiresAt,
    bot: state.me.username
  };
}

function redeemPairing(code) {
  const key = hash(code);
  const exp = pairings.get(key);
  if (!exp || Date.now() > exp) return false;
  pairings.delete(key);
  return true;
}

function setOwner(id) {
  const previous = ownerId();
  if (previous) removeOwnerAlias(tgJid(previous));
  process.env.TELEGRAM_OWNER_ID = String(id);
  addOwnerAlias(tgJid(id));
  require('../feeds/env-file').saveEnvValues({ TELEGRAM_OWNER_ID: String(id) });
}

const reply = (chatId, text) => call('sendMessage', { chat_id: chatId, text }).catch(() => {});

/** A tap on a choice button (see src/choices.js). */
async function handleCallbackQuery(query) {
  const match = /^ch:([a-f0-9]+):(\d+)$/.exec(query.data || '');
  await call('answerCallbackQuery', { callback_query_id: query.id }).catch(() => {});
  if (!match || !query.from || query.from.is_bot) return;
  const chatId = query.message?.chat?.id;
  if (chatId && query.message?.message_id) {
    await call('editMessageReplyMarkup', {
      chat_id: chatId,
      message_id: query.message.message_id,
      reply_markup: { inline_keyboard: [] }
    }).catch(() => {});
  }
  await require('../choices').resolveChoice(
    match[1],
    Number(match[2]),
    tgJid(String(query.from.id)),
    telegramSock
  );
}

async function handleUpdate(update) {
  if (update.callback_query) return handleCallbackQuery(update.callback_query);
  const message = update.message;
  if (!message?.from || message.from.is_bot) return;
  const chatId = message.chat.id;
  if (message.chat.type !== 'private') return;
  const fromId = String(message.from.id);
  let text = message.text || message.caption || '';

  const start = /^\/start(?:\s+(\S+))?$/.exec(text.trim());
  if (start) {
    if (start[1] && redeemPairing(start[1])) {
      setOwner(fromId);
      logger.info('[TELEGRAM] Owner paired');
      return reply(
        chatId,
        '✅ You are now the owner of this bot. Send any message to chat, or /panel for the web panel.'
      );
    }
    if (fromId !== ownerId()) {
      return reply(
        chatId,
        start[1] ? '⛔ This pairing link is used or expired.' : 'This is a private bot.'
      );
    }
    return reply(
      chatId,
      '👋 Hi! Send a message to chat, /help for commands, /panel for the web panel.'
    );
  }
  if (/^\/panel\b/.test(text)) text = '!bot panel';
  else if (/^\/help\b/.test(text)) text = '!help';
  if (!text.trim()) {
    if (message.photo || message.voice || message.document) {
      await reply(chatId, 'Only text works in Telegram for now.');
    }
    return;
  }
  const msg = incomingTextMessage({
    jid: tgJid(fromId),
    text,
    pushName: [message.from.first_name, message.from.last_name].filter(Boolean).join(' '),
    id: String(message.message_id)
  });
  await state.dispatch(telegramSock, { messages: [msg], type: 'notify' });
}

async function pollLoop() {
  let backoff = 1000;
  while (state.running) {
    try {
      const updates = await call(
        'getUpdates',
        {
          offset: state.offset,
          timeout: POLL_TIMEOUT_S,
          allowed_updates: ['message', 'callback_query']
        },
        { timeoutMs: (POLL_TIMEOUT_S + 10) * 1000 }
      );
      backoff = 1000;
      for (const update of updates) {
        state.offset = update.update_id + 1;
        handleUpdate(update).catch((err) => logger.error(`[TELEGRAM] ${err.message}`));
      }
    } catch (err) {
      if (!state.running) break;
      if (err.status === 401) {
        logger.error('[TELEGRAM] The bot token was rejected; Telegram stopped.');
        stopTelegram();
        break;
      }
      logger.warn(`[TELEGRAM] polling: ${err.message}`);
      await new Promise((r) => setTimeout(r, backoff));
      backoff = Math.min(backoff * 2, 60000);
    }
  }
}

/** Starts polling. Resolves the bot's username, or throws if the token is wrong. */
async function startTelegram(onMessages, { register } = {}) {
  const token = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN is not set');
  state = { running: true, me: null, offset: 0, dispatch: onMessages, token };
  try {
    state.me = await call('getMe');
  } catch (err) {
    state.running = false;
    throw err;
  }
  if (ownerId()) addOwnerAlias(tgJid(ownerId()));
  register?.('telegram', telegramSock);
  pollLoop();
  logger.info(
    `[TELEGRAM] Connected as @${state.me.username}${ownerId() ? '' : ' (not paired yet)'}`
  );
  return state.me.username;
}

function stopTelegram() {
  state.running = false;
}

function telegramStatus() {
  return {
    configured: Boolean(process.env.TELEGRAM_BOT_TOKEN),
    connected: Boolean(state.running && state.me),
    bot: state.me?.username || null,
    paired: Boolean(ownerId())
  };
}

module.exports = {
  startTelegram,
  stopTelegram,
  telegramStatus,
  createTelegramPairing,
  telegramSock,
  tgJid,
  splitText,
  _test: { handleUpdate, redeemPairing, setState: (s) => Object.assign(state, s) }
};
