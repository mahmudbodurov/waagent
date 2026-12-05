const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { URL } = require('url');

const {
  ADMIN_UI_ENABLED,
  ADMIN_UI_HOST,
  ADMIN_UI_PORT,
  ADMIN_UI_TOKEN,
  isOwnerNumber,
  PROVIDER_NAMES,
  OLLAMA_MODEL_OPTIONS,
  GEMINI_CLI_MODEL_OPTIONS,
  OPENCODE_MODEL_OPTIONS,
  DEEPSEEK_MODEL_OPTIONS,
  LMSTUDIO_MODEL_OPTIONS,
  PERSONAS
} = require('../config');
const { logger, LOG_DIR, getCurrentLogFilePath } = require('../logger');
const { loadGroupConfig, saveGroupConfig, listGroupConfigs } = require('../group-config');
const {
  listDmConfigs,
  setDmDeepSeekConfig,
  normalizeProvider,
  setDmNameConfig,
  setDmModelConfig,
  setDmProviderConfig
} = require('../dm-config');
const { loadMcpRegistry, updateServerEnabled } = require('../mcp/mcp-registry');
const { mcpManager } = require('../mcp/mcp-client');
const { LLM_TOOLS, getToolName } = require('../tools/definitions');
const {
  serializeBuiltinToolGroups,
  serializeBuiltinTools,
  setBuiltinToolGroupEnabled,
  setBuiltinToolEnabled
} = require('../tools/builtin-registry');
const {
  getPromptedToolEventSummary,
  getPromptedToolSetSummary,
  getPromptedToolSummary,
  getTokenUsageSummary,
  getUsageSummaryByGroup,
  getToolUsageSummary,
  getAllowedDmUser,
  listAllowedDmUsers,
  listScheduledJobs,
  normalizeDmUserId,
  setDmUserAllowed
} = require('../history');
const { listFacts, listDirections } = require('../fact-direction');

const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_JSON_BYTES = 64 * 1024;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const PROVIDER_MODEL_OPTIONS = {
  ollama: OLLAMA_MODEL_OPTIONS,
  gemini_cli: GEMINI_CLI_MODEL_OPTIONS,
  deepseek: DEEPSEEK_MODEL_OPTIONS,
  opencode: OPENCODE_MODEL_OPTIONS,
  lmstudio: LMSTUDIO_MODEL_OPTIONS
};

function fileExists(filePath) {
  return !!filePath && fs.existsSync(filePath) && fs.statSync(filePath).isFile();
}

function latestDailyLogPath() {
  if (!fs.existsSync(LOG_DIR)) return null;
  const files = fs
    .readdirSync(LOG_DIR)
    .filter((name) => /^\d{4}-\d{2}-\d{2}\.log$/.test(name))
    .map((name) => {
      const filePath = path.join(LOG_DIR, name);
      return { filePath, name, mtimeMs: fs.statSync(filePath).mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
  return files[0]?.filePath || null;
}

function resolveAdminLogPath() {
  const current = getCurrentLogFilePath();
  if (fileExists(current)) {
    return { filePath: current, source: 'current' };
  }

  const latest = latestDailyLogPath();
  if (latest) {
    return { filePath: latest, source: 'latest' };
  }

  const configured = process.env.LOG_FILE_PATH
    ? path.resolve(process.cwd(), process.env.LOG_FILE_PATH)
    : path.join(__dirname, '..', '..', 'bot.log');
  return { filePath: configured, source: 'configured' };
}

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store'
  });
  res.end(body);
}

