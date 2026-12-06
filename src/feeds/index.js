const { OWNER_NUMBER } = require('../config');
const { logger } = require('../logger');
const { MAX_SOURCES_PER_CHAT, isKindConfigured, getFeedEnv } = require('./config');
const store = require('./store');
const { assertPublicHttpUrl } = require('./http');
const { fetchRssSource } = require('./sources/rss');
const {
  fetchXSource,
  fetchXFollowing,
  normalizeXUsername,
  normalizeXTarget,
  parseArchiveFollowing
} = require('./sources/x');
const {
  fetchEmailSource,
  probeMailbox,
  resolveEmailSenders,
  DETECTABLE_PRESETS
} = require('./sources/email');

const FETCHERS = { rss: fetchRssSource, x: fetchXSource, email: fetchEmailSource };
// Swappable in tests (no network / mailbox).
const hooks = { probeMailbox };
const PULL_REFRESH_MIN_AGE_MS = 5 * 60 * 1000;
const PULL_REFRESH_MAX_SOURCES = 10;
const NOTIFY_MAX_ITEMS = 5;
// Imported accounts poll less often than hand-picked ones to keep X API cost down.
const IMPORT_DEFAULT_FREQUENCY_MINUTES = 180;

const KIND_SETUP_HINT = {
  x: 'X sources need RSSHUB_URL (free, self-hosted RSSHub; see docs/feeds.md) or X_BEARER_TOKEN (paid X API).',
  email: 'Email sources need FEED_IMAP_HOST, FEED_IMAP_USER and FEED_IMAP_PASSWORD in .env.'
};

function isOwnerDmChat(chatKey) {
  const ownerId = String(OWNER_NUMBER || '').replace(/@.*$/, '');
  return !!ownerId && chatKey === `dm_${ownerId}`;
}

function normalizeTarget(kind, target) {
  if (kind === 'rss') return assertPublicHttpUrl(target).toString();
  if (kind === 'x') {
    const normalized = normalizeXTarget(target);
    if (!normalized) {
      throw new Error(
        'Give an X username (@name, https://x.com/name) or a list URL (https://x.com/i/lists/<id>)'
      );
    }
    return normalized;
  }
  if (kind === 'email') {
    if (!resolveEmailSenders(target)) {
      throw new Error('Use linkedin, facebook, instagram, x, or a sender domain/email address');
    }
    return String(target).trim().toLowerCase();
  }
  throw new Error('Unknown source kind');
}

function defaultLabel(kind, target) {
  if (kind === 'x') {
    if (target.startsWith('list:')) return `X list ${target.slice(5)}`;
    if (target.startsWith('+')) return `X user ${target.slice(1)}`;
    return `@${target}`;
  }
  if (kind === 'email') return `${target} (email)`;
  try {
    return new URL(target).hostname.replace(/^www\./, '');
  } catch {
    return target;
  }
}

/** Sources imported by numeric id get a readable label once the username is known. */
function maybeUpdateXLabel(source, config) {
  if (source.kind !== 'x' || !source.target.startsWith('+') || !config?.username) return;
  if (source.label !== defaultLabel('x', source.target)) return;
  const name =
    config.displayName && config.displayName !== config.username ? config.displayName : '';
  store.setFeedSourceLabel(
    source.id,
    name ? `${name} (@${config.username})` : `@${config.username}`
  );
}

async function refreshSource(source, { silent = false } = {}) {
  const fetcher = FETCHERS[source.kind];
  try {
    const result = await fetcher(source);
    // The first fetch of any source only stores backlog; it never notifies.
    const inserted = store.insertFeedItems(source, result.items || [], {
      silent: silent || !source.lastCheckedAt
    });
    store.markFeedSourceChecked(source.id, { config: result.config || source.config });
    maybeUpdateXLabel(source, result.config);
    return { source, newItems: inserted, error: null };
  } catch (err) {
    logger.warn(
      `[FEEDS] Source #${source.id} (${source.kind}:${source.target}) failed: ${err.message}`
    );
    store.markFeedSourceChecked(source.id, { config: source.config, error: err.message });
    return { source, newItems: [], error: err.message };
  }
}

/**
 * Validate and create a source, then fetch it once silently so existing posts
 * are stored without notifying. Returns { source, fetched, error }.
 */
