const {
  CODEX_MODEL,
  DEEPSEEK_MODEL,
  GEMINI_CLI_MODEL,
  GEMINI_MODEL,
  LLM_PROVIDER,
  LMSTUDIO_MODEL,
  OLLAMA_MODEL,
  OPENCODE_MODEL
} = require('../config');
const { logger } = require('../logger');
const {
  clearDmProviderConfig,
  getDmDeepSeekConfig,
  loadDmConfig,
  normalizeProvider,
  setDmModelConfig,
  setDmProviderConfig
} = require('../dm-config');
const { loadGroupConfig } = require('../group-config');
const { callOllamaChat } = require('./ollama-provider');
const { callGeminiChat } = require('./gemini-provider');
const { callGeminiCliChat } = require('./gemini-cli-provider');
const { callCodexChat } = require('./codex-provider');
const { callDeepSeekChat } = require('./deepseek-provider');
const { callLMStudioChat } = require('./lmstudio-provider');
const { callOpenCodeChat } = require('./opencode-provider');
const { withRetry, CircuitBreaker, errorMessage } = require('./resilience');
const { recordTokenUsage } = require('../history');

const DEFAULT_PROVIDER_MODELS = {
  ollama: OLLAMA_MODEL,
  gemini: GEMINI_MODEL,
  gemini_cli: GEMINI_CLI_MODEL,
  deepseek: DEEPSEEK_MODEL,
  codex: CODEX_MODEL,
  opencode: OPENCODE_MODEL,
  lmstudio: LMSTUDIO_MODEL
};

function setDmProvider(senderNum, provider) {
  if (provider) {
    setDmProviderConfig(senderNum, provider);
  } else {
    clearDmProviderConfig(senderNum);
  }
}

function getDmProvider(senderNum) {
  return loadDmConfig(senderNum).provider || undefined;
}

function setDmModel(senderNum, provider, model) {
  setDmModelConfig(senderNum, provider, model);
}

function getDmModel(senderNum, provider) {
  const current = loadDmConfig(senderNum).models || {};
  return current[normalizeProvider(provider)];
}

const ollamaBreaker = new CircuitBreaker('Ollama', {
  maxFailures: 3,
  resetTimeout: 30000
});

const geminiBreaker = new CircuitBreaker('Gemini', {
  maxFailures: 3,
  resetTimeout: 30000
});

const geminiCliBreaker = new CircuitBreaker('Gemini CLI', {
  maxFailures: 1,
  resetTimeout: 60000
});

const codexBreaker = new CircuitBreaker('Codex', {
  maxFailures: 1,
  resetTimeout: 30000
});

const deepseekBreaker = new CircuitBreaker('DeepSeek', {
  maxFailures: 1,
  resetTimeout: 60000
});

const opencodeBreaker = new CircuitBreaker('OpenCode', {
  maxFailures: 1,
  resetTimeout: 300000
});

const lmstudioBreaker = new CircuitBreaker('LM Studio', {
  maxFailures: 3,
  resetTimeout: 30000
});

const PROVIDER_LABELS = {
  ollama: 'Ollama',
  gemini: 'Gemini',
  gemini_cli: 'Gemini CLI',
  deepseek: 'DeepSeek',
  codex: 'Codex',
  opencode: 'OpenCode',
  lmstudio: 'LM Studio'
};

const LABEL_TO_PROVIDER = Object.fromEntries(
  Object.entries(PROVIDER_LABELS).map(([provider, label]) => [label, provider])
);

const FALLBACK_ORDER = [
  'Ollama',
  'DeepSeek',
  'OpenCode',
  'LM Studio',
  'Gemini',
  'Codex',
  'Gemini CLI'
];

function getProviderForGid(gid) {
  if (!gid) return LLM_PROVIDER;
  const dmMatch = gid.match(/^dm_(.+)/);
  if (dmMatch) {
    return getDmProvider(dmMatch[1]) || LLM_PROVIDER;
  }
  const gc = loadGroupConfig(gid);
  return normalizeProvider(gc.provider || LLM_PROVIDER);
}

function getModelOverridesForGid(gid) {
  if (!gid) return {};
  const dmMatch = gid.match(/^dm_(.+)/);
  if (dmMatch) {
    return loadDmConfig(dmMatch[1]).models || {};
  }
  const gc = loadGroupConfig(gid);
  return gc.models || {};
}

