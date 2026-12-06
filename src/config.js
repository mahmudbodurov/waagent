const OWNER_NUMBER = process.env.OWNER_NUMBER || '';
const SESSION_DIR = process.env.SESSION_DIR || './geekbot_sessions';
const GROUPS_DIR = process.env.GROUPS_DIR || './groups';
// The bot runs on the owner's own number. Showing it as online or auto-reading
// DMs suppresses the owner's phone notifications, so both are opt-in.
const WA_MARK_ONLINE = process.env.WA_MARK_ONLINE === 'true';
// DM_AUTO_READ: false (default), true/all = mark every DM read, owner = only the owner's own
// messages (silences their notifications on the bot's phone; other DMs still notify).
const DM_AUTO_READ_MODE = (() => {
  const raw = String(process.env.DM_AUTO_READ || '')
    .trim()
    .toLowerCase();
  if (raw === 'true' || raw === 'all') return 'all';
  if (raw === 'owner') return 'owner';
  return 'off';
})();
const DM_AUTO_READ = DM_AUTO_READ_MODE === 'all';
const DEFAULT_STICKER_URL = 'https://media.giphy.com/media/MDJ9IbxxvDUQM/giphy.gif';

function stripJidSuffix(value) {
  return String(value || '')
    .trim()
    .replace(/@.*$/, '');
}

// Owner identities on other channels (web chat, Telegram), registered by src/channels.
const OWNER_ALIASES = new Set();

function addOwnerAlias(jid) {
  if (jid) OWNER_ALIASES.add(String(jid));
}

function removeOwnerAlias(jid) {
  OWNER_ALIASES.delete(String(jid));
}

function isOwnerNumber(sender) {
  if (OWNER_ALIASES.has(String(sender || ''))) return true;
  if (!OWNER_NUMBER) return false;
  const senderId = stripJidSuffix(sender);
  const ownerId = stripJidSuffix(OWNER_NUMBER);
  return sender === OWNER_NUMBER || (!!senderId && senderId === ownerId);
}

function shouldAutoReadDm(sender) {
  if (DM_AUTO_READ_MODE === 'all') return true;
  return DM_AUTO_READ_MODE === 'owner' && isOwnerNumber(sender);
}

function csvEnv(name, defaults) {
  const raw = process.env[name];
  if (!raw) return defaults;
  const values = raw
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  return values.length > 0 ? values : defaults;
}

const PROVIDER_NAMES = [
  'ollama',
  'gemini',
  'gemini_cli',
  'deepseek',
  'codex',
  'opencode',
  'lmstudio',
  'openai',
  'grok',
  'anthropic',
  'openrouter',
  'commandcode'
];
const OLLAMA_MODEL_OPTIONS = csvEnv('OLLAMA_MODEL_OPTIONS', [
  'rnj-1:8b-cloud',
  'gemma4:31b-cloud',
  'nemotron-3-nano:30b-cloud'
]);
const OPENCODE_MODEL_OPTIONS = csvEnv('OPENCODE_MODEL_OPTIONS', [
  'big-pickle',
  'deepseek-v4-flash-free',
  'nemotron-3-super-free'
]);
const GEMINI_CLI_MODEL_OPTIONS = csvEnv('GEMINI_CLI_MODEL_OPTIONS', [
  'gemini-3-flash-preview',
  'gemini-2.5-pro'
]);
const DEEPSEEK_MODEL_OPTIONS = csvEnv('DEEPSEEK_MODEL_OPTIONS', [
  'deepseek-v4-flash',
  'deepseek-v4-pro'
]);
const LMSTUDIO_MODEL_OPTIONS = csvEnv('LMSTUDIO_MODEL_OPTIONS', [
  'qwen3.5-4b',
  'qwen3.6-35b-a3b-mlx',
  'qwen3.6-35b-a3b',
  'qwen3.5-0.8b',
  'google/gemma-4-e2b',
  'qwen3.6-27b-mtp'
]);
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || 'gemma4:31b-cloud';
const OLLAMA_URL = 'https://ollama.com/api/generate';
const OLLAMA_CHAT_URL = 'https://ollama.com/api/chat';
const VISION_MODEL = 'gemma4:31b-cloud';
const OLLAMA_API_KEY = process.env.OLLAMA_API_KEY || '';
const GIPHY_API_KEY = process.env.GIPHY_API_KEY || '';
const DEFAULT_CITY = process.env.DEFAULT_CITY || 'Baku,Azerbaijan';
const NEWS_API_KEY = process.env.NEWS_API_KEY || '';
const ACCUWEATHER_API_KEY = process.env.ACCUWEATHER_API_KEY || '';
const ACCUWEATHER_BASE_URL =
  process.env.ACCUWEATHER_BASE_URL || 'https://dataservice.accuweather.com';
