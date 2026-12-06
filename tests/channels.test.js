/* global setImmediate */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wpbot-channels-'));
process.env.OWNER_NUMBER = '100000000000001@lid';
process.env.HISTORY_DB_PATH = path.join(TMP, 'history.db');
process.env.ENV_FILE_PATH = path.join(TMP, '.env');
process.env.GROUPS_DIR = path.join(TMP, 'groups');
process.env.LLM_PRIVACY = 'no_training';
delete process.env.TELEGRAM_OWNER_ID;
delete process.env.BOT_CHANNELS;

const { enabledChannels } = require('../src/channels');
const { routerSock, registerChannel, channelForJid } = require('../src/channels/router');
const web = require('../src/channels/web');
const telegram = require('../src/channels/telegram');
const { isOwnerNumber, addOwnerAlias } = require('../src/config');
const { resolveScheduledChatJid } = require('../src/scheduled-delivery');
const { tunnelCommand } = require('../src/feeds/tunnel');
const { serveArgs, startTailscaleServe } = require('../src/admin-ui/tailscale');
const { resolveModes, accessModes } = require('../src/admin-ui/access');
const { clientIp } = require('../src/admin-ui/auth');
const { panelLinkMessages, isPanelCommand } = require('../src/bot/handlers/admin-panel-command');

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('BOT_CHANNELS defaults follow what is configured; web is always on', () => {
  assert.deepStrictEqual(enabledChannels({ OWNER_NUMBER: '994501234567' }), ['whatsapp', 'web']);
  assert.deepStrictEqual(enabledChannels({}), ['web']);
  assert.deepStrictEqual(enabledChannels({ TELEGRAM_BOT_TOKEN: 'x' }), ['telegram', 'web']);
  assert.deepStrictEqual(enabledChannels({ BOT_CHANNELS: 'telegram, web, bogus' }), [
    'telegram',
    'web'
  ]);
});

test('router sends each JID to its own channel', async () => {
  const sent = [];
  const fake = (name) => ({ sendMessage: async (jid) => sent.push([name, jid]) });
  registerChannel('whatsapp', fake('whatsapp'));
  registerChannel('telegram', fake('telegram'));
  registerChannel('web', fake('web'));
  await routerSock.sendMessage('994501234567@s.whatsapp.net', { text: 'a' });
  await routerSock.sendMessage('tg42@tg', { text: 'b' });
  await routerSock.sendMessage('webowner@web', { text: 'c' });
  assert.deepStrictEqual(sent, [
    ['whatsapp', '994501234567@s.whatsapp.net'],
    ['telegram', 'tg42@tg'],
    ['web', 'webowner@web']
  ]);
  assert.strictEqual(channelForJid('120363000000000000@g.us'), 'whatsapp');
  registerChannel('web', web.webSock);
});

test('scheduled jobs for web and Telegram chats go back to the same channel', () => {
  assert.strictEqual(resolveScheduledChatJid('dm_tg42'), 'tg42@tg');
  assert.strictEqual(resolveScheduledChatJid('dm_webowner'), 'webowner@web');
  assert.strictEqual(resolveScheduledChatJid('dm_994501234567'), '994501234567@s.whatsapp.net');
});

test('web chat feeds the shared pipeline and streams replies', async () => {
  const received = [];
  web.attachWebChat(async (sock, upsert) => {
    received.push(upsert.messages[0]);
    await sock.sendPresenceUpdate('composing', upsert.messages[0].key.remoteJid);
    await sock.sendMessage(upsert.messages[0].key.remoteJid, { text: 'pong' });
  });
  const events = [];
  const off = web.onWebEvent((e) => events.push(e));
  const result = web.receiveWebMessage('  ping ');
  await new Promise((r) => setImmediate(r));
  off();
  assert.strictEqual(received[0].key.remoteJid, web.WEB_OWNER_JID);
  assert.strictEqual(received[0].message.conversation, 'ping');
  assert.strictEqual(received[0].key.id, result.id);
  assert.deepStrictEqual(
    events.map((e) => [e.type, e.from || e.on]),
    [
      ['message', 'owner'],
      ['typing', true],
      ['message', 'bot']
    ]
  );
  assert.throws(() => web.receiveWebMessage('   '), /empty/);
  addOwnerAlias(web.WEB_OWNER_JID);
  assert.ok(isOwnerNumber(web.WEB_OWNER_JID));
  assert.ok(!isOwnerNumber('tg42@tg'));
});

