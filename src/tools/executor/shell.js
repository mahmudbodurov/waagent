const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const {
  SHELL_ALLOW_UNSAFE,
  SHELL_CMD,
  SHELL_OUTPUT_CHAR_LIMIT,
  SHELL_SANDBOX_DIR,
  SHELL_SANDBOX_ENABLED,
  SHELL_TIMEOUT,
  SHELL_TIMEOUT_DISABLED,
  SHELL_WORKING_DIR
} = require('../../config');
const { looksSensitive, persistToolResult } = require('./shared');
const { logger } = require('../../logger');

const SHELL_SCRIPT_CHAR_LIMIT = Math.min(
  Math.max(Number.parseInt(process.env.SHELL_SCRIPT_CHAR_LIMIT, 10) || 20000, 1000),
  100000
);

function splitShellCommand(commandText) {
  const text = String(commandText || '').trim();
  if (!text) return ['sh', '-c'];
  const parts = [];
  let current = '';
  let quote = null;
  let escaping = false;
  for (const ch of text) {
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (ch === '\\') {
      escaping = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) {
        parts.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }
  if (current) parts.push(current);
  return parts.length > 0 ? parts : ['sh', '-c'];
}

function shellCommandParts() {
  const parts = splitShellCommand(SHELL_CMD);
  const command = parts[0] || 'sh';
  const args = parts.slice(1);
  const base = path.basename(command);
  if (/^(sh|bash|zsh|dash|ksh|fish)$/.test(base) && !args.includes('-c')) {
    args.push('-c');
  }
  return { command, args };
}

function normalizeShellTimeoutMs(value) {
  if (SHELL_TIMEOUT_DISABLED) return 0;
  const requested = Number(value);
  const seconds = Number.isFinite(requested) && requested > 0 ? requested : SHELL_TIMEOUT;
  return Math.min(Math.max(Math.round(seconds * 1000), 1000), 600000);
}

function normalizeShellWorkingDir() {
  const cwd = path.resolve(
    SHELL_SANDBOX_ENABLED
      ? SHELL_SANDBOX_DIR || './shell-sandbox'
      : SHELL_WORKING_DIR || process.cwd()
  );
  fs.mkdirSync(cwd, { recursive: true });
  return cwd;
}

function sandboxEscapeReason(script) {
  if (!SHELL_SANDBOX_ENABLED || SHELL_ALLOW_UNSAFE) return '';
  const text = String(script || '');
  const lower = text.toLowerCase();
  const blocked = [
    {
      re: /(^|[\s;&|])cd\s+(\.\.|\/|~)/,
      reason: 'Changing directory outside the sandbox is blocked.'
    },
    {
      re: /(^|[\s;&|])pushd\s+(\.\.|\/|~)/,
      reason: 'Changing directory outside the sandbox is blocked.'
    },
    {
      re: /(^|[\s;&|])\.\.($|[\s;&|])/,
      reason: 'Parent-directory paths are blocked in shell sandbox mode.'
    },
    {
      re: /(^|[\s;&|])\.\.\//,
      reason: 'Parent-directory paths are blocked in shell sandbox mode.'
    },
    { re: /(^|[\s;&|])~\//, reason: 'Home-directory paths are blocked in shell sandbox mode.' },
    {
      re: /(^|[\s;&|])\/(Users|private|etc|var|tmp|System|Library|Applications|Volumes)\b/,
      reason: 'Absolute host paths are blocked in shell sandbox mode.'
    }
  ];
  for (const item of blocked) {
    if (item.re.test(text)) return item.reason;
  }
  const sensitiveHints = [
    '/users/',
    '/private/',
    '/etc/',
    '/var/',
    '/tmp/',
    '/system/',
    '/library/',
    '/applications/',
    '/volumes/'
  ];
  for (const hint of sensitiveHints) {
    if (lower.includes(hint)) return `Host path "${hint}" is blocked in shell sandbox mode.`;
  }
  return '';
}

function buildShellEnv(cwd) {
  if (!SHELL_SANDBOX_ENABLED) return process.env;
  const tmpDir = path.join(cwd, 'tmp');
  fs.mkdirSync(tmpDir, { recursive: true });
  const env = {
    PATH: process.env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin',
    HOME: process.env.HOME || cwd,
    TMPDIR: tmpDir,
    TMP: tmpDir,
    TEMP: tmpDir,
    LANG: process.env.LANG || 'C.UTF-8',
    LC_ALL: process.env.LC_ALL || process.env.LANG || 'C.UTF-8',
    PWD: cwd,
    SHELL_SANDBOX: 'true'
  };
  if (process.env.TERM) env.TERM = process.env.TERM;
  return env;
}

function blockedShellReason(script) {
  if (SHELL_ALLOW_UNSAFE) return '';
  const text = String(script || '');
  const lower = text.toLowerCase();
  const escapeReason = sandboxEscapeReason(text);
  if (escapeReason) return escapeReason;
  if (looksSensitive(text)) {
    return 'Script appears to include or target credentials/secrets.';
  }
  const blockedPatterns = [
    {
      re: /\brm\s+(-[^\n;&|]*\s+)*(-r|-R|-f|-rf|-fr)\b/,
      reason: 'Destructive rm command is blocked.'
    },
    { re: /\b(sudo|su)\b/, reason: 'Privilege escalation commands are blocked.' },
    { re: /\b(shutdown|reboot|halt|poweroff)\b/, reason: 'System power commands are blocked.' },
    { re: /\bdd\s+[^;&|]*(\bof=|if=)/, reason: 'Raw disk copy commands are blocked.' },
    { re: /\bmkfs(\.[a-z0-9]+)?\b/, reason: 'Filesystem formatting commands are blocked.' },
    { re: /\bchmod\s+(-[^\n;&|]*\s+)*777\b/, reason: 'Overly broad chmod is blocked.' },
    { re: /\bchown\s+(-[^\n;&|]*\s+)*-?r\b/i, reason: 'Recursive chown is blocked.' },
    {
      re: /(^|[\s;&|])curl\b[^;&|]*(\||>\s*)/,
      reason: 'Piping or redirecting curl output is blocked.'
    },
    {
      re: /(^|[\s;&|])wget\b[^;&|]*(\||>\s*)/,
      reason: 'Piping or redirecting wget output is blocked.'
    }
  ];
  for (const item of blockedPatterns) {
    if (item.re.test(text)) return item.reason;
  }
  const sensitivePathHints = [
    '.env',
    '.npmrc',
    '.git/',
    'geekbot_sessions',
    'auth_info',
    'session',
    'private_key',
    'credential',
    'secret',
    'token'
  ];
  for (const hint of sensitivePathHints) {
    if (lower.includes(hint)) return `Access to sensitive path or keyword "${hint}" is blocked.`;
  }
  return '';
}

function truncateShellOutput(text) {
  const value = String(text || '');
  if (value.length <= SHELL_OUTPUT_CHAR_LIMIT) return value;
  return (
    value.slice(0, SHELL_OUTPUT_CHAR_LIMIT) +
    `\n[TRUNCATED shell output original_chars=${value.length} shown_chars=${SHELL_OUTPUT_CHAR_LIMIT}]`
  );
}

function executeShellScript(script, options = {}) {
  return new Promise((resolve) => {
    const { command, args } = shellCommandParts();
    const timeoutMs = normalizeShellTimeoutMs(options.timeout);
    const cwd = normalizeShellWorkingDir();
    const child = spawn(command, [...args, script], {
      cwd,
      env: buildShellEnv(cwd),
      windowsHide: true
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            child.kill('SIGTERM');
            setTimeout(() => {
              if (!settled) child.kill('SIGKILL');
            }, 1000).unref();
          }, timeoutMs)
        : null;
    if (timer) timer.unref();
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      if (stdout.length > SHELL_OUTPUT_CHAR_LIMIT * 2) {
        stdout = stdout.slice(0, SHELL_OUTPUT_CHAR_LIMIT * 2);
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
      if (stderr.length > SHELL_OUTPUT_CHAR_LIMIT * 2) {
        stderr = stderr.slice(0, SHELL_OUTPUT_CHAR_LIMIT * 2);
      }
    });
    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      settled = true;
      resolve({
        stdout: '',
        stderr: '',
        exitCode: null,
        error: err.message,
        timedOut: false,
        timeoutMs,
        cwd,
        shell: [command, ...args].join(' ')
      });
    });
    child.on('close', (code, signal) => {
      if (timer) clearTimeout(timer);
      settled = true;
      resolve({
        stdout: truncateShellOutput(stdout),
        stderr: truncateShellOutput(stderr),
        exitCode: code,
        signal: signal || null,
        error: timedOut ? `Command timed out after ${timeoutMs}ms` : null,
        timedOut,
        timeoutMs,
        cwd,
        shell: [command, ...args].join(' ')
      });
    });
  });
}