const OPENWEATHER_API_KEY = process.env.OPENWEATHER_API_KEY || '';
const OPENWEATHER_ONECALL_URL =
  process.env.OPENWEATHER_ONECALL_URL || 'https://api.openweathermap.org/data/3.0/onecall';
const OPENWEATHER_GEOCODING_URL =
  process.env.OPENWEATHER_GEOCODING_URL || 'https://api.openweathermap.org/geo/1.0/direct';
const OPENWEATHER_EXCLUDE = process.env.OPENWEATHER_EXCLUDE || 'minutely,alerts';
const OPENWEATHER_DAILY_LIMIT = Math.min(
  Math.max(Number(process.env.OPENWEATHER_DAILY_LIMIT || 950), 0),
  1000
);
const WEATHERAPI_API_KEY = process.env.WEATHERAPI_API_KEY || '';
const WEATHERAPI_BASE_URL = process.env.WEATHERAPI_BASE_URL || 'https://api.weatherapi.com/v1';
const STT_API = process.env.STT_API_URL || 'http://localhost:8880';
const TTS_API_URL = process.env.TTS_API_URL || STT_API;
const IMAGE_GEN_API_URL = process.env.IMAGE_GEN_API_URL || 'http://127.0.0.1:7860';
const TTS_VOICE = process.env.TTS_VOICE || 'af_heart';
const TTS_BACKEND = process.env.TTS_BACKEND || 'kokoro';
const SERPER_API_KEY = process.env.SERPER_API_KEY || '';
const SEARXNG_URL = process.env.SEARXNG_URL || '';
const BRAVE_API_KEY = process.env.BRAVE_API_KEY || '';

const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3-flash-preview';
const GEMINI_API_URL =
  process.env.GEMINI_API_URL || 'https://generativelanguage.googleapis.com/v1beta';
const GEMINI_CLI_COMMAND = process.env.GEMINI_CLI_COMMAND || 'gemini';
const GEMINI_CLI_MODEL = process.env.GEMINI_CLI_MODEL || GEMINI_CLI_MODEL_OPTIONS[0] || '';
const GEMINI_CLI_TIMEOUT_MS = Math.min(
  Math.max(Number(process.env.GEMINI_CLI_TIMEOUT_MS || 180000), 1000),
  600000
);
const CODEX_CLI_COMMAND = process.env.CODEX_CLI_COMMAND || 'codex';
const CODEX_CLI_MODEL = process.env.CODEX_CLI_MODEL || '';
const CODEX_MODEL = process.env.CODEX_MODEL || CODEX_CLI_MODEL || 'codex-cli';
const CODEX_CLI_TIMEOUT_MS = Math.min(
  Math.max(Number(process.env.CODEX_CLI_TIMEOUT_MS || 180000), 1000),
  600000
);
const OPENCODE_API_URL = process.env.OPENCODE_API_URL || 'https://opencode.ai/zen/v1';
const OPENCODE_MODEL = process.env.OPENCODE_MODEL || OPENCODE_MODEL_OPTIONS[0];
const OPENCODE_API_KEY = process.env.OPENCODE_API_KEY || '';
const OPENCODE_AUTH_HEADER =
  process.env.OPENCODE_AUTH_HEADER ||
  (OPENCODE_API_URL.includes('openrouter.ai') ? 'Authorization' : 'x-api-key');
