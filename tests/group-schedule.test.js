const assert = require('assert');

const { normalizeBotScheduleTime } = require('../src/bot/handlers/group-config-handlers');
const {
  formatNewsItems,
  buildNewsToolContextMessage,
  buildScheduledNewsPrompt,
  buildScheduledNewsMessage,
  historyMetadataForSentMessage,
  chainPerKey
} = require('../src/bot/schedulers');

assert.strictEqual(normalizeBotScheduleTime('9:00'), '09:00');
assert.strictEqual(normalizeBotScheduleTime('09:00'), '09:00');
assert.strictEqual(normalizeBotScheduleTime('23:59'), '23:59');
assert.strictEqual(normalizeBotScheduleTime('off'), null);
assert.strictEqual(normalizeBotScheduleTime('24:00'), undefined);
assert.strictEqual(normalizeBotScheduleTime('12:99'), undefined);

assert.strictEqual(
  formatNewsItems([
    {
      source: 'Test',
      title: 'Headline',
      description: 'Details',
      link: 'https://example.com/news'
    }
  ]),
  '- [Test] Headline: Details (https://example.com/news)'
);

const newsContextMessage = buildNewsToolContextMessage(
  [
    {
      source: 'Test',
      title: 'Headline',
      description: 'Details',
      link: 'https://example.com/news'
    }
  ],
  'test'
);
assert.strictEqual(newsContextMessage.text, 'get_news');
assert.strictEqual(newsContextMessage.toolCallId, 'call_get_news_auto_test');
assert.deepStrictEqual(JSON.parse(newsContextMessage.toolCallJson), {
  id: 'call_get_news_auto_test',
  type: 'function',
  function: { name: 'get_news', arguments: '{}' }
});
assert.match(newsContextMessage.quotedText, /Latest news:\\n- \[Test\] Headline/);
assert.match(buildScheduledNewsPrompt(), /casual, natural WhatsApp news update/);
assert.match(buildScheduledNewsPrompt(), /avoid robotic bullet dumping/);
assert.strictEqual(
  buildScheduledNewsMessage('Short summary', '- [Test] Headline'),
  '📰 *News Update:*\n\nShort summary'
);
assert.strictEqual(
  buildScheduledNewsMessage('', '- [Test] Headline'),
  '📰 *News Update:*\n\n- [Test] Headline'
);
const sentMetadata = historyMetadataForSentMessage({
  key: { id: 'abc' },
  messageTimestamp: 123
});
assert.deepStrictEqual(sentMetadata, {
  messageKey: { id: 'abc' },
  timestamp: 123
});

// Per-chat scheduled-task serialization: same key runs strictly sequentially,
// different keys may overlap, and one run's failure must not break the chain.
(async () => {
  const chains = new Map();
  const events = [];
  const defer = () => {
    let resolve;
    const promise = new Promise((r) => {
      resolve = r;
    });
    return { promise, resolve };
  };

  const flush = () => new Promise((r) => setTimeout(r, 0));

  const a = defer();
  const b = defer();
  const p1 = chainPerKey(chains, 'chat', async () => {
    events.push('a:start');
    await a.promise;
    events.push('a:end');
  });
  const p2 = chainPerKey(chains, 'chat', async () => {
    events.push('b:start');
    await b.promise;
    events.push('b:end');
  });
  // Second job must not start until the first finishes.
  await flush();
  assert.deepStrictEqual(events, ['a:start']);
  a.resolve();
  await p1;
  await flush();
  assert.deepStrictEqual(events, ['a:start', 'a:end', 'b:start']);
  b.resolve();
  await p2;
  assert.deepStrictEqual(events, ['a:start', 'a:end', 'b:start', 'b:end']);

  // A failing run still lets the next queued run for the same key proceed.
  let ranAfterFailure = false;
  const failing = chainPerKey(chains, 'chat', async () => {
    throw new Error('boom');
  });
  const recovering = chainPerKey(chains, 'chat', async () => {
    ranAfterFailure = true;
  });
  await failing.catch(() => {});
  await recovering;
  assert.strictEqual(ranAfterFailure, true);

  // Distinct keys are independent and the map cleans up settled chains.
  await chainPerKey(chains, 'other', async () => {});
  assert.strictEqual(chains.has('other'), false);

  console.log('group schedule tests passed');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
