/**
 * Detect secrets pasted into chat (app passwords, API keys, tokens) so they are
 * not stored in history, logged or sent to the LLM provider.
 */
const SECRET_PATTERNS = [
  { name: 'API key', re: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}/ },
  { name: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'GitHub token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{40,})\b/ },
  { name: 'Slack token', re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/ },
  { name: 'AWS access key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'X bearer token', re: /\bA{20,}[A-Za-z0-9%]{30,}/ },
  { name: 'private key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  {
    name: 'password',
    re: /\b(?:password|passwd|app password|parol(?:u|um)?|şifr[əe](?:m|si)?|sifr[əe](?:m|si)?)\s*[:=]\s*\S{6,}/i
  }
];

const VOWELS = /[aeiou]/;

// Random 16-letter strings (Google/Apple app passwords) almost always have a group of
// four letters without a vowel or three consonants in a row; ordinary words rarely do.
function randomGroups(groups) {
  return groups.filter((group) => !VOWELS.test(group) || /[^aeiou]{3}/.test(group)).length;
}

function looksLikeAppPassword(text) {
  const value = text.trim().toLowerCase();
  const grouped =
    value.match(/^([a-z]{4}) ([a-z]{4}) ([a-z]{4}) ([a-z]{4})$/) ||
    value.match(/^([a-z]{4})-([a-z]{4})-([a-z]{4})-([a-z]{4})$/);
  if (grouped) return randomGroups(grouped.slice(1)) >= 1;
  // A single 16-letter word ("incomprehensible") needs a stronger signal.
  const plain = value.match(/^([a-z]{4})([a-z]{4})([a-z]{4})([a-z]{4})$/);
  return !!plain && randomGroups(plain.slice(1)) >= 2;
}

/** Return a short description of the secret found in `text`, or null. */
function detectSecret(text) {
  const value = String(text || '');
  if (!value.trim()) return null;
  if (looksLikeAppPassword(value)) return 'app password';
  const hit = SECRET_PATTERNS.find(({ re }) => re.test(value));
  return hit ? hit.name : null;
}

function secretWarning(kind) {
  return (
    `🔒 That looks like a ${kind}. I ignored it: it was not saved or sent to the AI model.\n` +
    'Please delete that message, and if it was real, revoke it and create a new one.\n' +
    'To connect accounts safely use a one-time link: !feed setup email'
  );
}

module.exports = { detectSecret, secretWarning, looksLikeAppPassword };