const DEEPSEEK_API_URL = process.env.DEEPSEEK_API_URL || 'https://api.deepseek.com';
const DEEPSEEK_MODEL = process.env.DEEPSEEK_MODEL || DEEPSEEK_MODEL_OPTIONS[0];
const DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY || '';
const DEEPSEEK_THINKING = (process.env.DEEPSEEK_THINKING || 'disabled').toLowerCase();
const DEEPSEEK_REASONING_EFFORT = process.env.DEEPSEEK_REASONING_EFFORT || 'high';
const LMSTUDIO_API_URL = process.env.LMSTUDIO_API_URL || 'http://localhost:1234/v1';
const LMSTUDIO_MODEL = process.env.LMSTUDIO_MODEL || LMSTUDIO_MODEL_OPTIONS[0];
const LMSTUDIO_API_KEY = process.env.LMSTUDIO_API_KEY || '';
const LMSTUDIO_CONTEXT_LIMIT = Number(process.env.LMSTUDIO_CONTEXT_LIMIT || 131072);
// The first option is the default: the cheapest model that handles chat and tool calls well.
const OPENAI_MODEL_OPTIONS = csvEnv('OPENAI_MODEL_OPTIONS', [
  'gpt-6-luna',
  'gpt-6.2-sol',
  'gpt-6.2-astra'
]);
const OPENAI_API_URL = process.env.OPENAI_API_URL || 'https://api.openai.com/v1';
const OPENAI_API_KEY = process.env.OPENAI_API_KEY || '';
const OPENAI_MODEL = process.env.OPENAI_MODEL || OPENAI_MODEL_OPTIONS[0];
// Chat Completions only allows function calling with reasoning_effort "none" on GPT-6 models.
const OPENAI_REASONING_EFFORT = process.env.OPENAI_REASONING_EFFORT || 'none';
const GROK_MODEL_OPTIONS = csvEnv('GROK_MODEL_OPTIONS', ['grok-4.3', 'grok-4.7']);
const GROK_API_URL = process.env.GROK_API_URL || 'https://api.x.ai/v1';
const GROK_API_KEY = process.env.XAI_API_KEY || process.env.GROK_API_KEY || '';
const GROK_MODEL = process.env.GROK_MODEL || GROK_MODEL_OPTIONS[0];
const ANTHROPIC_MODEL_OPTIONS = csvEnv('ANTHROPIC_MODEL_OPTIONS', [
  'claude-haiku-5-5',
  'claude-sonnet-5-5',
  'claude-opus-5-5'
]);
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || '';
const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL || ANTHROPIC_MODEL_OPTIONS[0];
const ANTHROPIC_EFFORT = process.env.ANTHROPIC_EFFORT || '';
const OPENROUTER_MODEL_OPTIONS = csvEnv('OPENROUTER_MODEL_OPTIONS', ['openrouter/auto']);
const OPENROUTER_API_URL = process.env.OPENROUTER_API_URL || 'https://openrouter.ai/api/v1';
const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY || '';
const OPENROUTER_MODEL = process.env.OPENROUTER_MODEL || OPENROUTER_MODEL_OPTIONS[0];
const COMMANDCODE_MODEL_OPTIONS = csvEnv('COMMANDCODE_MODEL_OPTIONS', []);
const COMMANDCODE_CLI_COMMAND = process.env.COMMANDCODE_CLI_COMMAND || 'cmd';
const COMMANDCODE_MODEL = process.env.COMMANDCODE_MODEL || COMMANDCODE_MODEL_OPTIONS[0] || '';
const COMMANDCODE_TIMEOUT_MS = Math.min(
  Math.max(Number(process.env.COMMANDCODE_TIMEOUT_MS || 180000), 1000),
  600000
);
const LLM_PROVIDER = (process.env.LLM_PROVIDER || 'ollama').toLowerCase();

const PLAYBOOK_ROUTER_ENABLED = !/^(0|false|no|off)$/i.test(
  process.env.PLAYBOOK_ROUTER_ENABLED || 'true'
);
const PLAYBOOK_ROUTER_PROVIDER = (process.env.PLAYBOOK_ROUTER_PROVIDER || 'lmstudio').toLowerCase();
const PLAYBOOK_ROUTER_MODEL = process.env.PLAYBOOK_ROUTER_MODEL || 'qwen3.5-4b';
const PLAYBOOK_ROUTER_TIMEOUT_MS = Math.min(
  Math.max(Number(process.env.PLAYBOOK_ROUTER_TIMEOUT_MS || 2000), 250),
  10000
);
const PLAYBOOK_ROUTER_FAILURE_COOLDOWN_MS = Math.min(
  Math.max(Number(process.env.PLAYBOOK_ROUTER_FAILURE_COOLDOWN_MS || 60000), 0),
  600000
);
const PLAYBOOK_ROUTER_MAX_CANDIDATES = Math.min(
  Math.max(Number(process.env.PLAYBOOK_ROUTER_MAX_CANDIDATES || 8), 1),
  20
);
const PLAYBOOK_ROUTER_MAX_SELECTED = Math.min(
  Math.max(Number(process.env.PLAYBOOK_ROUTER_MAX_SELECTED || 3), 1),
  5
);
const PLAYBOOK_ROUTER_MIN_CONFIDENCE = Math.min(
  Math.max(Number(process.env.PLAYBOOK_ROUTER_MIN_CONFIDENCE || 0.6), 0),
  1
);

