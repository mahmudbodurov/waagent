const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wpbot-admin-panel-'));
process.env.OWNER_NUMBER = '100000000000001@lid';
process.env.HISTORY_DB_PATH = path.join(TMP, 'history.db');
process.env.ENV_FILE_PATH = path.join(TMP, '.env');
process.env.ADMIN_UI_ACCESS = 'local';
process.env.ADMIN_UI_PORT = '0';
process.env.LLM_PRIVACY = 'no_training';
delete process.env.ADMIN_UI_HOST;
delete process.env.ADMIN_UI_ENABLED;
delete process.env.LLM_PRIVACY_ALLOW;
delete process.env.LLM_PRIVACY_TRUST;
delete process.env.OPENAI_API_KEY;

const {
  createAdminAuth,
  clientIp,
  sessionCookie,
  MAX_FAILS_PER_IP
} = require('../src/admin-ui/auth');
const { createAdminLoginLink, stopAdminAccess } = require('../src/admin-ui/access');
const { adminAuth } = require('../src/admin-ui/auth');
const { readSettings, updateSettings } = require('../src/admin-ui/settings');
const { isPanelCommand } = require('../src/bot/handlers/admin-panel-command');
const { setupValues, normalizeOwner } = require('../src/setup/first-run');

function request(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function fakeReq(cookie, remoteAddress = '127.0.0.1', headers = {}) {
  return { headers: { cookie, ...headers }, socket: { remoteAddress } };
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('login token is single use and becomes a session', () => {
  const auth = createAdminAuth();
  const { token } = auth.issueLoginToken();
  assert.ok(token.length >= 32);
  const first = auth.redeemLoginToken(token, '1.2.3.4');
  assert.strictEqual(first.ok, true);
  assert.strictEqual(auth.isAuthenticated(fakeReq(`wpbot_admin=${first.sid}`)), true);
  const second = auth.redeemLoginToken(token, '1.2.3.4');
  assert.strictEqual(second.ok, false);
  assert.strictEqual(second.status, 410);
  assert.strictEqual(
    auth.isAuthenticated(fakeReq('wpbot_admin=nope_not_a_real_session_id')),
    false
  );
});

test('login links and sessions expire', () => {
  let t = 1_000_000;
  const auth = createAdminAuth({ now: () => t });
  const { token } = auth.issueLoginToken();
  t += 11 * 60 * 1000;
  assert.strictEqual(auth.redeemLoginToken(token, '1.1.1.1').ok, false);
  const fresh = auth.issueLoginToken();
  const session = auth.redeemLoginToken(fresh.token, '1.1.1.1');
  assert.strictEqual(auth.hasActive(), true);
  t += 13 * 60 * 60 * 1000;
  assert.strictEqual(auth.isAuthenticated(fakeReq(`wpbot_admin=${session.sid}`)), false);
  assert.strictEqual(auth.hasActive(), false);
});

test('failed logins are rate limited per IP, even for a valid token', () => {
  const auth = createAdminAuth();
  for (let i = 0; i < MAX_FAILS_PER_IP; i++) {
    assert.strictEqual(
      auth.redeemLoginToken(`guess_${i}_xxxxxxxxxxxxxxxxxxxxxx`, '6.6.6.6').status,
      410
    );
  }
  const { token } = auth.issueLoginToken();
  assert.strictEqual(auth.redeemLoginToken(token, '6.6.6.6').status, 429);
  assert.strictEqual(auth.redeemLoginToken(token, '7.7.7.7').ok, true);
});

test('cf-connecting-ip is trusted only from loopback (the tunnel)', () => {
  assert.strictEqual(
    clientIp(fakeReq('', '127.0.0.1', { 'cf-connecting-ip': '9.9.9.9' })),
    '9.9.9.9'
  );
  assert.strictEqual(
    clientIp(fakeReq('', '10.0.0.5', { 'cf-connecting-ip': '9.9.9.9' })),
    '10.0.0.5'
  );
});

test('session cookie is HttpOnly and SameSite=Strict; Secure over HTTPS', () => {
  const plain = sessionCookie('abc', { secure: false, maxAgeSeconds: 60 });
  assert.match(plain, /HttpOnly/);
  assert.match(plain, /SameSite=Strict/);
  assert.doesNotMatch(plain, /Secure/);
  assert.match(sessionCookie('abc', { secure: true, maxAgeSeconds: 60 }), /; Secure/);
});

test('panel command matches !bot panel, !panel and bare !bot admin only', () => {
  assert.ok(isPanelCommand('!bot panel'));
  assert.ok(isPanelCommand('!panel'));
  assert.ok(isPanelCommand('!bot admin'));
  assert.ok(!isPanelCommand('!bot admin list 120363000000000000@g.us'));
  assert.ok(!isPanelCommand('!bot admin add 994501234567'));
});

test('one-time link signs in over HTTP, API needs the cookie, writes need same-origin JSON', async () => {
  const link = await createAdminLoginLink();
  assert.strictEqual(link.via, 'local');
  const base = new URL(link.url).origin;

  const anonymous = await request(`${base}/api/state`);
  assert.strictEqual(anonymous.status, 401);

  const login = await request(link.url);
  assert.strictEqual(login.status, 302);
  assert.strictEqual(login.headers.location, '/');
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  assert.ok(login.headers['content-security-policy']);

  const reused = await request(link.url);
  assert.strictEqual(reused.status, 410);

  const settings = await request(`${base}/api/settings`, { headers: { cookie } });
  assert.strictEqual(settings.status, 200);
  const parsed = JSON.parse(settings.body);
  assert.ok(parsed.keys.every((k) => typeof k.set === 'boolean' && !('value' in k)));

  const form = await request(`${base}/api/settings`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: 'provider=openai'
  });
  assert.strictEqual(form.status, 403);

  const crossSite = await request(`${base}/api/settings`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json', origin: 'https://evil.example' },
    body: JSON.stringify({ privacy: { level: 'off' } })
  });
  assert.strictEqual(crossSite.status, 403);
  assert.strictEqual(process.env.LLM_PRIVACY, 'no_training');

  const logout = await request(`${base}/api/logout`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json', origin: base },
    body: '{}'
  });
  assert.strictEqual(logout.status, 200);
  const after = await request(`${base}/api/state`, { headers: { cookie } });
  assert.strictEqual(after.status, 401);
  stopAdminAccess('test');
  adminAuth.revokeAll();
});

