// Bot-wide settings for the admin panel. Secrets are write-only: reads report only set / not set.
const { saveEnvValues } = require('../feeds/env-file');
const {
  LEVELS,
  LEVEL_TEXT,
  privacyLevel,
  listSetting,
  evaluateProvider
} = require('../providers/privacy');
const { PROVIDER_KEYS, PROVIDER_LABELS, SETTABLE_KEYS } = require('../setup/catalog');
const { cloudflaredInstalled, cloudflareTunnelPossible } = require('../setup/cloudflared');
const { KNOWN: CHANNELS, enabledChannels } = require('../channels');

function accessHelpers() {
  // Lazy: access.js pulls in the server, which requires this file.
  return require('./access');
}

const MAX_KEY_LENGTH = 512;

function isConfigured(key) {
  if (key === 'XAI_API_KEY') return Boolean(process.env.XAI_API_KEY || process.env.GROK_API_KEY);
  return Boolean(process.env[key]);
}

function currentProvider() {
  return String(process.env.LLM_PROVIDER || 'ollama').toLowerCase();
}

function readSettings() {
  const level = privacyLevel();
  return {
    provider: currentProvider(),
    providers: Object.keys(PROVIDER_KEYS).map((name) => {
      const verdict = evaluateProvider(name, undefined, level);
      return {
        name,
        label: PROVIDER_LABELS[name] || name,
        keys: PROVIDER_KEYS[name],
        ready: PROVIDER_KEYS[name].every(isConfigured),
        privacyAllowed: verdict.allowed,
        privacyNote: verdict.policy.note
      };
    }),
    privacy: {
      level,
      levels: LEVELS.map((value) => ({ value, label: LEVEL_TEXT[value] })),
      allow: listSetting('LLM_PRIVACY_ALLOW'),
      trust: listSetting('LLM_PRIVACY_TRUST')
    },
    keys: Object.entries(SETTABLE_KEYS).map(([key, label]) => ({
      key,
      label,
      set: isConfigured(key)
    })),
    access: {
      modes: accessHelpers().accessModes(),
      options: accessHelpers().MODES,
      cloudflared: cloudflaredInstalled(),
      cloudflare: cloudflareTunnelPossible(),
      tailscale: require('./tailscale').tailscaleReady()
    },
    channels: {
      enabled: enabledChannels(),
      options: CHANNELS,
      whatsappOwner: Boolean(process.env.OWNER_NUMBER),
      telegram: require('../channels/telegram').telegramStatus()
    }
  };
}

function cleanList(value, pattern) {
  const items = Array.isArray(value) ? value : String(value || '').split(',');
  const out = items.map((item) => String(item).trim().toLowerCase()).filter(Boolean);
  for (const item of out) {
    if (!pattern.test(item)) throw new Error(`Invalid entry: ${item}`);
  }
  return [...new Set(out)].join(',');
}

function collectKeyUpdates(keys, updates) {
  for (const [key, raw] of Object.entries(keys || {})) {
    if (!SETTABLE_KEYS[key]) throw new Error(`Unknown key: ${key}`);
    const value = String(raw ?? '').trim();
    if (!value) continue; // blank = keep the current value
    if (value.length > MAX_KEY_LENGTH || /[\s"'`\\]/.test(value)) {
      throw new Error(`${SETTABLE_KEYS[key]} key looks wrong`);
    }
    updates[key] = value;
  }
}

/**
 * Applies a settings patch. Privacy and API keys work at once (config reads keys live);
 * provider, channel, access and the Telegram token are saved to .env and need a restart.
 */
function updateSettings(patch = {}) {
  const updates = {};
  const providerNames = Object.keys(PROVIDER_KEYS);
  if (patch.provider !== undefined) {
    const provider = String(patch.provider).toLowerCase();
    if (!providerNames.includes(provider)) throw new Error('Unknown provider');
    updates.LLM_PROVIDER = provider;
  }
  if (patch.privacy?.level !== undefined) {
    if (!LEVELS.includes(patch.privacy.level)) throw new Error('Unknown privacy level');
    updates.LLM_PRIVACY = patch.privacy.level;
  }
  if (patch.privacy?.allow !== undefined) {
    updates.LLM_PRIVACY_ALLOW = cleanList(patch.privacy.allow, /^[a-z_]+$/);
  }
  if (patch.privacy?.trust !== undefined) {
    updates.LLM_PRIVACY_TRUST = cleanList(patch.privacy.trust, /^[a-z_]+:(zdr|no_training)$/);
  }
  if (patch.access?.modes !== undefined) {
    const wanted = (Array.isArray(patch.access.modes) ? patch.access.modes : [patch.access.modes])
      .map((m) => String(m).toLowerCase())
      .filter(Boolean);
    if (!wanted.length || wanted.some((m) => !accessHelpers().MODES.includes(m))) {
      throw new Error('Unknown access mode');
    }
    updates.ADMIN_UI_ACCESS = [...new Set(wanted)].join(',');
  }
  if (patch.channels !== undefined) {
    const wanted = (Array.isArray(patch.channels) ? patch.channels : []).map((c) =>
      String(c).toLowerCase()
    );
    if (wanted.some((c) => !CHANNELS.includes(c))) throw new Error('Unknown channel');
    if (!wanted.includes('web')) wanted.push('web'); // the panel chat always stays on
    updates.BOT_CHANNELS = CHANNELS.filter((c) => wanted.includes(c)).join(',');
  }
  collectKeyUpdates(patch.keys, updates);

  const changed = Object.keys(updates);
  if (changed.length) saveEnvValues(updates);
  const restartRequired = changed.some((key) =>
    ['LLM_PROVIDER', 'BOT_CHANNELS', 'ADMIN_UI_ACCESS', 'TELEGRAM_BOT_TOKEN'].includes(key)
  );
  return { ok: true, changed, restartRequired, settings: readSettings() };
}

module.exports = { readSettings, updateSettings, cloudflaredInstalled };
