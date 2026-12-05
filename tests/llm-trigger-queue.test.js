const assert = require('assert');

const { LlmTriggerQueue, buildQueuedTurn } = require('../src/llm-trigger-queue');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function testCoalescesBurstIntoOneTurn() {
  const queue = new LlmTriggerQueue({ delayMs: 15, maxDelayMs: 100 });
  const calls = [];

  const handler = async (batch) => {
    calls.push(batch.map((item) => item.text));
    return 'ok';
  };

  const first = queue.enqueue('dm:1', { text: 'GRAB' }, handler);
  const second = queue.enqueue('dm:1', { text: 'Sehmi' }, handler);
  const third = queue.enqueue('dm:1', { text: '1 sehmin qiymeti 3.50 usd' }, handler);

  assert.deepStrictEqual(await Promise.all([first, second, third]), ['ok', 'ok', 'ok']);
  assert.deepStrictEqual(calls, [['GRAB', 'Sehmi', '1 sehmin qiymeti 3.50 usd']]);
}

async function testInjectsIntoActiveTurn() {
  const queue = new LlmTriggerQueue({ delayMs: 5, maxDelayMs: 50 });
  const calls = [];
  let releaseFirst;
  const firstRunning = new Promise((resolve) => {
    releaseFirst = resolve;
  });

  const handler = async (batch, turn) => {
    calls.push(batch.map((item) => item.text));
    if (calls.length === 1) {
      await firstRunning;
      const injected = turn.consumeInjectedItems();
      if (injected.length > 0) {
        return turn.retryWithInjected();
      }
    }
    return `turn-${calls.length}`;
  };

  const first = queue.enqueue('dm:2', { text: 'first' }, handler);
  await sleep(20);
  assert.strictEqual(queue.isInFlight('dm:2'), true);

  const second = queue.enqueue('dm:2', { text: 'second' }, handler);
  releaseFirst();

  assert.strictEqual(await first, 'turn-2');
  assert.strictEqual(await second, 'turn-2');
  assert.deepStrictEqual(calls, [['first'], ['first', 'second']]);
}

async function testAbsorbsIntoActiveTurnWithoutRetry() {
  const queue = new LlmTriggerQueue({ delayMs: 5, maxDelayMs: 50 });
  const calls = [];
  let releaseFirst;
  const firstRunning = new Promise((resolve) => {
    releaseFirst = resolve;
  });

  const handler = async (batch, turn) => {
    calls.push(batch.map((item) => item.text));
    await firstRunning;
    const injected = turn.absorbInjectedItems();
    if (injected.length > 0) {
      calls.push([...batch, ...injected].map((item) => item.text));
    }
    return 'same-turn';
  };

  const first = queue.enqueue('dm:3', { text: 'weather' }, handler);
  await sleep(20);
  const second = queue.enqueue('dm:3', { text: 'can walk?' }, handler);
  releaseFirst();

  assert.strictEqual(await first, 'same-turn');
  assert.strictEqual(await second, 'same-turn');
  assert.deepStrictEqual(calls, [['weather'], ['weather', 'can walk?']]);
}

function testBuildQueuedTurn() {
  const single = buildQueuedTurn([
    { text: 'Aaşdır', voiceText: '', quotedText: 'GRAB', imageDesc: '' }
  ]);
  assert(single.includes('Aaşdır'));
  assert(single.includes('replying to'));

  const burst = buildQueuedTurn(
    [
      { text: 'GRAB', senderLabel: 'Mahmud' },
      { text: 'Sehmi', senderLabel: 'Mahmud' },
      { text: '100 faizlik artim qacilmazdir', senderLabel: 'Mahmud' }
    ],
    { label: 'user' }
  );
  assert(burst.includes('quick succession'));
  assert(burst.includes('1. Mahmud: GRAB'));
  assert(burst.includes('3. Mahmud: 100 faizlik artim qacilmazdir'));
}

(async () => {
  await testCoalescesBurstIntoOneTurn();
  await testInjectsIntoActiveTurn();
  await testAbsorbsIntoActiveTurnWithoutRetry();
  testBuildQueuedTurn();
  console.log('llm trigger queue tests passed');
})();
