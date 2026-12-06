const fs = require('node:fs');
const path = require('node:path');

function commandOnPath(name) {
  const dirs = String(process.env.PATH || '').split(path.delimiter);
  const names = process.platform === 'win32' ? [`${name}.exe`, `${name}.cmd`] : [name];
  return dirs.some((dir) => names.some((file) => fs.existsSync(path.join(dir, file))));
}

/** True when the cloudflared binary (CLOUDFLARED_BIN or on PATH) is available. */
function cloudflaredInstalled() {
  const custom = process.env.CLOUDFLARED_BIN;
  return custom ? fs.existsSync(custom) || commandOnPath(custom) : commandOnPath('cloudflared');
}

/** True when a Cloudflare quick tunnel can start: the binary, or Docker to run it in. */
function cloudflareTunnelPossible() {
  const runner = String(process.env.CLOUDFLARED_RUNNER || 'auto').toLowerCase();
  if (runner === 'docker') return commandOnPath('docker');
  if (runner === 'binary') return cloudflaredInstalled();
  return cloudflaredInstalled() || commandOnPath('docker');
}

module.exports = { cloudflaredInstalled, cloudflareTunnelPossible, commandOnPath };
