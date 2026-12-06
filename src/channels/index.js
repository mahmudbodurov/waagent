/**
 * Which channels the bot talks on. BOT_CHANNELS is a comma list of:
 *   whatsapp  Baileys, pairs by QR (needs OWNER_NUMBER)
 *   telegram  Bot API long polling (needs TELEGRAM_BOT_TOKEN)
 *   web       chat inside the web panel (always the owner)
 * Default: whatsapp,web when OWNER_NUMBER is set, plus telegram when a token is set; web alone
 * otherwise. All channels share one message pipeline (src/bot.js) and one history database.
 */
const { logger } = require('../logger');
const { addOwnerAlias } = require('../config');
const { routerSock, registerChannel, listChannels } = require('./router');
const { attachWebChat, WEB_OWNER_JID } = require('./web');

const KNOWN = ['whatsapp', 'telegram', 'web'];

function enabledChannels(env = process.env) {
  const raw = String(env.BOT_CHANNELS || '').trim();
  if (raw) {
    const list = raw
      .toLowerCase()
      .split(',')
      .map((c) => c.trim())
      .filter((c) => KNOWN.includes(c));
    if (list.length) return [...new Set(list)];
  }
  const list = [];
  if (env.OWNER_NUMBER) list.push('whatsapp');
  if (env.TELEGRAM_BOT_TOKEN) list.push('telegram');
  list.push('web');
  return list;
}

/**
 * startWhatsApp(onMessages) must register its socket with registerChannel('whatsapp', sock)
 * once connected. onMessages(sock, { messages, type }) is the shared pipeline.
 */
async function startChannels({ onMessages, startWhatsApp }) {
  const channels = enabledChannels();
  if (channels.includes('web')) {
    addOwnerAlias(WEB_OWNER_JID);
    attachWebChat(onMessages);
    registerChannel('web', require('./web').webSock);
  }
  if (channels.includes('telegram')) {
    const { startTelegram } = require('./telegram');
    await startTelegram(onMessages, { register: registerChannel }).catch((err) =>
      logger.error(`[TELEGRAM] Not started: ${err.message}`)
    );
  }
  if (channels.includes('whatsapp')) {
    if (process.env.OWNER_NUMBER) startWhatsApp();
    else logger.warn('[BOT] WhatsApp is enabled but OWNER_NUMBER is not set; skipping it.');
  }
  logger.info(`[BOT] Channels: ${channels.join(', ')}`);
  return channels;
}

module.exports = { enabledChannels, startChannels, routerSock, listChannels, KNOWN };
