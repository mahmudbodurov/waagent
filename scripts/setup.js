#!/usr/bin/env node
/**
 * Non-interactive setup and health check for wpbot.
 *
 * Designed so both humans and AI coding agents can run it without prompts:
 *
 *   npm run setup -- --owner=994501234567 --provider=gemini --set GEMINI_API_KEY=...
 *   npm run doctor             # check only, exit code 1 if something required is missing
 *   npm run doctor -- --json   # machine-readable report
 *
 * Secret values are never printed.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const ENV_PATH = path.join(ROOT, '.env');
const ENV_EXAMPLE_PATH = path.join(ROOT, '.env.example');
const MCP_PATH = path.join(ROOT, 'mcp-registry.json');
const MCP_EXAMPLE_PATH = path.join(ROOT, 'mcp-registry.example.json');
const MIN_NODE_MAJOR = 20;

const PROVIDERS = {
  ollama: ['OLLAMA_API_KEY'],
  gemini: ['GEMINI_API_KEY'],
  gemini_cli: [],
  deepseek: ['DEEPSEEK_API_KEY'],
  codex: [],
  opencode: ['OPENCODE_API_KEY'],
  lmstudio: [],
  openai: ['OPENAI_API_KEY'],
  grok: ['XAI_API_KEY'],
  anthropic: ['ANTHROPIC_API_KEY'],
  openrouter: ['OPENROUTER_API_KEY'],
  commandcode: []
};

const OPTIONAL_KEYS = {
  SERPER_API_KEY: 'web search (Serper)',
  BRAVE_API_KEY: 'web search (Brave)',
  SEARXNG_URL: 'web search (self-hosted SearXNG)',
  NEWS_API_KEY: 'news',
  GIPHY_API_KEY: 'GIFs / stickers',
  ACCUWEATHER_API_KEY: 'weather (AccuWeather)',
  RSSHUB_URL: 'feeds: follow X accounts for free (self-hosted RSSHub)',
  X_BEARER_TOKEN: 'feeds: follow X accounts (paid X API)',
  FEED_IMAP_HOST: 'feeds: LinkedIn/Facebook via notification emails',
  OPENAI_API_KEY: 'LLM fallback: OpenAI',
  ANTHROPIC_API_KEY: 'LLM fallback: Anthropic Claude',
  XAI_API_KEY: 'LLM fallback: xAI Grok',
  OPENROUTER_API_KEY: 'LLM fallback: OpenRouter (no-training / ZDR routing)',
  TELEGRAM_BOT_TOKEN: 'Telegram channel (@BotFather), pair with !bot telegram',
  IOS_WDA_URL: 'iPhone control through WebDriverAgent (docs/ios.md)'
};

/** Which providers the privacy setting (LLM_PRIVACY) lets the bot use. */
function privacyCheck(env, provider) {
  for (const [key, value] of Object.entries(env)) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
  let privacy;
  try {
    privacy = require('../src/providers/privacy');
  } catch {
    return null; // setup.js copied without the bot sources
  }
  const level = privacy.privacyLevel();
  const verdict = privacy.evaluateProvider(provider);
  return {
    ok: verdict.allowed,
    message: verdict.allowed
      ? `LLM_PRIVACY=${level}: ${provider} allowed (${verdict.policy.note})`
      : `LLM_PRIVACY=${level} blocks ${provider} — ${verdict.policy.note}. The bot falls back to allowed providers; change with LLM_PRIVACY / LLM_PRIVACY_ALLOW or !bot privacy`
  };
}

function parseArgs(argv) {
  const args = { check: false, json: false, set: {} };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--check') args.check = true;
    else if (arg === '--json') args.json = true;
    else if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg.startsWith('--owner=')) args.owner = arg.slice('--owner='.length);
    else if (arg.startsWith('--provider=')) args.provider = arg.slice('--provider='.length);
    else if (arg === '--set' || arg.startsWith('--set=')) {
      const pair = arg === '--set' ? argv[++i] : arg.slice('--set='.length);
      const eq = pair ? pair.indexOf('=') : -1;
      if (eq <= 0) throw new Error(`--set expects KEY=VALUE, got "${pair}"`);
      args.set[pair.slice(0, eq)] = pair.slice(eq + 1);
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

function parseEnv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2').trim();
  }
  return out;
}