test('telegram: pairing link makes the opener the owner; strangers and groups are ignored', async () => {
  const calls = [];
  const originalFetch = global.fetch;
  global.fetch = async (url, init) => {
    const method = String(url).split('/').pop();
    calls.push({ method, body: init.body && JSON.parse(init.body) });
    return { status: 200, json: async () => ({ ok: true, result: { message_id: 7 } }) };
  };
  const dispatched = [];
  telegram._test.setState({
    running: true,
    me: { username: 'testbot' },
    token: 'test-token',
    dispatch: async (sock, upsert) => dispatched.push(upsert.messages[0])
  });
  try {
    const pairing = telegram.createTelegramPairing();
    const code = new URL(pairing.url).searchParams.get('start');
    assert.ok(pairing.url.startsWith('https://t.me/testbot?start='));
    const from = (id) => ({ id, is_bot: false, first_name: 'T' });
    const privateChat = (id) => ({ id, type: 'private' });

    await telegram._test.handleUpdate({
      message: { message_id: 1, from: from(555), chat: privateChat(555), text: '/start' }
    });
    assert.match(calls.pop().body.text, /private bot/);

    await telegram._test.handleUpdate({
      message: { message_id: 2, from: from(42), chat: privateChat(42), text: `/start ${code}` }
    });
    assert.strictEqual(process.env.TELEGRAM_OWNER_ID, '42');
    assert.match(fs.readFileSync(process.env.ENV_FILE_PATH, 'utf8'), /TELEGRAM_OWNER_ID=42/);
    assert.ok(isOwnerNumber('tg42@tg'));

    await telegram._test.handleUpdate({
      message: { message_id: 3, from: from(555), chat: privateChat(555), text: `/start ${code}` }
    });
    assert.match(calls.pop().body.text, /used or expired/);
    assert.ok(!isOwnerNumber('tg555@tg'));

    await telegram._test.handleUpdate({
      message: { message_id: 4, from: from(42), chat: { id: -100, type: 'group' }, text: 'hi' }
    });
    await telegram._test.handleUpdate({
      message: { message_id: 5, from: from(42), chat: privateChat(42), text: '/panel' }
    });
    assert.strictEqual(dispatched.length, 1);
    assert.strictEqual(dispatched[0].key.remoteJid, 'tg42@tg');
    assert.strictEqual(dispatched[0].message.conversation, '!bot panel');

    await telegram.telegramSock.sendMessage(
      'tg42@tg',
      { text: 'hello' },
      { quoted: dispatched[0] }
    );
    const sent = calls.pop();
    assert.strictEqual(sent.method, 'sendMessage');
    assert.strictEqual(sent.body.chat_id, '42');
    assert.strictEqual(sent.body.reply_parameters.message_id, 5);
  } finally {
    global.fetch = originalFetch;
    telegram.stopTelegram();
  }
  const parts = telegram.splitText('x'.repeat(9000));
  assert.ok(parts.length === 3 && parts.every((p) => p.length <= 4000));
});

test('cloudflared can run in a throwaway Docker container instead of being installed', () => {
  const mac = tunnelCommand(8787, 'docker', 'darwin');
  assert.strictEqual(mac.bin, 'docker');
  assert.ok(mac.args.includes('--rm'));
  assert.ok(mac.args.includes('--cap-drop'));
  assert.strictEqual(mac.args.at(-1), 'http://host.docker.internal:8787');
  const linux = tunnelCommand(8787, 'docker', 'linux');
  assert.ok(linux.args.includes('host'));
  assert.strictEqual(linux.args.at(-1), 'http://127.0.0.1:8787');
  const binary = tunnelCommand(8787, 'binary');
  assert.deepStrictEqual(binary.args.slice(0, 2), ['tunnel', '--no-autoupdate']);
});

