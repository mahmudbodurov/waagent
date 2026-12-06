// Owner controls: sleep mode, choices (WhatsApp poll votes, Telegram buttons, typed answers) and
// self-development that only goes live after the owner approves.
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wpbot-owner-controls-'));
process.env.OWNER_NUMBER = '994501234567@s.whatsapp.net';
process.env.HISTORY_DB_PATH = path.join(TMP, 'history.db');
process.env.ENV_FILE_PATH = path.join(TMP, '.env');
process.env.SELF_DEV_WORKTREE_PATH = path.join(TMP, 'dev');
process.env.SELF_DEV_RELEASE_PATH = path.join(TMP, 'release.json');
delete process.env.TELEGRAM_OWNER_ID;

const { initHistoryDb } = require('../src/history');
initHistoryDb();
const { aesEncryptGCM, hmacSign, proto } = require('@whiskeysockets/baileys');
const sleep = require('../src/bot/sleep-mode');
const choices = require('../src/choices');
const telegram = require('../src/channels/telegram');
const { SelfDevManager } = require('../src/self-dev-manager');
const {
  controlToolHandlers,
  applySelfDevChoice,
  chatChoiceHandler
} = require('../src/tools/executor/control-handlers');

const OWNER = '994501234567@s.whatsapp.net';
const STRANGER = '994500000000@s.whatsapp.net';
const BOT = '994509999999@s.whatsapp.net';

function fakeSock() {
  const sent = [];
  return {
    sent,
    user: { id: `${BOT.split('@')[0]}:12@s.whatsapp.net` },
    async sendMessage(jid, content) {
      const msg = { key: { id: `m${sent.length}`, remoteJid: jid, fromMe: true }, message: {} };
      if (content.poll) {
        msg.message.messageContextInfo = { messageSecret: crypto.randomBytes(32) };
      }
      sent.push({ jid, content, msg });
      return msg;
    }
  };
}

/** The voter's side of a WhatsApp poll vote (inverse of Baileys' decryptPollVote). */
function encryptVote(option, { secret, pollMsgId, creator, voter }) {
  const sign = Buffer.concat([
    Buffer.from(pollMsgId),
    Buffer.from(creator),
    Buffer.from(voter),
    Buffer.from('Poll Vote'),
    Buffer.from([1])
  ]);
  const key0 = hmacSign(secret, new Uint8Array(32), 'sha256');
  const key = hmacSign(sign, key0, 'sha256');
  const iv = crypto.randomBytes(12);
  const plain = proto.Message.PollVoteMessage.encode({
    selectedOptions: [crypto.createHash('sha256').update(option).digest()]
  }).finish();
  const encPayload = aesEncryptGCM(plain, key, iv, Buffer.from(`${pollMsgId}\u0000${voter}`));
  return { encPayload, encIv: iv };
}

