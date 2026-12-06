const { getFeedEnv, EMAIL_PRESETS } = require('../config');
const { stripHtml, truncate } = require('../text');

const MAX_MESSAGES_PER_CHECK = 25;
const INITIAL_LOOKBACK_DAYS = 3;
const LINK_SKIP_PATTERN =
  /unsubscribe|settings|preferences|psettings|help|privacy|legal|notifications\/|email-?prefs|login|password|\.(png|jpe?g|gif)(\?|$)/i;
const LINK_PREFER_PATTERN =
  /\/feed\/update|\/posts\/|\/comm\/|\/status\/|story_fbid|\/permalink|\/groups\//i;

function resolveEmailSenders(target) {
  const key = String(target || '')
    .trim()
    .toLowerCase();
  if (EMAIL_PRESETS[key]) return EMAIL_PRESETS[key];
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(key) || /^[a-z0-9.-]+\.[a-z]{2,}$/.test(key)) return [key];
  return null;
}

function pickLink(html, text, senders) {
  const hrefs = [];
  const re = /href\s*=\s*["']([^"']+)["']/gi;
  let match;
  while ((match = re.exec(String(html || '')))) hrefs.push(match[1].replace(/&amp;/g, '&'));
  if (!hrefs.length) hrefs.push(...(String(text || '').match(/https?:\/\/[^\s<>"')]+/g) || []));
  const candidates = hrefs.filter(
    (href) => /^https?:\/\//i.test(href) && !LINK_SKIP_PATTERN.test(href)
  );
  const onPlatform = candidates.filter((href) =>
    senders.some((domain) =>
      href.toLowerCase().includes(
        domain
          .split('@')
          .pop()
          .replace(/^mail\./, '')
      )
    )
  );
  return (
    onPlatform.find((href) => LINK_PREFER_PATTERN.test(href)) ||
    candidates.find((href) => LINK_PREFER_PATTERN.test(href)) ||
    onPlatform[0] ||
    candidates[0] ||
    null
  );
}

function cleanSender(name, address) {
  const value = String(name || address || '').trim();
  return value.replace(/\s+via\s+(LinkedIn|Facebook|Instagram)$/i, '').trim() || null;
}

async function parseMessage(source, envelope, senders) {
  const { simpleParser } = require('mailparser');
  const parsed = await simpleParser(source);
  const text = parsed.text || stripHtml(parsed.html || '');
  const from = envelope?.from?.[0] || parsed.from?.value?.[0] || {};
  return {
    author: cleanSender(from.name, from.address),
    title: truncate(
      String(parsed.subject || envelope?.subject || '(no subject)').replace(/\s+/g, ' '),
      300
    ),
    url: pickLink(parsed.html, text, senders),
    summary: truncate(text.replace(/\s+/g, ' '), 400),
    publishedAt: (parsed.date || envelope?.date || new Date()).getTime()
  };
}

function createImapClient(imap) {
  const { ImapFlow } = require('imapflow');
  return new ImapFlow({
    host: imap.host,
    port: imap.port,
    secure: imap.secure,
    auth: { user: imap.user, pass: imap.password },
    logger: false
  });
}

// Presets worth auto-detecting; `twitter` is an alias of `x`.
const DETECTABLE_PRESETS = ['linkedin', 'facebook', 'instagram', 'x'];
const PROBE_LOOKBACK_DAYS = 30;

/**
 * Log in read-only and count recent notification emails per platform.
 * Used to validate credentials and to decide which email sources to add.
 * Returns { counts: { linkedin: 12, facebook: 0, ... } }.
 */
async function probeMailbox(imap = getFeedEnv().imap) {
  if (!imap.host || !imap.user || !imap.password) {
    throw new Error('Mailbox host, user and password are required');
  }
  const client = createImapClient(imap);
  const counts = {};
  await client.connect();
  try {
    const lock = await client.getMailboxLock(imap.mailbox || 'INBOX', { readOnly: true });
    try {
      const since = new Date(Date.now() - PROBE_LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
      for (const preset of DETECTABLE_PRESETS) {
        const uids = new Set();
        for (const sender of EMAIL_PRESETS[preset]) {
          const found = await client.search({ from: sender, since }, { uid: true });
          for (const uid of found || []) uids.add(uid);
        }
        counts[preset] = uids.size;
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
  }
  return { counts, lookbackDays: PROBE_LOOKBACK_DAYS };
}

async function fetchEmailSource(source) {
  const env = getFeedEnv().imap;
  if (!env.host || !env.user || !env.password) {
    throw new Error('FEED_IMAP_HOST, FEED_IMAP_USER and FEED_IMAP_PASSWORD must be configured');
  }
  const senders = resolveEmailSenders(source.target);
  if (!senders) throw new Error(`Unknown email source "${source.target}"`);

  const config = { ...source.config };
  const client = createImapClient(env);

  const items = [];
  await client.connect();
  try {
    const lock = await client.getMailboxLock(env.mailbox, { readOnly: true });
    try {
      const uidValidity = String(client.mailbox?.uidValidity || '');
      if (config.uidValidity !== uidValidity) {
        config.uidValidity = uidValidity;
        config.lastUid = 0;
      }
      const lookbackDays = config.lastUid ? 2 : INITIAL_LOOKBACK_DAYS;
      const since = new Date(Date.now() - lookbackDays * 24 * 60 * 60 * 1000);

      const uidSet = new Set();
      for (const sender of senders) {
        const found = await client.search({ from: sender, since }, { uid: true });
        for (const uid of found || []) if (uid > (config.lastUid || 0)) uidSet.add(uid);
      }
      const uids = [...uidSet].sort((a, b) => a - b).slice(-MAX_MESSAGES_PER_CHECK);

      if (uids.length) {
        for await (const message of client.fetch(
          uids,
          { uid: true, envelope: true, source: true },
          { uid: true }
        )) {
          const item = await parseMessage(message.source, message.envelope, senders);
          items.push({ externalId: `${uidValidity}:${message.uid}`, ...item });
          config.lastUid = Math.max(config.lastUid || 0, message.uid);
        }
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
  }
  return { items, config };
}

module.exports = {
  fetchEmailSource,
  probeMailbox,
  resolveEmailSenders,
  pickLink,
  parseMessage,
  DETECTABLE_PRESETS
};
