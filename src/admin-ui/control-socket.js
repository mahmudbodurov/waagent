/**
 * Local-only way to get a panel login link: `npm run panel` talks to this Unix socket
 * (a named pipe on Windows). It is a file only this user can open and is never reachable
 * through Cloudflare or Tailscale, so it is safe for web-only / Telegram-only setups.
 */
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { logger } = require('../logger');

function controlSocketPath() {
  if (process.env.ADMIN_UI_CONTROL_SOCKET) return process.env.ADMIN_UI_CONTROL_SOCKET;
  if (process.platform === 'win32') return '\\\\.\\pipe\\wpbot-admin';
  return path.join(process.cwd(), '.wpbot-admin.sock');
}

function startControlSocket({ createLink }) {
  const socketPath = controlSocketPath();
  if (process.platform !== 'win32' && fs.existsSync(socketPath)) fs.rmSync(socketPath);
  const server = net.createServer((conn) => {
    conn.setTimeout(60000, () => conn.destroy());
    createLink()
      .then((link) => conn.end(JSON.stringify({ ok: true, link })))
      .catch((err) => conn.end(JSON.stringify({ ok: false, error: err.message })));
  });
  server.on('error', (err) => logger.warn(`[ADMIN_UI] control socket: ${err.message}`));
  // The Unix socket is bound synchronously inside listen(), so the strict umask is restored
  // right away. Restoring it later (in the callback) leaked 0177 into child processes started
  // meanwhile (npx MCP servers), which then created cache folders they could not enter.
  const previousUmask = process.umask(0o177);
  try {
    server.listen(socketPath, () => {
      if (process.platform !== 'win32') fs.chmodSync(socketPath, 0o600);
    });
  } finally {
    process.umask(previousUmask);
  }
  server.unref();
  const cleanup = () => {
    try {
      if (process.platform !== 'win32') fs.rmSync(socketPath, { force: true });
    } catch {
      // already gone
    }
  };
  process.once('exit', cleanup);
  return server;
}

/** Client side (scripts/panel-link.js). */
function requestLinkFromBot(socketPath = controlSocketPath()) {
  return new Promise((resolve, reject) => {
    const conn = net.createConnection(socketPath);
    let data = '';
    conn.on('data', (chunk) => (data += chunk));
    conn.on('end', () => {
      try {
        const parsed = JSON.parse(data);
        if (parsed.ok) resolve(parsed.link);
        else reject(new Error(parsed.error));
      } catch {
        reject(new Error('Unexpected answer from the bot'));
      }
    });
    conn.on('error', () => reject(new Error('The bot is not running (start it with npm start)')));
  });
}

module.exports = { startControlSocket, requestLinkFromBot, controlSocketPath };