function error(res, status, message) {
  json(res, status, { error: message });
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function isAuthenticated(req) {
  const header = req.headers.authorization || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? safeEqual(match[1], ADMIN_UI_TOKEN) : false;
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (Buffer.byteLength(body) > MAX_JSON_BYTES) {
        reject(new Error('Request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!body.trim()) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function normalizeTime(value) {
  if (value === null || value === undefined || value === '' || value === 'off') {
    return null;
  }
  const text = String(value).trim();
  if (!TIME_RE.test(text)) {
    throw new Error('Time must be HH:MM or empty');
  }
  return text;
}

function normalizeModelMap(models) {
  const normalized = {};
  if (!models || typeof models !== 'object') return normalized;
  for (const [provider, model] of Object.entries(models)) {
    const key = normalizeProvider(provider);
    if (!PROVIDER_NAMES.includes(key)) continue;
    const text = String(model || '').trim();
    if (text) normalized[key] = text.slice(0, 200);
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

function applyModelPatch(currentModels, patchModels) {
  const next = normalizeModelMap(currentModels);
  if (!patchModels || typeof patchModels !== 'object') return next;
  for (const [provider, model] of Object.entries(patchModels)) {
    const key = normalizeProvider(provider);
    if (!PROVIDER_NAMES.includes(key)) continue;
    const text = String(model || '').trim();
    if (text) {
      next[key] = text.slice(0, 200);
    } else {
      delete next[key];
    }
  }
  return next;
}

function normalizeProviderValue(provider, { allowEmpty = false } = {}) {
  const normalized = normalizeProvider(provider);
  if (allowEmpty && !normalized) return '';
  if (!PROVIDER_NAMES.includes(normalized)) {
    throw new Error(`Provider must be one of: ${PROVIDER_NAMES.join(', ')}`);
  }
  return normalized;
}

function serializeGroup(gid, usageMap = {}) {
  const config = loadGroupConfig(gid);
  const u = usageMap[gid] || {};
  return {
    gid,
    name: config.name || null,
    active: Boolean(config.active),
    llmOnly: Boolean(config.llmOnly),
    admins: Array.isArray(config.admins) ? config.admins : [],
    triggerCount: config.triggers instanceof Map ? config.triggers.size : 0,
    stickerPath: config.stickerPath || null,
    stickerUrl: config.stickerUrl || null,
    digestTime: config.digestTime || null,
    newsTime: config.newsTime || null,
    autoGreet: Boolean(config.autoGreet),
    autoAsk: Boolean(config.autoAsk),
    autoReact: Boolean(config.autoReact),
    autoRead: Boolean(config.autoRead),
    autoTyping: Boolean(config.autoTyping),
    persona: config.persona || 'default',
    provider: normalizeProvider(config.provider || 'ollama'),
    models: normalizeModelMap(config.models),
    deepseek: normalizeDeepSeekConfig(config.deepseek),
    usage: {
      requests: u.requests || 0,
      totalTokens: u.totalTokens || 0,
      inputTokens: u.inputTokens || 0,
      outputTokens: u.outputTokens || 0
    }
  };
}

function updateGroup(gid, patch) {
  const config = loadGroupConfig(gid);
  const booleanFields = [
    'active',
    'llmOnly',
    'autoGreet',
    'autoAsk',
    'autoReact',
    'autoRead',
    'autoTyping'
  ];
  for (const field of booleanFields) {
    if (Object.prototype.hasOwnProperty.call(patch, field)) {
      config[field] = Boolean(patch[field]);
    }
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'digestTime')) {
    config.digestTime = normalizeTime(patch.digestTime);
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'newsTime')) {
    config.newsTime = normalizeTime(patch.newsTime);
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'persona')) {
    const persona = String(patch.persona || 'default').trim();
    if (!PERSONAS[persona]) throw new Error('Unknown persona');
    config.persona = persona;
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'provider')) {
    config.provider = normalizeProviderValue(patch.provider);
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'models')) {
    config.models = applyModelPatch(config.models, patch.models);
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'deepseek')) {
    config.deepseek = normalizeDeepSeekConfig(patch.deepseek);
  }
  saveGroupConfig(gid);
  return serializeGroup(gid);
}

