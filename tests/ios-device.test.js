const assert = require('assert');
const os = require('os');
const path = require('path');

process.env.OWNER_NUMBER = '994501234567';
process.env.IOS_WDA_URL = 'http://127.0.0.1:8100/';
process.env.HISTORY_DB_PATH = path.join(os.tmpdir(), `wpbot-ios-${process.pid}.db`);
process.env.BUILTIN_TOOLS_CONFIG_PATH = path.join(
  os.tmpdir(),
  `wpbot-ios-tools-${process.pid}.json`
);

const ios = require('../src/services/ios-device');
const { iosToolHandlers } = require('../src/tools/executor/ios-handlers');
const { isBuiltinToolEnabled } = require('../src/tools/builtin-registry');
const { LLM_TOOLS } = require('../src/tools/definitions');

const OWNER_DM = { gid: 'dm_994501234567', sender: '994501234567@s.whatsapp.net' };

/** Fake WebDriverAgent: records requests and answers from a route table. */
function installFakeWda(routes) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const { pathname, search } = new URL(url);
    const key = `${init.method} ${pathname}${search}`.replace(/\/session\/[^/]+/, '/session/S');
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ key, body });
    const handler = routes[key];
    const result = typeof handler === 'function' ? handler(body, calls) : handler;
    const { status = 200, value = null } = result || {};
    return { ok: status < 400, status, json: async () => ({ value }) };
  };
  return calls;
}

const SOURCE = {
  type: 'XCUIElementTypeApplication',
  label: 'Settings',
  rect: { x: 0, y: 0, width: 390, height: 844 },
  children: [
    {
      type: 'XCUIElementTypeCell',
      label: 'Wi-Fi',
      value: 'HomeNet',
      rect: { x: 0, y: 200, width: 390, height: 44 },
      children: []
    },
    {
      type: 'XCUIElementTypeButton',
      label: 'Hidden',
      isVisible: false,
      rect: { x: 0, y: 0, width: 10, height: 10 }
    },
    { type: 'XCUIElementTypeOther', label: '', rect: { x: 0, y: 0, width: 10, height: 10 } }
  ]
};

