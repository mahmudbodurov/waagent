const path = require('path');
const { OWNER_NUMBER, GROUPS_DIR } = require('./config');
const { normalizeProvider } = require('./dm-config');
const { getDb } = require('./db');

const DEFAULT_SULK_DURATION_MINUTES = 30;
const SULK_MAX_SKIPPED_REPLIES = 2;
const SULK_SKIP_PROBABILITY = 0.5;

function groupDir(gid) {
  const cleanGid =
    String(gid || '')
      .trim()
      .replace(/[\\/:\x00-\x1f]/g, '_') || 'unknown';
  return path.join(GROUPS_DIR, cleanGid);
}

function triggerStickerFileName(word) {
  const cleanWord =
    String(word || '')
      .trim()
      .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_')
      .replace(/\s+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 80) || 'trigger';
  return `trigger_${cleanWord}.webp`;
}

function triggerStickerPath(gid, word) {
  return path.join(groupDir(gid), triggerStickerFileName(word));
}

function normalizeDeepSeekConfig(config) {
  if (!config || typeof config !== 'object') return {};
  const normalized = {};
  const thinking = String(config.thinking || '')
    .trim()
    .toLowerCase();
  if (['enabled', 'disabled'].includes(thinking)) {
    normalized.thinking = thinking;
  }
  const reasoningEffort = String(config.reasoningEffort || '').trim();
  if (reasoningEffort) {
    normalized.reasoningEffort = reasoningEffort.slice(0, 50);
  }
  return normalized;
}

const configCache = new Map();

function cleanSulkReason(reason) {
  return String(reason || '')
    .trim()
    .slice(0, 240);
}

function normalizeSulkFields(config, now = Date.now()) {
  const state = config.sulkState === 'sulking' ? 'sulking' : 'neutral';
  const until = Number(config.sulkUntil);
  const hasActiveUntil = Number.isFinite(until) && until > now;
  const noExpiry = !Number.isFinite(until) || until <= 0;

  if (state !== 'sulking' || (!noExpiry && !hasActiveUntil)) {
    config.sulkState = 'neutral';
    config.sulkUntil = null;
    config.sulkReason = null;
    config.sulkSkippedCount = 0;
    return config;
  }

  config.sulkState = 'sulking';
  config.sulkUntil = noExpiry ? null : until;
  config.sulkReason = cleanSulkReason(config.sulkReason);
  config.sulkSkippedCount = Math.max(0, Number(config.sulkSkippedCount) || 0);
  return config;
}

function isSulkActive(config, now = Date.now()) {
  if (!config) return false;
  const normalized = normalizeSulkFields({ ...config }, now);
  return normalized.sulkState === 'sulking';
}

function shouldSkipSulkReply(config, options = {}) {
  if (!isSulkActive(config, options.now)) return false;
  const maxSkips = Number.isFinite(options.maxSkips)
    ? Math.max(0, options.maxSkips)
    : SULK_MAX_SKIPPED_REPLIES;
  if ((Number(config.sulkSkippedCount) || 0) >= maxSkips) return false;
  const random = typeof options.random === 'function' ? options.random : Math.random;
  const probability = Number.isFinite(options.probability)
    ? Math.max(0, Math.min(1, options.probability))
    : SULK_SKIP_PROBABILITY;
  return random() < probability;
}