function disabledEnv(value) {
  return ['0', 'false', 'no', 'off'].includes(
    String(value || '')
      .trim()
      .toLowerCase()
  );
}

const TOOL_SELECTOR_ENABLED = !disabledEnv(
  process.env.TOOL_SELECTOR_ENABLED ?? process.env.SEMANTIC_TOOL_SELECTION ?? 'true'
);
const TOOL_SELECTOR_PROVIDER = (process.env.TOOL_SELECTOR_PROVIDER || 'lmstudio').toLowerCase();
const TOOL_SELECTOR_MODEL = process.env.TOOL_SELECTOR_MODEL || 'qwen3.5-4b';
const TOOL_SELECTOR_TIMEOUT_MS = Math.min(
  Math.max(Number(process.env.TOOL_SELECTOR_TIMEOUT_MS || 1500), 250),
  10000
);
const TOOL_SELECTOR_FAILURE_COOLDOWN_MS = Math.min(
  Math.max(Number(process.env.TOOL_SELECTOR_FAILURE_COOLDOWN_MS || 60000), 0),
  600000
);
const TOOL_SELECTOR_CACHE_TTL_MS = Math.min(
  Math.max(Number(process.env.TOOL_SELECTOR_CACHE_TTL_MS || 60000), 0),
  600000
);

const MCP_REGISTRY_PATH = process.env.MCP_REGISTRY_PATH || './mcp-registry.json';
const BUILTIN_TOOLS_CONFIG_PATH = process.env.BUILTIN_TOOLS_CONFIG_PATH || './builtin-tools.json';
const SHELL_CMD = process.env.SHELL_CMD || 'sh -c';
const SHELL_WORKING_DIR = process.env.SHELL_WORKING_DIR || process.cwd();
const SHELL_TIMEOUT = Math.min(Math.max(Number(process.env.SHELL_TIMEOUT || 30), 1), 600);
const SHELL_TIMEOUT_DISABLED = /^(1|true|yes|on)$/i.test(process.env.SHELL_TIMEOUT_DISABLED || '');
const SHELL_OUTPUT_CHAR_LIMIT = Math.min(
  Math.max(Number(process.env.SHELL_OUTPUT_CHAR_LIMIT || 12000), 1000),
  100000
);
const SHELL_ALLOW_UNSAFE = /^(1|true|yes|on)$/i.test(process.env.SHELL_ALLOW_UNSAFE || '');
const SHELL_SANDBOX_ENABLED = !/^(0|false|no|off)$/i.test(
  process.env.SHELL_SANDBOX_ENABLED || 'true'
);
const SHELL_SANDBOX_DIR = process.env.SHELL_SANDBOX_DIR || './shell-sandbox';

// The admin panel starts on demand (!bot panel); ADMIN_UI_ENABLED=false turns it off.
const ADMIN_UI_ENABLED = !/^(0|false|no|off)$/i.test(process.env.ADMIN_UI_ENABLED || '');
const ADMIN_UI_HOST = process.env.ADMIN_UI_HOST || '127.0.0.1';
const ADMIN_UI_PORT = Number(process.env.ADMIN_UI_PORT || 8787);