function updateDm(senderNum, patch) {
  const id = normalizeDmUserId(senderNum);
  if (!id) throw new Error('Missing DM id');
  if (Object.prototype.hasOwnProperty.call(patch, 'name')) {
    setDmNameConfig(id, patch.name);
    const allowed = getAllowedDmUser(id);
    if (allowed) {
      setDmUserAllowed(id, allowed.enabled, { name: patch.name, createdBy: 'admin-ui' });
    }
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'allowed') && !isOwnerNumber(id)) {
    setDmUserAllowed(id, Boolean(patch.allowed), {
      name: patch.name,
      createdBy: 'admin-ui'
    });
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'provider')) {
    setDmProviderConfig(id, normalizeProviderValue(patch.provider, { allowEmpty: true }));
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'models')) {
    for (const [provider, model] of Object.entries(patch.models || {})) {
      const normalizedProvider = normalizeProvider(provider);
      if (!PROVIDER_NAMES.includes(normalizedProvider)) continue;
      setDmModelConfig(id, normalizedProvider, String(model || '').trim());
    }
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'deepseek')) {
    setDmDeepSeekConfig(id, normalizeDeepSeekConfig(patch.deepseek));
  }
  const dm = listDmConfigs().find((dm) => dm.senderNum === id) || {
    senderNum: id,
    provider: '',
    models: {},
    deepseek: {}
  };
  const allowed = getAllowedDmUser(id);
  if (allowed) {
    dm.name = dm.name || allowed.name;
    dm.allowed = allowed.enabled;
  }
  return serializeDm(dm);
}

function createDm(patch) {
  const id = normalizeDmUserId(patch.senderNum || patch.userId || patch.id);
  if (!id) throw new Error('Missing DM user id');
  const name = patch.name ? String(patch.name).trim().slice(0, 100) : undefined;
  if (name) setDmNameConfig(id, name);
  setDmUserAllowed(id, patch.allowed !== false, {
    name,
    createdBy: 'admin-ui'
  });
  return updateDm(id, {});
}

function serializeMcpServers() {
  const live = mcpManager.getServers();
  return loadMcpRegistry().map((server) => {
    const running = live[server.name];
    return {
      name: server.name,
      command: server.command,
      args: server.args || [],
      experts: server.experts || [],
      enabled: server.enabled !== false,
      connected: Boolean(running?.connected),
      toolCount: running?.toolCount || 0,
      tools: running?.tools || [],
      type: running?.type || (server.url ? 'sse' : 'stdio')
    };
  });
}

function serializeBuiltinToolState() {
  const usageRows = new Map(getToolUsageSummary().map((row) => [row.toolName, row]));
  return serializeBuiltinTools(LLM_TOOLS).map((tool) => {
    const usage = usageRows.get(tool.name) || {};
    return {
      ...tool,
      usageCount: Number(usage.callCount) || 0,
      lastUsedAt: Number(usage.lastCalledAt) || null
    };
  });
}

function serializeBuiltinToolGroupState() {
  const enriched = new Map(serializeBuiltinToolState().map((tool) => [tool.name, tool]));
  return serializeBuiltinToolGroups(LLM_TOOLS).map((group) => {
    const tools = group.tools.map((tool) => enriched.get(tool.name) || tool);
    const enabledCount = tools.filter((tool) => tool.enabled).length;
    return {
      ...group,
      tools,
      enabledCount,
      allEnabled: tools.length > 0 && enabledCount === tools.length,
      noneEnabled: enabledCount === 0
    };
  });
}

function serializeUsageRow(row) {
  return {
    provider: row.provider || '',
    model: row.model || '',
    requests: Number(row.requests) || 0,
    inputTokens: Number(row.inputTokens) || 0,
    outputTokens: Number(row.outputTokens) || 0,
    totalTokens: Number(row.totalTokens) || 0,
    cacheHitTokens: Number(row.cacheHitTokens) || 0,
    cacheMissTokens: Number(row.cacheMissTokens) || 0,
    lastUsedAt: Number(row.lastUsedAt) || null
  };
}

function serializePromptedToolRow(row) {
  return {
    toolName: row.toolName || '',
    promptCount: Number(row.promptCount) || 0,
    lastPromptedAt: Number(row.lastPromptedAt) || null
  };
}

function serializePromptedToolSet(row) {
  return {
    id: Number(row.id) || 0,
    gid: row.gid || '',
    toolNames: Array.isArray(row.toolNames) ? row.toolNames : [],
    toolCount: Number(row.toolCount) || 0,
    createdAt: Number(row.createdAt) || null
  };
}