function getModelForGid(provider, gid) {
  const normalizedProvider = normalizeProvider(provider);
  const overrides = getModelOverridesForGid(gid);
  return overrides[normalizedProvider] || DEFAULT_PROVIDER_MODELS[normalizedProvider];
}

function getDeepSeekConfigForGid(gid) {
  if (!gid) return {};
  const dmMatch = gid.match(/^dm_(.+)/);
  if (dmMatch) {
    return getDmDeepSeekConfig(dmMatch[1]);
  }
  const gc = loadGroupConfig(gid);
  return gc.deepseek || {};
}

async function callOllamaWithResilience(messages, temperature, model, options = {}) {
  return ollamaBreaker.call(() =>
    withRetry(() => callOllamaChat(messages, temperature, { ...options, model }), {
      maxRetries: 2,
      baseDelay: 1000
    })
  );
}

async function callGeminiWithResilience(messages, temperature, model, options = {}) {
  return geminiBreaker.call(() =>
    withRetry(() => callGeminiChat(messages, temperature, { ...options, model }), {
      maxRetries: 2,
      baseDelay: 1000
    })
  );
}

async function callGeminiCliWithResilience(messages, temperature, model, options = {}) {
  return geminiCliBreaker.call(() =>
    withRetry(() => callGeminiCliChat(messages, temperature, { ...options, model }), {
      maxRetries: 1,
      baseDelay: 1000
    })
  );
}

async function callCodexWithResilience(messages, temperature, model, options = {}) {
  return codexBreaker.call(() =>
    withRetry(() => callCodexChat(messages, temperature, { ...options, model }), {
      maxRetries: 2,
      baseDelay: 1000
    })
  );
}

async function callDeepSeekWithResilience(messages, temperature, model, options = {}) {
  return deepseekBreaker.call(() =>
    withRetry(() => callDeepSeekChat(messages, temperature, { ...options, model }), {
      maxRetries: 2,
      baseDelay: 1000
    })
  );
}

async function callOpenCodeWithResilience(messages, temperature, model, options = {}) {
  return opencodeBreaker.call(() =>
    withRetry(() => callOpenCodeChat(messages, temperature, { ...options, model }), {
      maxRetries: 2,
      baseDelay: 1000
    })
  );
}

async function callLMStudioWithResilience(messages, temperature, model, options = {}) {
  return lmstudioBreaker.call(() =>
    withRetry(() => callLMStudioChat(messages, temperature, { ...options, model }), {
      maxRetries: 2,
      baseDelay: 1000
    })
  );
}

function providerPriority(label, preferred) {
  const preferredLabel =
    PROVIDER_LABELS[normalizeProvider(preferred)] || PROVIDER_LABELS[LLM_PROVIDER] || 'Ollama';
  if (label === preferredLabel) return 0;
  if (label === 'OpenCode') return 1;
  const fallbackIndex = FALLBACK_ORDER.indexOf(label);
  return fallbackIndex === -1 ? FALLBACK_ORDER.length : fallbackIndex + 2;
}

function orderProviders(providers, preferred) {
  return [...providers].sort(
    (a, b) => providerPriority(a[0], preferred) - providerPriority(b[0], preferred)
  );
}

function formatUsageForLog(usage) {
  if (!usage) return 'usage=unavailable';
  let log = `input=${usage.inputTokens || 0} output=${usage.outputTokens || 0} total=${usage.totalTokens || 0} cache_hit=${usage.cacheHitTokens || 0} cache_miss=${usage.cacheMissTokens || 0}`;
  if (usage.reasoningTokens) {
    log += ` reasoning=${usage.reasoningTokens}`;
  }
  return log;
}

function recordProviderUsage(result, providerName, model, gid) {
  if (!result?.usage) return;
  const provider = result.provider || normalizeProvider(providerName);
  logger.info(
    `[USAGE] provider=${provider} model=${model || ''} ${formatUsageForLog(result.usage)}`
  );
  try {
    recordTokenUsage({
      gid,
      provider,
      model,
      usage: result.usage
    });
  } catch (err) {
    logger.warn(`[USAGE] Failed to persist token usage: ${err.message}`);
  }
}