async function executeCommandTool(args, { gid }) {
  const script = String(args.script || '').trim();
  const timeout = Number(args.timeout);
  const params = {
    script: script.slice(0, 500),
    timeout: Number.isFinite(timeout) ? timeout : undefined
  };
  logger.info(`[LLM] Tool call: execute_command(script_chars=${script.length})`);
  let content;
  if (!script) {
    content = 'Shell command was not executed: empty script.';
  } else if (script.length > SHELL_SCRIPT_CHAR_LIMIT) {
    content = `Shell command was not executed: script is too large (${script.length} chars, max ${SHELL_SCRIPT_CHAR_LIMIT}).`;
  } else {
    const blocked = blockedShellReason(script);
    if (blocked) {
      content = `Shell command was blocked: ${blocked}`;
    } else {
      const result = await executeShellScript(script, { timeout });
      content = JSON.stringify({
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.exitCode,
        signal: result.signal || undefined,
        timedOut: result.timedOut,
        error: result.error || undefined,
        shell: result.shell,
        cwd: result.cwd,
        timeoutMs: result.timeoutMs
      });
    }
  }
  persistToolResult(gid, 'execute_command', content, params);
  return { role: 'tool', name: 'execute_command', content, params };
}

module.exports = {
  executeCommandTool
};