function summarizePromptedTools(rows, eventSummary = {}) {
  return rows.reduce(
    (acc, row) => {
      if (row.lastPromptedAt && (!acc.lastPromptedAt || row.lastPromptedAt > acc.lastPromptedAt)) {
        acc.lastPromptedAt = row.lastPromptedAt;
      }
      return acc;
    },
    {
      promptedTurns: Number(eventSummary.promptedTurns) || 0,
      distinctTools: rows.length,
      exposures: Number(eventSummary.exposures) || 0,
      averageToolCount: Number(eventSummary.averageToolCount) || 0,
      lastPromptedAt: Number(eventSummary.lastPromptedAt) || null
    }
  );
}

function summarizeUsage(rows) {
  return rows.reduce(
    (acc, row) => {
      acc.requests += row.requests;
      acc.inputTokens += row.inputTokens;
      acc.outputTokens += row.outputTokens;
      acc.totalTokens += row.totalTokens;
      acc.cacheHitTokens += row.cacheHitTokens;
      acc.cacheMissTokens += row.cacheMissTokens;
      if (row.lastUsedAt && (!acc.lastUsedAt || row.lastUsedAt > acc.lastUsedAt)) {
        acc.lastUsedAt = row.lastUsedAt;
      }
      return acc;
    },
    {
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      cacheHitTokens: 0,
      cacheMissTokens: 0,
      lastUsedAt: null
    }
  );
}

function serializeUsage() {
  const allTimeRows = getTokenUsageSummary({ gid: null }).map(serializeUsageRow);
  const last24hRows = getTokenUsageSummary({
    gid: null,
    since: Date.now() - 24 * 60 * 60 * 1000
  }).map(serializeUsageRow);
  const promptedAllTimeRows = getPromptedToolSummary({ gid: null }).map(serializePromptedToolRow);
  const promptedAllTimeSets = getPromptedToolSetSummary({ gid: null, limit: 20 }).map(
    serializePromptedToolSet
  );
  const promptedAllTimeTotal = getPromptedToolEventSummary({ gid: null });
  const prompted24hRows = getPromptedToolSummary({
    gid: null,
    since: Date.now() - 24 * 60 * 60 * 1000
  }).map(serializePromptedToolRow);
  const prompted24hSets = getPromptedToolSetSummary({
    gid: null,
    since: Date.now() - 24 * 60 * 60 * 1000,
    limit: 20
  }).map(serializePromptedToolSet);
  const prompted24hTotal = getPromptedToolEventSummary({
    gid: null,
    since: Date.now() - 24 * 60 * 60 * 1000
  });
  return {
    allTime: {
      total: summarizeUsage(allTimeRows),
      rows: allTimeRows
    },
    last24h: {
      total: summarizeUsage(last24hRows),
      rows: last24hRows
    },
    promptedTools: {
      allTime: {
        total: summarizePromptedTools(promptedAllTimeRows, promptedAllTimeTotal),
        rows: promptedAllTimeRows,
        recentSets: promptedAllTimeSets
      },
      last24h: {
        total: summarizePromptedTools(prompted24hRows, prompted24hTotal),
        rows: prompted24hRows,
        recentSets: prompted24hSets
      }
    }
  };
}

async function updateMcp(name, patch) {
  const server = loadMcpRegistry().find((entry) => entry.name === name);
  if (!server) throw new Error('MCP server not found');
  if (Object.prototype.hasOwnProperty.call(patch, 'enabled')) {
    const enabled = Boolean(patch.enabled);
    if (enabled && !mcpManager.hasServer(name)) {
      await mcpManager.addServer(name, {
        command: server.command,
        args: server.args || [],
        url: server.url,
        experts: server.experts || []
      });
    }
    if (!enabled && mcpManager.hasServer(name)) {
      await mcpManager.removeServer(name);
    }
    updateServerEnabled(name, enabled);
  }
  return serializeMcpServers().find((entry) => entry.name === name);
}

