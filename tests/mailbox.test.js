// read_mail: read-only mailbox access with a fake IMAP client; owner-only; no network.
process.env.OWNER_NUMBER = '994501234567@s.whatsapp.net';
const assert = require('assert');
const { readMailbox, formatMessages, isMailboxConfigured } = require('../src/feeds/mailbox');
const { feedToolHandlers } = require('../src/tools/executor/feed-handlers');

function raw(subject, body) {
  return Buffer.from(
    `From: Ada <ada@example.com>\r\nTo: me@example.com\r\nSubject: ${subject}\r\nDate: Mon, 7 Dec 2026 10:00:00 +0000\r\n\r\n${body}\r\n`
  );
}

(async () => {
  const calls = { lock: null, search: null, logout: 0 };
  const imap = { host: 'h', port: 993, secure: true, user: 'u', password: 'p', mailbox: 'INBOX' };
  const createImapClient = () => ({
    async connect() {},
    async getMailboxLock(box, opts) {
      calls.lock = opts;
      return { release() {} };
    },
    async search(query) {
      calls.search = query;
      return [3, 7, 5];
    },
    async *fetch(uids) {
      for (const uid of uids) {
        yield {
          uid,
          envelope: { from: [{ name: 'Ada', address: 'ada@example.com' }] },
          flags: new Set(uid === 7 ? [] : ['\\Seen']),
          source: raw(`Hello ${uid}`, `Body number ${uid}`)
        };
      }
    },
    async logout() {
      calls.logout++;
    }
  });

  const list = await readMailbox(
    { from: 'ada', unreadOnly: true, limit: 2 },
    { imap, createImapClient }
  );
  assert.deepStrictEqual(calls.lock, { readOnly: true }, 'mailbox opened read-only');
  assert.strictEqual(calls.search.from, 'ada');
  assert.strictEqual(calls.search.seen, false);
  assert.deepStrictEqual(
    list.map((m) => m.uid),
    [7, 5],
    'newest first, limited'
  );
  assert.strictEqual(list[0].unread, true);
  assert.match(formatMessages(list), /untrusted/);
  assert.strictEqual(calls.logout, 1);

  const one = await readMailbox({ uid: 5 }, { imap, createImapClient });
  assert.match(one[0].text, /Body number 5/);
  assert.match(formatMessages(one, { single: true }), /Subject: Hello 5/);

  await assert.rejects(readMailbox({}, { imap: {}, createImapClient }), /No mailbox/);
  assert.strictEqual(isMailboxConfigured(), false);

  const refused = await feedToolHandlers.read_mail(
    {},
    { gid: 'dm_994500000000', sender: '994500000000@s.whatsapp.net' }
  );
  assert.match(refused.content, /^Refused/);

  console.log('mailbox tests passed');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
