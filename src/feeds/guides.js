// Step-by-step help the bot can send in chat. Menu names change over time, so the
// steps name the area to look for rather than exact button labels.
const GUIDES = {
  linkedin: [
    '*LinkedIn → WhatsApp (free)*',
    'LinkedIn has no API for reading other people’s posts, so the bot reads LinkedIn’s notification emails.',
    '1. LinkedIn → Me → Settings & Privacy → Notifications (or Communications → Email).',
    '2. Turn on *Email* for posts and updates from your network.',
    '3. On the profiles of people you care about, tap the 🔔 bell → *All posts*.',
    '4. Here: *!feed setup email* — open the one-time link and connect your mailbox (app password).',
    'LinkedIn decides which posts it emails; the 🔔 bell makes it send more.'
  ],
  facebook: [
    '*Facebook → WhatsApp (free)*',
    'Facebook has no API for your news feed, so the bot reads Facebook’s notification emails.',
    '1. Facebook → Settings & privacy → Settings → Notifications.',
    '2. For updates from friends, pages and groups, turn on *Email*.',
    '3. On profiles or pages you care about: Following → notification settings → All posts.',
    '4. Here: *!feed setup email* — open the one-time link and connect your mailbox (app password).'
  ],
  instagram: [
    '*Instagram → WhatsApp (free)*',
    '1. Instagram → Settings → Notifications → Email notifications: turn them on.',
    '2. Here: *!feed setup email*.'
  ],
  x: [
    '*X (Twitter) → WhatsApp*',
    'Free options:',
    '• Self-hosted RSSHub (see docs/feeds.md), then *!feed add x @name* or several at once: *!feed add x @a @b @c*.',
    '• Put people in an X List and follow the list: *!feed add x https://x.com/i/lists/<id>* (needs TWITTER_AUTH_TOKEN of a spare account in rsshub/.env).',
    '• Import everyone you follow from your X data archive: *!feed import x* (one-time upload link).',
    '• X notification emails: *!feed add email x* (X emails only some posts).',
    'Paid: X API (X_BEARER_TOKEN) — then *!feed import x <your username>* reads your following list directly.'
  ],
  email: [
    '*Connect your mailbox safely*',
    '1. Create an *app password* (Gmail: turn on 2-Step Verification, then https://myaccount.google.com/apppasswords).',
    '2. Send *!feed setup email* here and open the one-time link I reply with.',
    '3. Enter your address and the app password on that page — never in this chat.',
    'The bot logs in read-only and follows LinkedIn / Facebook / X / Instagram if their emails are found.'
  ]
};

function feedGuide(topic) {
  const key = String(topic || '')
    .trim()
    .toLowerCase()
    .replace('twitter', 'x')
    .replace('gmail', 'email');
  const guide = GUIDES[key];
  return guide ? guide.join('\n') : null;
}

module.exports = { feedGuide, GUIDE_TOPICS: Object.keys(GUIDES) };
