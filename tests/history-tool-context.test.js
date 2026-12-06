const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.HISTORY_DB_PATH = path.join(
  os.tmpdir(),
  `wpbot-history-tool-context-${process.pid}.db`
);

const {
  addMessageToHistory,
  addToolResult,
  getContextMessageLimit,
  getMessageHistory,
  getMessagesForLlmHistoryTool,
  initHistoryDb
} = require('../src/history');

initHistoryDb();

const gid = '120363408783826030@g.us';

addMessageToHistory(gid, '1111@s.whatsapp.net', 'Park variantlarını danışaq', null, null, 'user', {
  timestamp: 1778659000
});
addToolResult(
  gid,
  'get_chat_history',
  'Stored chat history matching park:\n[Tool result: recursive park dump]',
  {
    query: 'park',
    limit: 30
  }
);
addMessageToHistory(gid, 'bot', 'Gənclik Parkı və Dədə Qorqud Parkı qalıb', null, null, 'bot', {
  timestamp: 1778659000
});
addMessageToHistory(
  gid,
  '2222@s.whatsapp.net',
  'Parkı deyirəm tarixçələrə bax',
  null,
  null,
  'user',
  {
    timestamp: 1778659000
  }
);

const rows = getMessagesForLlmHistoryTool(gid, { query: 'park', limit: 30 });
const toolRows = getMessagesForLlmHistoryTool(gid, {
  query: 'park',
  limit: 30,
  include_tools: true
}).filter((row) => row.role === 'tool' || row.role === 'tool-result');

assert.deepStrictEqual(
  rows.map((row) => row.role),
  ['user', 'bot', 'user']
);
assert.deepStrictEqual(
  toolRows.map((row) => row.role),
  ['tool']
);
assert.strictEqual(toolRows[0].sender, 'tool');
assert.strictEqual(toolRows[0].text, 'get_chat_history');
assert.match(toolRows[0].quotedText, /"query":"park"/);
assert.match(toolRows[0].quotedText, /recursive park dump/);
assert.ok(rows.every((row) => row.sender !== 'tool' && row.sender !== 'tool-result'));
assert.match(rows.map((row) => row.text).join('\n'), /Gənclik Parkı/);
assert.match(rows.map((row) => row.text).join('\n'), /tarixçələrə bax/);

const azGid = 'az-history-search@g.us';
addMessageToHistory(
  azGid,
  'bot',
  'Platon — "Mağara Allegoriyası" mövzusunu dünən atmışdım',
  null,
  null,
  'bot',
  {
    timestamp: 1778659000
  }
);
const exactAzRows = getMessagesForLlmHistoryTool(azGid, {
  query: 'mağara allegoriyası',
  limit: 10
});
const asciiAzRows = getMessagesForLlmHistoryTool(azGid, {
  query: 'magara allegoriyasi',
  limit: 10
});
const quotedAzRows = getMessagesForLlmHistoryTool(azGid, {
  query: '"Mağara Allegoriyası"',
  limit: 10
});
const orAzRows = getMessagesForLlmHistoryTool(azGid, {
  query: '"Aristotel" OR "Platon"',
  limit: 10
});
assert.strictEqual(exactAzRows.length, 1);
assert.strictEqual(asciiAzRows.length, 1);
assert.strictEqual(quotedAzRows.length, 1);
assert.strictEqual(orAzRows.length, 1);
assert.match(exactAzRows[0].text, /Mağara Allegoriyası/);
assert.match(asciiAzRows[0].text, /Mağara Allegoriyası/);
assert.match(quotedAzRows[0].text, /Mağara Allegoriyası/);
assert.match(orAzRows[0].text, /Mağara Allegoriyası/);

const contextGid = 'context-window@g.us';
const contextBaseTs = Date.now() - 2 * 60 * 60 * 1000;
for (let i = 0; i < getContextMessageLimit() + 5; i++) {
  addMessageToHistory(contextGid, '3333@s.whatsapp.net', `context ${i}`, null, null, 'user', {
    timestamp: contextBaseTs + i
  });
}
addToolResult(
  contextGid,
  'get_news',
  'Large old news dump that should not enter default context',
  {}
);
addToolResult(
  contextGid,
  'send_image',
  'Image found and ready to send',
  {
    query: 'parks'
  },
  {
    toolCallId: 'call_send_image_old',
    toolCallJson: {
      id: 'call_send_image_old',
      type: 'function',
      function: { name: 'send_image', arguments: { query: 'parks' } }
    },
    toolReasoningContent: 'Need an image.'
  }
);

