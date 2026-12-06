const { spawn, spawnSync } = require('node:child_process');
const { trackChild } = require('../child-cleanup');
const { commandOnPath } = require('../setup/cloudflared');

const URL_PATTERN = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;
const START_TIMEOUT_MS = 60000;
const DEFAULT_IMAGE = 'cloudflare/cloudflared:latest';

/**
 * How cloudflared runs. CLOUDFLARED_RUNNER:
 *   auto   (default) the cloudflared binary if installed, else a throwaway Docker container
 *   binary only the installed binary (CLOUDFLARED_BIN or PATH)
 *   docker only Docker: `docker run --rm cloudflare/cloudflared`, nothing installed on the host
 */
function cloudflaredRunner() {
  const raw = String(process.env.CLOUDFLARED_RUNNER || 'auto')
    .trim()
    .toLowerCase();
  if (raw === 'binary' || raw === 'docker') return raw;
  const custom = process.env.CLOUDFLARED_BIN;
  if (custom || commandOnPath('cloudflared')) return 'binary';
  return commandOnPath('docker') ? 'docker' : 'binary';
}

/** The command line for a quick tunnel to a local port. */
function tunnelCommand(port, runner = cloudflaredRunner(), platform = process.platform) {
  const tunnelArgs = ['tunnel', '--no-autoupdate', '--url'];
  if (runner !== 'docker') {
    return {
      bin: process.env.CLOUDFLARED_BIN || 'cloudflared',
      args: [...tunnelArgs, `http://127.0.0.1:${port}`],
      name: null
    };
  }
  const name = `wpbot-cloudflared-${port}-${process.pid}-${Date.now().toString(36)}`;
  // Docker Desktop (macOS/Windows) reaches host loopback via host.docker.internal;
  // on Linux the container shares the host network instead.
  const network =
    platform === 'linux'
      ? { flags: ['--network', 'host'], target: `http://127.0.0.1:${port}` }
      : { flags: [], target: `http://host.docker.internal:${port}` };
  return {
    bin: 'docker',
    args: [
      'run',
      '--rm',
      '--name',
      name,
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      ...network.flags,
      process.env.CLOUDFLARED_IMAGE || DEFAULT_IMAGE,
      ...tunnelArgs,
      network.target
    ],
    name
  };
}

function missingMessage(runner) {
  return runner === 'docker'
    ? 'Docker is not available (start Docker Desktop, or install cloudflared)'
    : 'cloudflared is not installed (brew install cloudflared, or run it in Docker)';
}

/**
 * Start a free Cloudflare quick tunnel (no account needed) to a local port.
 * Resolves { url, stop, runner }.
 */
function startCloudflaredTunnel(port, { runner = cloudflaredRunner() } = {}) {
  const { bin, args, name } = tunnelCommand(port, runner);
  return new Promise((resolve, reject) => {
    const child = trackChild(spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] }));
    let settled = false;
    let lastLine = '';
    let output = '';
    const stop = () => {
      if (child.exitCode === null) child.kill('SIGTERM');
      if (name) spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore', timeout: 10000 });
    };
    const finish = (err, url) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) {
        stop();
        reject(err);
      } else {
        resolve({ url, stop, runner });
      }
    };
    const onData = (chunk) => {
      const text = String(chunk);
      output = (output + text).slice(-4000);
      const match = text.match(URL_PATTERN);
      if (match) finish(null, match[0]);
      const line = text.trim().split('\n').pop();
      if (line) lastLine = line.slice(0, 200);
    };
    const timer = setTimeout(
      () => finish(new Error('cloudflared did not report a tunnel URL in time')),
      START_TIMEOUT_MS
    );
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (err) =>
      finish(err.code === 'ENOENT' ? new Error(missingMessage(runner)) : err)
    );
    child.on('exit', (code) => {
      const daemonDown = /Cannot connect to the Docker daemon|docker daemon is not running/i.test(
        output
      );
      const detail = lastLine ? `: ${lastLine}` : '';
      finish(
        new Error(
          daemonDown ? missingMessage('docker') : `cloudflared exited with code ${code}${detail}`
        )
      );
    });
  });
}

module.exports = { startCloudflaredTunnel, cloudflaredRunner, tunnelCommand };
