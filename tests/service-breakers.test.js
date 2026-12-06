// External services pause after repeated failures and come back on their own.
const assert = require('assert');

process.env.OWNER_NUMBER = '100000000000001@lid';

const {
  ServiceBreaker,
  guardService,
  httpError,
  serviceBreakerStatus,
  resetServiceBreakers
} = require('../src/services/breakers');

const realNow = Date.now;
let now = 1_000_000;
Date.now = () => now;

async function main() {
  const b = new ServiceBreaker('test-outage');
  b.failure(500);
  b.failure(new Error('socket hang up'));
  assert.ok(b.allow(), 'two failures keep it closed');
  b.failure(503);
  assert.strictEqual(b.allow(), false, 'third failure opens it');
  assert.strictEqual(b.status().state, 'open');
  assert.strictEqual(b.status().retryInSec, 60);
  now += 60_000;
  assert.ok(b.allow(), 'half-open after the cooldown');
  b.failure(500);
  assert.strictEqual(b.status().retryInSec, 120, 'a failed probe doubles the pause');
  now += 120_000;
  assert.ok(b.allow());
  b.success();
  assert.strictEqual(b.status().state, 'closed');
  assert.strictEqual(b.status().failures, 0);
  console.log('ok - three failures pause a service; a probe after the pause closes it again');

  const auth = new ServiceBreaker('test-auth');
  auth.failure(401);
  assert.strictEqual(auth.allow(), false, 'a rejected key pauses at once');
  assert.strictEqual(auth.status().retryInSec, 600);
  const bad = new ServiceBreaker('test-query');
  for (let i = 0; i < 5; i++) bad.failure(404);
  assert.ok(bad.allow(), '404 is a bad query, not an outage');
  const limited = new ServiceBreaker('test-429');
  limited.failure(429);
  assert.strictEqual(limited.allow(), false, 'rate limit pauses at once');
  console.log('ok - bad keys and rate limits pause at once; 400/404 do not count');

  let calls = 0;
  const failing = () => {
    calls++;
    return Promise.reject(httpError('giphy-test', 402));
  };
  await assert.rejects(guardService('giphy-test', failing), /HTTP 402/);
  await assert.rejects(guardService('giphy-test', failing), (err) => err.servicePaused);
  assert.strictEqual(calls, 1, 'a paused service is not called');
  assert.ok(serviceBreakerStatus().some((s) => s.name === 'giphy-test' && s.state === 'open'));
  resetServiceBreakers();
  assert.strictEqual(await guardService('giphy-test', async () => 'ok'), 'ok');
  console.log('ok - guardService skips paused services; reset brings them back');
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => {
    Date.now = realNow;
  });