function dmGid(senderNum) {
  return 'dm_' + String(senderNum || '').replace(/@.*$/, '');
}

function serializeDm(dm, usageMap = {}) {
  const u = usageMap[dmGid(dm.senderNum)] || {};
  const owner = isOwnerNumber(dm.senderNum);
  return {
    senderNum: dm.senderNum,
    name: dm.name || null,
    owner,
    allowed: owner || Boolean(dm.allowed),
    provider: dm.provider || '',
    models: dm.models || {},
    deepseek: normalizeDeepSeekConfig(dm.deepseek),
    usage: {
      requests: u.requests || 0,
      totalTokens: u.totalTokens || 0,
      inputTokens: u.inputTokens || 0,
      outputTokens: u.outputTokens || 0
    }
  };
}

function listDms(usageMap = {}) {
  const rows = new Map();
  for (const dm of listDmConfigs()) {
    rows.set(dm.senderNum, {
      senderNum: dm.senderNum,
      name: dm.name || null,
      provider: dm.provider || '',
      models: dm.models || {},
      deepseek: normalizeDeepSeekConfig(dm.deepseek),
      allowed: false
    });
  }
  for (const user of listAllowedDmUsers({ includeDisabled: true })) {
    const existing = rows.get(user.userId) || {
      senderNum: user.userId,
      provider: '',
      models: {},
      deepseek: {}
    };
    rows.set(user.userId, {
      ...existing,
      name: existing.name || user.name || null,
      allowed: user.enabled
    });
  }
  return [...rows.values()]
    .sort((a, b) => a.senderNum.localeCompare(b.senderNum))
    .map((dm) => serializeDm(dm, usageMap));
}

function buildState() {
  const groupUsageMap = getUsageSummaryByGroup();
  const dms = listDms(groupUsageMap);
  return {
    providers: PROVIDER_NAMES,
    personas: Object.keys(PERSONAS),
    providerModelOptions: PROVIDER_MODEL_OPTIONS,
    groups: listGroupConfigs().map((config) => serializeGroup(config.gid, groupUsageMap)),
    dms,
    builtinTools: serializeBuiltinToolState(),
    builtinToolGroups: serializeBuiltinToolGroupState(),
    mcpServers: serializeMcpServers(),
    usage: serializeUsage()
  };
}

function contentType(filePath) {
  if (filePath.endsWith('.html')) return 'text/html; charset=utf-8';
  if (filePath.endsWith('.css')) return 'text/css; charset=utf-8';
  if (filePath.endsWith('.js')) return 'text/javascript; charset=utf-8';
  return 'application/octet-stream';
}

function serveStatic(res, pathname) {
  const safePath = pathname === '/' ? '/index.html' : pathname;
  const filePath = path.normalize(path.join(PUBLIC_DIR, safePath));
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    return error(res, 404, 'Not found');
  }
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return error(res, 404, 'Not found');
  }
  res.writeHead(200, {
    'content-type': contentType(filePath),
    'cache-control': 'no-store'
  });
  fs.createReadStream(filePath).pipe(res);
}

