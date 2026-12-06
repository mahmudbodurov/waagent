const { OWNER_NUMBER } = require('./config');

function stripJidSuffix(value) {
  return String(value || '').replace(/@.*$/, '');
}

function resolveScheduledChatJid(chatKey) {
  const key = String(chatKey || '').trim();
  if (!key) return '';
  if (!key.startsWith('dm_')) return key;

  const identity = key.slice(3);
  if (/^tg\d+$/.test(identity)) return `${identity}@tg`;
  if (identity === 'webowner') return 'webowner@web';
  const ownerId = stripJidSuffix(OWNER_NUMBER);
  if (identity === ownerId) return OWNER_NUMBER;
  return `${identity}@s.whatsapp.net`;
}

function formatScheduledSenderLabel(sender) {
  const clean = String(sender || '').trim();
  if (!clean || clean.startsWith('dm_')) return '';
  if (clean.endsWith('@g.us')) return '';
  return `@${stripJidSuffix(clean)} — `;
}

function buildScheduledPayload(job) {
  const senderLabel = formatScheduledSenderLabel(job?.sender);
  if (job?.type === 'reminder') {
    return { text: `⏰ *Reminder!* ${senderLabel}${job.message}` };
  }
  const senderSuffix = senderLabel ? ` from ${stripJidSuffix(job.sender)}` : '';
  return { text: `📬 *Scheduled message${senderSuffix}:*\n\n${job.message}` };
}

module.exports = {
  resolveScheduledChatJid,
  formatScheduledSenderLabel,
  buildScheduledPayload
};