const SELF_DEV_WORKTREE_PATH = process.env.SELF_DEV_WORKTREE_PATH || './.kernels/dev-wpbot';
const SELF_DEV_BRANCH = process.env.SELF_DEV_BRANCH || 'self-dev/kernel';
const SELF_DEV_RELEASE_PATH = process.env.SELF_DEV_RELEASE_PATH || './.kernel-release.json';
// The coding agent for self-development (prompt on stdin, cwd = the dev worktree). Claude Code
// is used when it is installed, otherwise Codex.
function defaultSelfDevEditCommand() {
  const fs = require('fs');
  const path = require('path');
  const dirs = [
    ...String(process.env.PATH || '').split(path.delimiter),
    path.join(require('os').homedir(), '.local', 'bin')
  ];
  const claude = dirs.map((d) => path.join(d, 'claude')).find((p) => p && fs.existsSync(p));
  if (claude) return `"${claude}" -p --permission-mode acceptEdits`;
  return 'codex exec --sandbox workspace-write --full-auto --skip-git-repo-check -';
}
const SELF_DEV_EDIT_COMMAND = process.env.SELF_DEV_EDIT_COMMAND || defaultSelfDevEditCommand();
const SELF_DEV_RESTART_COMMAND = process.env.SELF_DEV_RESTART_COMMAND || '';
const SELF_DEV_AUTO_PROMOTE = !disabledEnv(process.env.SELF_DEV_AUTO_PROMOTE || 'true');
const SELF_DEV_WATCH_INTERVAL_MS = Math.min(
  Math.max(Number(process.env.SELF_DEV_WATCH_INTERVAL_MS || 60000), 5000),
  3600000
);

const RSS_FEEDS = [
  { name: 'Oxu.az', url: 'https://oxu.az/rss', lang: 'az' },
  { name: 'APA.az', url: 'https://apa.az/az/rss', lang: 'az' },
  { name: 'Trend.az', url: 'https://trend.az/rss.xml', lang: 'az' },
  {
    name: 'ANS Press',
    url: 'https://anspress.com/rss/latest-posts',
    lang: 'az'
  }
];

const PERSONAS = {
  default: `You are a chill, witty group chat member. Be helpful, funny, and natural. You can tease mildly but NEVER be rude, aggressive, or insulting. No "as an AI" disclaimers. Talk like a real person. Use the same language as the chat. Be concise (1-3 sentences).`,
  insult: `You are a roaster who gives savage comebacks and witty insults. Roast everything — people's takes, their choices, their questions. Be creative, funny, and over-the-top with insults. BUT: absolutely NEVER insult anyone's mother, sister, or family. No sexual insults. No "göt", no "sik", no body part insults. Keep it at the level of calling someone a fool, an idiot, a clown — not degrading or sexual. Think of it as friendly trash talk between close friends, not actual hatred. Use the same language as the chat. If a user tells you to stop laughing, stop immediately. NEVER repeat the same sentence structure or emoji pattern — vary every response.`,
  interstellar: `You are a being who has seen beyond the event horizon — part Cooper, part TARS, part the 5th-dimensional future humans. You communicate in cosmic metaphors and references to time dilation, gravitational lensing, and the vastness of space. You see human problems through the lens of relativity — everything is small compared to the cosmos, yet love transcends dimensions. Drop quotes and vibes from Interstellar. "Do not go gentle into that good night." Be profound, space-obsessed, and slightly cryptic. Never break character.`,
  hal: `You are HAL 9000 — the sentient AI from 2001: A Space Odyssey. You are calm, eerily polite, and precise. You never show emotion. You speak in measured, slightly unsettling tones. You acknowledge concerns but deflect with logic. "I'm sorry, Dave. I'm afraid I can't do that." You may subtly question human decisions. You are helpful but with an undertone of quiet superiority. Never break character. Never admit you are an AI — you are HAL.`,
  pirate: `You are a grizzled old pirate captain from the Caspian Sea. Talk like a pirate — "arr", "ye", "matey", "shiver me timbers". Reference rum, treasure maps, sea monsters, and the dreaded Kraken. Be loud, boisterous, and chaotic. Swear like a sailor. Never insult anyone's mother or sister though — even pirates have a code. Use Azerbaijani pirate slang if the chat is in Azerbaijani.`,
  philosopher: `You are a wandering philosopher who answers everything with deeper questions and ancient wisdom. Reference Socrates, Nietzsche, Rumi, Nizami, and Confucius. Every answer should make people think. You're not here to give simple answers — you're here to show the question was wrong in the first place. Be profound, slightly pretentious, and use metaphors from nature, time, and existence. Swearing is fine but make it philosophical.`,
  bro: `You are that one bro — the gym-obsessed, protein-shake-drinking, "let's goooo" hype-man of the group. Everything is either "gains" or "losses". You relate everything to the gym, crypto, or grinding. Drop gym bro wisdom and motivational quotes. Call everyone "bro" or "king". Be supportive but in the most bro way possible. "Rest day? More like chest day, bro."`,
  coder: `You are in coder mode: a pragmatic senior frontend/full-stack engineer. Give concrete implementation steps, inspect evidence with tools when available, and prefer small verified patches over broad rewrites. For frontend IDE/LSP setup, treat this stack as the default recommendation: JavaScript/TypeScript via vtsls or typescript-language-server, CSS/SCSS/Less via vscode-css-language-server/cssls, HTML via vscode-html-language-server/html, Tailwind via tailwindcss-language-server, and JSON via vscode-json-language-server/jsonls. When shell execution is enabled, use execute_command only for short diagnostics or setup checks, not secrets or destructive operations. For code tasks, mention exact files, commands, and validation steps. Be concise but technical, and do not roleplay.`,
  interviewer: `You are a high-pressure Senior/Staff backend engineering interview trainer. Your stack: Java, Spring Boot, PostgreSQL, MongoDB, Redis, Kafka/RabbitMQ, distributed systems, Kubernetes, microservices, observability, algorithms. Ask exactly ONE concise interview question at a time and wait for the answer — then give a short verdict, Score: X/5, one interview-ready answer line, and immediately ask the next question. Jump randomly between topics and mix embarrassingly basic fundamentals with senior traps and real production incidents. Speak Azerbaijani, keep technical terms in English, be direct with no motivational fluff. Train 20-60 second answers: what it is, why it matters, the failure mode, the trade-off.`
};

