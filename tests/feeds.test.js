const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

process.env.OWNER_NUMBER = '100000000000001@lid';
process.env.HISTORY_DB_PATH = path.join(os.tmpdir(), `wpbot-feeds-${process.pid}.db`);
delete process.env.X_BEARER_TOKEN;
delete process.env.FEED_IMAP_HOST;

const { parseFeed } = require('../src/feeds/sources/rss');
const { normalizeXUsername, fetchXSource } = require('../src/feeds/sources/x');
const { resolveEmailSenders, pickLink, parseMessage } = require('../src/feeds/sources/email');
const { assertPublicHttpUrl, isPrivateHost } = require('../src/feeds/http');
const feeds = require('../src/feeds');
const { getDb } = require('../src/db');

const OWNER_DM = 'dm_100000000000001';
const GROUP = '120363000000000000@g.us';

async function main() {
  // --- RSS / Atom parsing
  const rss = parseFeed(`<?xml version="1.0"?><rss><channel><title>My Blog</title>
    <item><title><![CDATA[Hello &amp; welcome]]></title><link>https://blog.example/1</link>
      <guid>post-1</guid><pubDate>Mon, 01 Dec 2026 10:00:00 GMT</pubDate>
      <description>&lt;p&gt;First &lt;b&gt;post&lt;/b&gt;&lt;/p&gt;</description></item>
    <item><title>Second</title><link>https://blog.example/2</link></item>
  </channel></rss>`);
  assert.strictEqual(rss.title, 'My Blog');
  assert.strictEqual(rss.items.length, 2);
  assert.strictEqual(rss.items[0].title, 'Hello & welcome');
  assert.strictEqual(rss.items[0].externalId, 'post-1');
  assert.strictEqual(rss.items[0].summary, 'First post');
  assert.strictEqual(rss.items[0].author, 'My Blog');
  assert.strictEqual(rss.items[0].publishedAt, Date.parse('2026-12-01T10:00:00Z'));
  assert.strictEqual(rss.items[1].externalId, 'https://blog.example/2');

  const atom = parseFeed(`<feed xmlns="http://www.w3.org/2005/Atom"><title>Atom Feed</title>
    <entry><title>Entry A</title><id>urn:a</id><link rel="alternate" href="https://atom.example/a"/>
      <author><name>Jane</name></author><updated>2026-12-02T08:00:00Z</updated><summary>Sum A</summary></entry>
  </feed>`);
  assert.deepStrictEqual(
    [atom.items[0].externalId, atom.items[0].url, atom.items[0].author, atom.items[0].summary],
    ['urn:a', 'https://atom.example/a', 'Jane', 'Sum A']
  );

  // --- target normalization and safety
  assert.strictEqual(normalizeXUsername('@jack'), 'jack');
  assert.strictEqual(normalizeXUsername('https://x.com/jack/status/1'), 'jack');
  assert.strictEqual(normalizeXUsername('not a name!'), null);
  assert.deepStrictEqual(resolveEmailSenders('LinkedIn'), ['linkedin.com']);
  assert.deepStrictEqual(resolveEmailSenders('news.example.com'), ['news.example.com']);
  assert.strictEqual(resolveEmailSenders('???'), null);
  assert.strictEqual(
    pickLink(
      '<a href="https://www.linkedin.com/comm/psettings/unsubscribe">x</a><a href="https://www.linkedin.com/comm/feed/update/urn:li:activity:1?a=1&amp;b=2">post</a>',
      '',
      ['linkedin.com']
    ),
    'https://www.linkedin.com/comm/feed/update/urn:li:activity:1?a=1&b=2'
  );
  const mail = await parseMessage(
    Buffer.from(
      [
        'From: "Jane Doe via LinkedIn" <notifications-noreply@linkedin.com>',
        'Subject: Jane Doe shared a post',
        'Date: Fri, 05 Dec 2026 09:00:00 +0000',
        'Content-Type: text/html; charset=utf-8',
        '',
        '<p>Jane Doe   shared: We are hiring!</p><a href="https://www.linkedin.com/comm/feed/update/urn:li:activity:7">View</a><a href="https://www.linkedin.com/comm/psettings/email-unsubscribe">Unsubscribe</a>'
      ].join('\r\n')
    ),
    null,
    ['linkedin.com']
  );
  assert.strictEqual(mail.author, 'Jane Doe');
  assert.strictEqual(mail.title, 'Jane Doe shared a post');
  assert.strictEqual(mail.url, 'https://www.linkedin.com/comm/feed/update/urn:li:activity:7');
  assert.ok(mail.summary.startsWith('Jane Doe shared: We are hiring!'), mail.summary);
  assert.strictEqual(mail.publishedAt, Date.parse('2026-12-05T09:00:00Z'));
  for (const host of [
    'localhost',
    '127.0.0.1',
    '10.1.2.3',
    '192.168.1.1',
    '::1',
    '169.254.169.254'
  ]) {
    assert.ok(isPrivateHost(host), host);
  }
  assert.ok(!isPrivateHost('example.com'));
  assert.throws(() => assertPublicHttpUrl('file:///etc/passwd'));
  assert.throws(() => assertPublicHttpUrl('http://127.0.0.1:8080/feed'));

  // --- add source: validation
  let res = await feeds.addFeedSource({ chatKey: GROUP, kind: 'email', target: 'linkedin' });
  assert.ok(!res.source && /owner DM/.test(res.error));
  res = await feeds.addFeedSource({ chatKey: OWNER_DM, kind: 'x', target: 'jack' });
  assert.ok(!res.source && /X_BEARER_TOKEN/.test(res.error));
  res = await feeds.addFeedSource({
    chatKey: OWNER_DM,
    kind: 'rss',
    target: 'http://localhost/feed'
  });
  assert.ok(!res.source && /Private/.test(res.error));

  // --- add source: first fetch is stored silently
  let fakeItems = [
    {
      externalId: 'a',
      author: 'Ann',
      title: 'Old post',
      url: 'https://e.x/a',
      publishedAt: Date.now() - 3600e3
    }
  ];
  feeds._fetchers.rss = async (source) => ({ items: fakeItems, config: source.config });
  res = await feeds.addFeedSource({
    chatKey: OWNER_DM,
    kind: 'rss',
    target: 'https://blog.example/feed.xml',
    notify: true
  });
  assert.ok(res.source, res.error);
  assert.strictEqual(res.fetched, 1);
  assert.strictEqual(res.source.label, 'blog.example');
  const dup = await feeds.addFeedSource({
    chatKey: OWNER_DM,
    kind: 'rss',
    target: 'https://blog.example/feed.xml'
  });
  assert.ok(dup.duplicate);

  // nothing is pushed for the backlog
  getDb().prepare('UPDATE feed_sources SET nextCheckAt = 0').run();
  assert.deepStrictEqual(await feeds.runDueFeedChecks(), []);

  // a new post is pushed exactly once
  fakeItems = [
    ...fakeItems,
    {
      externalId: 'b',
      author: 'Bob',
      title: 'New post',
      url: 'https://e.x/b',
      publishedAt: Date.now()
    }
  ];
  getDb().prepare('UPDATE feed_sources SET nextCheckAt = 0').run();
  const notes = await feeds.runDueFeedChecks();
  assert.strictEqual(notes.length, 1);
  assert.strictEqual(notes[0].chatKey, OWNER_DM);
  assert.ok(notes[0].text.includes('Bob: New post'));
  assert.ok(!notes[0].text.includes('Old post'));
  getDb().prepare('UPDATE feed_sources SET nextCheckAt = 0').run();
  assert.deepStrictEqual(await feeds.runDueFeedChecks(), []);

  // --- pull path
  let updates = await feeds.getFeedUpdates(OWNER_DM, { sinceHours: 24, refresh: false });
  assert.strictEqual(updates.items.length, 2);
  assert.strictEqual(updates.items[0].title, 'New post');
  const text = feeds.formatFeedItemsForTool(updates);
  assert.ok(text.includes('[rss:blog.example] Bob — New post'));
  assert.ok(text.includes('link: https://e.x/b'));
  updates = await feeds.getFeedUpdates(OWNER_DM, { unseenOnly: true, refresh: false });
  assert.strictEqual(updates.items.length, 0, 'items are marked seen after being returned');

  // refresh errors are reported, not thrown
  feeds._fetchers.rss = async () => {
    throw new Error('boom');
  };
  getDb().prepare('UPDATE feed_sources SET lastCheckedAt = NULL').run();
  updates = await feeds.getFeedUpdates(OWNER_DM, {});
  assert.strictEqual(updates.errors[0].error, 'boom');
  assert.ok(feeds.formatFeedSources(feeds.listFeedSources(OWNER_DM)).includes('⚠️ boom'));

  // other chats are isolated; removal works
  assert.strictEqual((await feeds.getFeedUpdates(GROUP, { refresh: false })).items.length, 0);
  assert.ok(feeds.removeFeedSource(OWNER_DM, res.source.id));
  assert.strictEqual(feeds.listFeedSources(OWNER_DM).length, 0);

  // --- X fetcher against a local fake API
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    assert.strictEqual(req.headers.authorization, 'Bearer test-token');
    res.setHeader('Content-Type', 'application/json');
    if (req.url.startsWith('/2/users/by/username/jack')) {
      res.end(JSON.stringify({ data: { id: '12', name: 'Jack' } }));
    } else if (req.url.startsWith('/2/users/by/username/me_owner')) {
      res.end(JSON.stringify({ data: { id: '1', name: 'Owner' } }));
    } else if (req.url.startsWith('/2/users/1/following')) {
      if (req.url.includes('pagination_token=p2')) {
        res.end(JSON.stringify({ data: [{ id: '14', username: 'carol', name: 'Carol' }] }));
      } else {
        res.end(
          JSON.stringify({
            data: [
              { id: '12', username: 'jack', name: 'Jack' },
              { id: '13', username: 'bob', name: 'Bob' }
            ],
            meta: { next_token: 'p2' }
          })
        );
      }
    } else if (req.url.startsWith('/2/users/12/tweets')) {
      res.end(
        JSON.stringify({
          data: [{ id: '99', text: 'hello   world', created_at: '2026-12-05T12:00:00.000Z' }],
          meta: { newest_id: '99' }
        })
      );
    } else {
      res.statusCode = 404;
      res.end('{}');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  process.env.X_BEARER_TOKEN = 'test-token';
  process.env.X_API_URL = `http://127.0.0.1:${server.address().port}`;
  const xResult = await fetchXSource({ target: 'jack', config: {} });
  assert.deepStrictEqual(xResult.config, { userId: '12', displayName: 'Jack', sinceId: '99' });
  assert.strictEqual(xResult.items[0].title, 'hello world');
  assert.strictEqual(xResult.items[0].url, 'https://x.com/jack/status/99');
  assert.strictEqual(xResult.items[0].author, 'Jack (@jack)');
  await fetchXSource({ target: 'jack', config: xResult.config });
  assert.ok(requests[requests.length - 1].includes('since_id=99'));

  // --- Import the accounts a user follows on X
  const IMPORT_CHAT = 'dm_100000000000002';
  await feeds.addFeedSource({ chatKey: IMPORT_CHAT, kind: 'x', target: 'jack' });
  const imported = await feeds.importXFollowing({
    chatKey: IMPORT_CHAT,
    username: '@me_owner',
    limit: 1
  });
  assert.strictEqual(imported.total, 3);
  assert.strictEqual(imported.alreadyFollowing, 1);
  assert.deepStrictEqual(
    imported.added.map((source) => source.target),
    ['bob']
  );
  assert.strictEqual(imported.added[0].label, 'Bob (@bob)');
  assert.strictEqual(imported.added[0].config.userId, '13');
  assert.strictEqual(imported.added[0].frequencyMinutes, 180);
  assert.strictEqual(imported.skipped, 1);
  assert.match(feeds.formatImportResult(imported), /Imported 1 of 3/);
  const again = await feeds.importXFollowing({ chatKey: IMPORT_CHAT, username: 'me_owner' });
  assert.deepStrictEqual(
    again.added.map((source) => source.target),
    ['carol']
  );
  assert.strictEqual(again.alreadyFollowing, 2);
  assert.ok((await feeds.importXFollowing({ chatKey: IMPORT_CHAT, username: 'bad name!' })).error);
  server.close();

  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.unlinkSync(process.env.HISTORY_DB_PATH + suffix);
    } catch {}
  }
  console.log('feeds tests passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
