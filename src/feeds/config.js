const FEED_KINDS = ['rss', 'x', 'email'];

const MIN_FREQUENCY_MINUTES = { rss: 10, x: 30, email: 10 };
const DEFAULT_FREQUENCY_MINUTES = { rss: 60, x: 60, email: 30 };
const MAX_FREQUENCY_MINUTES = 7 * 24 * 60;
const MAX_SOURCES_PER_CHAT = 50;

// Sender domains used for notification emails, keyed by preset name.
const EMAIL_PRESETS = {
  linkedin: ['linkedin.com'],
  facebook: ['facebookmail.com', 'facebook.com'],
  instagram: ['mail.instagram.com', 'instagram.com'],
  x: ['x.com', 'twitter.com'],
  twitter: ['x.com', 'twitter.com']
};

function getFeedEnv() {
  return {
    xBearerToken: process.env.X_BEARER_TOKEN || '',
    xApiUrl: (process.env.X_API_URL || 'https://api.x.com').replace(/\/+$/, ''),
    rsshubUrl: (process.env.RSSHUB_URL || '').replace(/\/+$/, ''),
    rsshubAccessKey: process.env.RSSHUB_ACCESS_KEY || '',
    imap: {
      host: process.env.FEED_IMAP_HOST || '',
      port: Number(process.env.FEED_IMAP_PORT) || 993,
      secure: process.env.FEED_IMAP_SECURE !== 'false',
      user: process.env.FEED_IMAP_USER || '',
      password: process.env.FEED_IMAP_PASSWORD || '',
      mailbox: process.env.FEED_IMAP_MAILBOX || 'INBOX'
    }
  };
}

// IMAP servers of common providers, so users only type their address and app password.
const IMAP_HOSTS = {
  'gmail.com': 'imap.gmail.com',
  'googlemail.com': 'imap.gmail.com',
  'outlook.com': 'outlook.office365.com',
  'hotmail.com': 'outlook.office365.com',
  'live.com': 'outlook.office365.com',
  'msn.com': 'outlook.office365.com',
  'yahoo.com': 'imap.mail.yahoo.com',
  'icloud.com': 'imap.mail.me.com',
  'me.com': 'imap.mail.me.com',
  'mac.com': 'imap.mail.me.com',
  'yandex.com': 'imap.yandex.com',
  'yandex.ru': 'imap.yandex.com',
  'mail.ru': 'imap.mail.ru'
};

function guessImapHost(email) {
  const domain = String(email || '')
    .split('@')
    .pop()
    .trim()
    .toLowerCase();
  return IMAP_HOSTS[domain] || null;
}

function isKindConfigured(kind) {
  const env = getFeedEnv();
  if (kind === 'x') return !!(env.rsshubUrl || env.xBearerToken);
  if (kind === 'email') return !!(env.imap.host && env.imap.user && env.imap.password);
  return kind === 'rss';
}

module.exports = {
  FEED_KINDS,
  MIN_FREQUENCY_MINUTES,
  DEFAULT_FREQUENCY_MINUTES,
  MAX_FREQUENCY_MINUTES,
  MAX_SOURCES_PER_CHAT,
  EMAIL_PRESETS,
  guessImapHost,
  getFeedEnv,
  isKindConfigured
};
