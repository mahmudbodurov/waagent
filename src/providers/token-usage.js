function numberOrZero(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? Math.trunc(numeric) : 0;
}

function normalizeOpenAIUsage(rawUsage) {
  const usage = rawUsage || {};
  const inputTokens = numberOrZero(usage.prompt_tokens ?? usage.input_tokens);
  const outputTokens = numberOrZero(usage.completion_tokens ?? usage.output_tokens);
  const totalTokens = numberOrZero(usage.total_tokens) || inputTokens + outputTokens;
  const details = usage.prompt_tokens_details || usage.input_tokens_details || {};
  const completionDetails = usage.completion_tokens_details || {};
  const cacheHitTokens = numberOrZero(
    details.cached_tokens ?? details.cache_read_input_tokens ?? details.cached_input_tokens
  );
  const cacheMissTokens = Math.max(inputTokens - cacheHitTokens, 0);
  const reasoningTokens = numberOrZero(completionDetails.reasoning_tokens);
  const normalized = {
    inputTokens,
    outputTokens,
    totalTokens,
    cacheHitTokens,
    cacheMissTokens
  };
  if (reasoningTokens > 0) normalized.reasoningTokens = reasoningTokens;
  return normalized;
}

function normalizeGeminiUsage(rawUsage) {
  const usage = rawUsage || {};
  const inputTokens = numberOrZero(usage.promptTokenCount);
  const outputTokens = numberOrZero(usage.candidatesTokenCount);
  const totalTokens = numberOrZero(usage.totalTokenCount) || inputTokens + outputTokens;
  const cacheHitTokens = numberOrZero(usage.cachedContentTokenCount);
  const cacheMissTokens = Math.max(inputTokens - cacheHitTokens, 0);
  return {
    inputTokens,
    outputTokens,
    totalTokens,
    cacheHitTokens,
    cacheMissTokens
  };
}

function normalizeOllamaUsage(json) {
  const inputTokens = numberOrZero(json?.prompt_eval_count);
  const outputTokens = numberOrZero(json?.eval_count);
  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    cacheHitTokens: 0,
    cacheMissTokens: inputTokens
  };
}

function normalizeTokenUsage(provider, json) {
  const normalizedProvider = String(provider || json?.provider || '').toLowerCase();
  let usage;
  if (normalizedProvider === 'gemini') {
    usage = normalizeGeminiUsage(json?.usageMetadata || json?.usage);
  } else if (normalizedProvider === 'ollama') {
    usage = normalizeOllamaUsage(json);
  } else {
    usage = normalizeOpenAIUsage(json?.usage);
  }

  if (
    usage.inputTokens === 0 &&
    usage.outputTokens === 0 &&
    usage.totalTokens === 0 &&
    usage.cacheHitTokens === 0 &&
    usage.cacheMissTokens === 0 &&
    numberOrZero(usage.reasoningTokens) === 0
  ) {
    return null;
  }

  return usage;
}

module.exports = {
  normalizeTokenUsage
};
