// Sleep mode: the owner can switch the bot off for a while ("sleep for 10 hours"). While asleep it
// ignores every incoming message except the owner's wake command; it wakes by itself when the
// time is up. The state survives restarts.
const { getDb } = require('../db');
const { logger } = require('../logger');

const KEY = 'bot_sleep';
const MAX_HOURS = 24 * 7;
const WAKE_PATTERN = /^\s*(!bot\s+wake|\/wake|oyan|wake\s*up)\s*[!.]*\s*$/i;

let cache;

function readState() {
  if (cache !== undefined) return cache;
  try {
    const row = getDb().prepare('SELECT value FROM kv_store WHERE key = ?').get(KEY);
    cache = row ? JSON.parse(row.value) : null;
  } catch {
    cache = null;
  }
  return cache;
}

function writeState(state) {
  cache = state;
  const db = getDb();
  if (state) {
    db.prepare('INSERT OR REPLACE INTO kv_store (key, value, updatedAt) VALUES (?, ?, ?)').run(
      KEY,
      JSON.stringify(state),
      Date.now()
    );
  } else {
    db.prepare('DELETE FROM kv_store WHERE key = ?').run(KEY);
  }
}

/** The active sleep ({ until, reason }) or null; clears an expired one. */
function sleepState(now = Date.now()) {
  const state = readState();
  if (!state) return null;
  if (state.until <= now) {
    writeState(null);
    logger.info('[SLEEP] Sleep time is over, the bot is awake');
    return null;
  }
  return state;
}

function startSleep(hours, reason = '', now = Date.now()) {
  const h = Number(hours);
  if (!Number.isFinite(h) || h <= 0) throw new Error('hours must be a positive number');
  const clamped = Math.min(h, MAX_HOURS);
  const state = { until: now + Math.round(clamped * 60 * 60 * 1000), reason: String(reason || '') };
  writeState(state);
  logger.warn(`[SLEEP] Sleeping for ${clamped}h${reason ? `: ${reason}` : ''}`);
  return state;
}

function wake() {
  const was = Boolean(sleepState());
  writeState(null);
  if (was) logger.info('[SLEEP] Woken up by the owner');
  return was;
}

function isWakeCommand(text) {
  return WAKE_PATTERN.test(String(text || ''));
}

function formatUntil(until) {
  return new Date(until).toLocaleString('en-GB', {
    timeZone: process.env.TZ || undefined,
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: 'short'
  });
}

/** Parses "!bot sleep 10h" / "!bot sleep 30m"; returns hours or null. */
function parseSleepCommand(text) {
  const match =
    /^\s*!bot\s+sleep(?:\s+(\d+(?:[.,]\d+)?)\s*(h|hours?|saat|m|min|minutes?|dəq|deq)?)?\s*$/i.exec(
      String(text || '')
    );
  if (!match) return null;
  const amount = match[1] ? Number(match[1].replace(',', '.')) : 1;
  const unit = (match[2] || 'h').toLowerCase();
  return /^(m|min|minutes?|dəq|deq)$/.test(unit) ? amount / 60 : amount;
}

/**
 * Handles sleep for one incoming message. Returns true when the message is consumed (the bot is
 * asleep, or it was a sleep/wake command).
 */
async function maybeHandleSleep(sock, jid, text, isOwner) {
  if (isOwner) {
    const hours = parseSleepCommand(text);
    if (hours !== null) {
      const state = startSleep(hours, 'owner command');
      await sock.sendMessage(jid, {
        text: `😴 Sleeping until ${formatUntil(state.until)}. Send "!bot wake" to wake me earlier.`
      });
      return true;
    }
  }
  const state = sleepState();
  if (!state) return false;
  if (isOwner && isWakeCommand(text)) {
    wake();
    await sock.sendMessage(jid, { text: "☀️ I'm awake." });
    return true;
  }
  return true;
}

module.exports = {
  sleepState,
  startSleep,
  wake,
  isWakeCommand,
  parseSleepCommand,
  maybeHandleSleep,
  formatUntil,
  _test: {
    reset: () => {
      cache = undefined;
    }
  }
};
