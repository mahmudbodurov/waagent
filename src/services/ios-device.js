/**
 * iPhone/iPad control through WebDriverAgent (WDA).
 *
 * WDA is Apple's XCTest-based automation server (github.com/appium/WebDriverAgent). It runs on
 * the device and listens on port 8100. Reach it over USB with `iproxy 8100 8100`
 * (IOS_WDA_URL=http://127.0.0.1:8100) or over Wi-Fi (IOS_WDA_URL=http://<iphone-ip>:8100).
 * Everything is free: a personal Apple ID can sign WDA (the signature lasts 7 days).
 */
/* global AbortSignal */
const REQUEST_TIMEOUT_MS = 20000;
const MAX_ELEMENTS = 120;

/** Friendly app names → bundle ids. Anything with a dot is used as a bundle id directly. */
const KNOWN_APPS = {
  settings: 'com.apple.Preferences',
  ayarlar: 'com.apple.Preferences',
  safari: 'com.apple.mobilesafari',
  camera: 'com.apple.camera',
  kamera: 'com.apple.camera',
  photos: 'com.apple.mobileslideshow',
  messages: 'com.apple.MobileSMS',
  phone: 'com.apple.mobilephone',
  mail: 'com.apple.mobilemail',
  maps: 'com.apple.Maps',
  music: 'com.apple.Music',
  notes: 'com.apple.mobilenotes',
  calendar: 'com.apple.mobilecal',
  clock: 'com.apple.mobiletimer',
  reminders: 'com.apple.reminders',
  weather: 'com.apple.weather',
  calculator: 'com.apple.calculator',
  'app store': 'com.apple.AppStore',
  appstore: 'com.apple.AppStore',
  shortcuts: 'com.apple.shortcuts',
  files: 'com.apple.DocumentsApp',
  facetime: 'com.apple.facetime',
  whatsapp: 'net.whatsapp.WhatsApp',
  telegram: 'ph.telegra.Telegraph',
  instagram: 'com.burbn.instagram',
  youtube: 'com.google.ios.youtube',
  spotify: 'com.spotify.client',
  chrome: 'com.google.chrome.ios',
  gmail: 'com.google.Gmail'
};

const BUTTONS = new Set(['home', 'volumeup', 'volumedown']);

let sessionId = null;

function wdaUrl() {
  return String(process.env.IOS_WDA_URL || '')
    .trim()
    .replace(/\/+$/, '');
}

function isIosConfigured() {
  return Boolean(wdaUrl());
}

async function wdaRequest(method, path, body, { fetchImpl = globalThis.fetch } = {}) {
  const base = wdaUrl();
  if (!base) throw new Error('IOS_WDA_URL is not set; iPhone control is not configured.');
  let res;
  try {
    res = await fetchImpl(`${base}${path}`, {
      method,
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
  } catch (err) {
    const reason = err.name === 'TimeoutError' ? 'timed out' : err.message;
    throw new Error(
      `WebDriverAgent is not reachable at ${base} (${reason}). Is WDA running and iproxy/Wi-Fi up?`,
      { cause: err }
    );
  }
  const data = await res.json().catch(() => ({}));
  const value = data?.value;
  if (!res.ok || (value && typeof value === 'object' && value.error)) {
    const err = new Error(
      `WDA ${method} ${path} failed: ${value?.message || value?.error || res.status}`
    );
    err.wdaError = value?.error || '';
    err.status = res.status;
    throw err;
  }
  return value;
}

function isSessionError(err) {
  return /invalid session|session.*(not|does not) exist/i.test(
    `${err.wdaError || ''} ${err.message}`
  );
}

async function ensureSession(opts) {
  if (sessionId) return sessionId;
  const value = await wdaRequest(
    'POST',
    '/session',
    { capabilities: { alwaysMatch: {}, firstMatch: [{}] } },
    opts
  );
  sessionId = value?.sessionId || null;
  if (!sessionId) throw new Error('WDA did not return a session id.');
  return sessionId;
}

/** Runs a request inside a WDA session; recreates the session once if it expired. */
async function withSession(method, suffix, body, opts) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const id = await ensureSession(opts);
    try {
      return await wdaRequest(method, `/session/${id}${suffix}`, body, opts);
    } catch (err) {
      if (attempt === 0 && isSessionError(err)) {
        sessionId = null;
        continue;
      }
      throw err;
    }
  }
  return null;
}

async function getStatus(opts) {
  const value = await wdaRequest('GET', '/status', null, opts);
  const os = value?.os || {};
  const device = value?.device || value?.build?.productBundleIdentifier || 'iOS device';
  return `Connected to ${device}${os.version ? ` (iOS ${os.version})` : ''}. WDA ready: ${value?.ready !== false}.`;
}

