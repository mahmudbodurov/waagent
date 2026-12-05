const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wpbot-kernel-smoke-test-'));
const inheritedDbPath = path.join(testRoot, 'production-history.db');
const inheritedSessionDir = path.join(testRoot, 'production-sessions');
const inheritedGroupsDir = path.join(testRoot, 'production-groups');

try {
  const result = spawnSync(process.execPath, ['scripts/kernel-smoke.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      HISTORY_DB_PATH: inheritedDbPath,
      SESSION_DIR: inheritedSessionDir,
      GROUPS_DIR: inheritedGroupsDir
    },
    encoding: 'utf8'
  });

  assert.strictEqual(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /kernel smoke passed/);
  assert.ok(!fs.existsSync(inheritedDbPath), 'smoke test must not open inherited production DB');
  assert.ok(!fs.existsSync(inheritedSessionDir), 'smoke test must not touch inherited sessions');
  assert.ok(!fs.existsSync(inheritedGroupsDir), 'smoke test must not touch inherited groups');
  console.log('kernel smoke isolation tests passed');
} finally {
  fs.rmSync(testRoot, { recursive: true, force: true });
}
