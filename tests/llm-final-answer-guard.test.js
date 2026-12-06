const assert = require('assert');

const {
  buildMessagesFromContextMessages,
  recentToolResultsFromContext,
  latestUnresolvedSchedulingFailure
} = require('../src/tools/calling');
const {
  buildToolResultMessages,
  buildToolResultMessage,
  formatToolResults
} = require('../src/tools/executor');

const contextMessages = [
  {
    role: 'tool',
    sender: 'tool',
    text: 'send_image',
    quotedText: JSON.stringify({
      params: { query: 'unique park photos' },
      result: 'Image found and ready to send'
    }),
    toolCallId: 'call_send_image_0',
    toolCallJson: JSON.stringify({
      id: 'call_send_image_0',
      type: 'function',
      function: {
        name: 'send_image',
        arguments: { query: 'unique park photos' }
      }
    }),
    toolReasoningContent: 'Need to send an image.'
  },
  {
    role: 'bot',
    sender: 'bot',
    text: 'Hələ də filtr edirəm, gözlə.'
  }
];

assert.deepStrictEqual(recentToolResultsFromContext(contextMessages), [
  {
    role: 'tool',
    name: 'send_image',
    content: 'Image found and ready to send'
  }
]);

const providerContextMessages = buildMessagesFromContextMessages([
  {
    role: 'user',
    sender: '1111',
    text: 'Yeni xəbər var?'
  },
  ...contextMessages,
  {
    role: 'bot',
    sender: 'bot',
    text: 'Baxıram.'
  }
]);
// Past tool calls are not replayed; a short digest of them follows the last reply instead.
assert.deepStrictEqual(
  providerContextMessages.map((message) => message.role),
  ['user', 'assistant', 'assistant', 'user']
);
assert.match(providerContextMessages[3].content, /^\[Tools you really ran[\s\S]*send_image/);
assert.ok(
  providerContextMessages.every((message) => message.role !== 'tool' && !message.tool_calls),
  'historical tool calls should not be replayed into a new provider turn'
);

const largeToolResult = {
  role: 'tool',
  name: 'fs_directory_tree',
  params: { path: '/repo' },
  content: `${'ROOT\n'.repeat(2600)}TAIL_FILE.js`
};

const formattedLargeResult = formatToolResults([largeToolResult]);
assert(
  formattedLargeResult.includes('TRUNCATED_TOOL_RESULT'),
  'large tool results should include an explicit truncation marker'
);
assert(
  formattedLargeResult.includes('The omitted middle is not available'),
  'truncation marker should tell the model omitted content is unavailable'
);
assert(
  formattedLargeResult.includes('TAIL_FILE.js'),
  'truncated tool results should preserve tail evidence'
);
assert(
  formattedLargeResult.length < largeToolResult.content.length,
  'large tool results should be shorter than the original content'
);

const followupPrompt = buildToolResultMessage([largeToolResult]).content;
assert(
  followupPrompt.includes('do not claim you inspected it'),
  'tool-result follow-up prompt should forbid claims about omitted evidence'
);
assert(
  followupPrompt.includes('call a narrower tool/read specific files'),
  'tool-result follow-up prompt should direct the model to request narrower evidence'
);
assert(
  followupPrompt.includes('extract that exact field from the tool result'),
  'tool-result follow-up prompt should force concrete field extraction'
);
assert(
  followupPrompt.includes('mark missing evidence for entities that were requested but not found'),
  'deep research comparisons should not fill missing entities from unsupported context'
);

const allowedDirsPrompt = buildToolResultMessage([
  {
    role: 'tool',
    name: 'fs_list_allowed_directories',
    content: 'Allowed directories:\n/Users/example/wpbot'
  }
]).content;
assert(
  allowedDirsPrompt.includes('allowed directories, that is not enough'),
  'allowed directories alone should not satisfy self/repo analysis'
);
assert(
  allowedDirsPrompt.includes('read-file tools for concrete repo files'),
  'self/repo analysis should require reading concrete files'
);
assert(
  allowedDirsPrompt.includes('cite the local files you inspected'),
  'self comparisons should cite inspected local files'
);

const nativeToolMessages = buildToolResultMessages(
  [
    {
      id: 'call_fs_directory_tree_0',
      type: 'function',
      function: {
        name: 'fs_directory_tree',
        arguments: { path: '/repo' }
      }
    }
  ],
  [largeToolResult]
);
assert.strictEqual(nativeToolMessages[0].role, 'tool');
assert.strictEqual(nativeToolMessages[0].tool_call_id, 'call_fs_directory_tree_0');
assert.strictEqual(nativeToolMessages[0].tool_name, 'fs_directory_tree');
assert(
  nativeToolMessages[0].content.includes('TRUNCATED_TOOL_RESULT'),
  'native tool messages should preserve truncation guard markers'
);
assert.strictEqual(nativeToolMessages.length, 1);

const failedSchedule = {
  role: 'tool',
  name: 'create_scheduled_task',
  content: 'Scheduled task was not created: fire_at must be in the future.'
};
assert.strictEqual(
  latestUnresolvedSchedulingFailure([failedSchedule]),
  failedSchedule,
  'failed scheduled task result should block a success-sounding final answer'
);
assert.strictEqual(
  latestUnresolvedSchedulingFailure([
    failedSchedule,
    {
      role: 'tool',
      name: 'create_scheduled_task',
      content: 'Scheduled task #10 for 2026-05-23, 11:35 Asia/Baku: do it'
    }
  ]),
  null,
  'a later successful schedule should clear earlier scheduling failures'
);

console.log('llm final-answer guard tests passed');