const contextRows = getMessageHistory(contextGid);
assert.strictEqual(contextRows.length, getContextMessageLimit());
assert.strictEqual(contextRows.filter((row) => row.role === 'tool').length, 1);
assert.strictEqual(contextRows[0].text, 'context 6');
assert.strictEqual(contextRows.at(-1).text, 'send_image');
assert.strictEqual(contextRows.at(-1).toolCallId, 'call_send_image_old');
assert.match(contextRows.at(-1).toolCallJson, /send_image/);
assert.ok(!contextRows.some((row) => row.role === 'tool' && row.text === 'get_news'));

const fullRowsWithTools = getMessageHistory(contextGid, {
  includeTools: true,
  excludeContextTools: false,
  limit: null
});
assert.ok(fullRowsWithTools.some((row) => row.role === 'tool' && row.text === 'get_news'));

const rowsWithoutTools = getMessageHistory(contextGid, { includeTools: false });
assert.ok(rowsWithoutTools.every((row) => row.role !== 'tool' && row.role !== 'tool-result'));

const recentGid = 'recent-context-window@g.us';
const recentBaseTs = Date.now() - 30 * 60 * 1000;
for (let i = 0; i < getContextMessageLimit() + 5; i++) {
  addMessageToHistory(recentGid, '4444@s.whatsapp.net', `recent context ${i}`, null, null, 'user', {
    timestamp: recentBaseTs + i
  });
}
addToolResult(recentGid, 'get_news', 'Recent tool dump that should not enter default context', {});
addToolResult(recentGid, 'send_image', 'Recent image tool result that should enter context', {
  query: 'gpu'
});

const recentRows = getMessageHistory(recentGid);
assert.strictEqual(recentRows.length, getContextMessageLimit() + 6);
assert.strictEqual(recentRows.filter((row) => row.role === 'tool').length, 1);
assert.ok(!recentRows.some((row) => row.role === 'tool' && row.text === 'get_news'));
assert.strictEqual(recentRows[0].text, 'recent context 0');
assert.strictEqual(recentRows.at(-1).text, 'send_image');

// Earlier turns' tool results reach the model as a short digest, so it does not disown its
// own answers ("I read the logs") as made up.
{
  const { buildMessagesFromContextMessages } = require('../src/tools/calling');
  const dm = 'dm_994501234567';
  addMessageToHistory(dm, '994501234567@s.whatsapp.net', 'Loglara bax', null, null, 'user', {
    timestamp: Date.now() - 4000
  });
  addToolResult(
    dm,
    'tool_discovery',
    'found read_bot_logs',
    { query: 'logs' },
    {
      timestamp: Date.now() - 3000
    }
  );
  addToolResult(
    dm,
    'read_bot_logs',
    'Log lines (1):\n[ERROR] [VISION] ollama HTTP 402',
    { level: 'warn' },
    {
      timestamp: Date.now() - 2000
    }
  );
  addMessageToHistory(dm, 'bot', 'Ollama 402 qaytarıb', null, null, 'bot', {
    timestamp: Date.now() - 1000
  });
  const built = buildMessagesFromContextMessages(getMessageHistory(dm));
  const last = built[built.length - 1];
  assert.strictEqual(last.role, 'user');
  assert.match(last.content, /Tools you really ran/);
  assert.match(last.content, /read_bot_logs/);
  assert.match(last.content, /HTTP 402/);
  assert.doesNotMatch(last.content, /tool_discovery/);
  assert.ok(!built.some((m) => m.role === 'tool'), 'no orphan tool messages');
  const assistant = built.find((m) => m.role === 'assistant');
  assert.strictEqual(assistant.content, 'Ollama 402 qaytarıb');
}

for (const suffix of ['', '-wal', '-shm']) {
  fs.rmSync(`${process.env.HISTORY_DB_PATH}${suffix}`, { force: true });
}

console.log('history tool-context tests passed');
