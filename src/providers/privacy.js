// Data-privacy gate for LLM providers.
//
// LLM_PRIVACY decides which providers may receive chat data:
//   zdr          only providers that keep nothing (zero data retention) or run locally
//   no_training  (default) only providers that promise not to train on your data
//   off          no check
//
// Policies below summarise each provider's own published terms (checked 2026-12). They can
// change; when you have a better agreement (paid tier, ZDR contract, opted out of training)
// declare it with LLM_PRIVACY_TRUST, e.g. "openai:zdr,gemini:no_training". To accept a
// provider despite its policy: LLM_PRIVACY_ALLOW=deepseek.
const config = require('../config');

const LEVELS = ['zdr', 'no_training', 'off'];
const DEFAULT_LEVEL = 'no_training';

const LEVEL_TEXT = {
  zdr: 'zero data retention',
  no_training: 'no training on your data',
  off: 'off'
};

function csv(value) {
  return String(value || '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

function truthy(value) {
  return /^(1|true|yes|on)$/i.test(String(value || '').trim());
}

function privacyLevel() {
  const level = String(process.env.LLM_PRIVACY || DEFAULT_LEVEL)
    .trim()
    .toLowerCase()
    .replace(/[-\s]/g, '_');
  return LEVELS.includes(level) ? level : DEFAULT_LEVEL;
}

function isLocalUrl(url) {
  try {
    const host = new URL(url).hostname;
    return (
      ['localhost', '127.0.0.1', '::1', '[::1]'].includes(host) ||
      /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) ||
      host.endsWith('.local')
    );
  } catch {
    return false;
  }
}

const LOCAL = { trains: false, zdr: true, note: 'runs on your own machine' };
const UNKNOWN = { trains: 'maybe', zdr: false, note: 'unknown endpoint; no data policy known' };

// OpenCode Zen: free and stealth models may use prompts to improve the model.
const OPENCODE_MAY_TRAIN = /(big-pickle|stealth|supernova|-free$|:free$)/i;

const POLICIES = {
  ollama: () => ({
    trains: false,
    zdr: true,
    note: 'Ollama Cloud does not store, log or train on prompts'
  }),
  lmstudio: () => (isLocalUrl(config.LMSTUDIO_API_URL) ? LOCAL : UNKNOWN),
  openai: () => ({
    trains: false,
    zdr: false,
    note: 'API data is not used for training; kept up to 30 days for abuse checks (ZDR needs OpenAI approval)'
  }),
  anthropic: () => ({
    trains: false,
    zdr: false,
    note: 'API data is not used for training; deleted within 30 days (ZDR needs an Anthropic agreement)'
  }),
  grok: () => ({
    trains: false,
    zdr: false,
    note: 'xAI API data is not used for training; kept 30 days unless ZDR is enabled for your team'
  }),
  openrouter: (model, level) => ({
    trains: false,
    zdr: level === 'zdr',
    note:
      level === 'zdr'
        ? 'routed only to zero-data-retention endpoints (provider.zdr=true)'
        : 'routed only to providers that do not collect data (provider.data_collection=deny)'
  }),
  opencode: (model) => {
    if (isLocalUrl(config.OPENCODE_API_URL)) return LOCAL;
    if (!/opencode\.ai/.test(config.OPENCODE_API_URL)) return UNKNOWN;
    if (OPENCODE_MAY_TRAIN.test(model || '')) {
      return {
        trains: 'maybe',
        zdr: false,
        note: 'free/stealth OpenCode Zen model: prompts may be used to improve it'
      };
    }
    return {
      trains: false,
      zdr: true,
      note: 'OpenCode Zen: providers keep no data and do not train'
    };
  },
  deepseek: () => ({
    trains: 'maybe',
    zdr: false,
    note: 'DeepSeek makes no no-training promise for the API and stores data in China'
  }),
  gemini: () =>
    truthy(process.env.GEMINI_PAID_TIER)
      ? {
          trains: false,
          zdr: false,
          note: 'paid Gemini API: prompts are not used to improve Google products'
        }
      : {
          trains: true,
          zdr: false,
          note: 'free Gemini API: Google uses prompts to improve its products (set GEMINI_PAID_TIER=true once billing is on)'
        },
  gemini_cli: () => ({
    trains: 'maybe',
    zdr: false,
    note: 'depends on the CLI login: a free Google login may use prompts for training'
  }),
  codex: () => ({
    trains: 'maybe',
    zdr: false,
    note: 'with a ChatGPT login, training follows your ChatGPT data controls'
  }),
  commandcode: () => ({
    trains: false,
    zdr: false,
    note: 'Command Code says it never trains on your data; no ZDR statement for its model providers'
  })
};

function trustedClaims() {
  const claims = {};
  for (const item of csv(process.env.LLM_PRIVACY_TRUST)) {
    const [provider, claim] = item.split(':');
    if (provider && ['zdr', 'no_training'].includes(claim)) claims[provider] = claim;
  }
  return claims;
}

function providerPolicy(provider, model, level = privacyLevel()) {
  const name = String(provider || '').toLowerCase();
  const base = (POLICIES[name] || (() => UNKNOWN))(model, level);
  const claim = trustedClaims()[name];
  if (claim === 'zdr') return { ...base, trains: false, zdr: true, trusted: true };
  if (claim === 'no_training') return { ...base, trains: false, trusted: true };
  return base;
}

function meets(policy, level) {
  if (level === 'off') return true;
  if (level === 'zdr') return policy.zdr === true;
  return policy.trains === false;
}

/** { allowed, reason, policy } for sending chat data to provider/model. */
function evaluateProvider(provider, model, level = privacyLevel()) {
  const name = String(provider || '').toLowerCase();
  const policy = providerPolicy(name, model, level);
  if (meets(policy, level)) return { allowed: true, policy };
  if (csv(process.env.LLM_PRIVACY_ALLOW).includes(name)) {
    return { allowed: true, policy, overridden: true };
  }
  return {
    allowed: false,
    policy,
    reason: `${name}${model ? ` (${model})` : ''}: ${policy.note}`
  };
}

function blockedMessage(reasons, level = privacyLevel()) {
  return [
    `🔒 I won't send this chat to that AI provider: the privacy setting requires ${LEVEL_TEXT[level]}.`,
    ...reasons.map((reason) => `• ${reason}`),
    'Owner can change it in DM: !bot privacy (e.g. !bot privacy allow deepseek).'
  ].join('\n');
}

function privacyBlockedError(reasons) {
  const err = new Error(blockedMessage(reasons));
  err.privacyBlocked = true;
  return err;
}

function listSetting(key) {
  return csv(process.env[key]);
}

/** Status lines for every provider at the current level. */
function describePrivacy(providers, modelFor = () => undefined) {
  const level = privacyLevel();
  const lines = [`🔒 AI privacy: ${level} (${LEVEL_TEXT[level]})`];
  for (const provider of providers) {
    const model = modelFor(provider);
    const verdict = evaluateProvider(provider, model, level);
    const mark = !verdict.allowed ? '⛔' : verdict.overridden ? '⚠️' : '✅';
    const extra = verdict.overridden
      ? ' (allowed by owner)'
      : verdict.policy.trusted
        ? ' (trusted by owner)'
        : '';
    lines.push(`${mark} ${provider}${model ? ` (${model})` : ''}: ${verdict.policy.note}${extra}`);
  }
  return lines.join('\n');
}

module.exports = {
  LEVELS,
  listSetting,
  describePrivacy,
  LEVEL_TEXT,
  privacyLevel,
  providerPolicy,
  evaluateProvider,
  blockedMessage,
  privacyBlockedError,
  isLocalUrl
};
