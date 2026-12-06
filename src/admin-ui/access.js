/**
 * Starts the web panel on demand and decides how the owner reaches it.
 *
 * ADMIN_UI_ACCESS (one value, or several joined with commas, e.g. "tailscale,cloudflare"):
 *   auto       (default) Tailscale if this machine is on a tailnet, else a Cloudflare quick
 *              tunnel if possible, else this computer only
 *   tailscale  private HTTPS inside your tailnet (Tailscale Serve)
 *   funnel     public HTTPS through Tailscale Funnel
 *   cloudflare public HTTPS through a free Cloudflare quick tunnel ("tunnel" works too);
 *              cloudflared runs from its binary or a throwaway Docker container
 *   lan        same Wi-Fi, plain HTTP via <ip>.sslip.io
 *   local      this computer only (http://127.0.0.1)
 *
 * The server and its tunnels run only while a login link or session is valid; after that they
 * stop, so nothing is reachable from outside when nobody is using the panel.
 */
const os = require('node:os');
const { logger } = require('../logger');
const { startCloudflaredTunnel } = require('../feeds/tunnel');
const { lanHostname } = require('../feeds/setup-server');
const { cloudflareTunnelPossible } = require('../setup/cloudflared');
const { startTailscaleServe, tailscaleReady } = require('./tailscale');
const { adminAuth } = require('./auth');

const IDLE_CHECK_MS = 60 * 1000;
const MODES = ['auto', 'tailscale', 'funnel', 'cloudflare', 'lan', 'local'];
const ALIASES = { tunnel: 'cloudflare', cloudflared: 'cloudflare' };

let runtime = null; // { server, port, routes: [{ via, baseUrl, ipBaseUrl, stop }], idleTimer }
let starting = null;

/** The configured access modes, cleaned: e.g. ['tailscale', 'cloudflare']. */
function accessModes(raw = process.env.ADMIN_UI_ACCESS) {
  const modes = String(raw || 'auto')
    .toLowerCase()
    .split(',')
    .map((m) => ALIASES[m.trim()] || m.trim())
    .filter((m) => MODES.includes(m));
  return modes.length ? [...new Set(modes)] : ['auto'];
}

function accessMode() {
  return accessModes().join(',');
}

/** What "auto" means on this machine right now. */
function resolveModes(modes = accessModes(), probes = {}) {
  const hasTailscale = probes.tailscale ?? tailscaleReady;
  const hasCloudflare = probes.cloudflare ?? cloudflareTunnelPossible;
  const resolved = modes.flatMap((mode) => {
    if (mode !== 'auto') return [mode];
    if (hasTailscale()) return ['tailscale'];
    if (hasCloudflare()) return ['cloudflare'];
    return ['local'];
  });
  // "auto,tailscale" must not start two tailscale shares: they fight over the same port.
  return [...new Set(resolved)];
}

function adminPort() {
  const raw = process.env.ADMIN_UI_PORT;
  return /^\d+$/.test(raw || '') ? Number(raw) : 8787;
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

function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve(server.address().port);
    });
  });
}

async function openRoute(mode, port) {
  try {
    if (mode === 'tailscale' || mode === 'funnel') {
      const share = await startTailscaleServe(port, { funnel: mode === 'funnel' });
      return { via: mode, baseUrl: share.url, stop: share.stop };
    }
    if (mode === 'cloudflare') {
      const tunnel = await startCloudflaredTunnel(port);
      return { via: 'cloudflare', baseUrl: tunnel.url, stop: tunnel.stop, runner: tunnel.runner };
    }
    if (mode === 'lan') {
      const lan = lanAddress();
      if (!lan) throw new Error('no LAN address found');
      const baseUrl = `http://${lanHostname(lan)}:${port}`;
      const ipBaseUrl = `http://${lan}:${port}`;
      return { via: 'lan', baseUrl, ipBaseUrl: ipBaseUrl === baseUrl ? null : ipBaseUrl };
    }
  } catch (err) {
    logger.warn(`[ADMIN_UI] ${mode} access unavailable: ${err.message}`);
  }
  return null;
}

