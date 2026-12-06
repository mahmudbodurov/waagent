const fs = require('fs');
const { logger, getCurrentLogFilePath } = require('../../logger');
const { detectSecret } = require('../../security/secret-guard');
const { serviceBreakerStatus } = require('../../services/breakers');
const { persistToolResult, isOwnerPrivateChat } = require('./shared');

const MAX_LINES = 200;
const LEVELS = {
  error: /\[ERROR\]/,
  warn: /\[(ERROR|WARN)\]/,
  all: null
};

function readTail(file, maxBytes = 2 * 1024 * 1024) {
  if (!fs.existsSync(file)) return [];
  const { size } = fs.statSync(file);
  const start = Math.max(0, size - maxBytes);
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString('utf8').split('\n');
    if (start > 0) lines.shift();
    return lines.filter(Boolean);
  } finally {
    fs.closeSync(fd);
  }
}

/** Recent bot log lines (today and yesterday), filtered, with secrets redacted. */
function recentLogLines({ level = 'warn', query = '', lines = 60, now = new Date() } = {}) {
  const pattern = Object.prototype.hasOwnProperty.call(LEVELS, level) ? LEVELS[level] : LEVELS.warn;
  const needle = String(query || '').toLowerCase();
  const limit = Math.min(Math.max(Number(lines) || 60, 1), MAX_LINES);
  const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const all = [
    ...readTail(getCurrentLogFilePath(yesterday)),
    ...readTail(getCurrentLogFilePath(now))
  ];
  return all
    .filter((line) => !pattern || pattern.test(line))
    .filter((line) => !needle || line.toLowerCase().includes(needle))
    .slice(-limit)
    .map((line) =>
      detectSecret(line)
        ? '[line hidden: it looked like it contained a secret]'
        : line.slice(0, 500)
    );
}

async function readBotLogsTool(args = {}, { gid, sender } = {}) {
  const params = { level: args.level, query: args.query, lines: args.lines };
  logger.info(`[LLM] Tool call: read_bot_logs(${JSON.stringify(params)})`);
  let content;
  if (!isOwnerPrivateChat(gid, sender)) {
    content = 'Refused: only the bot owner can read the bot logs, and only in a private chat.';
  } else {
    const lines = recentLogLines(args);
    const paused = serviceBreakerStatus().filter((s) => s.state !== 'closed');
    content = [
      paused.length
        ? `Paused services: ${paused.map((s) => `${s.name} (${s.state}, last error: ${s.lastError || '?'})`).join('; ')}`
        : 'No external service is paused.',
      lines.length ? `Log lines (${lines.length}):\n${lines.join('\n')}` : 'No matching log lines.',
      'Explain the cause in plain words. If a fix needs the owner (payment, a key, plugging in a device), say exactly what to do.'
    ].join('\n\n');
  }
  persistToolResult(gid, 'read_bot_logs', content, params);
  return { role: 'tool', name: 'read_bot_logs', content, params };
}

const RESTART_DELAY_MS = 4000;
let restartScheduled = false;

/**
 * Exits the process a few seconds after the reply is sent; the supervisor (launchd KeepAlive,
 * systemd, pm2, Docker restart policy) starts it again.
 */
async function restartBotTool(args = {}, { gid, sender } = {}, exit = process.exit) {
  const params = { reason: args.reason };
  logger.info(`[LLM] Tool call: restart_bot(${JSON.stringify(params)})`);
  let content;
  if (!isOwnerPrivateChat(gid, sender)) {
    content = 'Refused: only the bot owner can restart the bot, and only in a private chat.';
  } else if (restartScheduled) {
    content = 'A restart is already scheduled.';
  } else {
    restartScheduled = true;
    logger.warn(`[BOT] Restart requested by the owner${args.reason ? `: ${args.reason}` : ''}`);
    setTimeout(() => exit(0), RESTART_DELAY_MS).unref?.();
    content = `Restarting in ${RESTART_DELAY_MS / 1000} seconds. Tell the owner you will be back in under a minute (the service manager starts the bot again).`;
  }
  persistToolResult(gid, 'restart_bot', content, params);
  return { role: 'tool', name: 'restart_bot', content, params };
}

module.exports = {
  diagnosticsToolHandlers: { read_bot_logs: readBotLogsTool, restart_bot: restartBotTool },
  recentLogLines,
  restartBotTool
};
