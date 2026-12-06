const path = require('path');
const Database = require('better-sqlite3');

const ROOT_DIR = path.resolve(__dirname, '..');
const DB_PATH =
  process.env.DB_PATH || process.env.HISTORY_DB_PATH || path.join(ROOT_DIR, 'history.db');

let db;

const MESSAGE_KEY_COLUMNS = [
  ['messageRemoteJid', 'TEXT'],
  ['messageId', 'TEXT'],
  ['messageParticipant', 'TEXT'],
  ['messageFromMe', 'INTEGER NOT NULL DEFAULT 0'],
  ['messageKeyJson', 'TEXT'],
  ['quotedRemoteJid', 'TEXT'],
  ['quotedId', 'TEXT'],
  ['quotedParticipant', 'TEXT'],
  ['quotedKeyJson', 'TEXT'],
  ['senderName', 'TEXT'],
  ['quotedParticipantName', 'TEXT'],
  ['toolCallId', 'TEXT'],
  ['toolCallJson', 'TEXT'],
  ['toolReasoningContent', 'TEXT']
];

const SCHEDULED_JOB_COLUMNS = [
  ['recurrenceIntervalSeconds', 'INTEGER'],
  ['recurrenceCount', 'INTEGER NOT NULL DEFAULT 0'],
  ['recurrenceLimit', 'INTEGER'],
  ['recurrenceUntil', 'INTEGER'],
  ['recurrenceWeekdaysOnly', 'INTEGER NOT NULL DEFAULT 0']
];

const GROUP_CONFIG_COLUMNS = [
  ['sulkState', "TEXT NOT NULL DEFAULT 'neutral'"],
  ['sulkUntil', 'INTEGER'],
  ['sulkReason', 'TEXT'],
  ['sulkSkippedCount', 'INTEGER NOT NULL DEFAULT 0']
];

function addColumnIfMissing(table, column, type) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (columns.some((row) => row.name === column)) return;
  db.prepare(
    `ALTER TABLE ${table}
            ADD COLUMN ${column} ${type}`
  ).run();
}

