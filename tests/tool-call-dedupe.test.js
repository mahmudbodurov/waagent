const assert = require('assert');

const { readOnlyToolCacheKey, shouldForceFinalFromToolBudget } = require('../src/tools/calling');

const call = (name, args) => ({ function: { name, arguments: args || {} } });

// Read-only fetch tools produce a stable signature keyed by name + args.
assert.strictEqual(
  readOnlyToolCacheKey(call('get_news', { category: 'business', limit: 5 })),
  'get_news:{"category":"business","limit":5}'
);
assert.strictEqual(readOnlyToolCacheKey(call('get_news', {})), 'get_news:{}');
assert.strictEqual(
  readOnlyToolCacheKey(
    call('tool_discovery', {
      action: 'call',
      tool_name: 'search_web',
      arguments: { query: 'news' }
    })
  ),
  'tool_discovery:{"action":"call","tool_name":"search_web","arguments":{"query":"news"}}'
);
assert.strictEqual(
  readOnlyToolCacheKey(call('get_weather', { city: 'Baku' })),
  readOnlyToolCacheKey(call('get_weather', { city: 'Baku' }))
);

// Different args must not collide.
assert.notStrictEqual(
  readOnlyToolCacheKey(call('get_chat_history', { query: 'a' })),
  readOnlyToolCacheKey(call('get_chat_history', { query: 'b' }))
);

// Action / side-effecting tools are never cached.
for (const name of [
  'send_image',
  'send_message',
  'create_scheduled_task',
  'create_recurring_task'
]) {
  assert.strictEqual(
    readOnlyToolCacheKey(call(name, { x: 1 })),
    null,
    `${name} must not be cacheable`
  );
}

// Malformed calls yield no key.
assert.strictEqual(readOnlyToolCacheKey({}), null);
assert.strictEqual(readOnlyToolCacheKey(null), null);

assert.strictEqual(
  shouldForceFinalFromToolBudget([{ name: 'tool_discovery' }, { name: 'search_web' }]),
  false,
  'discovery plus one data tool should not force final'
);
assert.strictEqual(
  shouldForceFinalFromToolBudget([{ name: 'get_news' }, { name: 'search_web' }]),
  false,
  'two read-only data tool results should still allow more evidence by default'
);
assert.strictEqual(
  shouldForceFinalFromToolBudget([
    { name: 'get_news' },
    { name: 'search_web' },
    { name: 'search_web' },
    { name: 'fetch_url' },
    { name: 'read_webpage' },
    { name: 'get_chat_history' }
  ]),
  true,
  'six read-only data tool results should force final by default'
);

console.log('tool call dedupe tests passed');
