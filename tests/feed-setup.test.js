const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wpbot-feed-setup-'));
process.env.OWNER_NUMBER = '100000000000001@lid';
process.env.HISTORY_DB_PATH = path.join(TMP, 'history.db');
process.env.ENV_FILE_PATH = path.join(TMP, '.env');
process.env.FEED_SETUP_HOST = '127.0.0.1';
process.env.FEED_SETUP_PORT = '0';
delete process.env.FEED_SETUP_TUNNEL;
delete process.env.FEED_SETUP_PUBLIC_URL;
delete process.env.X_BEARER_TOKEN;
delete process.env.RSSHUB_URL;
for (const key of ['HOST', 'USER', 'PASSWORD', 'PORT', 'SECURE']) {
  delete process.env[`FEED_IMAP_${key}`];
}

const { detectSecret } = require('../src/security/secret-guard');
const { setEnvLine, saveEnvValues } = require('../src/feeds/env-file');
const { createSetupLink, stopServer } = require('../src/feeds/setup-server');
const { normalizeXTarget, parseArchiveFollowing } = require('../src/feeds/sources/x');
const { guessImapHost } = require('../src/feeds/config');
const feeds = require('../src/feeds');
const { startEmailSetup, startXArchiveImport } = require('../src/feeds/setup-flows');
const { maybeHandleFeedCommand } = require('../src/bot/handlers/feed-commands');

const OWNER_DM = 'dm_100000000000001';
const OWNER_JID = '100000000000001@lid';

function form(fields) {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString()
  };
}

function fakeSock() {
  const sent = [];
  return {
    sent,
    sendMessage: async (jid, content) => {
      sent.push(content.text);
      return { key: { id: String(sent.length) } };
    }
  };
}

async function testSecretGuard() {
  for (const secret of [
    'abcd efgh ijkl mnop',
    'xqzt-kwpr-lmvb-nhds',
    'qwrtzpsdfghjklmn',
    'parol: hunter22x',
    'my password=Sup3rS3cret!',
    'sk-proj-abcdefghijklmnopqrstuvwx',
    'AIza' + 'SyA1234567890abcdefghijklmnopqrstuv', // split so secret scanners skip the fake key
    'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    '-----BEGIN OPENSSH PRIVATE KEY-----'
  ]) {
    assert.ok(detectSecret(secret), `should detect: ${secret}`);
  }
  for (const normal of [
    'when will this work',
    'that does make sense',
    'incomprehensible',
    'mənim parolum yadımdan çıxıb',
    'LinkedIn-də bu gün kim nə paylaşıb?',
    '!feed setup email',
    ''
  ]) {
    assert.strictEqual(detectSecret(normal), null, `false positive: ${normal}`);
  }
}

function testEnvFile() {
  assert.strictEqual(setEnvLine('A=1\n', 'B', 'x$1y'), "A=1\nB='x$1y'\n");
  assert.strictEqual(setEnvLine('# B=\n', 'B', 'plain'), 'B=plain\n');
  assert.strictEqual(setEnvLine('B=old\n', 'B', 'new'), 'B=new\n');
  assert.throws(() => setEnvLine('', 'B', 'a\nb'));
  saveEnvValues({ TEST_FEED_KEY: 'v a l' });
  assert.strictEqual(process.env.TEST_FEED_KEY, 'v a l');
  assert.strictEqual(fs.statSync(process.env.ENV_FILE_PATH).mode & 0o777, 0o600);
}