async function addFeedSource({
  chatKey,
  createdBy,
  kind,
  target,
  label,
  notify,
  frequencyMinutes
}) {
  const normalizedKind = store.normalizeKind(kind);
  if (!chatKey) return { error: 'This chat has no id.' };
  if (!normalizedKind) return { error: 'Source kind must be rss, x or email.' };
  if (normalizedKind === 'email' && !isOwnerDmChat(chatKey)) {
    return {
      error: 'Email sources read the owner mailbox, so they can only be added in the owner DM.'
    };
  }
  if (!isKindConfigured(normalizedKind)) return { error: KIND_SETUP_HINT[normalizedKind] };

  let normalizedTarget;
  try {
    normalizedTarget = normalizeTarget(normalizedKind, target);
  } catch (err) {
    return { error: err.message };
  }
  const existing = store.findFeedSource(chatKey, normalizedKind, normalizedTarget);
  if (existing) return { source: existing, duplicate: true };
  if (store.countActiveFeedSources(chatKey) >= MAX_SOURCES_PER_CHAT) {
    return {
      error: `This chat already follows ${MAX_SOURCES_PER_CHAT} sources. Remove one first.`
    };
  }

  const source = store.createFeedSource({
    chatKey,
    createdBy,
    kind: normalizedKind,
    target: normalizedTarget,
    label: String(label || '').trim() || defaultLabel(normalizedKind, normalizedTarget),
    notify: !!notify,
    frequencyMinutes
  });
  if (!source) return { error: 'Source could not be saved.' };
  const first = await refreshSource(source, { silent: true });
  return {
    source: store.getFeedSource(source.id),
    fetched: first.newItems.length,
    error: first.error
  };
}

/**
 * Follow every account that X user `username` follows, up to the chat's free slots
 * (or `limit`). Sources are created without fetching; the scheduler picks them up,
 * and their first fetch is silent. Returns { added, skipped, total, error }.
 */
async function importXFollowing({ chatKey, createdBy, username, limit, notify, frequencyMinutes }) {
  if (!chatKey) return { error: 'This chat has no id.' };
  if (!getFeedEnv().xBearerToken) return { error: FREE_FOLLOWING_HINT };
  const name = normalizeXUsername(username);
  if (!name) return { error: 'Give your X username like @name or https://x.com/name' };

  const free = MAX_SOURCES_PER_CHAT - store.countActiveFeedSources(chatKey);
  if (free <= 0) {
    return {
      error: `This chat already follows ${MAX_SOURCES_PER_CHAT} sources. Remove some first.`
    };
  }
  let accounts;
  try {
    accounts = await fetchXFollowing(name);
  } catch (err) {
    return { error: err.message };
  }

  const cap = Math.min(free, Number(limit) > 0 ? Math.floor(Number(limit)) : free);
  const added = [];
  let alreadyFollowing = 0;
  for (const account of accounts) {
    if (added.length >= cap) break;
    if (store.findFeedSource(chatKey, 'x', account.username)) {
      alreadyFollowing += 1;
      continue;
    }
    const source = store.createFeedSource({
      chatKey,
      createdBy,
      kind: 'x',
      target: account.username,
      label: account.name ? `${account.name} (@${account.username})` : `@${account.username}`,
      config: { userId: account.id, displayName: account.name || account.username },
      notify: !!notify,
      frequencyMinutes: frequencyMinutes || IMPORT_DEFAULT_FREQUENCY_MINUTES
    });
    if (source) added.push(source);
  }
  return {
    username: name,
    added,
    alreadyFollowing,
    skipped: accounts.length - added.length - alreadyFollowing,
    total: accounts.length
  };
}

const FREE_FOLLOWING_HINT =
  'Reading a following list live needs the paid X API (X_BEARER_TOKEN). Free options: ' +
  '1) run "!feed import x" for a one-time link and upload following.js from your X data archive; ' +
  '2) add several accounts at once: !feed add x @user1 @user2 @user3; ' +
  '3) put people in a public X List and follow it: !feed add x https://x.com/i/lists/<id>.';

/**
 * Free import: follow the accounts listed in following.js of an X data archive.
 * The archive only has numeric ids, so sources are created as "+<id>" and get a
 * readable label on their first fetch. Returns the same shape as importXFollowing.
 */
