const { httpGet } = require('../http');
const { getFeedEnv } = require('../config');
const { truncate, parseDate } = require('../text');
const { parseFeed } = require('./rss');

function normalizeXUsername(value) {
  const raw = String(value || '').trim();
  const fromUrl = raw.match(/^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\/([^/?#]+)/i);
  const name = (fromUrl ? fromUrl[1] : raw).replace(/^@/, '');
  return /^[A-Za-z0-9_]{1,15}$/.test(name) ? name : null;
}

/**
 * Normalize an x source target. Returns one of:
 *   "<username>"   a user timeline
 *   "+<userId>"    a user timeline by numeric id (from an X data archive)
 *   "list:<id>"    an X List timeline
 */
function normalizeXTarget(value) {
  const raw = String(value || '').trim();
  const list = raw.match(
    /^(?:list:|(?:https?:\/\/)?(?:www\.)?(?:x|twitter)\.com\/i\/lists\/)(\d{1,25})/i
  );
  if (list) return `list:${list[1]}`;
  const byId = raw.match(/^\+(\d{1,25})$/);
  if (byId) return `+${byId[1]}`;
  if (
    /^(?:https?:\/\/)?(?:www\.)?(?:x|twitter)\.com\/(?:i|home|search|explore)(?:[/?#]|$)/i.test(raw)
  ) {
    return null;
  }
  return normalizeXUsername(raw);
}

function statusParts(url) {
  const match = String(url || '').match(
    /(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status(?:es)?\/(\d+)/i
  );
  return match ? { username: match[1], id: match[2] } : null;
}

async function xApiGet(path) {
  const env = getFeedEnv();
  if (!env.xBearerToken) throw new Error('X_BEARER_TOKEN is not configured');
  try {
    const { body } = await httpGet(`${env.xApiUrl}${path}`, {
      headers: { Authorization: `Bearer ${env.xBearerToken}`, Accept: 'application/json' },
      allowPrivate: true
    });
    return JSON.parse(body);
  } catch (err) {
    if (err.status === 429) {
      throw new Error('X API rate limit reached; will retry on the next check', { cause: err });
    }
    if (err.status === 401 || err.status === 403) {
      throw new Error(
        `X API rejected the request (HTTP ${err.status}); check X_BEARER_TOKEN and plan access`,
        { cause: err }
      );
    }
    throw err;
  }
}

function rsshubUrl(env, route) {
  const url = new URL(`${env.rsshubUrl}${route}`);
  if (env.rsshubAccessKey) url.searchParams.set('key', env.rsshubAccessKey);
  return url.toString();
}

function statusUrl(username, id) {
  return username ? `https://x.com/${username}/status/${id}` : `https://x.com/i/web/status/${id}`;
}

function tweetItem({ id, text, username, author, publishedAt }) {
  return {
    externalId: id,
    author: author || (username ? `@${username}` : null),
    title: truncate(String(text || '').replace(/\s+/g, ' '), 300),
    url: statusUrl(username, id),
    summary: '',
    publishedAt
  };
}

function rsshubError(err, isList) {
  if (err.status !== 503 && err.status !== 500) return err;
  const message = isList
    ? 'RSSHub could not read the X List; lists need TWITTER_AUTH_TOKEN in rsshub/.env'
    : `RSSHub could not read this X account (HTTP ${err.status}); it may be private or rate limited`;
  return new Error(message, { cause: err });
}

/** Free path: read the timeline through a self-hosted RSSHub (RSSHUB_URL). */
async function fetchXViaRsshub(source, target, env) {
  const config = { ...source.config };
  const isList = target.startsWith('list:');
  const route = isList ? `/twitter/list/${target.slice(5)}` : `/twitter/user/${target}`;
  let body;
  try {
    ({ body } = await httpGet(rsshubUrl(env, route), { allowPrivate: true }));
  } catch (err) {
    throw rsshubError(err, isList);
  }
  const feed = parseFeed(body);
  const items = feed.items.map((item) => {
    const parts = statusParts(item.url) || statusParts(item.externalId) || {};
    const username = parts.username || (isList || target.startsWith('+') ? null : target);
    if (username && !isList) config.username = username;
    return tweetItem({
      id: parts.id || item.externalId,
      text: item.title || item.summary,
      username,
      author: username ? null : item.author,
      publishedAt: item.publishedAt
    });
  });
  const name = String(feed.title || '')
    .replace(/^Twitter\s+@?/i, '')
    .trim();
  if (name && !isList) config.displayName = name;
  return { items, config };
}

const LIST_FIELDS = 'tweet.fields=created_at&expansions=author_id&user.fields=username,name';

async function fetchXListViaApi(source, listId) {
  const timeline = await xApiGet(`/2/lists/${listId}/tweets?max_results=25&${LIST_FIELDS}`);
  const users = new Map((timeline?.includes?.users || []).map((user) => [user.id, user]));
  const items = (Array.isArray(timeline?.data) ? timeline.data : []).map((tweet) => {
    const user = users.get(tweet.author_id);
    return tweetItem({
      id: tweet.id,
      text: tweet.text,
      username: user?.username,
      author: user ? `${user.name} (@${user.username})` : null,
      publishedAt: parseDate(tweet.created_at)
    });
  });
  return { items, config: { ...source.config } };
}

async function resolveXUser(config, username) {
  if (config.userId) return;
  const user = await xApiGet(
    `/2/users/by/username/${encodeURIComponent(username)}?user.fields=name`
  );
  if (!user?.data?.id) throw new Error(`X user @${username} not found`);
  config.userId = user.data.id;
  config.displayName = user.data.name || username;
}

async function fetchXSource(source) {
  const target = normalizeXTarget(source.target);
  if (!target) throw new Error(`Invalid X target: ${source.target}`);
  const env = getFeedEnv();
  if (env.rsshubUrl) return fetchXViaRsshub(source, target, env);
  if (target.startsWith('list:')) return fetchXListViaApi(source, target.slice(5));

  const config = { ...source.config };
  const byId = target.startsWith('+');
  if (byId) config.userId = config.userId || target.slice(1);
  const username = byId ? config.username || null : target;
  await resolveXUser(config, username);

  const params = new URLSearchParams({
    max_results: '10',
    exclude: 'retweets,replies',
    'tweet.fields': 'created_at'
  });
  if (config.sinceId) params.set('since_id', config.sinceId);
  const timeline = await xApiGet(`/2/users/${config.userId}/tweets?${params}`);
  if (timeline?.meta?.newest_id) config.sinceId = timeline.meta.newest_id;

  const handle = username ? `@${username}` : `user ${config.userId}`;
  const author = config.displayName ? `${config.displayName} (${handle})` : handle;
  const items = (Array.isArray(timeline?.data) ? timeline.data : []).map((tweet) =>
    tweetItem({
      id: tweet.id,
      text: tweet.text,
      username,
      author,
      publishedAt: parseDate(tweet.created_at)
    })
  );
  return { items, config };
}

const FOLLOWING_PAGE_SIZE = 1000;
const FOLLOWING_MAX_PAGES = 5;

/**
 * List the accounts `username` follows (public data, app bearer token).
 * Returns [{ id, username, name }], at most `max` entries.
 */
async function fetchXFollowing(username, { max = 1000 } = {}) {
  const name = normalizeXUsername(username);
  if (!name) throw new Error(`Invalid X username: ${username}`);
  const user = await xApiGet(`/2/users/by/username/${encodeURIComponent(name)}`);
  if (!user?.data?.id) throw new Error(`X user @${name} not found`);

  const accounts = [];
  let token = null;
  for (let page = 0; page < FOLLOWING_MAX_PAGES && accounts.length < max; page += 1) {
    const params = new URLSearchParams({
      max_results: String(FOLLOWING_PAGE_SIZE),
      'user.fields': 'name'
    });
    if (token) params.set('pagination_token', token);
    const result = await xApiGet(`/2/users/${user.data.id}/following?${params}`);
    for (const account of Array.isArray(result?.data) ? result.data : []) {
      if (account?.id && normalizeXUsername(account.username)) {
        accounts.push({ id: account.id, username: account.username, name: account.name || '' });
      }
    }
    token = result?.meta?.next_token;
    if (!token) break;
  }
  return accounts.slice(0, max);
}

/**
 * Parse following.js (or follower.js) from an X data archive ("Download an archive of your data").
 * Returns unique numeric account ids. The archive has no usernames; they are filled in on first fetch.
 */
function parseArchiveFollowing(text) {
  const ids = new Set();
  const re = /"accountId"\s*:\s*"(\d{1,25})"/g;
  let match;
  while ((match = re.exec(String(text || '')))) ids.add(match[1]);
  return [...ids];
}

module.exports = {
  fetchXSource,
  fetchXFollowing,
  normalizeXUsername,
  normalizeXTarget,
  parseArchiveFollowing
};