function initDb() {
  if (db) return db;

  db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');

  db.exec(`
        CREATE TABLE IF NOT EXISTS messages
        (
            id                 INTEGER PRIMARY KEY AUTOINCREMENT,
            gid                TEXT    NOT NULL,
            role               TEXT    NOT NULL DEFAULT 'user',
            sender             TEXT    NOT NULL DEFAULT '',
            text               TEXT    NOT NULL DEFAULT '',
            quotedText         TEXT,
            imageDesc          TEXT,
            messageRemoteJid   TEXT,
            messageId          TEXT,
            messageParticipant TEXT,
            messageFromMe      INTEGER NOT NULL DEFAULT 0,
            messageKeyJson     TEXT,
            quotedRemoteJid    TEXT,
            quotedId           TEXT,
            quotedParticipant  TEXT,
            quotedKeyJson      TEXT,
            timestamp          INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_messages_gid ON messages (gid);
        CREATE INDEX IF NOT EXISTS idx_messages_ts ON messages (timestamp);

        CREATE TABLE IF NOT EXISTS sent_image_sources
        (
            id        INTEGER PRIMARY KEY AUTOINCREMENT,
            chatKey   TEXT    NOT NULL,
            source    TEXT    NOT NULL,
            query     TEXT,
            createdAt INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_sent_image_sources_chat
            ON sent_image_sources (chatKey);

        CREATE TABLE IF NOT EXISTS participant_names
        (
            identity  TEXT PRIMARY KEY,
            name      TEXT    NOT NULL,
            updatedAt INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS chat_session_boundaries
        (
            id        INTEGER PRIMARY KEY AUTOINCREMENT,
            chatKey   TEXT    NOT NULL,
            label     TEXT    NOT NULL,
            startedAt INTEGER NOT NULL,
            createdAt INTEGER NOT NULL,
            createdBy TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_chat_session_boundaries_chat
            ON chat_session_boundaries (chatKey, startedAt);

        CREATE TABLE IF NOT EXISTS chat_session_state
        (
            chatKey          TEXT PRIMARY KEY,
            activeBoundaryId INTEGER,
            updatedAt        INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS image_description_cache
        (
            cacheKey    TEXT PRIMARY KEY,
            imageHash   TEXT    NOT NULL,
            promptHash  TEXT    NOT NULL,
            description TEXT    NOT NULL,
            createdAt   INTEGER NOT NULL,
            lastUsedAt  INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_image_description_cache_hash
            ON image_description_cache (imageHash);

        CREATE TABLE IF NOT EXISTS agent_memories
        (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            scope      TEXT    NOT NULL,
            category   TEXT    NOT NULL DEFAULT 'general',
            content    TEXT    NOT NULL,
            createdBy  TEXT,
            createdAt  INTEGER NOT NULL,
            updatedAt  INTEGER NOT NULL,
            lastUsedAt INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_agent_memories_scope
            ON agent_memories (scope, updatedAt);
        CREATE INDEX IF NOT EXISTS idx_agent_memories_category
            ON agent_memories (category, updatedAt);

        CREATE TABLE IF NOT EXISTS agent_fact_directions
        (
            id        INTEGER PRIMARY KEY AUTOINCREMENT,
            scope     TEXT    NOT NULL,
            kind      TEXT    NOT NULL DEFAULT 'fact',
            content   TEXT    NOT NULL,
            status    TEXT    NOT NULL DEFAULT 'active',
            createdBy TEXT,
            createdAt INTEGER NOT NULL,
            updatedAt INTEGER NOT NULL,
            deletedAt INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_agent_fact_directions_scope
            ON agent_fact_directions (scope, status, updatedAt);
        CREATE INDEX IF NOT EXISTS idx_agent_fact_directions_kind
            ON agent_fact_directions (kind, status, updatedAt);

        CREATE TABLE IF NOT EXISTS agent_skills
        (
            name         TEXT PRIMARY KEY,
            description  TEXT    NOT NULL,
            instructions TEXT    NOT NULL,
            toolHints    TEXT,
            scope        TEXT    NOT NULL DEFAULT 'global',
            enabled      INTEGER NOT NULL DEFAULT 1,
            createdAt    INTEGER NOT NULL,
            updatedAt    INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_agent_skills_enabled
            ON agent_skills (enabled, updatedAt);

        CREATE TABLE IF NOT EXISTS dm_allowed_users
        (
            userId    TEXT PRIMARY KEY,
            name      TEXT,
            enabled   INTEGER NOT NULL DEFAULT 1,
            createdBy TEXT,
            createdAt INTEGER NOT NULL,
            updatedAt INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_dm_allowed_users_enabled
            ON dm_allowed_users (enabled, updatedAt);

        CREATE TABLE IF NOT EXISTS scheduled_jobs
        (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            chatKey     TEXT    NOT NULL,
            type        TEXT    NOT NULL,
            message     TEXT    NOT NULL,
            sender      TEXT,
            fireAt      INTEGER NOT NULL,
            status      TEXT    NOT NULL DEFAULT 'pending',
            createdAt   INTEGER NOT NULL,
            updatedAt   INTEGER NOT NULL,
            deliveredAt INTEGER,
            failure     TEXT,
            recurrenceIntervalSeconds INTEGER,
            recurrenceCount INTEGER NOT NULL DEFAULT 0,
            recurrenceLimit INTEGER,
            recurrenceUntil INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_due
            ON scheduled_jobs (status, fireAt);
        CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_chat
            ON scheduled_jobs (chatKey, status, fireAt);

        CREATE TABLE IF NOT EXISTS llm_continuation_runs
        (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            gid         TEXT    NOT NULL,
            targetJid   TEXT    NOT NULL,
            prompt      TEXT    NOT NULL,
            temperature REAL    NOT NULL DEFAULT 0.4,
            source      TEXT,
            status      TEXT    NOT NULL DEFAULT 'running',
            attempts    INTEGER NOT NULL DEFAULT 1,
            createdAt   INTEGER NOT NULL,
            updatedAt   INTEGER NOT NULL,
            completedAt INTEGER,
            failure     TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_llm_continuation_runs_status
            ON llm_continuation_runs (status, updatedAt);
        CREATE INDEX IF NOT EXISTS idx_llm_continuation_runs_gid
            ON llm_continuation_runs (gid, status, updatedAt);

        CREATE TABLE IF NOT EXISTS watchers
        (
            id               INTEGER PRIMARY KEY AUTOINCREMENT,
            chatKey          TEXT    NOT NULL,
            createdBy        TEXT,
            type             TEXT    NOT NULL,
            label            TEXT    NOT NULL,
            target           TEXT    NOT NULL,
            conditionJson    TEXT,
            frequencyMinutes INTEGER NOT NULL DEFAULT 60,
            status           TEXT    NOT NULL DEFAULT 'active',
            lastCheckedAt    INTEGER,
            nextCheckAt      INTEGER NOT NULL,
            createdAt        INTEGER NOT NULL,
            updatedAt        INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_watchers_due
            ON watchers (status, nextCheckAt);
        CREATE INDEX IF NOT EXISTS idx_watchers_chat
            ON watchers (chatKey, status, updatedAt);

        CREATE TABLE IF NOT EXISTS watch_observations
        (
            id           INTEGER PRIMARY KEY AUTOINCREMENT,
            watcherId    INTEGER NOT NULL,
            checkedAt    INTEGER NOT NULL,
            valueJson    TEXT,
            evidenceJson TEXT,
            confidence   TEXT,
            rawSummary   TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_watch_observations_watcher
            ON watch_observations (watcherId, checkedAt);

        CREATE TABLE IF NOT EXISTS watch_alerts
        (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            watcherId     INTEGER NOT NULL,
            observationId INTEGER,
            sentAt        INTEGER NOT NULL,
            reason        TEXT    NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_watch_alerts_watcher
            ON watch_alerts (watcherId, sentAt);

        CREATE TABLE IF NOT EXISTS feed_sources
        (
            id               INTEGER PRIMARY KEY AUTOINCREMENT,
            chatKey          TEXT    NOT NULL,
            createdBy        TEXT,
            kind             TEXT    NOT NULL,
            label            TEXT    NOT NULL,
            target           TEXT    NOT NULL,
            configJson       TEXT,
            notify           INTEGER NOT NULL DEFAULT 0,
            frequencyMinutes INTEGER NOT NULL DEFAULT 60,
            status           TEXT    NOT NULL DEFAULT 'active',
            lastCheckedAt    INTEGER,
            lastError        TEXT,
            nextCheckAt      INTEGER NOT NULL,
            createdAt        INTEGER NOT NULL,
            updatedAt        INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_feed_sources_due
            ON feed_sources (status, nextCheckAt);
        CREATE INDEX IF NOT EXISTS idx_feed_sources_chat
            ON feed_sources (chatKey, status);

        CREATE TABLE IF NOT EXISTS feed_items
        (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            sourceId    INTEGER NOT NULL,
            chatKey     TEXT    NOT NULL,
            externalId  TEXT    NOT NULL,
            author      TEXT,
            title       TEXT,
            url         TEXT,
            summary     TEXT,
            publishedAt INTEGER,
            fetchedAt   INTEGER NOT NULL,
            notifiedAt  INTEGER,
            seenAt      INTEGER,
            UNIQUE (sourceId, externalId)
        );
        CREATE INDEX IF NOT EXISTS idx_feed_items_chat
            ON feed_items (chatKey, fetchedAt);

        CREATE TABLE IF NOT EXISTS llm_token_usage
        (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            gid             TEXT,
            provider        TEXT    NOT NULL,
            model           TEXT,
            inputTokens     INTEGER NOT NULL DEFAULT 0,
            outputTokens    INTEGER NOT NULL DEFAULT 0,
            totalTokens     INTEGER NOT NULL DEFAULT 0,
            cacheHitTokens  INTEGER NOT NULL DEFAULT 0,
            cacheMissTokens INTEGER NOT NULL DEFAULT 0,
            requestCount    INTEGER NOT NULL DEFAULT 1,
            createdAt       INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_llm_token_usage_gid
            ON llm_token_usage (gid, createdAt);
        CREATE INDEX IF NOT EXISTS idx_llm_token_usage_provider
            ON llm_token_usage (provider, model, createdAt);

        CREATE TABLE IF NOT EXISTS llm_tool_prompt_events
        (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            gid           TEXT,
            toolNamesJson TEXT    NOT NULL,
            toolCount     INTEGER NOT NULL DEFAULT 0,
            createdAt     INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_llm_tool_prompt_events_gid
            ON llm_tool_prompt_events (gid, createdAt);

        CREATE TABLE IF NOT EXISTS llm_tool_prompt_items
        (
            id        INTEGER PRIMARY KEY AUTOINCREMENT,
            eventId   INTEGER NOT NULL,
            gid       TEXT,
            toolName  TEXT    NOT NULL,
            createdAt INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_llm_tool_prompt_items_gid
            ON llm_tool_prompt_items (gid, createdAt);
        CREATE INDEX IF NOT EXISTS idx_llm_tool_prompt_items_tool
            ON llm_tool_prompt_items (toolName, createdAt);

        CREATE TABLE IF NOT EXISTS weather_provider_usage
        (
            provider  TEXT    NOT NULL,
            date      TEXT    NOT NULL,
            count     INTEGER NOT NULL DEFAULT 0,
            updatedAt INTEGER NOT NULL,
            PRIMARY KEY (provider, date)
        );
        CREATE INDEX IF NOT EXISTS idx_weather_provider_usage_date
            ON weather_provider_usage (date);

        CREATE TABLE IF NOT EXISTS kernel_releases
        (
            id                     INTEGER PRIMARY KEY CHECK (id = 1),
            stable_commit          TEXT,
            previous_stable_commit TEXT,
            dev_commit             TEXT,
            status                 TEXT    NOT NULL DEFAULT 'unknown',
            health_result          TEXT,
            failure_reason         TEXT,
            promoted_at            INTEGER,
            validated_at           INTEGER,
            created_at             INTEGER NOT NULL,
            updated_at             INTEGER NOT NULL
        );

        -- New tables for Config Persistence
        CREATE TABLE IF NOT EXISTS dm_configs
        (
            senderNum TEXT PRIMARY KEY,
            name      TEXT,
            provider  TEXT,
            models    TEXT, -- JSON
            deepseek  TEXT, -- JSON
            updatedAt INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS group_configs
        (
            gid         TEXT PRIMARY KEY,
            name        TEXT,
            active      INTEGER DEFAULT 0,
            llmOnly     INTEGER DEFAULT 0,
            admins      TEXT, -- JSON
            triggers    TEXT, -- JSON
            stickerPath TEXT,
            stickerUrl  TEXT,
            digestTime  TEXT,
            autoGreet   INTEGER DEFAULT 1,
            autoAsk     INTEGER DEFAULT 0,
            autoReact   INTEGER DEFAULT 1,
            autoRead    INTEGER DEFAULT 1,
            autoTyping  INTEGER DEFAULT 1,
            newsTime    TEXT,
            persona     TEXT    DEFAULT 'default',
            provider    TEXT    DEFAULT 'ollama',
            models      TEXT, -- JSON
            deepseek    TEXT, -- JSON
            sulkState   TEXT    NOT NULL DEFAULT 'neutral',
            sulkUntil   INTEGER,
            sulkReason  TEXT,
            sulkSkippedCount INTEGER NOT NULL DEFAULT 0,
            updatedAt   INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS kv_store
        (
            key       TEXT PRIMARY KEY,
            value     TEXT, -- JSON
            updatedAt INTEGER NOT NULL
        );
    `);

  addColumnIfMissing('llm_token_usage', 'reasoningTokens', 'INTEGER NOT NULL DEFAULT 0');

  for (const [column, type] of MESSAGE_KEY_COLUMNS) {
    addColumnIfMissing('messages', column, type);
  }

  for (const [column, type] of SCHEDULED_JOB_COLUMNS) {
    addColumnIfMissing('scheduled_jobs', column, type);
  }

  for (const [column, type] of GROUP_CONFIG_COLUMNS) {
    addColumnIfMissing('group_configs', column, type);
  }

  db.exec(`
        CREATE INDEX IF NOT EXISTS idx_messages_key
            ON messages (messageRemoteJid, messageId, messageParticipant);
        CREATE INDEX IF NOT EXISTS idx_messages_quoted_key
            ON messages (quotedRemoteJid, quotedId, quotedParticipant);
        CREATE INDEX IF NOT EXISTS idx_messages_tool_call
            ON messages (toolCallId);
    `);

  return db;
}

function getDb() {
  if (!db) return initDb();
  return db;
}

module.exports = {
  getDb,
  initDb,
  DB_PATH
};