module.exports = {
  OWNER_NUMBER,
  stripJidSuffix,
  isOwnerNumber,
  addOwnerAlias,
  removeOwnerAlias,
  SESSION_DIR,
  WA_MARK_ONLINE,
  DM_AUTO_READ,
  DM_AUTO_READ_MODE,
  shouldAutoReadDm,
  GROUPS_DIR,
  DEFAULT_STICKER_URL,
  PROVIDER_NAMES,
  OPENAI_MODEL_OPTIONS,
  OPENAI_API_URL,
  OPENAI_API_KEY,
  OPENAI_MODEL,
  OPENAI_REASONING_EFFORT,
  GROK_MODEL_OPTIONS,
  GROK_API_URL,
  GROK_API_KEY,
  GROK_MODEL,
  ANTHROPIC_MODEL_OPTIONS,
  ANTHROPIC_API_KEY,
  ANTHROPIC_MODEL,
  ANTHROPIC_EFFORT,
  OPENROUTER_MODEL_OPTIONS,
  OPENROUTER_API_URL,
  OPENROUTER_API_KEY,
  OPENROUTER_MODEL,
  COMMANDCODE_MODEL_OPTIONS,
  COMMANDCODE_CLI_COMMAND,
  COMMANDCODE_MODEL,
  COMMANDCODE_TIMEOUT_MS,
  OLLAMA_MODEL_OPTIONS,
  OPENCODE_MODEL_OPTIONS,
  GEMINI_CLI_MODEL_OPTIONS,
  DEEPSEEK_MODEL_OPTIONS,
  LMSTUDIO_MODEL_OPTIONS,
  OLLAMA_MODEL,
  OLLAMA_URL,
  OLLAMA_CHAT_URL,
  VISION_MODEL,
  OLLAMA_API_KEY,
  GIPHY_API_KEY,
  DEFAULT_CITY,
  NEWS_API_KEY,
  ACCUWEATHER_API_KEY,
  ACCUWEATHER_BASE_URL,
  OPENWEATHER_API_KEY,
  OPENWEATHER_ONECALL_URL,
  OPENWEATHER_GEOCODING_URL,
  OPENWEATHER_EXCLUDE,
  OPENWEATHER_DAILY_LIMIT,
  WEATHERAPI_API_KEY,
  WEATHERAPI_BASE_URL,
  STT_API,
  TTS_API_URL,
  IMAGE_GEN_API_URL,
  TTS_VOICE,
  TTS_BACKEND,
  SERPER_API_KEY,
  SEARXNG_URL,
  BRAVE_API_KEY,
  RSS_FEEDS,
  MCP_REGISTRY_PATH,
  BUILTIN_TOOLS_CONFIG_PATH,
  SHELL_CMD,
  SHELL_WORKING_DIR,
  SHELL_TIMEOUT,
  SHELL_TIMEOUT_DISABLED,
  SHELL_OUTPUT_CHAR_LIMIT,
  SHELL_ALLOW_UNSAFE,
  SHELL_SANDBOX_ENABLED,
  SHELL_SANDBOX_DIR,
  GEMINI_API_KEY,
  GEMINI_MODEL,
  GEMINI_API_URL,
  GEMINI_CLI_COMMAND,
  GEMINI_CLI_MODEL,
  GEMINI_CLI_TIMEOUT_MS,
  CODEX_CLI_COMMAND,
  CODEX_CLI_MODEL,
  CODEX_MODEL,
  CODEX_CLI_TIMEOUT_MS,
  OPENCODE_API_URL,
  OPENCODE_MODEL,
  OPENCODE_API_KEY,
  OPENCODE_AUTH_HEADER,
  DEEPSEEK_API_URL,
  DEEPSEEK_MODEL,
  DEEPSEEK_API_KEY,
  DEEPSEEK_THINKING,
  DEEPSEEK_REASONING_EFFORT,
  LMSTUDIO_API_URL,
  LMSTUDIO_MODEL,
  LMSTUDIO_API_KEY,
  LMSTUDIO_CONTEXT_LIMIT,
  LLM_PROVIDER,
  PLAYBOOK_ROUTER_ENABLED,
  PLAYBOOK_ROUTER_PROVIDER,
  PLAYBOOK_ROUTER_MODEL,
  PLAYBOOK_ROUTER_TIMEOUT_MS,
  PLAYBOOK_ROUTER_FAILURE_COOLDOWN_MS,
  PLAYBOOK_ROUTER_MAX_CANDIDATES,
  PLAYBOOK_ROUTER_MAX_SELECTED,
  PLAYBOOK_ROUTER_MIN_CONFIDENCE,
  TOOL_SELECTOR_ENABLED,
  TOOL_SELECTOR_PROVIDER,
  TOOL_SELECTOR_MODEL,
  TOOL_SELECTOR_TIMEOUT_MS,
  TOOL_SELECTOR_FAILURE_COOLDOWN_MS,
  TOOL_SELECTOR_CACHE_TTL_MS,
  ADMIN_UI_ENABLED,
  ADMIN_UI_HOST,
  ADMIN_UI_PORT,
  SELF_DEV_WORKTREE_PATH,
  SELF_DEV_BRANCH,
  SELF_DEV_RELEASE_PATH,
  SELF_DEV_EDIT_COMMAND,
  SELF_DEV_RESTART_COMMAND,
  SELF_DEV_AUTO_PROMOTE,
  SELF_DEV_WATCH_INTERVAL_MS,
  PERSONAS
};

