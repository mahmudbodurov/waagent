const {getDb} = require('./db');

const todos = new Map();
const watchKeywords = new Map();
const scheduledMessages = [];
let loaded = false;

function loadPersistent() {
    if (loaded) return;
    loaded = true;
    try {
        const db = getDb();
        const rows = db
            .prepare('SELECT * FROM kv_store WHERE key IN (?, ?, ?)')
            .all('todos', 'watchKeywords', 'scheduledMessages');
        for (const row of rows) {
            const data = JSON.parse(row.value || 'null');
            if (!data) continue;
            if (row.key === 'todos') {
                for (const [k, v] of Object.entries(data)) todos.set(k, v);
            } else if (row.key === 'watchKeywords') {
                for (const [k, v] of Object.entries(data)) watchKeywords.set(k, v);
            } else if (row.key === 'scheduledMessages') {
                scheduledMessages.push(...data);
            }
        }
    } catch {
    }
}

function saveToKv(key, data) {
    try {
        const db = getDb();
        db.prepare('INSERT OR REPLACE INTO kv_store (key, value, updatedAt) VALUES (?, ?, ?)').run(
            key,
            JSON.stringify(data),
            Date.now()
        );
    } catch {
    }
}

function saveTodos() {
    const o = {};
    for (const [k, v] of todos) o[k] = v;
    saveToKv('todos', o);
}

function saveWatch() {
    const o = {};
    for (const [k, v] of watchKeywords) o[k] = v;
    saveToKv('watchKeywords', o);
}

function saveSchedule() {
    saveToKv('scheduledMessages', scheduledMessages);
}

module.exports = {
    todos,
    watchKeywords,
    scheduledMessages,
    loadPersistent,
    saveTodos,
    saveWatch,
    saveSchedule
};