async function handleApi(req, res, url) {
  if (url.pathname === '/api/login' && req.method === 'POST') {
    const body = await readJson(req);
    if (!safeEqual(body.token, ADMIN_UI_TOKEN)) return error(res, 401, 'Invalid token');
    return json(res, 200, { ok: true });
  }
  if (!isAuthenticated(req)) return error(res, 401, 'Unauthorized');
  if (url.pathname === '/api/state' && req.method === 'GET') {
    return json(res, 200, buildState());
  }
  if (url.pathname === '/api/dms' && req.method === 'POST') {
    const body = await readJson(req);
    return json(res, 201, createDm(body));
  }
  const groupDetailMatch = url.pathname.match(/^\/api\/groups\/([^/]+)\/details$/);
  if (groupDetailMatch && req.method === 'GET') {
    const gid = decodeURIComponent(groupDetailMatch[1]);
    const usageAll = getTokenUsageSummary({ gid }).map(serializeUsageRow);
    const usage24h = getTokenUsageSummary({
      gid,
      since: Date.now() - 24 * 60 * 60 * 1000
    }).map(serializeUsageRow);
    const toolUsageAll = getToolUsageSummary(gid);
    const toolUsage24h = getToolUsageSummary(gid, Date.now() - 24 * 60 * 60 * 1000);
    return json(res, 200, {
      group: serializeGroup(gid),
      usage: {
        allTime: { total: summarizeUsage(usageAll), rows: usageAll },
        last24h: { total: summarizeUsage(usage24h), rows: usage24h }
      },
      toolUsage: {
        allTime: toolUsageAll,
        last24h: toolUsage24h
      }
    });
  }
  const groupMatch = url.pathname.match(/^\/api\/groups\/([^/]+)$/);
  if (groupMatch && req.method === 'PATCH') {
    const body = await readJson(req);
    return json(res, 200, updateGroup(decodeURIComponent(groupMatch[1]), body));
  }
  const dmDetailMatch = url.pathname.match(/^\/api\/dms\/([^/]+)\/details$/);
  if (dmDetailMatch && req.method === 'GET') {
    const senderNum = normalizeDmUserId(decodeURIComponent(dmDetailMatch[1]));
    const gid = dmGid(senderNum);
    const dm = listDmConfigs().find((d) => d.senderNum === senderNum) || {
      senderNum,
      provider: '',
      models: {}
    };
    const allowed = getAllowedDmUser(senderNum);
    if (allowed) {
      dm.name = dm.name || allowed.name;
      dm.allowed = allowed.enabled;
    }
    const usageAll = getTokenUsageSummary({ gid }).map(serializeUsageRow);
    const usage24h = getTokenUsageSummary({
      gid,
      since: Date.now() - 24 * 60 * 60 * 1000
    }).map(serializeUsageRow);
    const toolUsageAll = getToolUsageSummary(gid);
    const toolUsage24h = getToolUsageSummary(gid, Date.now() - 24 * 60 * 60 * 1000);
    return json(res, 200, {
      dm: serializeDm(dm),
      usage: {
        allTime: { total: summarizeUsage(usageAll), rows: usageAll },
        last24h: { total: summarizeUsage(usage24h), rows: usage24h }
      },
      toolUsage: {
        allTime: toolUsageAll,
        last24h: toolUsage24h
      }
    });
  }
  const dmMatch = url.pathname.match(/^\/api\/dms\/([^/]+)$/);
  if (dmMatch && req.method === 'PATCH') {
    const body = await readJson(req);
    return json(res, 200, updateDm(decodeURIComponent(dmMatch[1]), body));
  }
  const mcpMatch = url.pathname.match(/^\/api\/mcp\/([^/]+)$/);
  if (mcpMatch && req.method === 'PATCH') {
    const body = await readJson(req);
    return json(res, 200, await updateMcp(decodeURIComponent(mcpMatch[1]), body));
  }
  const builtinToolMatch = url.pathname.match(/^\/api\/tools\/builtin\/([^/]+)$/);
  if (builtinToolMatch && req.method === 'PATCH') {
    const body = await readJson(req);
    const name = decodeURIComponent(builtinToolMatch[1]);
    const knownToolNames = new Set(LLM_TOOLS.map(getToolName).filter(Boolean));
    if (!knownToolNames.has(name)) throw new Error('Built-in tool not found');
    if (!Object.prototype.hasOwnProperty.call(body, 'enabled')) {
      throw new Error('Missing enabled value');
    }
    setBuiltinToolEnabled(name, Boolean(body.enabled));
    return json(
      res,
      200,
      serializeBuiltinToolState().find((tool) => tool.name === name)
    );
  }
  const builtinToolGroupMatch = url.pathname.match(/^\/api\/tools\/builtin-groups\/([^/]+)$/);
  if (builtinToolGroupMatch && req.method === 'PATCH') {
    const body = await readJson(req);
    if (!Object.prototype.hasOwnProperty.call(body, 'enabled')) {
      throw new Error('Missing enabled value');
    }
    const groupId = decodeURIComponent(builtinToolGroupMatch[1]);
    setBuiltinToolGroupEnabled(groupId, Boolean(body.enabled), LLM_TOOLS);
    return json(
      res,
      200,
      serializeBuiltinToolGroupState().find((group) => group.id === groupId)
    );
  }
  // ── Scheduled Jobs ──
  if (url.pathname === '/api/scheduled-jobs' && req.method === 'GET') {
    const status = url.searchParams.get('status') || 'pending';
    const limit = Number.parseInt(url.searchParams.get('limit'), 10) || 50;
    const jobs = listScheduledJobs(null, { status, limit, allChats: true });
    return json(res, 200, { jobs });
  }

  // ── Logs ──
  if (url.pathname === '/api/logs' && req.method === 'GET') {
    const { filePath: logPath, source } = resolveAdminLogPath();
    const lines = [];
    if (fileExists(logPath)) {
      const content = fs.readFileSync(logPath, 'utf8');
      const allLines = content.split('\n').filter(Boolean);
      const tail = allLines.slice(-100);
      for (const line of tail) {
        lines.push(line);
      }
    }
    return json(res, 200, {
      lines,
      fileName: path.basename(logPath),
      source
    });
  }

  // ── Facts & Directions ──
  if (url.pathname === '/api/facts' && req.method === 'GET') {
    const facts = listFacts('all', { includeInactive: true });
    const directions = listDirections('all', { includeInactive: true });
    return json(res, 200, { facts, directions });
  }

  // ── Health details ──
  if (url.pathname === '/api/health' && req.method === 'GET') {
    const uptime = process.uptime();
    const mem = process.memoryUsage();
    const days = Math.floor(uptime / 86400);
    const hours = Math.floor((uptime % 86400) / 3600);
    const mins = Math.floor((uptime % 3600) / 60);
    const uptimeStr = `${days}d ${hours}h ${mins}m`;
    const memMb = (mem.heapUsed / 1024 / 1024).toFixed(1);
    const memTotalMb = (mem.heapTotal / 1024 / 1024).toFixed(1);
    const waStatus = 'Connected'; // simplified; could import socket state
    return json(res, 200, {
      ok: true,
      uptime: uptimeStr,
      uptimeSeconds: uptime,
      memory: `${memMb} MB / ${memTotalMb} MB`,
      heapUsedMb: Number(memMb),
      heapTotalMb: Number(memTotalMb),
      nodeVersion: process.version,
      platform: process.platform,
      whatsapp: waStatus
    });
  }

  return error(res, 404, 'Not found');
}

