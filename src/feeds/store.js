const { getDb } = require('../db');
const {
  FEED_KINDS,
  MIN_FREQUENCY_MINUTES,
  DEFAULT_FREQUENCY_MINUTES,
  MAX_FREQUENCY_MINUTES
} = require('./config');

const SOURCE_COLUMNS = `id, chatKey, createdBy, kind, label, target, configJson, notify, frequencyMinutes,
       status, lastCheckedAt, lastError, nextCheckAt, createdAt, updatedAt`;

const ITEM_COLUMNS = `i.id, i.sourceId, i.chatKey, i.externalId, i.author, i.title, i.url, i.summary,
       i.publishedAt, i.fetchedAt, i.notifiedAt, i.seenAt, s.kind AS sourceKind, s.label AS sourceLabel`;

function parseConfig(value) {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function hydrateSource(row) {
  if (!row) return null;
  return { ...row, notify: !!row.notify, config: parseConfig(row.configJson) };
}

function normalizeKind(kind) {
  const value = String(kind || '')
    .trim()
    .toLowerCase();
  if (value === 'twitter') return 'x';
  return FEED_KINDS.includes(value) ? value : null;
}

function normalizeFrequency(kind, minutes) {
  const min = MIN_FREQUENCY_MINUTES[kind] || 10;
  const parsed = Number(minutes);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_FREQUENCY_MINUTES[kind] || 60;
  return Math.min(MAX_FREQUENCY_MINUTES, Math.max(min, Math.round(parsed)));
}

function createFeedSource(input = {}) {
  const kind = normalizeKind(input.kind);
  if (!kind || !input.chatKey || !input.target) return null;
  const now = Date.now();
  const frequencyMinutes = normalizeFrequency(kind, input.frequencyMinutes);
  const result = getDb()
    .prepare(
      `INSERT INTO feed_sources
         (chatKey, createdBy, kind, label, target, configJson, notify, frequencyMinutes, status, nextCheckAt,
          createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`
    )
    .run(
      String(input.chatKey),
      input.createdBy ? String(input.createdBy).replace(/@.*$/, '') : null,
      kind,
      String(input.label || input.target)
        .trim()
        .slice(0, 120),
      String(input.target).trim(),
      JSON.stringify(input.config || {}),
      input.notify ? 1 : 0,
      frequencyMinutes,
      now,
      now,
      now
    );
  return getFeedSource(result.lastInsertRowid);
}

function getFeedSource(id) {
  if (!id) return null;
  return hydrateSource(
    getDb().prepare(`SELECT ${SOURCE_COLUMNS} FROM feed_sources WHERE id = ?`).get(Number(id))
  );
}

function findFeedSource(chatKey, kind, target) {
  return hydrateSource(
    getDb()
      .prepare(
        `SELECT ${SOURCE_COLUMNS} FROM feed_sources
         WHERE chatKey = ? AND kind = ? AND lower(target) = lower(?) AND status = 'active'`
      )
      .get(String(chatKey), kind, String(target).trim())
  );
}

function listFeedSources(chatKey, { status = 'active', kind = null } = {}) {
  const where = ['chatKey = ?'];
  const args = [String(chatKey)];
  if (status && status !== 'all') {
    where.push('status = ?');
    args.push(status);
  }
  if (kind) {
    where.push('kind = ?');
    args.push(kind);
  }
  return getDb()
    .prepare(
      `SELECT ${SOURCE_COLUMNS} FROM feed_sources WHERE ${where.join(' AND ')} ORDER BY id ASC`
    )
    .all(...args)
    .map(hydrateSource);
}

function countActiveFeedSources(chatKey) {
  return getDb()
    .prepare(`SELECT COUNT(*) AS n FROM feed_sources WHERE chatKey = ? AND status = 'active'`)
    .get(String(chatKey)).n;
}

function getDueFeedSources(now = Date.now(), limit = 5) {
  return getDb()
    .prepare(
      `SELECT ${SOURCE_COLUMNS} FROM feed_sources
       WHERE status = 'active' AND nextCheckAt <= ?
       ORDER BY nextCheckAt ASC, id ASC LIMIT ?`
    )
    .all(now, limit)
    .map(hydrateSource);
}

function markFeedSourceChecked(id, { config, error = null, checkedAt = Date.now() } = {}) {
  const source = getFeedSource(id);
  if (!source) return null;
  const nextCheckAt = checkedAt + source.frequencyMinutes * 60 * 1000;
  getDb()
    .prepare(
      `UPDATE feed_sources
       SET lastCheckedAt = ?, lastError = ?, nextCheckAt = ?, configJson = ?, updatedAt = ?
       WHERE id = ?`
    )
    .run(
      checkedAt,
      error ? String(error).slice(0, 500) : null,
      nextCheckAt,
      JSON.stringify(config || source.config || {}),
      checkedAt,
      source.id
    );
  return getFeedSource(id);
}

function setFeedSourceStatus(id, chatKey, status) {
  const result = getDb()
    .prepare(`UPDATE feed_sources SET status = ?, updatedAt = ? WHERE id = ? AND chatKey = ?`)
    .run(status, Date.now(), Number(id), String(chatKey));
  return result.changes > 0;
}

function setFeedSourceLabel(id, label) {
  getDb()
    .prepare(`UPDATE feed_sources SET label = ?, updatedAt = ? WHERE id = ?`)
    .run(String(label).trim().slice(0, 120), Date.now(), Number(id));
}

function setFeedSourceNotify(id, chatKey, notify) {
  const result = getDb()
    .prepare(
      `UPDATE feed_sources SET notify = ?, updatedAt = ?
       WHERE id = ? AND chatKey = ? AND status = 'active'`
    )
    .run(notify ? 1 : 0, Date.now(), Number(id), String(chatKey));
  return result.changes > 0;
}

/**
 * Insert items, ignoring ones already stored. Returns the newly inserted rows.
 * When `silent` is true the new items are marked as already notified (used for
 * a source's first fetch so the chat is not flooded with backlog).
 */
function insertFeedItems(source, items, { silent = false } = {}) {
  const db = getDb();
  const now = Date.now();
  const insert = db.prepare(
    `INSERT OR IGNORE INTO feed_items
       (sourceId, chatKey, externalId, author, title, url, summary, publishedAt, fetchedAt, notifiedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insertedIds = [];
  db.transaction(() => {
    for (const item of items) {
      if (!item?.externalId) continue;
      const result = insert.run(
        source.id,
        source.chatKey,
        String(item.externalId).slice(0, 500),
        item.author ? String(item.author).slice(0, 200) : null,
        item.title ? String(item.title).slice(0, 500) : null,
        item.url ? String(item.url).slice(0, 1000) : null,
        item.summary ? String(item.summary).slice(0, 1500) : null,
        Number.isFinite(item.publishedAt) ? item.publishedAt : null,
        now,
        silent ? now : null
      );
      if (result.changes > 0) insertedIds.push(result.lastInsertRowid);
    }
  })();
  return insertedIds.length ? getFeedItemsByIds(insertedIds) : [];
}

function getFeedItemsByIds(ids) {
  if (!ids.length) return [];
  return getDb()
    .prepare(
      `SELECT ${ITEM_COLUMNS} FROM feed_items i JOIN feed_sources s ON s.id = i.sourceId
       WHERE i.id IN (${ids.map(() => '?').join(',')})
       ORDER BY COALESCE(i.publishedAt, i.fetchedAt) DESC`
    )
    .all(...ids.map(Number));
}

function listFeedItems(
  chatKey,
  { sinceMs = 0, sourceId = null, kind = null, unseenOnly = false, limit = 30 } = {}
) {
  const where = [
    'i.chatKey = ?',
    "s.status = 'active'",
    'COALESCE(i.publishedAt, i.fetchedAt) >= ?'
  ];
  const args = [String(chatKey), sinceMs];
  if (sourceId) {
    where.push('i.sourceId = ?');
    args.push(Number(sourceId));
  }
  if (kind) {
    where.push('s.kind = ?');
    args.push(kind);
  }
  if (unseenOnly) where.push('i.seenAt IS NULL');
  return getDb()
    .prepare(
      `SELECT ${ITEM_COLUMNS} FROM feed_items i JOIN feed_sources s ON s.id = i.sourceId
       WHERE ${where.join(' AND ')}
       ORDER BY COALESCE(i.publishedAt, i.fetchedAt) DESC LIMIT ?`
    )
    .all(...args, Math.max(1, Math.min(100, Number(limit) || 30)));
}

function markFeedItems(ids, column) {
  if (!ids.length || !['seenAt', 'notifiedAt'].includes(column)) return;
  getDb()
    .prepare(`UPDATE feed_items SET ${column} = ? WHERE id IN (${ids.map(() => '?').join(',')})`)
    .run(Date.now(), ...ids.map(Number));
}

module.exports = {
  setFeedSourceLabel,
  normalizeKind,
  normalizeFrequency,
  createFeedSource,
  getFeedSource,
  findFeedSource,
  listFeedSources,
  countActiveFeedSources,
  getDueFeedSources,
  markFeedSourceChecked,
  setFeedSourceStatus,
  setFeedSourceNotify,
  insertFeedItems,
  listFeedItems,
  markFeedItems
};
