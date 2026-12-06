/**
 * One-time setup links. The bot sends the owner a link; secrets typed on that page
 * go straight to this process and never pass through WhatsApp, chat history or the LLM.
 *
 * - The server only runs while a link is active and stops when the last one is used or expires.
 * - Each link: 192-bit random token, expires after 10 minutes, at most 5 submit attempts,
 *   consumed on successful submit (opening the page does not consume it).
 * - Reachability: FEED_SETUP_PUBLIC_URL (your own proxy), FEED_SETUP_TUNNEL=cloudflared
 *   (free HTTPS quick tunnel), or by default the computer's LAN address (same Wi-Fi).
 */
const http = require('node:http');
const crypto = require('node:crypto');
const os = require('node:os');
const { logger } = require('../logger');
const { startCloudflaredTunnel } = require('./tunnel');

const TOKEN_TTL_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const DEFAULT_PORT = 3311;

const sessions = new Map();
let runtime = null; // { server, baseUrl, via, stopTunnel }
let starting = null;

function escapeHtml(value) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]
  );
}

function lanAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal && !net.address.startsWith('169.254.')) {
        return net.address;
      }
    }
  }
  return null;
}

/**
 * WhatsApp does not turn bare IP addresses into tappable links, so by default LAN links use
 * sslip.io, a public DNS name that resolves to the IP inside it (192-168-1-5.sslip.io -> 192.168.1.5).
 * Only the LAN IP goes to DNS; the token never leaves your network.
 * FEED_SETUP_LAN_HOST = sslip (default) | ip | <your own hostname>.
 */
function lanHostname(ip, setting = process.env.FEED_SETUP_LAN_HOST) {
  const mode = String(setting || 'sslip').trim();
  if (!ip || mode.toLowerCase() === 'ip') return ip;
  if (mode.toLowerCase() === 'sslip') {
    return ip.includes(':') ? ip : `${ip.replace(/\./g, '-')}.sslip.io`;
  }
  return mode;
}

function setupConfig() {
  return {
    // FEED_SETUP_PORT=0 picks a free port (used by tests).
    port: /^\d+$/.test(process.env.FEED_SETUP_PORT || '')
      ? Number(process.env.FEED_SETUP_PORT)
      : DEFAULT_PORT,
    publicUrl: (process.env.FEED_SETUP_PUBLIC_URL || '').replace(/\/+$/, ''),
    tunnel: (process.env.FEED_SETUP_TUNNEL || '').toLowerCase(),
    host: process.env.FEED_SETUP_HOST || ''
  };
}