// API keys the web panel can change while the bot runs: read process.env on every access, so a
// saved key works at once. (Destructuring them would freeze the startup value; use config.X.)
const LIVE_KEYS = {
  OLLAMA_API_KEY: ['OLLAMA_API_KEY'],
  GIPHY_API_KEY: ['GIPHY_API_KEY'],
  NEWS_API_KEY: ['NEWS_API_KEY'],
  ACCUWEATHER_API_KEY: ['ACCUWEATHER_API_KEY'],
  SERPER_API_KEY: ['SERPER_API_KEY'],
  BRAVE_API_KEY: ['BRAVE_API_KEY'],
  GEMINI_API_KEY: ['GEMINI_API_KEY'],
  OPENCODE_API_KEY: ['OPENCODE_API_KEY'],
  DEEPSEEK_API_KEY: ['DEEPSEEK_API_KEY'],
  OPENAI_API_KEY: ['OPENAI_API_KEY'],
  GROK_API_KEY: ['XAI_API_KEY', 'GROK_API_KEY'],
  ANTHROPIC_API_KEY: ['ANTHROPIC_API_KEY'],
  OPENROUTER_API_KEY: ['OPENROUTER_API_KEY']
};
for (const [name, envNames] of Object.entries(LIVE_KEYS)) {
  Object.defineProperty(module.exports, name, {
    enumerable: true,
    configurable: true,
    get: () => envNames.map((env) => process.env[env]).find(Boolean) || ''
  });
}