async function takeScreenshot(opts) {
  const value = await wdaRequest('GET', '/screenshot', null, opts);
  if (!value || typeof value !== 'string') throw new Error('WDA returned no screenshot.');
  return Buffer.from(value, 'base64');
}

function cleanText(text) {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

/** Flattens the WDA JSON source tree into short lines the LLM can act on. */
function summarizeSource(tree, maxElements = MAX_ELEMENTS) {
  const lines = [];
  let skipped = 0;
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    const rect = node.rect || {};
    const label = cleanText(node.label || node.name);
    const value = cleanText(node.value);
    const visible = node.isVisible !== false && node.isVisible !== '0';
    const hasArea = Number(rect.width) > 0 && Number(rect.height) > 0;
    if ((label || value) && visible && hasArea) {
      if (lines.length < maxElements) {
        const type = String(node.type || '').replace(/^XCUIElementType/, '');
        const cx = Math.round(Number(rect.x) + Number(rect.width) / 2);
        const cy = Math.round(Number(rect.y) + Number(rect.height) / 2);
        const valuePart = value && value !== label ? ` value="${value}"` : '';
        const disabled = node.isEnabled === false || node.isEnabled === '0' ? ' disabled' : '';
        lines.push(`${type} "${label}"${valuePart} at (${cx},${cy})${disabled}`);
      } else {
        skipped++;
      }
    }
    for (const child of node.children || []) walk(child);
  };
  walk(tree);
  if (!lines.length) return 'No labelled elements are visible on the screen.';
  const more = skipped ? `\n… ${skipped} more elements not shown.` : '';
  return `Visible elements (type "label" at (x,y) tap point):\n${lines.join('\n')}${more}`;
}

async function describeScreen(opts) {
  const tree = await wdaRequest('GET', '/source?format=json', null, opts);
  const active = await withSession('GET', '/wda/activeAppInfo', null, opts).catch(() => null);
  const app = active?.bundleId ? `Foreground app: ${active.bundleId}\n` : '';
  const parsed = typeof tree === 'string' ? JSON.parse(tree) : tree;
  return app + summarizeSource(parsed);
}

function pointerActions(points, pauseMs = 0) {
  const actions = [{ type: 'pointerMove', duration: 0, x: points[0].x, y: points[0].y }];
  actions.push({ type: 'pointerDown', button: 0 });
  if (pauseMs) actions.push({ type: 'pause', duration: pauseMs });
  for (const point of points.slice(1)) {
    actions.push({ type: 'pointerMove', duration: point.duration || 300, x: point.x, y: point.y });
  }
  actions.push({ type: 'pointerUp', button: 0 });
  return {
    actions: [{ type: 'pointer', id: 'finger1', parameters: { pointerType: 'touch' }, actions }]
  };
}

function toPoint(x, y) {
  const px = Math.round(Number(x));
  const py = Math.round(Number(y));
  if (!Number.isFinite(px) || !Number.isFinite(py) || px < 0 || py < 0) {
    throw new Error('x and y must be non-negative numbers in screen points.');
  }
  return { x: px, y: py };
}

