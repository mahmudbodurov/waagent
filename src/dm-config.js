const fs = require('fs');
const {getDb} = require('./db');
const {logger} = require('./logger');

function normalizeProvider(provider) {
    return String(provider || '')
        .trim()
        .toLowerCase();
}

function normalizeModels(models) {
    const normalized = {};
    if (!models || typeof models !== 'object') return normalized;
    for (const [provider, model] of Object.entries(models)) {
        const key = normalizeProvider(provider);
        if (key && model) normalized[key] = model;
    }
    return normalized;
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

function loadDmConfigs() {
    try {
        const db = getDb();
        const rows = db.prepare('SELECT * FROM dm_configs').all();
        const dmConfigs = new Map();
        for (const row of rows) {
            dmConfigs.set(row.senderNum, {
                name: row.name,
                provider: normalizeProvider(row.provider),
                models: normalizeModels(JSON.parse(row.models || '{}')),
                deepseek: normalizeDeepSeekConfig(JSON.parse(row.deepseek || '{}'))
            });
        }
        return dmConfigs;
    } catch (err) {
        logger.error(err);
        return new Map();
    }
}

function saveDmConfigToDb(senderNum, config) {
    try {
        const db = getDb();
        db.prepare(
            `
                INSERT OR
                REPLACE
                INTO dm_configs (senderNum, name, provider, models, deepseek, updatedAt)
                VALUES (?, ?, ?, ?, ?, ?)
            `
        ).run(
            senderNum,
            config.name ? String(config.name).trim().slice(0, 100) : null,
            normalizeProvider(config.provider),
            JSON.stringify(normalizeModels(config.models)),
            JSON.stringify(normalizeDeepSeekConfig(config.deepseek)),
            Date.now()
        );
    } catch {
    }
}

function loadDmConfig(senderNum) {
    try {
        const db = getDb();
        const row = db.prepare('SELECT * FROM dm_configs where senderNum = ?').get(senderNum);
        if (row) {
            return {
                name: row.name,
                provider: normalizeProvider(row.provider),
                models: normalizeModels(JSON.parse(row.models || '{}')),
                deepseek: normalizeDeepSeekConfig(JSON.parse(row.deepseek || '{}'))
            };
        }
        return {};
    } catch (err) {
        logger.error(err);
        return {};
    }
}

function listDmConfigs() {
    return [...loadDmConfigs().entries()].map(([senderNum, config]) => ({
        senderNum,
        name: config.name ? String(config.name).trim() : null,
        provider: normalizeProvider(config.provider),
        models: normalizeModels(config.models),
        deepseek: normalizeDeepSeekConfig(config.deepseek)
    }));
}

function getDmDeepSeekConfig(senderNum) {
    return normalizeDeepSeekConfig(loadDmConfig(senderNum).deepseek);
}

function setDmDeepSeekConfig(senderNum, deepseek) {
    const config = loadDmConfig(senderNum);
    config.deepseek = normalizeDeepSeekConfig(deepseek);
    saveDmConfigToDb(senderNum, config);
}

function setDmProviderConfig(senderNum, provider) {
    const config = loadDmConfig(senderNum);
    config.provider = normalizeProvider(provider);
    saveDmConfigToDb(senderNum, config);
}

function clearDmProviderConfig(senderNum) {
    const config = loadDmConfig(senderNum);
    config.provider = '';
    saveDmConfigToDb(senderNum, config);
}

function setDmNameConfig(senderNum, name) {
    const config = loadDmConfig(senderNum);
    config.name = name ? String(name).trim().slice(0, 100) : null;
    saveDmConfigToDb(senderNum, config);
}

function setDmModelConfig(senderNum, provider, model) {
    const config = loadDmConfig(senderNum);
    const normalizedProvider = normalizeProvider(provider);
    config.models = normalizeModels(config.models);
    if (model) {
        config.models[normalizedProvider] = model;
    } else {
        delete config.models[normalizedProvider];
    }
    saveDmConfigToDb(senderNum, config);
}

module.exports = {
    clearDmProviderConfig,
    listDmConfigs,
    loadDmConfig,
    normalizeProvider,
    getDmDeepSeekConfig,
    setDmDeepSeekConfig,
    setDmModelConfig,
    setDmNameConfig,
    setDmProviderConfig
};
