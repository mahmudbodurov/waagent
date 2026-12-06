const assert = require('assert');

const {
  defaultShouldRetry,
  errorMessage,
  isBillingError,
  CircuitBreaker
} = require('../src/providers/resilience');

assert.strictEqual(errorMessage(new Error('')), 'empty provider error');
assert.strictEqual(defaultShouldRetry(new Error('')), false);

const rateLimited = new Error('OpenCode API failed with 429: rate limit');
rateLimited.statusCode = 429;
assert.strictEqual(defaultShouldRetry(rateLimited), false);

const badRequest = new Error('Provider failed with 400');
assert.strictEqual(defaultShouldRetry(badRequest), false);

const transient = new Error('ECONNRESET');
assert.strictEqual(defaultShouldRetry(transient), true);

// Out of credits: the provider is paused for 30 minutes after the first failure.
const noCredits = new Error('Ollama chat failed with 402: {"error":"Add usage credits"}');
assert.strictEqual(isBillingError(noCredits), true);
assert.strictEqual(isBillingError(new Error('insufficient_quota')), true);
assert.strictEqual(isBillingError(transient), false);

(async () => {
  const breaker = new CircuitBreaker('Test', { maxFailures: 2, resetTimeout: 60000 });
  await breaker.call(() => Promise.reject(noCredits)).catch(() => {});
  assert.strictEqual(breaker.isOpen(), true, 'one billing error opens the breaker');
  assert.ok(breaker.status().retryInSec > 25 * 60);

  const other = new CircuitBreaker('Other', { maxFailures: 2, resetTimeout: 60000 });
  await other.call(() => Promise.reject(transient)).catch(() => {});
  assert.strictEqual(other.isOpen(), false, 'one ordinary error does not');
  await other.call(() => Promise.reject(transient)).catch(() => {});
  assert.ok(other.isOpen() && other.status().retryInSec <= 60);

  console.log('resilience tests passed');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
