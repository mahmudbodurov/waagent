// Choice prompts: a WhatsApp poll, Telegram buttons, or a numbered list in web chat. The answer
// (a poll vote, a button tap, or a reply with the number / option text) runs a registered handler.
const crypto = require('node:crypto');
const { getDb } = require('./db');
const { logger } = require('./logger');
const { isOwnerNumber } = require('./config');

const KEY_PREFIX = 'choice:';
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_OPTIONS = 12;
const handlers = new Map();

function registerChoiceHandler(kind, fn) {
  handlers.set(kind, fn);
}

function save(record) {
  getDb()
    .prepare('INSERT OR REPLACE INTO kv_store (key, value, updatedAt) VALUES (?, ?, ?)')
    .run(KEY_PREFIX + record.id, JSON.stringify(record), Date.now());
}

function remove(id) {
  getDb()
    .prepare('DELETE FROM kv_store WHERE key = ?')
    .run(KEY_PREFIX + id);
}

function load(id) {
  const row = getDb()
    .prepare('SELECT value FROM kv_store WHERE key = ?')
    .get(KEY_PREFIX + id);
  return row ? JSON.parse(row.value) : null;
}

function pendingChoices(now = Date.now()) {
  const rows = getDb().prepare("SELECT value FROM kv_store WHERE key LIKE 'choice:%'").all();
  const live = [];
  for (const row of rows) {
    const record = JSON.parse(row.value);
    if (record.expiresAt && record.expiresAt < now) remove(record.id);
    else live.push(record);
  }
  return live.sort((a, b) => b.createdAt - a.createdAt);
}

function channelOf(jid) {
  return require('./channels/router').channelForJid(jid);
}

/** The text version of a choice, for channels without polls or buttons. */
function choiceText(question, options) {
  return [
    `📊 ${question}`,
    ...options.map((option, i) => `${i + 1}. ${option}`),
    '(Reply with the number.)'
  ].join('\n');
}

function cleanOptions(options) {
  const seen = new Set();
  const out = [];
  for (const raw of options || []) {
    const option = String(raw || '')
      .trim()
      .slice(0, 100);
    if (!option || seen.has(option.toLowerCase())) continue;
    seen.add(option.toLowerCase());
    out.push(option);
  }
  return out.slice(0, MAX_OPTIONS);
}

/**
 * Sends a choice to `jid` and stores it until answered. `kind` picks the handler; `payload` is
 * handed to it. `ownerOnly` ignores answers from anyone but the owner.
 */
async function askChoice(
  sock,
  jid,
  { question, options, kind = 'chat', payload = null, ownerOnly = false, ttlMs = DEFAULT_TTL_MS }
) {
  const values = cleanOptions(options);
  const name = String(question || '')
    .trim()
    .slice(0, 255);
  if (!name) throw new Error('A question is required');
  if (values.length < 2) throw new Error('At least two different options are required');
  const id = crypto.randomBytes(6).toString('hex');
  const record = {
    id,
    jid,
    question: name,
    options: values,
    kind,
    payload,
    ownerOnly,
    createdAt: Date.now(),
    expiresAt: Date.now() + ttlMs
  };
  const channel = channelOf(jid);
  if (channel === 'whatsapp') {
    const sent = await sock.sendMessage(jid, { poll: { name, values, selectableCount: 1 } });
    const secret = sent?.message?.messageContextInfo?.messageSecret;
    record.pollMsgId = sent?.key?.id || null;
    record.pollSecret = secret ? Buffer.from(secret).toString('base64') : null;
  } else if (channel === 'telegram') {
    await sock.sendMessage(jid, { text: name, choice: { id, options: values } });
  } else {
    await sock.sendMessage(jid, { text: choiceText(name, values) });
  }
  save(record);
  logger.info(`[CHOICE] Asked ${id} (${kind}) in ${channel}: ${values.length} options`);
  return record;
}

async function resolveChoice(id, index, voterJid, sock) {
  const record = load(id);
  if (!record) return false;
  if (record.expiresAt && record.expiresAt < Date.now()) {
    remove(id);
    return false;
  }
  if (record.ownerOnly && !isOwnerNumber(voterJid)) {
    logger.warn(`[CHOICE] Ignored an answer to ${id} from a non-owner`);
    return false;
  }
  const option = record.options[index];
  if (option === undefined) return false;
  remove(id);
  logger.info(`[CHOICE] ${id} answered: ${index + 1}`);
  const handler = handlers.get(record.kind);
  if (!handler) {
    logger.warn(`[CHOICE] No handler for kind ${record.kind}`);
    return true;
  }
  try {
    await handler({ record, index, option, voterJid, sock });
  } catch (err) {
    logger.error(`[CHOICE] Handler ${record.kind} failed: ${err.message}`);
  }
  return true;
}

/** A typed answer ("2" or the option text) to the newest open choice in this chat. */
async function maybeResolveChoiceReply(sock, jid, voterJid, text) {
  const answer = String(text || '').trim();
  if (!answer || answer.length > 100) return false;
  const record = pendingChoices().find((r) => r.jid === jid);
  if (!record) return false;
  const index = /^\d{1,2}$/.test(answer)
    ? Number(answer) - 1
    : record.options.findIndex((o) => o.toLowerCase() === answer.toLowerCase());
  if (index < 0 || index >= record.options.length) return false;
  return resolveChoice(record.id, index, voterJid, sock);
}

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest();
}

function normalizeJid(jid) {
  const value = String(jid || '');
  if (!value.includes('@')) return null;
  const [user, server] = value.split('@');
  return `${user.split(':')[0]}@${server}`;
}

/** Decrypts a WhatsApp poll vote for one of our polls and resolves it. */
async function handlePollVote(sock, msg) {
  const update = msg.message?.pollUpdateMessage;
  const pollId = update?.pollCreationMessageKey?.id;
  if (!pollId || !update.vote) return false;
  const record = pendingChoices().find((r) => r.pollMsgId === pollId);
  if (!record?.pollSecret) return false;
  const { decryptPollVote } = require('@whiskeysockets/baileys');
  const pollEncKey = Buffer.from(record.pollSecret, 'base64');
  const creators = [sock.user?.id, sock.user?.lid].map(normalizeJid).filter(Boolean);
  const voters = [
    msg.key.participant,
    msg.key.participantAlt,
    msg.key.remoteJid,
    msg.key.remoteJidAlt
  ]
    .map(normalizeJid)
    .filter(Boolean);
  let vote = null;
  let voterJid = null;
  for (const pollCreatorJid of new Set(creators)) {
    for (const candidate of new Set(voters)) {
      try {
        vote = decryptPollVote(update.vote, {
          pollEncKey,
          pollCreatorJid,
          pollMsgId: pollId,
          voterJid: candidate
        });
        voterJid = candidate;
        break;
      } catch {}
    }
    if (vote) break;
  }
  if (!vote) {
    logger.warn(`[CHOICE] Could not decrypt a vote for poll ${record.id}`);
    return true;
  }
  const selected = (vote.selectedOptions || []).map((h) => Buffer.from(h));
  if (selected.length === 0) return true; // vote withdrawn
  const index = record.options.findIndex((o) => selected.some((h) => h.equals(sha256(o))));
  if (index < 0) return true;
  const owner = voters.find((j) => isOwnerNumber(j)) || voterJid;
  await resolveChoice(record.id, index, owner, sock);
  return true;
}

module.exports = {
  registerChoiceHandler,
  askChoice,
  resolveChoice,
  maybeResolveChoiceReply,
  handlePollVote,
  pendingChoices,
  choiceText,
  _test: { sha256, normalizeJid, load }
};