async function callBestEffortProvider(providers, messages, temperature, gid) {
  const errors = [];
  for (const [name, fn, model] of providers) {
    try {
      const result = await fn(messages, temperature);
      recordProviderUsage(result, name, model, gid);
      return result;
    } catch (err) {
      const message = errorMessage(err);
      logger.warn(`[ROUTER] ${name} failed: ${message}`);
      errors.push(`${name}: ${message}`);
    }
  }
  const detail = errors.join('; ');
  throw new Error(`All providers failed — ${detail}`);
}

async function callProvider(messages, temperature, gid, options = {}) {
  const overrideProvider = options.providerOverride
    ? normalizeProvider(options.providerOverride)
    : null;
  const preferred = overrideProvider || getProviderForGid(gid);
  logger.info(
    `[ROUTER] preferred="${preferred}"${overrideProvider ? ' override=true' : ''} for gid="${gid ? gid.substring(0, 20) : 'null'}"`
  );

  const ollamaErr = ollamaBreaker.status();
  const geminiErr = geminiBreaker.status();
  const geminiCliErr = geminiCliBreaker.status();
  const codexErr = codexBreaker.status();
  const deepseekErr = deepseekBreaker.status();
  const opencodeErr = opencodeBreaker.status();
  const lmstudioErr = lmstudioBreaker.status();
  logger.info(
    `[ROUTER] circuit status — Ollama: ${ollamaErr.state} (${ollamaErr.failures} failures), Gemini: ${geminiErr.state} (${geminiErr.failures} failures), Gemini CLI: ${geminiCliErr.state} (${geminiCliErr.failures} failures), DeepSeek: ${deepseekErr.state} (${deepseekErr.failures} failures), Codex: ${codexErr.state} (${codexErr.failures} failures), OpenCode: ${opencodeErr.state} (${opencodeErr.failures} failures), LM Studio: ${lmstudioErr.state} (${lmstudioErr.failures} failures)`
  );

  const available = [];
  const wrapProvider = (label, fn) => {
    const provider = LABEL_TO_PROVIDER[label];
    const model = options.modelOverride || getModelForGid(provider, gid);
    const providerOptions =
      provider === 'deepseek' ? { ...options, deepseek: getDeepSeekConfigForGid(gid) } : options;
    return [label, (msgs, temp) => fn(msgs, temp, model, providerOptions), model];
  };
  const maybeAddProvider = (label, breaker, fn) => {
    if (overrideProvider && LABEL_TO_PROVIDER[label] !== overrideProvider) return;
    if (!breaker.isOpen()) {
      available.push(wrapProvider(label, fn));
    }
  };
  const addAvailableProviders = () => {
    maybeAddProvider('Ollama', ollamaBreaker, callOllamaWithResilience);
    maybeAddProvider('DeepSeek', deepseekBreaker, callDeepSeekWithResilience);
    maybeAddProvider('OpenCode', opencodeBreaker, callOpenCodeWithResilience);
    maybeAddProvider('LM Studio', lmstudioBreaker, callLMStudioWithResilience);
    maybeAddProvider('Gemini', geminiBreaker, callGeminiWithResilience);
    maybeAddProvider('Codex', codexBreaker, callCodexWithResilience);
    maybeAddProvider('Gemini CLI', geminiCliBreaker, callGeminiCliWithResilience);
  };
  addAvailableProviders();

  if (available.length === 0) {
    if (overrideProvider) {
      throw new Error(`Provider override "${overrideProvider}" is unavailable`);
    }
    ollamaBreaker.reset();
    geminiBreaker.reset();
    geminiCliBreaker.reset();
    deepseekBreaker.reset();
    codexBreaker.reset();
    opencodeBreaker.reset();
    lmstudioBreaker.reset();
    logger.warn('[ROUTER] All circuits open, reset to half-open');
    addAvailableProviders();
  }

  const preferredFirst = orderProviders(available, preferred);

  return callBestEffortProvider(preferredFirst, messages, temperature, gid);
}

module.exports = {
  callProvider,
  getDmModel,
  getDmProvider,
  getModelForGid,
  getProviderForGid,
  getDeepSeekConfigForGid,
  orderProviders,
  setDmModel,
  setDmProvider
};