async function main() {
  // --- source summary
  const summary = ios.summarizeSource(SOURCE);
  assert.match(summary, /Application "Settings" at \(195,422\)/);
  assert.match(summary, /Cell "Wi-Fi" value="HomeNet" at \(195,222\)/);
  assert.doesNotMatch(summary, /Hidden/);
  assert.strictEqual(ios.summarizeSource({}), 'No labelled elements are visible on the screen.');

  // --- app name resolution
  assert.strictEqual(ios.resolveBundleId('Settings'), 'com.apple.Preferences');
  assert.strictEqual(ios.resolveBundleId('com.example.app'), 'com.example.app');
  assert.strictEqual(ios.resolveBundleId('Some Game'), null);

  // --- tools are hidden until IOS_WDA_URL is set
  assert.strictEqual(isBuiltinToolEnabled('ios_tap'), true);
  const saved = process.env.IOS_WDA_URL;
  delete process.env.IOS_WDA_URL;
  assert.strictEqual(isBuiltinToolEnabled('ios_tap'), false);
  process.env.IOS_WDA_URL = saved;
  const names = LLM_TOOLS.map((t) => t.function.name);
  for (const name of Object.keys(iosToolHandlers)) assert.ok(names.includes(name), name);

  // --- owner-only
  const refused = await iosToolHandlers.ios_status(
    {},
    { gid: '120363000000000000@g.us', sender: OWNER_DM.sender }
  );
  assert.match(refused.content, /Refused/);
  const stranger = await iosToolHandlers.ios_status(
    {},
    { gid: 'dm_994509999999', sender: '994509999999@s.whatsapp.net' }
  );
  assert.match(stranger.content, /Refused/);
  const strangerNoSender = await iosToolHandlers.ios_status({}, { gid: 'dm_994509999999' });
  assert.match(strangerNoSender.content, /Refused/);

  // --- tap by coordinates creates a session and sends W3C actions
  ios.resetIosSessionForTests();
  let calls = installFakeWda({
    'POST /session': { value: { sessionId: 'abc' } },
    'POST /session/S/actions': { value: null }
  });
  let res = await iosToolHandlers.ios_tap({ x: 100.4, y: 200 }, OWNER_DM);
  assert.strictEqual(res.content, 'Tapped at (100,200).');
  const actions = calls.find((c) => c.key === 'POST /session/S/actions').body.actions[0].actions;
  assert.deepStrictEqual(actions[0], { type: 'pointerMove', duration: 0, x: 100, y: 200 });

  // --- expired session is recreated once
  let sessions = 0;
  let actionCalls = 0;
  installFakeWda({
    'POST /session': () => ({ value: { sessionId: `s${++sessions}` } }),
    'POST /session/S/actions': () =>
      ++actionCalls === 1
        ? { status: 404, value: { error: 'invalid session id', message: 'Session does not exist' } }
        : { value: null }
  });
  res = await iosToolHandlers.ios_tap({ x: 1, y: 2 }, OWNER_DM);
  assert.strictEqual(res.content, 'Tapped at (1,2).');
  assert.strictEqual(sessions, 1); // cached "abc" expired → one new session
  assert.strictEqual(actionCalls, 2);

  // --- tap by label uses a predicate and clicks the element
  installFakeWda({
    'POST /session/S/elements': (body) =>
      /label == 'Wi-Fi'/.test(body.value) ? { value: [{ ELEMENT: 'el1' }] } : { value: [] },
    'POST /session/S/element/el1/click': { value: null }
  });
  res = await iosToolHandlers.ios_tap({ label: 'Wi-Fi' }, OWNER_DM);
  assert.strictEqual(res.content, 'Tapped "Wi-Fi".');

  calls = installFakeWda({ 'POST /session/S/elements': { value: [] } });
  res = await iosToolHandlers.ios_tap({ label: "Bob's" }, OWNER_DM);
  assert.ok(res.error);
  assert.match(calls[0].body.value, /Bob\\'s/);

  // --- type, buttons, open app
  calls = installFakeWda({
    'POST /session/S/wda/keys': { value: null },
    'POST /wda/homescreen': { value: null },
    'POST /session/S/wda/apps/launch': { value: null }
  });
  await iosToolHandlers.ios_type({ text: 'hi', submit: true }, OWNER_DM);
  assert.deepStrictEqual(calls[0].body.value, ['h', 'i', '\n']);
  res = await iosToolHandlers.ios_press_button({ button: 'home' }, OWNER_DM);
  assert.strictEqual(res.content, 'Pressed Home.');
  res = await iosToolHandlers.ios_press_button({ button: 'power' }, OWNER_DM);
  assert.ok(res.error);
  await iosToolHandlers.ios_open_app({ app: 'WhatsApp' }, OWNER_DM);
  assert.deepStrictEqual(calls.at(-1).body, { bundleId: 'net.whatsapp.WhatsApp' });

  // --- screen + screenshot
  installFakeWda({
    'GET /source?format=json': { value: SOURCE },
    'GET /session/S/wda/activeAppInfo': { value: { bundleId: 'com.apple.Preferences' } },
    'GET /screenshot': { value: Buffer.from('png').toString('base64') }
  });
  res = await iosToolHandlers.ios_screen({}, OWNER_DM);
  assert.match(res.content, /^Foreground app: com.apple.Preferences/);
  const images = [];
  await iosToolHandlers.ios_screenshot({}, { ...OWNER_DM, collectedImages: images });
  assert.strictEqual(images[0].buffer.toString(), 'png');

  // --- scheduled/resumed owner-DM turns carry no sender but are still the owner
  installFakeWda({ 'GET /status': { value: { ready: true, os: { version: '26.5' } } } });
  res = await iosToolHandlers.ios_status({}, { gid: OWNER_DM.gid });
  assert.match(res.content, /^Connected/);

  // --- unreachable WDA gives a helpful error
  globalThis.fetch = async () => {
    throw new Error('connect ECONNREFUSED');
  };
  res = await iosToolHandlers.ios_status({}, OWNER_DM);
  assert.match(res.content, /not reachable at http:\/\/127.0.0.1:8100 \(connect ECONNREFUSED\)/);

  console.log('ios-device tests passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