function loadGroupConfig(gid) {
  if (configCache.has(gid)) return normalizeSulkFields(configCache.get(gid));

  const db = getDb();
  const row = db.prepare('SELECT * FROM group_configs WHERE gid = ?').get(gid);

  const config = {
    gid,
    active: false,
    llmOnly: false,
    admins: [],
    triggers: new Map(),
    stickerPath: null,
    stickerUrl: null,
    digestTime: null,
    autoGreet: true,
    autoAsk: false,
    autoReact: true,
    autoRead: true,
    autoTyping: true,
    newsTime: null,
    name: null,
    persona: 'default',
    provider: 'ollama',
    models: {},
    deepseek: {},
    sulkState: 'neutral',
    sulkUntil: null,
    sulkReason: null,
    sulkSkippedCount: 0
  };

  if (row) {
    config.active = !!row.active;
    config.llmOnly = !!row.llmOnly;
    config.admins = JSON.parse(row.admins || '[]');
    config.stickerPath = row.stickerPath;
    config.stickerUrl = row.stickerUrl;
    config.digestTime = row.digestTime;
    config.autoGreet = row.autoGreet !== 0;
    config.autoAsk = !!row.autoAsk;
    config.autoReact = row.autoReact !== 0;
    config.autoRead = row.autoRead !== 0;
    config.autoTyping = row.autoTyping !== 0;
    config.newsTime = row.newsTime;
    config.name = row.name;
    config.persona = row.persona || 'default';
    config.provider = normalizeProvider(row.provider || 'ollama');
    config.models = JSON.parse(row.models || '{}');
    config.deepseek = normalizeDeepSeekConfig(JSON.parse(row.deepseek || '{}'));
    config.sulkState = row.sulkState || 'neutral';
    config.sulkUntil = row.sulkUntil || null;
    config.sulkReason = row.sulkReason || null;
    config.sulkSkippedCount = Number(row.sulkSkippedCount) || 0;
    const triggers = JSON.parse(row.triggers || '[]');
    for (const t of triggers) {
      config.triggers.set(t.word.toLowerCase(), {
        regex: new RegExp(t.regex, 'i'),
        stickerPath: t.stickerPath
      });
    }
  }

  normalizeSulkFields(config);
  configCache.set(gid, config);
  return config;
}

function invalidateGroupConfigCache(gid) {
  configCache.delete(gid);
}

/** Removes a group's saved settings; the bot treats the group as new (inactive) afterwards. */
function deleteGroupConfig(gid) {
  const changes = getDb().prepare('DELETE FROM group_configs WHERE gid = ?').run(gid).changes;
  invalidateGroupConfigCache(gid);
  return changes > 0;
}

function saveGroupConfig(gid, modifiedConfig) {
  const config = modifiedConfig || loadGroupConfig(gid);
  if (!config) return;
  normalizeSulkFields(config);
  const db = getDb();
  const triggers = [];
  for (const [word, val] of config.triggers) {
    triggers.push({
      word,
      regex: val.regex.source,
      stickerPath: val.stickerPath
    });
  }
  db.prepare(
    `
            INSERT OR
            REPLACE
            INTO group_configs (gid, name, active, llmOnly, admins, triggers, stickerPath, stickerUrl,
                                digestTime, autoGreet, autoAsk, autoReact, autoRead, autoTyping,
                                newsTime, persona, provider, models, deepseek, sulkState, sulkUntil,
                                sulkReason, sulkSkippedCount, updatedAt)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `
  ).run(
    gid,
    config.name || null,
    config.active ? 1 : 0,
    config.llmOnly ? 1 : 0,
    JSON.stringify(config.admins || []),
    JSON.stringify(triggers),
    config.stickerPath || null,
    config.stickerUrl || null,
    config.digestTime || null,
    config.autoGreet ? 1 : 0,
    config.autoAsk ? 1 : 0,
    config.autoReact ? 1 : 0,
    config.autoRead ? 1 : 0,
    config.autoTyping ? 1 : 0,
    config.newsTime || null,
    config.persona || 'default',
    normalizeProvider(config.provider || 'ollama'),
    JSON.stringify(config.models || {}),
    JSON.stringify(normalizeDeepSeekConfig(config.deepseek)),
    config.sulkState || 'neutral',
    config.sulkUntil || null,
    config.sulkReason || null,
    Number(config.sulkSkippedCount) || 0,
    Date.now()
  );
  configCache.set(gid, config);
}

