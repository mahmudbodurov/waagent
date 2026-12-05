const fs = require('fs');
const os = require('os');
const path = require('path');

const smokeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wpbot-kernel-smoke-'));

process.env.HISTORY_DB_PATH = path.join(smokeRoot, 'history.db');
process.env.SESSION_DIR = path.join(smokeRoot, 'sessions');
process.env.GROUPS_DIR = path.join(smokeRoot, 'groups');
process.env.DM_CONFIG_PATH = path.join(smokeRoot, 'dm-config.json');
process.env.MCP_REGISTRY_PATH = path.join(smokeRoot, 'mcp-registry.json');
process.env.BUILTIN_TOOLS_CONFIG_PATH = path.join(smokeRoot, 'builtin-tools.json');
process.env.ADMIN_UI_ENABLED = '';

const { initializeBotStorage } = require('../src/bot');

try {
  initializeBotStorage();
  console.log('kernel smoke passed');
} finally {
  try {
    fs.rmSync(smokeRoot, { recursive: true, force: true });
  } catch {}
}

process.exit(0);