function setEnvValue(text, key, value) {
  const line = `${key}=${value}`;
  const re = new RegExp(`^\\s*#?\\s*${key}\\s*=.*$`, 'm');
  if (re.test(text)) return text.replace(re, line);
  return `${text.replace(/\n*$/, '\n')}${line}\n`;
}

function normalizeOwner(raw) {
  const value = String(raw || '')
    .trim()
    .replace(/[\s+\-()]/g, '');
  if (/^\d{6,20}$/.test(value)) return `${value}@s.whatsapp.net`;
  if (/^\d{6,20}@(s\.whatsapp\.net|lid)$/.test(value)) return value;
  return null;
}

function commandOnPath(name) {
  if (path.isAbsolute(name)) return fs.existsSync(name);
  return String(process.env.PATH || '')
    .split(path.delimiter)
    .some((dir) => fs.existsSync(path.join(dir, name)));
}

function buildReport(env) {
  const checks = [];
  const add = (id, ok, required, message) => checks.push({ id, ok, required, message });

  const nodeMajor = Number(process.versions.node.split('.')[0]);
  add(
    'node',
    nodeMajor >= MIN_NODE_MAJOR,
    true,
    `Node ${process.versions.node} (need >= ${MIN_NODE_MAJOR})`
  );

  add(
    'dependencies',
    fs.existsSync(path.join(ROOT, 'node_modules')),
    true,
    'node_modules present (run `npm install` if missing)'
  );

  add('env_file', fs.existsSync(ENV_PATH), true, '.env exists');

  const owner = env.OWNER_NUMBER || '';
  const channels = String(env.BOT_CHANNELS || '')
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean);
  // WhatsApp needs the owner's number; web-only or Telegram-only bots do not.
  const needsOwner = channels.length ? channels.includes('whatsapp') : !env.TELEGRAM_BOT_TOKEN;
  add(
    'owner_number',
    needsOwner ? !!normalizeOwner(owner) : true,
    true,
    owner
      ? 'OWNER_NUMBER is set and valid'
      : needsOwner
        ? 'OWNER_NUMBER missing — run `npm run setup -- --owner=<your phone number>` (or --set BOT_CHANNELS=web for a web-only bot)'
        : `No WhatsApp (BOT_CHANNELS=${channels.join(',') || 'telegram,web'})`
  );

  const provider = (env.LLM_PROVIDER || '').toLowerCase();
  const providerKnown = Object.prototype.hasOwnProperty.call(PROVIDERS, provider);
  add(
    'llm_provider',
    providerKnown,
    true,
    providerKnown
      ? `LLM_PROVIDER=${provider}`
      : `LLM_PROVIDER must be one of: ${Object.keys(PROVIDERS).join(', ')}`
  );
  if (providerKnown) {
    const missing = PROVIDERS[provider].filter((k) => !env[k]);
    add(
      'llm_provider_key',
      missing.length === 0,
      true,
      missing.length
        ? `Missing ${missing.join(', ')} for provider ${provider}`
        : `Credentials for ${provider} set`
    );
  }

  if (providerKnown) {
    const privacy = privacyCheck(env, provider);
    if (privacy) add('llm_privacy', privacy.ok, false, privacy.message);
  }

  for (const [key, label] of Object.entries(OPTIONAL_KEYS)) {
    add(`optional:${key}`, !!env[key], false, `${key} — ${label}`);
  }

  add(
    'cloudflared',
    commandOnPath(env.CLOUDFLARED_BIN || 'cloudflared') || commandOnPath('docker'),
    false,
    'cloudflared or Docker — public HTTPS link to the panel (Docker runs cloudflared in a throwaway container)'
  );
  add(
    'tailscale',
    commandOnPath(env.TAILSCALE_BIN || 'tailscale'),
    false,
    'tailscale — private panel link for your own devices (ADMIN_UI_ACCESS=tailscale)'
  );

  add(
    'mcp_registry',
    fs.existsSync(MCP_PATH) || fs.existsSync(MCP_EXAMPLE_PATH),
    false,
    'MCP registry available'
  );

  const ready = checks.filter((c) => c.required).every((c) => c.ok);
  return { ready, checks };
}

