const {
  ANTHROPIC_MODEL,
  CODEX_MODEL,
  COMMANDCODE_MODEL,
  GROK_MODEL,
  OPENAI_MODEL,
  OPENROUTER_MODEL,
  DEEPSEEK_MODEL,
  GEMINI_CLI_MODEL,
  GEMINI_MODEL,
  LLM_PROVIDER,
  LMSTUDIO_MODEL,
  OLLAMA_MODEL,
  OPENCODE_MODEL
} = require('../config');
const config = require('../config'); // keys are read live (the panel can change them)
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
const {
  callOpenAIChat,
  callGrokChat,
  callOpenRouterChat
} = require('./openai-compatible-providers');
const { callAnthropicChat } = require('./anthropic-provider');
const { callCommandCodeChat } = require('./commandcode-provider');
const { evaluateProvider, privacyBlockedError } = require('./privacy');
const { withRetry, CircuitBreaker, errorMessage } = require('./resilience');
const { recordTokenUsage } = require('../history');

const DEFAULT_PROVIDER_MODELS = {
  ollama: OLLAMA_MODEL,
  gemini: GEMINI_MODEL,
  gemini_cli: GEMINI_CLI_MODEL,
  deepseek: DEEPSEEK_MODEL,
  codex: CODEX_MODEL,
  opencode: OPENCODE_MODEL,
  lmstudio: LMSTUDIO_MODEL,
  openai: OPENAI_MODEL,
  grok: GROK_MODEL,
  anthropic: ANTHROPIC_MODEL,
  openrouter: OPENROUTER_MODEL,
  commandcode: COMMANDCODE_MODEL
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

// API-key providers that join the fallback chain only when their key is set.
const keyedProviders = [
  ['OpenRouter', 'openrouter', callOpenRouterChat, () => config.OPENROUTER_API_KEY],
  ['OpenAI', 'openai', callOpenAIChat, () => config.OPENAI_API_KEY],
  ['Anthropic', 'anthropic', callAnthropicChat, () => config.ANTHROPIC_API_KEY],
  ['Grok', 'grok', callGrokChat, () => config.GROK_API_KEY]
].map(([label, provider, call, apiKey]) => ({
  label,
  provider,
  apiKey,
  breaker: new CircuitBreaker(label, { maxFailures: 2, resetTimeout: 60000 }),
  call
}));

const commandCodeBreaker = new CircuitBreaker('Command Code', {
  maxFailures: 1,
  resetTimeout: 60000
});

function withBreaker(breaker, call, maxRetries = 2) {
  return (messages, temperature, model, options = {}) =>
    breaker.call(() =>
      withRetry(() => call(messages, temperature, { ...options, model }), {
        maxRetries,
        baseDelay: 1000
      })
    );
}

const PROVIDER_LABELS = {
  ollama: 'Ollama',
  gemini: 'Gemini',
  gemini_cli: 'Gemini CLI',
  deepseek: 'DeepSeek',
  codex: 'Codex',
  opencode: 'OpenCode',
  lmstudio: 'LM Studio',
  openai: 'OpenAI',
  grok: 'Grok',
  anthropic: 'Anthropic',
  openrouter: 'OpenRouter',
  commandcode: 'Command Code'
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
  'OpenRouter',
  'OpenAI',
  'Anthropic',
  'Grok',
  'Codex',
  'Gemini CLI',
  'Command Code'
];

function allBreakers() {
  return [
    ollamaBreaker,
    geminiBreaker,
    geminiCliBreaker,
    codexBreaker,
    deepseekBreaker,
    opencodeBreaker,
    lmstudioBreaker,
    commandCodeBreaker,
    ...keyedProviders.map((entry) => entry.breaker)
  ];
}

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

  logger.info(
    `[ROUTER] circuit status — ${allBreakers()
      .map((breaker) => {
        const status = breaker.status();
        return `${breaker.name}: ${status.state} (${status.failures} failures)`;
      })
      .join(', ')}`
  );

  const available = [];
  const blocked = [];
  let permitted = 0;
  const wrapProvider = (label, fn) => {
    const provider = LABEL_TO_PROVIDER[label];
    const model = options.modelOverride || getModelForGid(provider, gid);
    const providerOptions =
      provider === 'deepseek' ? { ...options, deepseek: getDeepSeekConfigForGid(gid) } : options;
    return [label, (msgs, temp) => fn(msgs, temp, model, providerOptions), model];
  };
  const maybeAddProvider = (label, breaker, fn) => {
    const provider = LABEL_TO_PROVIDER[label];
    if (overrideProvider && provider !== overrideProvider) return;
    const model = options.modelOverride || getModelForGid(provider, gid);
    const verdict = evaluateProvider(provider, model);
    if (!verdict.allowed) {
      if (!blocked.includes(verdict.reason)) blocked.push(verdict.reason);
      return;
    }
    permitted += 1;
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
    for (const entry of keyedProviders) {
      if (entry.apiKey() || [preferred, overrideProvider].includes(entry.provider)) {
        maybeAddProvider(entry.label, entry.breaker, withBreaker(entry.breaker, entry.call));
      }
    }
    // A local CLI that may not be installed: only when chosen explicitly.
    if (preferred === 'commandcode' || overrideProvider === 'commandcode') {
      maybeAddProvider(
        'Command Code',
        commandCodeBreaker,
        withBreaker(commandCodeBreaker, callCommandCodeChat, 1)
      );
    }
  };
  addAvailableProviders();

  if (blocked.some((reason) => reason.startsWith(`${preferred}`))) {
    logger.warn(
      `[ROUTER] preferred provider "${preferred}" blocked by privacy setting, using others`
    );
  }

  // Nothing passed the privacy check (closed or open circuit alike): refuse instead of leaking.
  if (available.length === 0 && blocked.length > 0 && permitted === 0) {
    throw privacyBlockedError(blocked);
  }

  if (available.length === 0) {
    if (overrideProvider) {
      throw new Error(`Provider override "${overrideProvider}" is unavailable`);
    }
    allBreakers().forEach((breaker) => breaker.reset());
    logger.warn('[ROUTER] All circuits open, reset to half-open');
    addAvailableProviders();
  }

  const preferredFirst = orderProviders(available, preferred);

  return callBestEffortProvider(preferredFirst, messages, temperature, gid);
}

function providerBreakerStatus() {
  return allBreakers().map((breaker) => breaker.status());
}

function resetProviderBreakers() {
  allBreakers().forEach((breaker) => breaker.reset());
}

module.exports = {
  callProvider,
  providerBreakerStatus,
  resetProviderBreakers,
  getDmModel,
  getDmProvider,
  getModelForGid,
  getProviderForGid,
  getDeepSeekConfigForGid,
  orderProviders,
  setDmModel,
  setDmProvider
};
