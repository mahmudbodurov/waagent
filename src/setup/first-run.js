/**
 * First run (no channel configured yet): instead of exiting, the bot serves a one-time setup page
 * (through a Cloudflare quick tunnel when cloudflared is installed, else on the LAN / this
 * computer) and prints its link in the terminal. The page saves the owner number, provider
 * and API key to .env; startup then continues and the terminal shows the WhatsApp QR code.
 *
 * Loaded before src/config.js, so it must not require config (directly or indirectly).
 */
const { createSetupLink, describeLinkReach } = require('../feeds/setup-server');
const { saveEnvValues } = require('../feeds/env-file');
const { PROVIDER_KEYS, PROVIDER_LABELS } = require('./catalog');
const { cloudflareTunnelPossible } = require('./cloudflared');

const SETUP_TTL_MS = 30 * 60 * 1000;
// Providers that work without sending chats to a service that may train on them (default privacy).
const NO_TRAINING_DEFAULT = ['ollama', 'openai', 'anthropic', 'grok', 'openrouter', 'lmstudio'];

function normalizeOwner(raw) {
  const value = String(raw || '')
    .trim()
    .replace(/[\s+\-()]/g, '');
  if (/^\d{6,20}$/.test(value)) return `${value}@s.whatsapp.net`;
  if (/^\d{6,20}@(s\.whatsapp\.net|lid)$/.test(value)) return value;
  return null;
}

function formHtml({ escapeHtml }) {
  const options = Object.keys(PROVIDER_KEYS)
    .map((name) => {
      const keys = PROVIDER_KEYS[name];
      const hint = keys.length ? '' : ' — no key, local app/CLI';
      return `<option value="${escapeHtml(name)}">${escapeHtml(PROVIDER_LABELS[name] + hint)}</option>`;
    })
    .join('');
  return `<p>Set up your bot. Everything stays on this computer, in <code>.env</code>.
You can always chat with it in the web panel; WhatsApp and Telegram are optional.</p>
<fieldset style="border:1px solid #ddd;border-radius:8px;padding:10px 12px">
<legend>Also connect</legend>
<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="wa" value="1" style="width:auto"> WhatsApp (scan a QR code in the terminal)</label>
<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="tg" value="1" style="width:auto"> Telegram (bot token from @BotFather)</label>
</fieldset>
<label for="owner">Your WhatsApp number (with country code), if WhatsApp</label>
<input id="owner" name="owner" type="tel" inputmode="numeric" placeholder="994501234567">
<label for="telegram_token">Telegram bot token, if Telegram</label>
<input id="telegram_token" name="telegram_token" type="password" autocomplete="off" spellcheck="false" placeholder="123456:ABC…">
<label for="provider">AI provider</label>
<select id="provider" name="provider" style="width:100%;padding:10px;border-radius:8px">${options}</select>
<label for="api_key">API key for that provider</label>
<input id="api_key" name="api_key" type="password" autocomplete="off" spellcheck="false"
  placeholder="Leave empty for local providers">
<p class="hint"><small>Privacy is on by default: providers that may train on your chats
(DeepSeek, free Gemini, CLI logins) are refused until you change it later in the panel or with
<code>!bot privacy</code>. Recommended: ${NO_TRAINING_DEFAULT.map((p) => escapeHtml(PROVIDER_LABELS[p])).join(', ')}.</small></p>`;
}

const TELEGRAM_TOKEN_RE = /^\d{5,15}:[A-Za-z0-9_-]{30,64}$/;

/** Validates the form and returns the .env values to save. Throws with a user-facing message. */
function setupValues(fields, env = process.env) {
  const wantsTelegram = Boolean(fields.tg);
  // Older forms / scripts send only an owner number: that means WhatsApp.
  const wantsWhatsApp = Boolean(fields.wa) || (!fields.tg && Boolean(fields.owner));
  const values = {};
  if (wantsWhatsApp) {
    const owner = normalizeOwner(fields.owner);
    if (!owner) throw new Error('Enter your WhatsApp number with country code, digits only.');
    values.OWNER_NUMBER = owner;
  }
  if (wantsTelegram) {
    const token = String(fields.telegram_token || '').trim();
    if (!TELEGRAM_TOKEN_RE.test(token)) {
      throw new Error('Paste the Telegram bot token from @BotFather (looks like 123456:ABC…).');
    }
    values.TELEGRAM_BOT_TOKEN = token;
  }
  values.BOT_CHANNELS = [wantsWhatsApp && 'whatsapp', wantsTelegram && 'telegram', 'web']
    .filter(Boolean)
    .join(',');
  const provider = String(fields.provider || '').toLowerCase();
  if (!PROVIDER_KEYS[provider]) throw new Error('Choose an AI provider.');
  values.LLM_PROVIDER = provider;
  const [keyName] = PROVIDER_KEYS[provider];
  const key = String(fields.api_key || '').trim();
  if (keyName && key) {
    if (key.length > 512 || /\s/.test(key)) throw new Error('That API key looks wrong.');
    values[keyName] = key;
  } else if (keyName && !env[keyName]) {
    throw new Error(`${PROVIDER_LABELS[provider]} needs an API key.`);
  }
  return values;
}

/** Resolves once the owner has submitted the setup page and .env is saved. */
function runFirstRunSetup({ log = console.log } = {}) {
  return new Promise((resolve, reject) => {
    const previousTunnel = process.env.FEED_SETUP_TUNNEL;
    if (!previousTunnel && cloudflareTunnelPossible())
      process.env.FEED_SETUP_TUNNEL = 'cloudflared';
    const restore = () => {
      if (previousTunnel === undefined) delete process.env.FEED_SETUP_TUNNEL;
      else process.env.FEED_SETUP_TUNNEL = previousTunnel;
    };
    const flow = {
      title: 'wpbot setup',
      submitLabel: 'Save and start the bot',
      formHtml,
      async onSubmit(fields) {
        const values = setupValues(fields);
        saveEnvValues(values);
        setTimeout(resolve, 500);
        return {
          message: values.OWNER_NUMBER
            ? 'Saved. Go back to the terminal and scan the WhatsApp QR code.'
            : 'Saved. The terminal now shows a login link for the web panel.'
        };
      }
    };
    createSetupLink(flow, { ttlMs: SETUP_TTL_MS })
      .then((link) => {
        restore();
        const lines = [
          '',
          'The bot is not set up yet. Finish setup in your browser (link works once, 30 min):',
          '',
          `  ${link.url}`,
          link.ipUrl ? `  (or ${link.ipUrl})` : '',
          '',
          describeLinkReach(link.via) ||
            (link.via === 'tunnel' ? 'Opens on any device (Cloudflare HTTPS tunnel).' : ''),
          link.via === 'local'
            ? 'Tip: start Docker or install cloudflared to open setup from your phone.'
            : '',
          'Or run: npm run setup -- --owner=<number> --provider=<provider>',
          ''
        ];
        log(lines.filter((line, i) => line || lines[i - 1]).join('\n'));
        setTimeout(
          () => reject(new Error('Setup link expired; restart the bot for a new one.')),
          SETUP_TTL_MS
        ).unref?.();
      })
      .catch((err) => {
        restore();
        reject(err);
      });
  });
}

module.exports = { runFirstRunSetup, setupValues, normalizeOwner, formHtml };
