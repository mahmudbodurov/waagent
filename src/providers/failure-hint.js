// Turns "All providers failed — Ollama: …; LM Studio: ECONNREFUSED" into a short reason per
// provider the owner can act on. Only shown to the owner: it names providers and setup.

const REASONS = [
  [/\b402\b|credits|subscribe|billing|quota exceeded|insufficient/i, 'out of credits / quota'],
  [/key is not set|not configured|missing api key/i, 'no API key set'],
  [/\b401\b|\b403\b|invalid api key|unauthorized|forbidden/i, 'API key rejected'],
  [/\b429\b|rate limit/i, 'rate limited, try again shortly'],
  [/ECONNREFUSED|not running|ENOENT|command not found/i, 'not running / not installed'],
  [/ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH/i, 'network unreachable'],
  [/timed out|timeout|ETIMEDOUT/i, 'timed out'],
  [/circuit open/i, 'paused after repeated failures'],
  [/privacy/i, 'blocked by the privacy setting']
];

function reasonFor(message) {
  for (const [re, reason] of REASONS) if (re.test(message)) return reason;
  return String(message).split('\n')[0].slice(0, 80);
}

/** Parsed list of { provider, reason } from the router's "All providers failed" error. */
function parseProviderFailures(message) {
  const text = String(message || '');
  const marker = text.indexOf('All providers failed');
  if (marker === -1) return [];
  const body = text.slice(marker).replace(/^All providers failed\s*[—-]\s*/, '');
  return body
    .split(/;\s*(?=[A-Z][\w .]{1,30}:\s)/)
    .map((part) => {
      const colon = part.indexOf(':');
      if (colon === -1) return null;
      return { provider: part.slice(0, colon).trim(), reason: reasonFor(part.slice(colon + 1)) };
    })
    .filter(Boolean);
}

/** Owner-facing message, or null when the error is not a provider failure. */
function providerFailureHint(message) {
  const failures = parseProviderFailures(message);
  if (!failures.length) return null;
  return [
    '⚠️ No AI provider could answer:',
    ...failures.map((f) => `• ${f.provider} — ${f.reason}`),
    'Fix it in the web panel → Settings (provider, keys), or with !bot provider.'
  ].join('\n');
}

module.exports = { parseProviderFailures, providerFailureHint };