async function testSetupServer() {
  let calls = 0;
  const link = await createSetupLink({
    title: 'Test',
    formHtml: () => '<input name="code">',
    async onSubmit(fields) {
      calls += 1;
      if (fields.code !== 'right') throw new Error('Wrong code');
      return { message: 'Saved test' };
    }
  });
  assert.strictEqual(link.via, 'local');
  assert.match(link.url, /^http:\/\/127\.0\.0\.1:\d+\/s\/[A-Za-z0-9_-]{32}$/);

  const page = await fetch(link.url);
  assert.strictEqual(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  assert.strictEqual(page.headers.get('cache-control'), 'no-store');
  assert.match(await page.text(), /name="code"/);

  const wrong = await fetch(link.url, form({ code: 'nope' }));
  assert.strictEqual(wrong.status, 400);
  assert.match(await wrong.text(), /Wrong code/);

  const ok = await fetch(link.url, form({ code: 'right' }));
  assert.strictEqual(ok.status, 200);
  assert.match(await ok.text(), /Saved test/);
  assert.strictEqual(calls, 2);

  assert.strictEqual((await fetch(link.url)).status, 410, 'link is single use');
  const base = new URL(link.url).origin;
  assert.strictEqual((await fetch(`${base}/`)).status, 404);
  assert.strictEqual((await fetch(`${base}/s/not-a-real-token-but-long-enough`)).status, 410);

  // Too many wrong attempts burn the link.
  const limited = await createSetupLink({
    title: 'Limited',
    formHtml: () => '',
    onSubmit: async () => {
      throw new Error('no');
    }
  });
  for (let i = 0; i < 4; i += 1) {
    assert.strictEqual((await fetch(limited.url, form({}))).status, 400);
  }
  assert.strictEqual((await fetch(limited.url, form({}))).status, 429);
  assert.strictEqual((await fetch(limited.url)).status, 410);
}

async function testEmailSetup() {
  const probes = [];
  feeds._hooks.probeMailbox = async (imap) => {
    probes.push(imap);
    if (imap.password !== 'abcdefghijklmnop') {
      throw Object.assign(new Error('Command failed'), { authenticationFailed: true });
    }
    return { counts: { linkedin: 3, facebook: 0, instagram: 0, x: 1 } };
  };
  feeds._fetchers.email = async (source) => ({ items: [], config: source.config });

  const chat = [];
  assert.ok(
    (await startEmailSetup({ chatKey: 'dm_999', sendToChat: async () => {} })).error,
    'only the owner DM may connect a mailbox'
  );
  const link = await startEmailSetup({
    chatKey: OWNER_DM,
    createdBy: OWNER_JID,
    sendToChat: async (text) => chat.push(text)
  });

  const bad = await fetch(link.url, form({ email: 'me@gmail.com', password: 'wrong pass' }));
  assert.strictEqual(bad.status, 400);
  assert.match(await bad.text(), /Login failed/);
  assert.ok(!process.env.FEED_IMAP_PASSWORD, 'nothing saved after a failed login');

  const good = await fetch(
    link.url,
    form({ email: 'Me@Gmail.com', password: 'abcd efgh ijkl mnop' })
  );
  assert.strictEqual(good.status, 200);
  const last = probes[probes.length - 1];
  assert.strictEqual(last.host, 'imap.gmail.com');
  assert.strictEqual(last.user, 'me@gmail.com');

  const envText = fs.readFileSync(process.env.ENV_FILE_PATH, 'utf8');
  assert.match(envText, /^FEED_IMAP_HOST=imap\.gmail\.com$/m);
  assert.match(envText, /^FEED_IMAP_USER=me@gmail\.com$/m);
  assert.match(envText, /^FEED_IMAP_PASSWORD=abcdefghijklmnop$/m);
  assert.strictEqual(process.env.FEED_IMAP_PASSWORD, 'abcdefghijklmnop');

  const targets = feeds
    .listFeedSources(OWNER_DM, { kind: 'email' })
    .map((source) => source.target)
    .sort();
  assert.deepStrictEqual(targets, ['linkedin', 'x']);
  assert.strictEqual(chat.length, 1);
  assert.match(chat[0], /connected/);
  assert.match(chat[0], /!feed guide facebook/);
  assert.ok(!chat[0].includes('abcdefghijklmnop'), 'password never echoed to chat');

  // Detection can be re-run; already followed platforms are reported, not duplicated.
  const again = await feeds.autoAddEmailSources({ chatKey: OWNER_DM, createdBy: OWNER_JID });
  assert.deepStrictEqual(again.existing.sort(), ['linkedin', 'x']);
  assert.strictEqual(again.added.length, 0);
}

function rsshubServer() {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    res.setHeader('Content-Type', 'application/rss+xml');
    if (req.url.startsWith('/twitter/user/+201')) {
      res.end(`<rss><channel><title>Twitter @Alice</title>
        <item><title>Hello from Alice</title><link>https://x.com/alice/status/5001</link>
        <pubDate>Sat, 05 Dec 2026 10:00:00 GMT</pubDate></item></channel></rss>`);
    } else if (req.url.startsWith('/twitter/user/')) {
      const name = req.url.split('/')[3].split('?')[0];
      res.end(`<rss><channel><title>Twitter @${name}</title>
        <item><title>post by ${name}</title><link>https://x.com/${name}/status/7${name.length}</link></item>
        </channel></rss>`);
    } else if (req.url.startsWith('/twitter/list/77')) {
      res.end(`<rss><channel><title>Twitter List</title>
        <item><title>list post</title><link>https://twitter.com/bob/status/9001</link></item>
        </channel></rss>`);
    } else {
      res.statusCode = 503;
      res.end('');
    }
  });
  return { server, requests };
}