function page(title, body) {
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><title>${escapeHtml(title)}</title>
<style>
body{font:16px/1.5 system-ui,sans-serif;max-width:520px;margin:0 auto;padding:20px;color:#111;background:#f6f7f9}
.card{background:#fff;border-radius:12px;padding:20px;box-shadow:0 1px 3px #0002}
label{display:block;margin:14px 0 4px;font-weight:600}
input,textarea{width:100%;box-sizing:border-box;padding:10px;border:1px solid #ccc;border-radius:8px;font:inherit}
textarea{min-height:120px;font-family:ui-monospace,monospace;font-size:12px}
button{margin-top:18px;width:100%;padding:12px;border:0;border-radius:8px;background:#128c7e;color:#fff;font:inherit;font-weight:600}
.err{background:#fdecea;color:#8a1c12;padding:10px;border-radius:8px}
.ok{background:#e7f6ec;color:#11602c;padding:10px;border-radius:8px}
small,.hint{color:#555}
details{margin-top:12px}
</style></head><body><div class="card">${body}</div></body></html>`;
}

function send(res, status, html, nonce) {
  const csp = [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    nonce ? `script-src 'nonce-${nonce}'` : ''
  ]
    .filter(Boolean)
    .join('; ');
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': csp,
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer'
  });
  res.end(html);
}

function readForm(req) {
  return new Promise((resolve, reject) => {
    const type = String(req.headers['content-type'] || '');
    if (!type.startsWith('application/x-www-form-urlencoded')) {
      reject(Object.assign(new Error('Unsupported form encoding'), { status: 415 }));
      return;
    }
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Form is too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () =>
      resolve(Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString('utf8'))))
    );
    req.on('error', reject);
  });
}

function findSession(token) {
  const session = sessions.get(token);
  if (!session) return null;
  if (Date.now() > session.expiresAt) {
    dropSession(token);
    return null;
  }
  return session;
}

function dropSession(token) {
  const session = sessions.get(token);
  if (session) clearTimeout(session.timer);
  sessions.delete(token);
  if (!sessions.size) setTimeout(() => !sessions.size && stopServer(), 2000).unref?.();
}

function renderForm(session, token, error = '') {
  const nonce = crypto.randomBytes(16).toString('base64');
  const errorHtml = error ? `<p class="err">${escapeHtml(error)}</p>` : '';
  const minutes = Math.max(1, Math.round((session.expiresAt - Date.now()) / 60000));
  const body = `<h2>${escapeHtml(session.flow.title)}</h2>${errorHtml}
<form method="post" action="/s/${escapeHtml(token)}" autocomplete="off">
${session.flow.formHtml({ escapeHtml, nonce })}
<button type="submit">${escapeHtml(session.flow.submitLabel || 'Save')}</button>
</form><p class="hint"><small>This link works once and expires in ${minutes} min.
What you type here goes only to your bot, not to WhatsApp or the AI model.</small></p>`;
  return { html: page(session.flow.title, body), nonce };
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://setup.local');
  const match = url.pathname.match(/^\/s\/([A-Za-z0-9_-]{20,64})$/);
  if (!match) return send(res, 404, page('Not found', '<p>Not found.</p>'));
  const token = match[1];
  const session = findSession(token);
  if (!session) {
    return send(
      res,
      410,
      page(
        'Link expired',
        '<p class="err">This setup link is used or expired. Ask the bot for a new one.</p>'
      )
    );
  }

  if (req.method === 'GET') {
    const { html, nonce } = renderForm(session, token);
    return send(res, 200, html, nonce);
  }
  if (req.method !== 'POST') return send(res, 405, page('Error', '<p>Method not allowed.</p>'));

  let fields;
  try {
    fields = await readForm(req);
  } catch (err) {
    return send(
      res,
      err.status || 400,
      page('Error', `<p class="err">${escapeHtml(err.message)}</p>`)
    );
  }

  session.attempts += 1;
  try {
    const result = await session.flow.onSubmit(fields);
    dropSession(token);
    return send(
      res,
      200,
      page(
        'Done',
        `<p class="ok">✅ ${escapeHtml(result?.message || 'Saved.')}</p><p>You can close this page and go back to WhatsApp.</p>`
      )
    );
  } catch (err) {
    const message = String(err?.message || 'Something went wrong').slice(0, 300);
    if (session.attempts >= MAX_ATTEMPTS) {
      dropSession(token);
      return send(
        res,
        429,
        page(
          'Too many attempts',
          `<p class="err">${escapeHtml(message)}</p><p>Too many attempts; ask the bot for a new link.</p>`
        )
      );
    }
    const { html, nonce } = renderForm(session, token, message);
    return send(res, 400, html, nonce);
  }
}

function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve(server.address().port);
    });
  });
}

async function startServer() {
  if (runtime) return runtime;
  if (starting) return starting;
  starting = (async () => {
    const cfg = setupConfig();
    const server = http.createServer((req, res) => {
      handle(req, res).catch((err) => {
        logger.warn(`[FEED_SETUP] Request failed: ${err.message}`);
        if (!res.headersSent) send(res, 500, page('Error', '<p>Internal error.</p>'));
      });
    });
    server.requestTimeout = 30000;
    const lan = lanAddress();
    const local = Boolean(cfg.publicUrl || cfg.tunnel === 'cloudflared');
    const host = cfg.host || (local || !lan ? '127.0.0.1' : '0.0.0.0');
    const port = await listen(server, cfg.port, host);

    const onLan = Boolean(lan) && host !== '127.0.0.1';
    let baseUrl = `http://${onLan ? lanHostname(lan) : '127.0.0.1'}:${port}`;
    // Plain-IP fallback for routers whose DNS blocks names that resolve to private addresses.
    let ipBaseUrl = onLan ? `http://${lan}:${port}` : null;
    if (ipBaseUrl === baseUrl) ipBaseUrl = null;
    let via = onLan ? 'lan' : 'local';
    let stopTunnel = null;
    if (cfg.publicUrl) {
      baseUrl = cfg.publicUrl;
      ipBaseUrl = null;
      via = 'public';
    } else if (cfg.tunnel === 'cloudflared') {
      try {
        const tunnel = await startCloudflaredTunnel(port);
        baseUrl = tunnel.url;
        ipBaseUrl = null;
        stopTunnel = tunnel.stop;
        via = 'tunnel';
      } catch (err) {
        logger.warn(`[FEED_SETUP] Tunnel unavailable (${err.message}); using a local link.`);
      }
    }
    runtime = { server, baseUrl, ipBaseUrl, via, stopTunnel };
    logger.info(`[FEED_SETUP] Setup server ready (${via})`);
    return runtime;
  })();
  try {
    return await starting;
  } finally {
    starting = null;
  }
}

function stopServer() {
  if (!runtime) return;
  const { server, stopTunnel } = runtime;
  runtime = null;
  stopTunnel?.();
  server.close();
  server.closeAllConnections?.();
  logger.info('[FEED_SETUP] Setup server stopped');
}

/**
 * Create a one-time link for `flow` = { title, formHtml({escapeHtml}), submitLabel, onSubmit(fields) }.
 * onSubmit resolves { message } on success or throws an Error whose message is shown on the page.
 * Returns { url, ipUrl, expiresAt, via } where via is lan | tunnel | public | local; ipUrl is the
 * same link by plain LAN IP when url uses a hostname.
 */
async function createSetupLink(flow, { ttlMs = TOKEN_TTL_MS } = {}) {
  const { baseUrl, ipBaseUrl, via } = await startServer();
  const token = crypto.randomBytes(24).toString('base64url');
  const expiresAt = Date.now() + ttlMs;
  const timer = setTimeout(() => dropSession(token), ttlMs);
  timer.unref?.();
  sessions.set(token, { flow, expiresAt, attempts: 0, timer });
  return {
    url: `${baseUrl}/s/${token}`,
    ipUrl: ipBaseUrl ? `${ipBaseUrl}/s/${token}` : null,
    expiresAt,
    via
  };
}

function describeLinkReach(via) {
  if (via === 'lan') return 'Open it on a phone or computer on the same Wi-Fi as the bot.';
  if (via === 'local') return 'Open it in a browser on the computer that runs the bot.';
  return '';
}

module.exports = {
  lanHostname,
  createSetupLink,
  describeLinkReach,
  stopServer,
  _sessions: sessions,
  _escapeHtml: escapeHtml
};
