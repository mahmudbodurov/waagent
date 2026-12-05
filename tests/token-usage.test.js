const assert = require('assert');

const { normalizeTokenUsage } = require('../src/providers/token-usage');

assert.deepStrictEqual(
  normalizeTokenUsage('opencode', {
    usage: {
      prompt_tokens: 100,
      completion_tokens: 25,
      total_tokens: 125,
      prompt_tokens_details: { cached_tokens: 40 }
    }
  }),
  {
    inputTokens: 100,
    outputTokens: 25,
    totalTokens: 125,
    cacheHitTokens: 40,
    cacheMissTokens: 60
  }
);

assert.deepStrictEqual(
  normalizeTokenUsage('gemini', {
    usageMetadata: {
      promptTokenCount: 80,
      candidatesTokenCount: 20,
      totalTokenCount: 100,
      cachedContentTokenCount: 15
    }
  }),
  {
    inputTokens: 80,
    outputTokens: 20,
    totalTokens: 100,
    cacheHitTokens: 15,
    cacheMissTokens: 65
  }
);

assert.deepStrictEqual(
  normalizeTokenUsage('ollama', {
    prompt_eval_count: 42,
    eval_count: 11
  }),
  {
    inputTokens: 42,
    outputTokens: 11,
    totalTokens: 53,
    cacheHitTokens: 0,
    cacheMissTokens: 42
  }
);

assert.strictEqual(normalizeTokenUsage('opencode', { usage: {} }), null);

console.log('token usage tests passed');
