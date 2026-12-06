// !bot privacy — which AI providers may receive chat data (see src/providers/privacy.js).
const { PROVIDER_NAMES } = require('../../config');
const { saveEnvValues } = require('../../feeds/env-file');
const { LEVELS, describePrivacy, listSetting } = require('../../providers/privacy');
const { getModelForGid } = require('../../providers/router');

const USAGE = [
  'Usage (owner, in DM):',
  '!bot privacy — show which providers are allowed',
  '!bot privacy zdr | no_training | off — set the level',
  '!bot privacy allow <provider> — accept a provider despite its policy',
  '!bot privacy deny <provider> — remove that exception',
  '!bot privacy trust <provider> zdr|no_training — you have a better agreement (paid tier, ZDR contract)',
  '!bot privacy untrust <provider>'
].join('\n');

function status() {
  return `${describePrivacy(PROVIDER_NAMES, (p) => getModelForGid(p, null))}\n\n${USAGE}`;
}

function setList(key, items) {
  saveEnvValues({ [key]: [...new Set(items)].join(',') });
}

/** Returns reply text, or null when the text is not a privacy command. */
function runPrivacyCommand(text, { canChange }) {
  const match = String(text || '')
    .trim()
    .match(/^!bot\s+privacy\b\s*(.*)$/i);
  if (!match) return null;
  const parts = match[1].trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (parts.length === 0 || ['show', 'status', 'list'].includes(parts[0])) return status();
  if (!canChange) return '⛔ Only the owner can change the privacy setting, in a DM with the bot.';

  const [action, provider, claim] = parts;
  const level = action.replace(/-/g, '_');
  if (LEVELS.includes(level)) {
    saveEnvValues({ LLM_PRIVACY: level });
    return `✅ Privacy level set to ${level}.\n\n${status()}`;
  }
  if (['allow', 'deny', 'trust', 'untrust'].includes(action)) {
    if (!PROVIDER_NAMES.includes(provider)) {
      return `⚠️ Unknown provider "${provider || ''}". Available: ${PROVIDER_NAMES.join(', ')}`;
    }
    if (action === 'allow')
      setList('LLM_PRIVACY_ALLOW', [...listSetting('LLM_PRIVACY_ALLOW'), provider]);
    if (action === 'deny') {
      setList(
        'LLM_PRIVACY_ALLOW',
        listSetting('LLM_PRIVACY_ALLOW').filter((item) => item !== provider)
      );
    }
    if (action === 'trust' || action === 'untrust') {
      if (action === 'trust' && !['zdr', 'no_training'].includes(claim)) {
        return '⚠️ Say what you have: !bot privacy trust <provider> zdr|no_training';
      }
      const others = listSetting('LLM_PRIVACY_TRUST').filter(
        (item) => !item.startsWith(`${provider}:`)
      );
      setList(
        'LLM_PRIVACY_TRUST',
        action === 'trust' ? [...others, `${provider}:${claim}`] : others
      );
    }
    return `✅ Saved.\n\n${status()}`;
  }
  return USAGE;
}

async function maybeHandlePrivacyCommand(sock, from, msg, text, { canChange }) {
  const reply = runPrivacyCommand(text, { canChange });
  if (reply === null) return false;
  await sock.sendMessage(from, { text: reply }, { quoted: msg });
  return true;
}

module.exports = { runPrivacyCommand, maybeHandlePrivacyCommand };