function importXArchive({ chatKey, createdBy, text, limit, notify, frequencyMinutes }) {
  if (!chatKey) return { error: 'This chat has no id.' };
  if (!isKindConfigured('x')) return { error: KIND_SETUP_HINT.x };
  const ids = parseArchiveFollowing(text);
  if (!ids.length) {
    return { error: 'No accounts found. Upload data/following.js from your X archive.' };
  }
  const free = MAX_SOURCES_PER_CHAT - store.countActiveFeedSources(chatKey);
  if (free <= 0) {
    return {
      error: `This chat already follows ${MAX_SOURCES_PER_CHAT} sources. Remove some first.`
    };
  }
  const cap = Math.min(free, Number(limit) > 0 ? Math.floor(Number(limit)) : free);
  const added = [];
  let alreadyFollowing = 0;
  for (const id of ids) {
    if (added.length >= cap) break;
    const existing = store
      .listFeedSources(chatKey, { kind: 'x' })
      .some((source) => source.target === `+${id}` || source.config?.userId === id);
    if (existing) {
      alreadyFollowing += 1;
      continue;
    }
    const source = store.createFeedSource({
      chatKey,
      createdBy,
      kind: 'x',
      target: `+${id}`,
      label: defaultLabel('x', `+${id}`),
      config: { userId: id },
      notify: !!notify,
      frequencyMinutes: frequencyMinutes || IMPORT_DEFAULT_FREQUENCY_MINUTES
    });
    if (source) added.push(source);
  }
  return {
    username: 'archive',
    added,
    alreadyFollowing,
    skipped: ids.length - added.length - alreadyFollowing,
    total: ids.length
  };
}

/**
 * Check the mailbox and follow every platform whose notification emails arrived recently.
 * Returns { counts, added: [source], existing: [preset], missing: [preset] } or { error }.
 */
async function autoAddEmailSources({ chatKey, createdBy, counts: knownCounts } = {}) {
  if (!isOwnerDmChat(chatKey)) {
    return { error: 'Email sources read the owner mailbox, so this only works in the owner DM.' };
  }
  if (!isKindConfigured('email')) return { error: KIND_SETUP_HINT.email };
  let counts = knownCounts;
  if (!counts) {
    try {
      ({ counts } = await hooks.probeMailbox(getFeedEnv().imap));
    } catch (err) {
      return { error: `Mailbox check failed: ${err.message}` };
    }
  }
  const added = [];
  const existing = [];
  const missing = [];
  for (const preset of DETECTABLE_PRESETS) {
    if (!counts[preset]) {
      missing.push(preset);
      continue;
    }
    const result = await addFeedSource({ chatKey, createdBy, kind: 'email', target: preset });
    if (result.duplicate) existing.push(preset);
    else if (result.source) added.push(result.source);
    else missing.push(preset);
  }
  return { counts, added, existing, missing };
}

function formatAutoAddResult(result) {
  if (result.error) return `❌ ${result.error}`;
  const name = (preset) => preset[0].toUpperCase() + preset.slice(1);
  const lines = [];
  for (const source of result.added) {
    lines.push(
      `✅ #${source.id} ${source.label} — ${result.counts[source.target]} emails in the last 30 days`
    );
  }
  for (const preset of result.existing) lines.push(`• ${name(preset)} is already followed`);
  const missing = result.missing.filter((preset) => preset !== 'instagram');
  if (missing.length) {
    lines.push(
      `No recent emails from ${missing.map(name).join(', ')}. Turn on email notifications there: ` +
        missing.map((preset) => `!feed guide ${preset}`).join(' · ')
    );
  }
  return lines.join('\n') || 'Nothing to add.';
}

function formatImportResult(result) {
  if (result.error) return `X import failed: ${result.error}`;
  const from =
    result.username === 'archive'
      ? 'accounts from your X archive'
      : `accounts @${result.username} follows on X`;
  const lines = [`Imported ${result.added.length} of ${result.total} ${from}.`];
  if (result.alreadyFollowing) lines.push(`${result.alreadyFollowing} were already followed.`);
  if (result.skipped > 0) {
    lines.push(
      `${result.skipped} skipped because of the ${MAX_SOURCES_PER_CHAT}-source limit per chat.`
    );
  }
  if (result.added.length) {
    lines.push(
      `Each is checked every ${result.added[0].frequencyMinutes} min; the first check only stores existing posts.`
    );
  }
  return lines.join('\n');
}

function removeFeedSource(chatKey, id) {
  return store.setFeedSourceStatus(id, chatKey, 'cancelled');
}