function setGroupSulkState(gid, options = {}) {
  if (!gid) return null;
  const config = loadGroupConfig(gid);
  const state = options.state === 'sulking' ? 'sulking' : 'neutral';
  if (state === 'sulking') {
    const minutes = Number(options.durationMinutes || options.duration_minutes);
    const durationMinutes =
      Number.isFinite(minutes) && minutes > 0 ? minutes : DEFAULT_SULK_DURATION_MINUTES;
    config.sulkState = 'sulking';
    config.sulkUntil = Date.now() + Math.trunc(durationMinutes * 60 * 1000);
    config.sulkReason = cleanSulkReason(options.reason);
    config.sulkSkippedCount = 0;
  } else {
    config.sulkState = 'neutral';
    config.sulkUntil = null;
    config.sulkReason = cleanSulkReason(options.reason) || null;
    config.sulkSkippedCount = 0;
  }
  saveGroupConfig(gid, config);
  return config;
}

function incrementGroupSulkSkippedCount(gid) {
  const config = loadGroupConfig(gid);
  if (!isSulkActive(config)) return config;
  config.sulkSkippedCount = (Number(config.sulkSkippedCount) || 0) + 1;
  saveGroupConfig(gid, config);
  return config;
}

function updateGroupName(gid, name) {
  const cleanName = String(name || '')
    .trim()
    .slice(0, 200);
  if (!gid || !gid.endsWith('@g.us') || !cleanName) return false;
  const config = loadGroupConfig(gid);
  if (config.name === cleanName) return false;
  config.name = cleanName;
  saveGroupConfig(gid);
  return true;
}

function isGroupAdmin(gid, sender) {
  const ownerNum = OWNER_NUMBER.replace(/@.*$/, '');
  const senderNum = sender.replace(/@.*$/, '');
  if (ownerNum && (sender === OWNER_NUMBER || senderNum === ownerNum)) return true;
  const config = loadGroupConfig(gid);
  return config.admins.includes(sender) || config.admins.includes(senderNum);
}

function matchGroupTrigger(gid, text) {
  const config = loadGroupConfig(gid);
  for (const [word, val] of config.triggers) {
    if (val.regex.test(text)) return { word, stickerPath: val.stickerPath };
  }
  return null;
}

function parseJson(value, fallback) {
  if (!value) return fallback;

  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function listGroupConfigs() {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM group_configs').all();

  return rows.map((row) => {
    const triggers = new Map();

    for (const trigger of parseJson(row.triggers, [])) {
      if (!trigger?.word || !trigger.regex) continue;

      try {
        triggers.set(trigger.word.toLowerCase(), {
          regex: new RegExp(trigger.regex, 'i'),
          stickerPath: trigger.stickerPath || null
        });
      } catch (error) {
        console.error(`Invalid trigger regex for group ${row.gid}: ${trigger.regex}`, error);
      }
    }

    return {
      gid: row.gid,
      name: row.name || null,
      active: row.active !== 0,
      llmOnly: row.llmOnly !== 0,
      admins: parseJson(row.admins, []),
      triggers,
      stickerPath: row.stickerPath || null,
      stickerUrl: row.stickerUrl || null,
      digestTime: row.digestTime || null,
      autoGreet: row.autoGreet !== 0,
      autoAsk: row.autoAsk !== 0,
      autoReact: row.autoReact !== 0,
      autoRead: row.autoRead !== 0,
      autoTyping: row.autoTyping !== 0,
      newsTime: row.newsTime || null,
      persona: row.persona || 'default',
      provider: normalizeProvider(row.provider || 'ollama'),
      models: parseJson(row.models, {}),
      deepseek: normalizeDeepSeekConfig(parseJson(row.deepseek, {})),
      sulkState: row.sulkState === 'sulking' ? 'sulking' : 'neutral',
      sulkUntil: row.sulkUntil || null,
      sulkReason: row.sulkReason || null,
      sulkSkippedCount: Number(row.sulkSkippedCount) || 0,
      updatedAt: row.updatedAt || null
    };
  });
}

module.exports = {
  deleteGroupConfig,
  loadGroupConfig,
  saveGroupConfig,
  listGroupConfigs,
  groupDir,
  triggerStickerFileName,
  triggerStickerPath,
  setGroupSulkState,
  incrementGroupSulkSkippedCount,
  isSulkActive,
  shouldSkipSulkReply,
  updateGroupName,
  isGroupAdmin,
  matchGroupTrigger,
  invalidateGroupConfigCache
};
