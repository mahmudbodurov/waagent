const assert = require('assert');

const { defaultShouldRetry, errorMessage } = require('../src/providers/resilience');

assert.strictEqual(errorMessage(new Error('')), 'empty provider error');
assert.strictEqual(defaultShouldRetry(new Error('')), false);

const rateLimited = new Error('OpenCode API failed with 429: rate limit');
rateLimited.statusCode = 429;
assert.strictEqual(defaultShouldRetry(rateLimited), false);

const badRequest = new Error('Provider failed with 400');
assert.strictEqual(defaultShouldRetry(badRequest), false);

const transient = new Error('ECONNRESET');
assert.strictEqual(defaultShouldRetry(transient), true);

console.log('resilience tests passed');