async function startRuntime() {
  const { createAdminWebUiServer } = require('./server');
  const modes = resolveModes();
  const host = process.env.ADMIN_UI_HOST || (modes.includes('lan') ? '0.0.0.0' : '127.0.0.1');
  const server = createAdminWebUiServer({
    isSecure: (req) => isHttpsRequest(req),
    allowedHosts: () => (runtime?.routes || []).map((r) => hostOf(r.baseUrl)).filter(Boolean)
  });
  server.requestTimeout = 30000;
  const port = await listen(server, adminPort(), host);

  const remote = modes.filter((m) => m !== 'local');
  const opened = await Promise.all(remote.map((mode) => openRoute(mode, port)));
  const routes = opened.filter(Boolean);
  if (remote.length && !routes.length) {
    // The configured way failed (e.g. Docker not running): try the other one, so a phone
    // still gets a link instead of a 127.0.0.1 one.
    const fallback = resolveModes(['auto']).find((m) => m !== 'local' && !remote.includes(m));
    if (fallback) {
      logger.info(`[ADMIN_UI] Falling back to ${fallback} access`);
      const route = await openRoute(fallback, port);
      if (route) routes.push(route);
    }
  }
  routes.push({ via: 'local', baseUrl: `http://127.0.0.1:${port}` });

  const idleTimer = setInterval(() => {
    if (!adminAuth.hasActive()) stopAdminAccess('idle');
  }, IDLE_CHECK_MS);
  idleTimer.unref?.();
  logger.info(
    `[ADMIN_UI] Panel listening on ${host}:${port} (${routes.map((r) => r.via).join(', ')})`
  );
  return { server, port, idleTimer, routes };
}

function hostOf(value) {
  try {
    return new URL(value).host;
  } catch {
    return '';
  }
}

/** HTTPS when the request came through one of the HTTPS routes (Cloudflare / Tailscale). */
function isHttpsRequest(req) {
  const host = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '');
  return (runtime?.routes || []).some(
    (r) => r.baseUrl.startsWith('https://') && hostOf(r.baseUrl) === host
  );
}

async function ensureAdminAccess() {
  if (runtime) return runtime;
  if (!starting) {
    starting = startRuntime()
      .then((value) => {
        runtime = value;
        return value;
      })
      .finally(() => {
        starting = null;
      });
  }
  return starting;
}

function stopAdminAccess(reason = 'stopped') {
  if (!runtime) return;
  const { server, routes, idleTimer } = runtime;
  runtime = null;
  clearInterval(idleTimer);
  for (const route of routes) route.stop?.();
  server.close();
  server.closeAllConnections?.();
  logger.info(`[ADMIN_UI] Panel stopped (${reason})`);
}

function adminPanelEnabled() {
  return !/^(0|false|no|off)$/i.test(String(process.env.ADMIN_UI_ENABLED || '').trim());
}

/**
 * One-time login link for the owner: { url, via, links: [{ via, url }], ipUrl, expiresAt }.
 * The same token works on every route (once); `url` is the most widely reachable one.
 */
async function createAdminLoginLink() {
  if (!adminPanelEnabled()) {
    throw new Error('The web panel is disabled (ADMIN_UI_ENABLED=false).');
  }
  const { routes } = await ensureAdminAccess();
  const { token, expiresAt } = adminAuth.issueLoginToken();
  const links = routes.map((r) => ({ via: r.via, url: `${r.baseUrl}/login/${token}` }));
  const lan = routes.find((r) => r.via === 'lan');
  return {
    url: links[0].url,
    via: links[0].via,
    links,
    ipUrl: lan?.ipBaseUrl ? `${lan.ipBaseUrl}/login/${token}` : null,
    expiresAt
  };
}

module.exports = {
  MODES,
  accessMode,
  accessModes,
  resolveModes,
  adminPanelEnabled,
  createAdminLoginLink,
  ensureAdminAccess,
  stopAdminAccess
};
