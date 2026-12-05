const assert = require('assert');

const { detectTextToolCall } = require('../src/tools/calling');

const fn = (r) => r && r.function;

// Zero-arg tools.
assert.strictEqual(fn(detectTextToolCall('_call: get_news')).name, 'get_news');
assert.strictEqual(fn(detectTextToolCall('_call: get_currency')).name, 'get_currency');

// Single-field string tools.
assert.deepStrictEqual(fn(detectTextToolCall('_call: get_weather {"city": "Baku"}')), {
  name: 'get_weather',
  arguments: { city: 'Baku' }
});
assert.deepStrictEqual(fn(detectTextToolCall('_call: get_weather {"location": "Baku"}')), {
  name: 'get_weather',
  arguments: { city: 'Baku' }
});
assert.deepStrictEqual(fn(detectTextToolCall('_call: search_web {"query": "best laptop"}')), {
  name: 'search_web',
  arguments: { query: 'best laptop' }
});
assert.deepStrictEqual(fn(detectTextToolCall('_call: fetch_url {"url": "https://x.com"}')), {
  name: 'fetch_url',
  arguments: { url: 'https://x.com' }
});

// Multi-field tool.
assert.deepStrictEqual(
  fn(detectTextToolCall('_call: convert_currency {"amount": 10, "from": "USD", "to": "EUR"}')),
  { name: 'convert_currency', arguments: { amount: 10, from: 'USD', to: 'EUR' } }
);

// get_chat_history parses an optional JSON body (and defaults to {}).
assert.deepStrictEqual(fn(detectTextToolCall('_call: get_chat_history {"query": "park"}')), {
  name: 'get_chat_history',
  arguments: { query: 'park' }
});
assert.deepStrictEqual(fn(detectTextToolCall('_call: get_chat_history')), {
  name: 'get_chat_history',
  arguments: {}
});

// ask_gemini second variant (unquoted key).
assert.deepStrictEqual(fn(detectTextToolCall("_call: ask_gemini {question: 'hi there'}")), {
  name: 'ask_gemini',
  arguments: { question: 'hi there' }
});

// No match.
assert.strictEqual(detectTextToolCall('just a normal sentence'), null);

console.log('text tool call tests passed');