function printReport(report) {
  for (const c of report.checks) {
    const mark = c.ok ? '✓' : c.required ? '✗' : '·';
    console.log(`${mark} ${c.message}`);
  }
  console.log('');
  console.log(
    report.ready
      ? 'Ready. Start with `npm start` and scan the QR code with the WhatsApp account the bot should use.'
      : 'Not ready: fix the ✗ items above, then run `npm run doctor` again.'
  );
}

const HELP = `Usage:
  npm run setup -- [--owner=<phone|jid>] [--provider=<name>] [--set KEY=VALUE ...]
  npm run doctor -- [--json]

Options:
  --owner=<phone|jid>   Your WhatsApp number (digits) or JID; written as OWNER_NUMBER
  --provider=<name>     LLM_PROVIDER: ${Object.keys(PROVIDERS).join(', ')}
  --set KEY=VALUE       Write any .env variable (repeatable)
  --check               Only check, do not write files
  --json                Print the report as JSON
`;

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    console.error(HELP);
    process.exit(2);
  }
  if (args.help) {
    console.log(HELP);
    return;
  }

  const actions = [];
  if (!args.check) {
    let text = fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, 'utf8') : null;
    if (text === null) {
      text = fs.readFileSync(ENV_EXAMPLE_PATH, 'utf8');
      actions.push('created .env from .env.example');
    }

    const updates = { ...args.set };
    if (args.owner !== undefined) {
      const owner = normalizeOwner(args.owner);
      if (!owner) {
        console.error(
          `Invalid --owner "${args.owner}". Use digits with country code, e.g. 994501234567.`
        );
        process.exit(2);
      }
      updates.OWNER_NUMBER = owner;
    }
    if (args.provider !== undefined) {
      if (!Object.prototype.hasOwnProperty.call(PROVIDERS, args.provider)) {
        console.error(
          `Unknown provider "${args.provider}". Use: ${Object.keys(PROVIDERS).join(', ')}`
        );
        process.exit(2);
      }
      updates.LLM_PROVIDER = args.provider;
    }
    for (const [key, value] of Object.entries(updates)) {
      if (!/^[A-Z0-9_]+$/.test(key)) {
        console.error(`Invalid variable name: ${key}`);
        process.exit(2);
      }
      text = setEnvValue(text, key, value);
      actions.push(`set ${key}`);
    }
    if (actions.length) fs.writeFileSync(ENV_PATH, text, { mode: 0o600 });

    if (!fs.existsSync(MCP_PATH) && fs.existsSync(MCP_EXAMPLE_PATH)) {
      fs.copyFileSync(MCP_EXAMPLE_PATH, MCP_PATH);
      actions.push('created mcp-registry.json from mcp-registry.example.json');
    }
  }

  const env = fs.existsSync(ENV_PATH) ? parseEnv(fs.readFileSync(ENV_PATH, 'utf8')) : {};
  const report = buildReport(env);

  if (args.json) {
    console.log(JSON.stringify({ actions, ...report }, null, 2));
  } else {
    for (const a of actions) console.log(`→ ${a}`);
    if (actions.length) console.log('');
    printReport(report);
  }
  process.exit(report.ready ? 0 : 1);
}

if (require.main === module) main();

module.exports = { normalizeOwner, parseEnv, setEnvValue };
