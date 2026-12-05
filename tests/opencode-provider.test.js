const assert = require('assert');

const {
  chatCompletionsUrl,
  ollamaMessagesToOpenAI,
  parseOpenCodeResponse,
  parseTextToolCalls
} = require('../src/providers/opencode-provider');

const allowedTools = new Set(['search_web', 'deep_research']);

assert.strictEqual(
  chatCompletionsUrl('https://opencode.ai/zen/v1'),
  'https://opencode.ai/zen/v1/chat/completions'
);
assert.strictEqual(
  chatCompletionsUrl('https://openrouter.ai/api/v1/chat/completions'),
  'https://openrouter.ai/api/v1/chat/completions'
);

assert.deepStrictEqual(
  parseTextToolCalls(
    'Let me check.\n_call: deep_research {"question":"OpenCode Zen API","depth":"normal"}',
    allowedTools
  ),
  [
    {
      function: {
        name: 'deep_research',
        arguments: {
          question: 'OpenCode Zen API',
          depth: 'normal'
        }
      }
    }
  ]
);

assert.deepStrictEqual(
  parseOpenCodeResponse(
    {
      usage: {
        prompt_tokens: 12,
        completion_tokens: 4,
        total_tokens: 16,
        prompt_tokens_details: { cached_tokens: 3 }
      },
      choices: [
        {
          finish_reason: 'tool_calls',
          message: {
            content: null,
            tool_calls: [
              {
                type: 'function',
                function: {
                  name: 'search_web',
                  arguments: '{"query":"OpenCode Zen"}'
                }
              }
            ]
          }
        }
      ]
    },
    allowedTools
  ).message.tool_calls,
  [
    {
      id: undefined,
      type: 'function',
      function: {
        name: 'search_web',
        arguments: { query: 'OpenCode Zen' }
      }
    }
  ]
);

assert.deepStrictEqual(
  ollamaMessagesToOpenAI([
    {
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          id: 'call_search_web_0',
          type: 'function',
          function: {
            name: 'search_web',
            arguments: { query: 'OpenCode Zen' }
          }
        }
      ]
    },
    {
      role: 'tool',
      tool_call_id: 'call_search_web_0',
      tool_name: 'search_web',
      content: 'result text'
    }
  ]),
  [
    {
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          id: 'call_search_web_0',
          type: 'function',
          function: {
            name: 'search_web',
            arguments: '{"query":"OpenCode Zen"}'
          }
        }
      ]
    },
    {
      role: 'tool',
      tool_call_id: 'call_search_web_0',
      content: 'result text'
    }
  ]
);

assert.deepStrictEqual(
  parseOpenCodeResponse(
    {
      usage: {
        prompt_tokens: 12,
        completion_tokens: 4,
        total_tokens: 16,
        prompt_tokens_details: { cached_tokens: 3 }
      },
      choices: [
        {
          finish_reason: 'stop',
          message: { content: 'ok' }
        }
      ]
    },
    allowedTools
  ).usage,
  {
    inputTokens: 12,
    outputTokens: 4,
    totalTokens: 16,
    cacheHitTokens: 3,
    cacheMissTokens: 9
  }
);

console.log('opencode provider tests passed');
