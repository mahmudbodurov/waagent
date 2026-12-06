/**
 * Tailscale Serve / Funnel for the admin panel, run in the foreground so the share disappears
 * when the bot stops it (no lasting change to the Tailscale config).
 *
 *   serve  private: only devices on your tailnet (phone with the Tailscale app) can open it
 *   funnel public HTTPS on the internet (needs Funnel enabled for the tailnet)
 */
const { spawn, spawnSync } = require('node:child_process');
const { commandOnPath } = require('../setup/cloudflared');
const { trackChild } = require('../child-cleanup');

const URL_PATTERN = /https:\/\/[a-z0-9.-]+\.ts\.net(?::\d+)?/i;
const START_TIMEOUT_MS = 30000;

function tailscaleBin() {
  return process.env.TAILSCALE_BIN || 'tailscale';
}

function httpsPort() {
  const raw = process.env.ADMIN_UI_TAILSCALE_PORT;
  // Funnel only allows 443, 8443 and 10000; 8443 leaves the usual 443 to the user's own shares.
  return ['443', '8443', '10000'].includes(raw) ? raw : '8443';
}

/** True when the tailscale CLI exists and this machine is logged in to a tailnet. */
function tailscaleReady() {
  const bin = tailscaleBin();
  if (!process.env.TAILSCALE_BIN && !commandOnPath('tailscale')) return false;
  try {
    const out = spawnSync(bin, ['status', '--json'], { encoding: 'utf8', timeout: 5000 });
    const status = JSON.parse(out.stdout || '{}');
    return status.BackendState === 'Running' && Boolean(status.Self?.DNSName);
  } catch {
    return false;
  }
}

function serveArgs(port, { funnel = false } = {}) {
  return [funnel ? 'funnel' : 'serve', `--https=${httpsPort()}`, `http://127.0.0.1:${port}`];
}

const PORT_BUSY = /listener already exists/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Resolves { url, stop }. When the bot restarts (npm run dev), the previous run's
 * `tailscale serve` may still hold the port for a moment, so a busy port is retried.
 */
async function startTailscaleServe(port, options = {}) {
  const retries = options.retries ?? 3;
  for (let attempt = 0; ; attempt++) {
    try {
      return await startOnce(port, options);
    } catch (err) {
      if (attempt >= retries || !PORT_BUSY.test(err.message)) throw err;
      await sleep(options.retryDelayMs ?? 2000);
    }
  }
}

function startOnce(port, { funnel = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = trackChild(
      spawn(tailscaleBin(), serveArgs(port, { funnel }), { stdio: ['ignore', 'pipe', 'pipe'] })
    );
    let settled = false;
    let output = '';
    const stop = () => {
      if (child.exitCode === null) child.kill('SIGTERM');
    };
    const finish = (err, url) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) {
        stop();
        reject(err);
      } else {
        resolve({ url: url.replace(/\/$/, ''), stop });
      }
    };
    const onData = (chunk) => {
      output = (output + String(chunk)).slice(-2000);
      const match = output.match(URL_PATTERN);
      if (match) finish(null, match[0]);
    };
    const timer = setTimeout(() => {
      const hint = /login\.tailscale\.com\S*/.exec(output)?.[0];
      finish(
        new Error(
          hint
            ? `Tailscale needs ${funnel ? 'Funnel' : 'HTTPS'} enabled for your tailnet: ${hint}`
            : 'tailscale did not report a URL in time'
        )
      );
    }, START_TIMEOUT_MS);
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (err) =>
      finish(err.code === 'ENOENT' ? new Error('tailscale is not installed') : err)
    );
    child.on('exit', (code) => {
      const line = output.trim().split('\n').pop() || '';
      finish(new Error(`tailscale ${funnel ? 'funnel' : 'serve'} exited (${code}): ${line}`));
    });
  });
}

module.exports = { startTailscaleServe, tailscaleReady, serveArgs, httpsPort };