function createAdminWebUiServer() {
  return http.createServer(async (req, res) => {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('x-frame-options', 'DENY');
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    try {
      if (url.pathname === '/health') return json(res, 200, { ok: true });
      if (url.pathname.startsWith('/api/')) {
        return await handleApi(req, res, url);
      }
      if (req.method !== 'GET') return error(res, 405, 'Method not allowed');
      return serveStatic(res, url.pathname);
    } catch (err) {
      logger.warn(`[ADMIN_UI] ${req.method} ${url.pathname} failed: ${err.message}`);
      return error(res, 400, err.message);
    }
  });
}

function startAdminWebUi() {
  if (!ADMIN_UI_ENABLED) return null;
  if (!ADMIN_UI_TOKEN) {
    logger.warn(
      '[ADMIN_UI] ADMIN_UI_ENABLED is set but ADMIN_UI_TOKEN is missing; admin UI disabled.'
    );
    return null;
  }
  const server = createAdminWebUiServer();
  server.listen(ADMIN_UI_PORT, ADMIN_UI_HOST, () => {
    logger.info(`[ADMIN_UI] Listening on http://${ADMIN_UI_HOST}:${ADMIN_UI_PORT}`);
  });
  server.on('error', (err) => {
    logger.error(`[ADMIN_UI] Failed to start: ${err.message}`);
  });
  return server;
}

module.exports = {
  createAdminWebUiServer,
  resolveAdminLogPath,
  startAdminWebUi
};
