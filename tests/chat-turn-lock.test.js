const assert = require('assert');

const { runExclusive, chainPerKey, _chatChains } = require('../src/chat-turn-lock');

const flush = () => new Promise((r) => setTimeout(r, 0));

(async () => {
  // Same key runs strictly sequentially.
  const events = [];
  const defer = () => {
    let resolve;
    const promise = new Promise((r) => {
      resolve = r;
    });
    return { promise, resolve };
  };

  const a = defer();
  const p1 = runExclusive('chat-x', async () => {
    events.push('a:start');
    await a.promise;
    events.push('a:end');
  });
  const p2 = runExclusive('chat-x', async () => {
    events.push('b:start');
  });
  await flush();
  assert.deepStrictEqual(events, ['a:start'], 'second run must wait for the first');
  a.resolve();
  await Promise.all([p1, p2]);
  assert.deepStrictEqual(events, ['a:start', 'a:end', 'b:start']);

  // Different keys run concurrently (no cross-key blocking).
  const order = [];
  const y = defer();
  const py = runExclusive('chat-y', async () => {
    order.push('y:start');
    await y.promise;
    order.push('y:end');
  });
  const pz = runExclusive('chat-z', async () => {
    order.push('z:run');
  });
  await pz;
  assert.deepStrictEqual(order, ['y:start', 'z:run'], 'distinct keys do not block each other');
  y.resolve();
  await py;

  // Falsy key runs without locking and creates no chain entry.
  const before = _chatChains.size;
  await runExclusive(null, async () => {});
  await runExclusive('', async () => {});
  assert.strictEqual(_chatChains.size, before, 'falsy keys must not register a chain');

  // Settled chains are cleaned up.
  await runExclusive('chat-temp', async () => {});
  await flush();
  assert.strictEqual(_chatChains.has('chat-temp'), false);

  // A rejecting run still lets the next queued run for the same key proceed.
  let recovered = false;
  const failing = runExclusive('chat-fail', async () => {
    throw new Error('boom');
  });
  const recovering = runExclusive('chat-fail', async () => {
    recovered = true;
  });
  await failing.catch(() => {});
  await recovering;
  assert.strictEqual(recovered, true);

  // chainPerKey is generic over the map it is given.
  const customMap = new Map();
  await chainPerKey(customMap, 'k', async () => {});
  await flush();
  assert.strictEqual(customMap.has('k'), false);

  console.log('chat turn lock tests passed');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