(async () => {
  // --- sleep mode
  assert.strictEqual(sleep.parseSleepCommand('!bot sleep 10h'), 10);
  assert.strictEqual(sleep.parseSleepCommand('!bot sleep 30m'), 0.5);
  assert.strictEqual(sleep.parseSleepCommand('!bot sleep'), 1);
  assert.strictEqual(sleep.parseSleepCommand('sleep 10h'), null);
  assert.ok(sleep.isWakeCommand('!bot wake'));
  assert.ok(sleep.isWakeCommand('Oyan!'));

  const sock = fakeSock();
  assert.strictEqual(await sleep.maybeHandleSleep(sock, OWNER, 'salam', true), false);
  assert.strictEqual(await sleep.maybeHandleSleep(sock, OWNER, '!bot sleep 1h', true), true);
  assert.match(sock.sent.pop().content.text, /Sleeping until/);
  assert.strictEqual(await sleep.maybeHandleSleep(sock, STRANGER, 'hi', false), true, 'ignored');
  assert.strictEqual(await sleep.maybeHandleSleep(sock, STRANGER, '!bot wake', false), true);
  assert.ok(sleep.sleepState(), 'a stranger cannot wake the bot');
  assert.strictEqual(await sleep.maybeHandleSleep(sock, OWNER, '!bot wake', true), true);
  assert.match(sock.sent.pop().content.text, /awake/);
  assert.strictEqual(sleep.sleepState(), null);
  sleep.startSleep(1, 'test', Date.now() - 2 * 60 * 60 * 1000);
  sleep._test.reset();
  assert.strictEqual(sleep.sleepState(), null, 'expired sleep clears itself');

  const refusedSleep = await controlToolHandlers.sleep_bot(
    { hours: 10 },
    { gid: 'dm_994500000000', sender: STRANGER }
  );
  assert.match(refusedSleep.content, /^Refused/);
  const slept = await controlToolHandlers.sleep_bot(
    { hours: 10 },
    { gid: 'dm_994501234567', sender: OWNER }
  );
  assert.match(slept.content, /Sleeping until/);
  assert.ok(sleep.sleepState().until > Date.now() + 9 * 60 * 60 * 1000);
  sleep.wake();

  // --- WhatsApp poll vote → handler
  const answers = [];
  choices.registerChoiceHandler('test', async (ctx) => answers.push(ctx));
  const record = await choices.askChoice(sock, OWNER, {
    question: 'Apply?',
    options: ['Yes', 'No', 'yes'],
    kind: 'test',
    ownerOnly: true
  });
  assert.deepStrictEqual(record.options, ['Yes', 'No'], 'duplicates removed');
  const pollMsg = sock.sent.pop();
  assert.deepStrictEqual(pollMsg.content.poll.values, ['Yes', 'No']);
  const secret = pollMsg.msg.message.messageContextInfo.messageSecret;
  const vote = (option, voter) => ({
    key: { remoteJid: voter, id: 'v1', fromMe: false },
    message: {
      pollUpdateMessage: {
        pollCreationMessageKey: { id: pollMsg.msg.key.id },
        vote: encryptVote(option, {
          secret,
          pollMsgId: pollMsg.msg.key.id,
          creator: BOT,
          voter
        })
      }
    }
  });
  assert.ok(await choices.handlePollVote(sock, vote('No', STRANGER)));
  assert.strictEqual(answers.length, 0, 'owner-only choice ignores other voters');
  assert.ok(await choices.handlePollVote(sock, vote('No', OWNER)));
  assert.strictEqual(answers.length, 1);
  assert.strictEqual(answers[0].option, 'No');
  assert.strictEqual(answers[0].index, 1);
  assert.strictEqual(choices.pendingChoices().length, 0, 'answered choice is removed');

  // --- typed answer, web text fallback
  await choices.askChoice(sock, 'owner@web', {
    question: 'Pick',
    options: ['Red', 'Blue'],
    kind: 'test'
  });
  assert.match(sock.sent.pop().content.text, /1\. Red\n2\. Blue/);
  assert.strictEqual(await choices.maybeResolveChoiceReply(sock, 'owner@web', 'x', 'hello'), false);
  assert.strictEqual(await choices.maybeResolveChoiceReply(sock, 'owner@web', 'x', 'blue'), true);
  assert.strictEqual(answers.pop().option, 'Blue');

  // --- Telegram buttons
  const calls = [];
  const originalFetch = global.fetch;
  global.fetch = async (url, init) => {
    calls.push({ method: String(url).split('/').pop(), body: init.body && JSON.parse(init.body) });
    return { status: 200, json: async () => ({ ok: true, result: { message_id: 9 } }) };
  };
  telegram._test.setState({ running: true, me: { username: 'testbot' }, token: 't' });
  try {
    const tgRecord = await choices.askChoice(telegram.telegramSock, 'tg42@tg', {
      question: 'Go?',
      options: ['Go', 'Stop'],
      kind: 'test'
    });
    const sentButtons = calls.find((c) => c.method === 'sendMessage').body.reply_markup;
    assert.strictEqual(sentButtons.inline_keyboard[1][0].callback_data, `ch:${tgRecord.id}:1`);
    await telegram._test.handleUpdate({
      callback_query: {
        id: 'q1',
        data: `ch:${tgRecord.id}:0`,
        from: { id: 42, is_bot: false },
        message: { message_id: 9, chat: { id: 42 } }
      }
    });
    assert.strictEqual(answers.pop().option, 'Go');
    assert.ok(calls.some((c) => c.method === 'answerCallbackQuery'));
    assert.ok(calls.some((c) => c.method === 'editMessageReplyMarkup'));
  } finally {
    global.fetch = originalFetch;
  }

  // --- a chat choice comes back as the user's message
  const dispatched = [];
  await chatChoiceHandler(async (s, upsert) => dispatched.push(upsert))({
    record: { jid: OWNER, question: 'Tea or coffee?' },
    option: 'Tea',
    voterJid: OWNER,
    sock
  });
  assert.match(
    dispatched[0].messages[0].message.conversation,
    /^\[Poll vote\] I chose "Tea" in the poll "Tea or coffee\?"/
  );

  // --- self-development: edits a copy, applies only after approval
  const runs = [];
  const runner = async (command, args = [], options = {}) => {
    const key = [command, ...args].join(' ');
    runs.push({ key, cwd: options.cwd });
    if (key === 'git rev-parse HEAD') {
      return { code: 0, stdout: options.cwd === TMP ? 'base1\n' : 'dev1\n', stderr: '' };
    }
    if (key === 'git status --porcelain') return { code: 0, stdout: ' M src/x.js\n', stderr: '' };
    if (key.startsWith('git diff --stat'))
      return { code: 0, stdout: ' src/x.js | 2 +-', stderr: '' };
    if (key === 'git status --porcelain --untracked-files=no') {
      return { code: 0, stdout: '', stderr: '' };
    }
    return { code: 0, stdout: command === 'agent' ? 'Fixed the bug.' : '', stderr: '' };
  };
  const manager = new SelfDevManager({
    rootDir: TMP,
    devWorktreePath: path.join(TMP, 'dev'),
    releasePath: path.join(TMP, 'release.json'),
    editCommand: 'agent --edit',
    runCommand: runner,
    logger: { info() {}, warn() {}, error() {} }
  });
  const proposal = await manager.proposeChange('fix the bug');
  assert.strictEqual(proposal.valid, true);
  assert.strictEqual(proposal.devCommit, 'dev1');
  assert.ok(runs.some((r) => r.key === 'agent --edit' && r.cwd === path.join(TMP, 'dev')));
  assert.ok(runs.some((r) => r.key === 'npm test' && r.cwd === path.join(TMP, 'dev')));
  assert.ok(!runs.some((r) => r.key.startsWith('git merge')), 'nothing applied before approval');

  const kernel = require('../src/bot/handlers/kernel-command');
  const realApply = kernel.selfDevManager.applyChange;
  const applied = [];
  kernel.selfDevManager.applyChange = async (commit) => applied.push(commit);
  try {
    const choiceRecord = { jid: OWNER, payload: { devCommit: 'dev1' } };
    await applySelfDevChoice({ record: choiceRecord, index: 1, sock }, () => assert.fail('exit'));
    assert.strictEqual(applied.length, 0);
    assert.match(sock.sent.pop().content.text, /Discarded/);
    let exited = null;
    const realSetTimeout = global.setTimeout;
    global.setTimeout = (fn) => {
      fn();
      return { unref() {} };
    };
    try {
      await applySelfDevChoice({ record: choiceRecord, index: 0, sock }, (code) => {
        exited = code;
      });
    } finally {
      global.setTimeout = realSetTimeout;
    }
    assert.deepStrictEqual(applied, ['dev1']);
    assert.strictEqual(exited, 0);
  } finally {
    kernel.selfDevManager.applyChange = realApply;
  }

  await manager.applyChange('dev1');
  assert.ok(runs.some((r) => r.key === 'git merge --ff-only dev1' && r.cwd === TMP));

  const refused = await controlToolHandlers.improve_own_code(
    { goal: 'x' },
    { gid: 'dm_994500000000', sender: STRANGER }
  );
  assert.match(refused.content, /^Refused/);

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log('owner controls tests passed');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