test('access modes: tailscale, cloudflare or both; auto prefers the private tailnet', () => {
  assert.deepStrictEqual(accessModes('tailscale, tunnel'), ['tailscale', 'cloudflare']);
  assert.deepStrictEqual(accessModes('nonsense'), ['auto']);
  const probes = (t, c) => ({ tailscale: () => t, cloudflare: () => c });
  assert.deepStrictEqual(resolveModes(['auto'], probes(true, true)), ['tailscale']);
  assert.deepStrictEqual(resolveModes(['auto'], probes(false, true)), ['cloudflare']);
  assert.deepStrictEqual(resolveModes(['auto'], probes(false, false)), ['local']);
  assert.deepStrictEqual(resolveModes(['auto', 'tailscale', 'cloudflare'], probes(true, true)), [
    'tailscale',
    'cloudflare'
  ]);
  assert.deepStrictEqual(serveArgs(8787), ['serve', '--https=8443', 'http://127.0.0.1:8787']);
  assert.strictEqual(serveArgs(8787, { funnel: true })[0], 'funnel');
});

test('client IP: proxy headers count only from loopback; last X-Forwarded-For hop wins', () => {
  const req = (remoteAddress, headers) => ({ socket: { remoteAddress }, headers });
  assert.strictEqual(
    clientIp(req('127.0.0.1', { 'x-forwarded-for': '6.6.6.6, 100.64.0.5' })),
    '100.64.0.5'
  );
  assert.strictEqual(clientIp(req('10.0.0.9', { 'x-forwarded-for': '1.1.1.1' })), '10.0.0.9');
});

test('panel link message lists every reachable URL, not the local one', () => {
  const messages = panelLinkMessages({
    expiresAt: Date.now() + 600000,
    links: [
      { via: 'tailscale', url: 'https://bot.example.ts.net:8443/login/t' },
      { via: 'cloudflare', url: 'https://x.trycloudflare.com/login/t' },
      { via: 'local', url: 'http://127.0.0.1:8787/login/t' }
    ]
  });
  assert.strictEqual(messages.length, 3);
  assert.match(messages[0], /tailnet/);
  assert.ok(!messages.some((m) => m.includes('127.0.0.1')));
  assert.ok(isPanelCommand('!bot telegram'));
});

test('tailscale serve waits for the previous run to free the port (npm run dev restarts)', async () => {
  if (process.platform === 'win32') return;
  // Fake tailscale: the first run finds the port busy, the second prints the URL.
  const bin = path.join(TMP, 'fake-tailscale');
  const counter = path.join(TMP, 'fake-tailscale-runs');
  fs.writeFileSync(
    bin,
    `#!/bin/sh
n=$(cat "${counter}" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${counter}"
if [ $n -lt 2 ]; then echo "sending serve config: updating config: listener already exists for port 8443" >&2; exit 1; fi
echo "Available within your tailnet:"; echo "https://box.example-tailnet.ts.net:8443/"; sleep 5
`,
    { mode: 0o755 }
  );
  process.env.TAILSCALE_BIN = bin;
  try {
    const share = await startTailscaleServe(8799, { retryDelayMs: 10 });
    assert.strictEqual(share.url, 'https://box.example-tailnet.ts.net:8443');
    assert.strictEqual(fs.readFileSync(counter, 'utf8').trim(), '2');
    share.stop();
  } finally {
    delete process.env.TAILSCALE_BIN;
  }
});

(async () => {
  let failed = 0;
  for (const { name, fn } of tests) {
    try {
      await fn();
      console.log(`ok - ${name}`);
    } catch (err) {
      failed += 1;
      console.error(`not ok - ${name}\n${err.stack}`);
    }
  }
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})();