function predicateLiteral(text) {
  return `'${String(text).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

async function findElement(label, opts) {
  const literal = predicateLiteral(label);
  const queries = [
    `label == ${literal} OR name == ${literal}`,
    `label CONTAINS[c] ${literal} OR name CONTAINS[c] ${literal}`
  ];
  for (const value of queries) {
    const found = await withSession(
      'POST',
      '/elements',
      { using: 'predicate string', value: `(${value}) AND visible == 1` },
      opts
    );
    const first = Array.isArray(found) ? found[0] : null;
    const id = first?.ELEMENT || first?.['element-6066-11e4-a52e-4f735466cecf'];
    if (id) return id;
  }
  return null;
}

async function tap({ x, y, label, long = false } = {}, opts) {
  if (label) {
    const id = await findElement(label, opts);
    if (!id) throw new Error(`No visible element labelled "${label}". Call ios_screen first.`);
    if (long) {
      await withSession('POST', `/wda/element/${id}/touchAndHold`, { duration: 1.0 }, opts);
    } else {
      await withSession('POST', `/element/${id}/click`, {}, opts);
    }
    return `Tapped "${label}".`;
  }
  const point = toPoint(x, y);
  await withSession('POST', '/actions', pointerActions([point], long ? 1000 : 50), opts);
  return `${long ? 'Long-pressed' : 'Tapped'} at (${point.x},${point.y}).`;
}

async function getWindowSize(opts) {
  const size = await withSession('GET', '/window/size', null, opts);
  return { width: Number(size?.width) || 390, height: Number(size?.height) || 844 };
}

async function swipe({ direction, from_x, from_y, to_x, to_y } = {}, opts) {
  let start;
  let end;
  if ([from_x, from_y, to_x, to_y].every((v) => v !== undefined && v !== null)) {
    start = toPoint(from_x, from_y);
    end = toPoint(to_x, to_y);
  } else {
    const dir = String(direction || '').toLowerCase();
    const { width, height } = await getWindowSize(opts);
    const cx = Math.round(width / 2);
    const cy = Math.round(height / 2);
    const dy = Math.round(height * 0.3);
    const dx = Math.round(width * 0.35);
    // "up" moves the finger up, which scrolls content down (shows what is below).
    const moves = {
      up: [
        { x: cx, y: cy + dy },
        { x: cx, y: cy - dy }
      ],
      down: [
        { x: cx, y: cy - dy },
        { x: cx, y: cy + dy }
      ],
      left: [
        { x: cx + dx, y: cy },
        { x: cx - dx, y: cy }
      ],
      right: [
        { x: cx - dx, y: cy },
        { x: cx + dx, y: cy }
      ]
    };
    if (!moves[dir]) throw new Error('direction must be up, down, left or right.');
    [start, end] = moves[dir];
  }
  await withSession('POST', '/actions', pointerActions([start, { ...end, duration: 300 }]), opts);
  return `Swiped from (${start.x},${start.y}) to (${end.x},${end.y}).`;
}

async function typeText({ text, submit = false } = {}, opts) {
  const value = String(text ?? '');
  if (!value && !submit) throw new Error('text is required.');
  const chars = [...value, ...(submit ? ['\n'] : [])];
  await withSession('POST', '/wda/keys', { value: chars }, opts);
  return `Typed ${value.length} characters${submit ? ' and pressed return' : ''}. The focused field must have been tapped first.`;
}

async function pressButton(name, opts) {
  const key = String(name || '')
    .replace(/[\s_-]/g, '')
    .toLowerCase();
  if (!BUTTONS.has(key)) throw new Error('button must be home, volumeUp or volumeDown.');
  if (key === 'home') {
    await wdaRequest('POST', '/wda/homescreen', {}, opts);
    return 'Pressed Home.';
  }
  const wdaName = key === 'volumeup' ? 'volumeUp' : 'volumeDown';
  await withSession('POST', '/wda/pressButton', { name: wdaName }, opts);
  return `Pressed ${wdaName}.`;
}

function resolveBundleId(app) {
  const raw = String(app || '').trim();
  if (!raw) return null;
  const known = KNOWN_APPS[raw.toLowerCase()];
  if (known) return known;
  if (/^[\w-]+(\.[\w-]+)+$/.test(raw)) return raw;
  return null;
}

async function openApp(app, opts) {
  const name = String(app || '').trim();
  if (!name) throw new Error('app is required.');
  const bundleId = resolveBundleId(name);
  if (bundleId) {
    await withSession('POST', '/wda/apps/launch', { bundleId }, opts);
    return `Opened ${name}${bundleId !== name ? ` (${bundleId})` : ''}.`;
  }
  // Unknown app name: open it through Spotlight like a person would.
  await wdaRequest('POST', '/wda/homescreen', {}, opts);
  const { width, height } = await getWindowSize(opts);
  const cx = Math.round(width / 2);
  await withSession(
    'POST',
    '/actions',
    pointerActions([
      { x: cx, y: Math.round(height * 0.35) },
      { x: cx, y: Math.round(height * 0.6), duration: 250 }
    ]),
    opts
  );
  await new Promise((resolve) => setTimeout(resolve, opts?.spotlightDelayMs ?? 800));
  await withSession('POST', '/wda/keys', { value: [...name, '\n'] }, opts);
  return `Searched Spotlight for "${name}" and opened the top result. Call ios_screen to confirm.`;
}

async function lockDevice(locked, opts) {
  await withSession('POST', locked ? '/wda/lock' : '/wda/unlock', {}, opts);
  return locked ? 'Locked the device.' : 'Woke/unlocked the device (passcode is not entered).';
}

function resetIosSessionForTests() {
  sessionId = null;
}

module.exports = {
  KNOWN_APPS,
  isIosConfigured,
  getStatus,
  takeScreenshot,
  describeScreen,
  summarizeSource,
  tap,
  swipe,
  typeText,
  pressButton,
  openApp,
  lockDevice,
  resolveBundleId,
  resetIosSessionForTests
};
