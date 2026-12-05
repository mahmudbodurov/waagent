const assert = require('assert');

process.env.DEEPSEEK_THINKING = 'enabled';
process.env.DEEPSEEK_REASONING_EFFORT = 'max';

const {
  buildDeepSeekBody,
  deepSeekChatCompletionsUrl,
  deepSeekMessages,
  parseDeepSeekResponse,
  toolsToDeepSeek
} = require('../src/providers/deepseek-provider');

const searchTool = {
  type: 'function',
  function: {
    name: 'search_web',
    description: 'Search the web.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string' }
      },
      required: ['query']
    }
  }
};

assert.strictEqual(
  deepSeekChatCompletionsUrl('https://api.deepseek.com'),
  'https://api.deepseek.com/chat/completions'
);
assert.strictEqual(
  deepSeekChatCompletionsUrl('https://api.deepseek.com/chat/completions'),
  'https://api.deepseek.com/chat/completions'
);

assert.deepStrictEqual(toolsToDeepSeek([searchTool]), [
  {
    type: 'function',
    function: {
      name: 'search_web',
      description: 'Search the web.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' }
        },
        required: ['query']
      }
    }
  }
]);

assert.deepStrictEqual(
  deepSeekMessages([
    {
      role: 'tool',
      tool_call_id: 'history_search_0',
      tool_name: 'search_web',
      content: 'old result'
    },
    {
      role: 'user',
      content: 'new question'
    }
  ]),
  [
    {
      role: 'user',
      content: 'Previous tool result (search_web):\nold result'
    },
    {
      role: 'user',
      content: 'new question'
    }
  ]
);

assert.deepStrictEqual(
  deepSeekMessages([
    {
      role: 'assistant',
      content: null,
      reasoning_content: 'Need fresh data.',
      tool_calls: [
        {
          id: 'call_search_web_0',
          type: 'function',
          function: {
            name: 'search_web',
            arguments: { query: 'DeepSeek tools' }
          }
        }
      ]
    },
    {
      role: 'tool',
      tool_call_id: 'call_search_web_0',
      content: 'result text'
    }
  ]),
  [
    {
      role: 'assistant',
      content: null,
      reasoning_content: 'Need fresh data.',
      tool_calls: [
        {
          id: 'call_search_web_0',
          type: 'function',
          function: {
            name: 'search_web',
            arguments: '{"query":"DeepSeek tools"}'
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

const body = buildDeepSeekBody(
  [{ role: 'user', content: 'hi' }],
  0.2,
  [searchTool],
  'deepseek-v4-pro'
);
assert.strictEqual(body.model, 'deepseek-v4-pro');
assert.deepStrictEqual(body.thinking, { type: 'enabled' });
assert.strictEqual(body.reasoning_effort, 'max');
assert.strictEqual(body.tool_choice, 'auto');
assert.strictEqual(body.tools.length, 1);

const disabledBody = buildDeepSeekBody(
  [{ role: 'user', content: 'hi' }],
  0.2,
  [searchTool],
  'deepseek-v4-pro',
  { thinking: 'disabled', reasoningEffort: 'low' }
);
assert.deepStrictEqual(disabledBody.thinking, { type: 'disabled' });
assert.strictEqual(disabledBody.reasoning_effort, undefined);

assert.deepStrictEqual(
  parseDeepSeekResponse({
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
          reasoning_content: 'Search first.',
          tool_calls: [
            {
              id: 'call_search_web_0',
              type: 'function',
              function: {
                name: 'search_web',
                arguments: '{"query":"DeepSeek tools"}'
              }
            }
          ]
        }
      }
    ]
  }),
  {
    message: {
      content: '',
      reasoning_content: 'Search first.',
      tool_calls: [
        {
          id: 'call_search_web_0',
          type: 'function',
          function: {
            name: 'search_web',
            arguments: { query: 'DeepSeek tools' }
          }
        }
      ]
    },
    done_reason: 'tool_calls',
    provider: 'deepseek',
    usage: {
      inputTokens: 12,
      outputTokens: 4,
      totalTokens: 16,
      cacheHitTokens: 3,
      cacheMissTokens: 9
    }
  }
);

console.log('deepseek provider tests passed');