/** Pull path: refresh stale sources of a chat, then return recent items and mark them seen. */
async function getFeedUpdates(
  chatKey,
  {
    sinceHours = 24,
    sourceId = null,
    kind = null,
    unseenOnly = false,
    limit = 30,
    refresh = true
  } = {}
) {
  const normalizedKind = kind ? store.normalizeKind(kind) : null;
  let sources = store.listFeedSources(chatKey, { kind: normalizedKind });
  if (sourceId) sources = sources.filter((source) => source.id === Number(sourceId));
  const errors = [];
  if (refresh) {
    const now = Date.now();
    // Cap per-pull refreshes so a large import does not fire dozens of API calls at once;
    // the scheduler keeps working through the rest.
    const stale = sources
      .filter(
        (source) => !source.lastCheckedAt || now - source.lastCheckedAt >= PULL_REFRESH_MIN_AGE_MS
      )
      .sort((a, b) => (a.lastCheckedAt || 0) - (b.lastCheckedAt || 0))
      .slice(0, PULL_REFRESH_MAX_SOURCES);
    const results = await Promise.all(stale.map((source) => refreshSource(source)));
    for (const result of results) {
      if (result.error) errors.push({ source: result.source, error: result.error });
    }
  }
  const hours = Math.max(1, Math.min(24 * 30, Number(sinceHours) || 24));
  const items = store.listFeedItems(chatKey, {
    sinceMs: Date.now() - hours * 60 * 60 * 1000,
    sourceId,
    kind: normalizedKind,
    unseenOnly,
    limit
  });
  store.markFeedItems(
    items.map((item) => item.id),
    'seenAt'
  );
  return { sources, items, errors, sinceHours: hours };
}

/** Push path, called by the scheduler: refresh due sources and return messages to send. */
async function runDueFeedChecks(now = Date.now()) {
  const notifications = [];
  for (const source of store.getDueFeedSources(now, 5)) {
    const { newItems } = await refreshSource(source);
    if (!source.notify || !newItems.length) continue;
    const shown = newItems.slice(0, NOTIFY_MAX_ITEMS);
    store.markFeedItems(
      newItems.map((item) => item.id),
      'notifiedAt'
    );
    notifications.push({
      chatKey: source.chatKey,
      text: formatNotification(source, shown, newItems.length - shown.length)
    });
  }
  return notifications;
}

function formatTime(ms) {
  if (!ms) return '';
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

function formatItemLine(item) {
  const who = item.author ? `${item.author}: ` : '';
  const link = item.url ? `\n  ${item.url}` : '';
  return `• ${who}${item.title || item.summary || '(no text)'}${link}`;
}

function formatNotification(source, items, extra) {
  const more = extra > 0 ? `\n…and ${extra} more (ask "what's new" to see all)` : '';
  return `🆕 *${source.label}*\n${items.map(formatItemLine).join('\n')}${more}`;
}

function formatFeedItemsForTool(result) {
  if (!result.sources.length) {
    return 'This chat does not follow any feed sources yet. Use add_feed_source to follow X accounts, LinkedIn/Facebook notification emails, or RSS feeds.';
  }
  const lines = [`Feed items from the last ${result.sinceHours}h (${result.items.length}):`];
  for (const item of result.items) {
    lines.push(
      [
        `- [${item.sourceKind}:${item.sourceLabel}] ${item.author || 'unknown'} — ${item.title || ''}`,
        item.summary ? `  ${item.summary.slice(0, 300)}` : '',
        item.url ? `  link: ${item.url}` : '',
        item.publishedAt ? `  time: ${formatTime(item.publishedAt)}` : ''
      ]
        .filter(Boolean)
        .join('\n')
    );
  }
  if (!result.items.length) lines.push('No new posts in this window.');
  for (const { source, error } of result.errors) {
    lines.push(`! Source #${source.id} ${source.label} failed to refresh: ${error}`);
  }
  return lines.join('\n');
}

function formatFeedSources(sources) {
  if (!sources.length) return 'No feed sources yet.';
  return sources
    .map((source) => {
      const status = source.lastError
        ? ` ⚠️ ${source.lastError}`
        : source.lastCheckedAt
          ? ` (checked ${formatTime(source.lastCheckedAt)})`
          : '';
      return `#${source.id} [${source.kind}] ${source.label} — ${source.target}; every ${source.frequencyMinutes}m; notify ${source.notify ? 'on' : 'off'}${status}`;
    })
    .join('\n');
}

module.exports = {
  _fetchers: FETCHERS,
  _hooks: hooks,
  addFeedSource,
  importXFollowing,
  importXArchive,
  autoAddEmailSources,
  formatAutoAddResult,
  formatImportResult,
  removeFeedSource,
  getFeedUpdates,
  runDueFeedChecks,
  refreshSource,
  listFeedSources: store.listFeedSources,
  setFeedSourceNotify: store.setFeedSourceNotify,
  formatFeedItemsForTool,
  formatFeedSources,
  formatItemLine,
  isOwnerDmChat
};