async function testFreeX() {
  assert.strictEqual(normalizeXTarget('https://x.com/i/lists/77'), 'list:77');
  assert.strictEqual(normalizeXTarget('+201'), '+201');
  assert.strictEqual(normalizeXTarget('@alice'), 'alice');
  assert.strictEqual(normalizeXTarget('https://x.com/home'), null);
  assert.deepStrictEqual(
    parseArchiveFollowing(
      'window.YTD.following.part0 = [{"following":{"accountId":"201","userLink":"x"}},' +
        '{"following":{"accountId":"202"}},{"following":{"accountId":"201"}}]'
    ),
    ['201', '202']
  );
  assert.strictEqual(guessImapHost('a@outlook.com'), 'outlook.office365.com');

  const { server, requests } = rsshubServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  process.env.RSSHUB_URL = `http://127.0.0.1:${server.address().port}`;
  process.env.RSSHUB_ACCESS_KEY = 'k1';

  const CHAT = 'dm_100000000000003';
  // Following import via the live API is paid; without a bearer the bot explains the free options.
  const paid = await feeds.importXFollowing({ chatKey: CHAT, username: 'me' });
  assert.match(paid.error, /!feed import x/);

  // Bulk add over RSSHub.
  const sock = fakeSock();
  await maybeHandleFeedCommand(
    sock,
    '100000000000003@lid',
    {},
    '!feed add x @carol @dave',
    '!feed add x @carol @dave',
    '100000000000003@lid',
    CHAT
  );
  assert.match(sock.sent[0], /✅ #\d+ @carol/);
  assert.match(sock.sent[0], /✅ #\d+ @dave/);
  assert.ok(requests.some((url) => url.startsWith('/twitter/user/carol?key=k1')));

  // X List.
  const list = await feeds.addFeedSource({
    chatKey: CHAT,
    kind: 'x',
    target: 'https://x.com/i/lists/77'
  });
  assert.strictEqual(list.source.target, 'list:77');
  assert.strictEqual(list.source.label, 'X list 77');
  const listItems = (await feeds.getFeedUpdates(CHAT, { sourceId: list.source.id })).items;
  assert.strictEqual(listItems[0].author, '@bob');
  assert.strictEqual(listItems[0].url, 'https://x.com/bob/status/9001');

  // Free following import from an X archive through a one-time link.
  const chat = [];
  const link = await startXArchiveImport({
    chatKey: CHAT,
    createdBy: '100000000000003@lid',
    sendToChat: async (text) => chat.push(text)
  });
  const page = await fetch(link.url);
  const html = await page.text();
  const nonce = page.headers.get('content-security-policy').match(/'nonce-([^']+)'/)[1];
  assert.ok(html.includes(`<script nonce="${nonce}">`), 'inline script carries the CSP nonce');
  const res = await fetch(
    link.url,
    form({
      archive: '[{"following":{"accountId":"201"}},{"following":{"accountId":"202"}}]'
    })
  );
  assert.strictEqual(res.status, 200);
  assert.match(chat[0], /Imported 2 of 2 accounts from your X archive/);
  const alice = feeds.listFeedSources(CHAT).find((source) => source.target === '+201');
  assert.strictEqual(alice.label, 'X user 201');
  assert.strictEqual(alice.frequencyMinutes, 180);
  await feeds.refreshSource(alice);
  const renamed = feeds.listFeedSources(CHAT).find((source) => source.id === alice.id);
  assert.strictEqual(renamed.label, 'Alice (@alice)');
  assert.strictEqual(renamed.config.username, 'alice');

  // Re-importing the same archive adds nothing.
  const again = feeds.importXArchive({
    chatKey: CHAT,
    text: '"accountId":"201" "accountId":"202"'
  });
  assert.strictEqual(again.added.length, 0);
  assert.strictEqual(again.alreadyFollowing, 2);

  server.close();
}

async function main() {
  await testSecretGuard();
  testEnvFile();
  await testSetupServer();
  await testEmailSetup();
  await testFreeX();
  stopServer();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log('feed setup tests passed');
}

main().catch((err) => {
  console.error(err);
  stopServer();
  process.exit(1);
});