test('settings: keys are write-only, privacy applies live, bad input is refused', () => {
  const result = updateSettings({
    keys: { OPENAI_API_KEY: 'sk-test-placeholder-123' },
    privacy: { level: 'zdr', allow: 'deepseek', trust: 'openai:zdr' }
  });
  // API keys apply at once: config reads them live.
  assert.strictEqual(result.restartRequired, false);
  assert.strictEqual(require('../src/config').OPENAI_API_KEY, 'sk-test-placeholder-123');
  assert.deepStrictEqual(result.changed.sort(), [
    'LLM_PRIVACY',
    'LLM_PRIVACY_ALLOW',
    'LLM_PRIVACY_TRUST',
    'OPENAI_API_KEY'
  ]);
  assert.ok(!JSON.stringify(result).includes('sk-test-placeholder-123'));
  const file = fs.readFileSync(process.env.ENV_FILE_PATH, 'utf8');
  assert.match(file, /OPENAI_API_KEY=sk-test-placeholder-123/);
  const settings = readSettings();
  assert.strictEqual(settings.privacy.level, 'zdr');
  assert.strictEqual(settings.keys.find((k) => k.key === 'OPENAI_API_KEY').set, true);
  assert.strictEqual(settings.providers.find((p) => p.name === 'openai').privacyAllowed, true);

  assert.throws(() => updateSettings({ keys: { OWNER_NUMBER: '1' } }), /Unknown key/);
  assert.throws(() => updateSettings({ provider: 'nope' }), /Unknown provider/);
  assert.throws(() => updateSettings({ privacy: { trust: 'openai:everything' } }), /Invalid/);
  assert.throws(() => updateSettings({ keys: { OPENAI_API_KEY: 'two words' } }), /looks wrong/);
});

test('first-run setup validates channels, owner, provider and key', () => {
  assert.strictEqual(normalizeOwner('+994 50 123 45 67'), '994501234567@s.whatsapp.net');
  assert.strictEqual(normalizeOwner('abc'), null);
  assert.deepStrictEqual(
    setupValues({ owner: '994501234567', provider: 'ollama', api_key: 'test-key' }, {}),
    {
      OWNER_NUMBER: '994501234567@s.whatsapp.net',
      BOT_CHANNELS: 'whatsapp,web',
      LLM_PROVIDER: 'ollama',
      OLLAMA_API_KEY: 'test-key'
    }
  );
  assert.deepStrictEqual(setupValues({ owner: '994501234567', provider: 'lmstudio' }, {}), {
    OWNER_NUMBER: '994501234567@s.whatsapp.net',
    BOT_CHANNELS: 'whatsapp,web',
    LLM_PROVIDER: 'lmstudio'
  });
  assert.deepStrictEqual(setupValues({ provider: 'lmstudio' }, {}), {
    BOT_CHANNELS: 'web',
    LLM_PROVIDER: 'lmstudio'
  });
  assert.throws(
    () => setupValues({ tg: '1', telegram_token: 'nope', provider: 'lmstudio' }, {}),
    /Telegram bot token/
  );
  assert.throws(
    () => setupValues({ owner: '994501234567', provider: 'openai' }, {}),
    /needs an API key/
  );
  assert.throws(() => setupValues({ owner: 'x', provider: 'ollama' }, {}), /WhatsApp number/);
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
  if (failed) process.exit(1);
  process.exit(0);
})();
