/**
 * Kills long-running helper processes (tailscale serve, cloudflared) when the bot exits.
 * Without this, a restart (npm run dev, Ctrl+C, SIGTERM) leaves them orphaned: an old
 * `tailscale serve` keeps the HTTPS port, and the next start fails with "listener already exists".
 */
const children = new Set();
let installed = false;

function killAll() {
  for (const child of children) {
    if (child.exitCode === null && !child.killed) {
      try {
        child.kill('SIGTERM');
      } catch {}
    }
  }
  children.clear();
}

function install() {
  if (installed) return;
  installed = true;
  process.on('exit', killAll);
  for (const [signal, code] of [
    ['SIGINT', 130],
    ['SIGTERM', 143],
    ['SIGHUP', 129]
  ]) {
    process.once(signal, () => {
      killAll();
      process.exit(code);
    });
  }
}

/** Registers a child process to be killed when the bot exits. Returns the child. */
function trackChild(child) {
  install();
  children.add(child);
  child.once('exit', () => children.delete(child));
  return child;
}

module.exports = { trackChild, killAll };
