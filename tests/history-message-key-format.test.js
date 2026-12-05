const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.HISTORY_DB_PATH = path.join(os.tmpdir(), `wpbot-history-message-key-${process.pid}.db`);

const {
  addBotMessage,
  addMessageToHistory,
  formatHistoryWithMeta,
  getMessageHistory,
  getMessagesForLlmHistoryTool,
  initHistoryDb,
  nameCache,
  rememberParticipantName,
  senderName
} = require('../src/history');

const HISTORY_TIME_ZONE = 'Asia/Baku';

function formatExpectedTimestamp(timestamp) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: HISTORY_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  })
    .formatToParts(new Date(timestamp))
    .reduce((acc, part) => {
      if (part.type !== 'literal') acc[part.type] = part.value;
      return acc;
    }, {});
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute} ${HISTORY_TIME_ZONE}`;
}

nameCache.set('1111@s.whatsapp.net', 'Ali');
nameCache.set('2222@s.whatsapp.net', 'Nigar');

const baseTimestamp = Date.now() - 10 * 60 * 1000;
const quotedTimestamp = baseTimestamp - 120000;
const replyTimestamp = baseTimestamp;
const botTimestamp = baseTimestamp - 60000;
const textFallbackReplyTimestamp = baseTimestamp + 60000;

const formatted = formatHistoryWithMeta([
  {
    role: 'user',
    sender: '1111@s.whatsapp.net',
    text: 'Hansi fikir?',
    quotedText: 'Sabah launch edirik',
    quotedRemoteJid: '120363@g.us',
    quotedId: 'ABCDEF1234567890',
    quotedParticipant: '2222@s.whatsapp.net',
    timestamp: 1778596465070
  }
]);

assert.match(formatted, /\[2026-05-12 18:34 Asia\/Baku\]/);
assert.match(formatted, /Ali: Hansi fikir\?/);
assert.match(formatted, /reply to Nigar's message #34567890: "Sabah launch edirik"/);

initHistoryDb();
addMessageToHistory(
  '120363@g.us',
  '2222@s.whatsapp.net',
  'Sabah launch edirik',
  null,
  null,
  undefined,
  {
    messageKey: {
      remoteJid: '120363@g.us',
      id: 'ABCDEF1234567890',
      participant: '2222@s.whatsapp.net'
    },
    timestamp: quotedTimestamp
  }
);

addMessageToHistory(
  '120363@g.us',
  '1111@s.whatsapp.net',
  'Buna cavab ver',
  'Sabah launch edirik',
  null,
  undefined,
  {
    messageKey: {
      remoteJid: '120363@g.us',
      id: 'MSG123',
      participant: '1111@s.whatsapp.net'
    },
    quotedKey: {
      remoteJid: '120363@g.us',
      id: 'ABCDEF1234567890',
      participant: '2222@s.whatsapp.net'
    },
    timestamp: replyTimestamp
  }
);

addMessageToHistory('120363@g.us', 'bot', 'Yuxarıda "Evdəyəm" yazmışdınız axı', null, null, 'bot', {
  timestamp: botTimestamp
});

addBotMessage('120363@g.us', 'Marşrutlar: 46, 32, 175, 10', {
  messageKey: {
    remoteJid: '120363@g.us',
    id: '3EB07643B7EDF45C779CBF',
    fromMe: true
  },
  timestamp: botTimestamp + 1000
});

addMessageToHistory(
  '120363@g.us',
  '1111@s.whatsapp.net',
  'dünən yazılıb',
  'Yuxarıda "Evdəyəm" yazmışdınız axı',
  null,
  undefined,
  { timestamp: textFallbackReplyTimestamp }
);
addMessageToHistory('120363@g.us', '3333', 'LID sender text', null, null, 'user', {
  senderName: 'Leyla',
  messageKey: {
    remoteJid: '120363@g.us',
    id: 'LIDMSG',
    participant: '3333@lid'
  },
  timestamp: replyTimestamp + 10
});
rememberParticipantName('4444@lid', 'Orxan');
nameCache.clear();

const storedMessages = getMessageHistory('120363@g.us');
const stored = storedMessages.find((message) => message.text === 'Buna cavab ver');
assert.strictEqual(stored.timestamp, replyTimestamp);
assert.strictEqual(stored.messageId, 'MSG123');
assert.strictEqual(stored.messageParticipant, '1111@s.whatsapp.net');
assert.strictEqual(stored.quotedId, 'ABCDEF1234567890');
assert.strictEqual(stored.quotedParticipant, '2222@s.whatsapp.net');
assert.match(
  formatHistoryWithMeta(storedMessages),
  new RegExp(
    `reply to Nigar's message #34567890 at ${formatExpectedTimestamp(quotedTimestamp).replace('/', '\\/')}`
  )
);
assert.match(formatHistoryWithMeta(storedMessages), /Leyla: LID sender text/);
assert.strictEqual(senderName('4444'), 'Orxan');
assert.match(
  formatHistoryWithMeta(storedMessages),
  new RegExp(
    `reply to quoted message at ${formatExpectedTimestamp(botTimestamp).replace('/', '\\/')}: "Yuxarıda "Evdəyəm" yazmışdınız axı"`
  )
);

const shortIdMatches = getMessagesForLlmHistoryTool('120363@g.us', {
  query: '#5C779CBF',
  limit: 10
});
assert.ok(
  shortIdMatches.some((message) => message.text === 'Marşrutlar: 46, 32, 175, 10'),
  'get_chat_history should find stored bot messages by short quoted message id'
);

for (const suffix of ['', '-wal', '-shm']) {
  fs.rmSync(`${process.env.HISTORY_DB_PATH}${suffix}`, { force: true });
}

console.log('history message-key format tests passed');
