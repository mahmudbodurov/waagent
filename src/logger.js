const fs = require('fs');
const path = require('path');

const LOG_DIR = path.resolve(__dirname, '..', 'logs');
if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });

function getCurrentLogFilePath(now = new Date()) {
  const d = now;
  return path.join(
    LOG_DIR,
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.log`
  );
}

function logFile() {
  return getCurrentLogFilePath();
}

function safeStringify(a) {
  if (typeof a === 'string') return a;
  if (typeof a === 'number' || typeof a === 'boolean') return String(a);
  if (Buffer.isBuffer(a)) return `[Buffer ${a.length}B]`;
  try {
    return JSON.stringify(
      a,
      (key, val) => {
        if (typeof val === 'object' && val && val.type === 'Buffer') return `[Buffer]`;
        if (key && /key|secret|priv|token|password|credential/i.test(key)) return `[REDACTED]`;
        if (Buffer.isBuffer(val)) return `[Buffer ${val.length}B]`;
        return val;
      },
      0
    );
  } catch {
    return String(a);
  }
}

function writeLog(level, ...args) {
  const ts = new Date().toISOString();
  const line = `[${ts}] [${level}] ${args.map(safeStringify).join(' ')}\n`;
  fs.appendFileSync(logFile(), line);
  if (level === 'ERROR') process.stderr.write(line);
}

const logger = {
  debug: (...args) => {
    writeLog('DEBUG', ...args);
  },
  info: (...args) => {
    console.log(...args);
    writeLog('INFO', ...args);
  },
  error: (...args) => {
    console.error(...args);
    writeLog('ERROR', ...args);
  },
  warn: (...args) => {
    console.warn(...args);
    writeLog('WARN', ...args);
  }
};

module.exports = { logger, LOG_DIR, getCurrentLogFilePath };
