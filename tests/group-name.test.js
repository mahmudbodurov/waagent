const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wpbot-group-name-'));
process.env.HISTORY_DB_PATH = path.join(tmpDir, 'history.db');

const {
  invalidateGroupConfigCache,
  loadGroupConfig,
  updateGroupName
} = require('../src/group-config');
const { PERSONAS } = require('../src/config');

assert.ok(PERSONAS.coder, 'coder persona should be available');
assert.match(PERSONAS.coder, /vtsls/);
assert.match(PERSONAS.coder, /vscode-css-language-server/);
assert.match(PERSONAS.coder, /tailwindcss-language-server/);
assert.match(PERSONAS.coder, /vscode-json-language-server/);

assert.ok(PERSONAS.interviewer, 'interviewer persona should be available');
assert.match(PERSONAS.interviewer, /ONE concise interview question/);
assert.match(PERSONAS.interviewer, /Score: X\/5/);

const gid = '120363408783826030@g.us';

assert.strictEqual(updateGroupName(gid, 'Kindpair Team'), true);
assert.strictEqual(loadGroupConfig(gid).name, 'Kindpair Team');

invalidateGroupConfigCache(gid);
assert.strictEqual(loadGroupConfig(gid).name, 'Kindpair Team');

assert.strictEqual(updateGroupName(gid, 'Kindpair Team'), false);
assert.strictEqual(updateGroupName(gid, ''), false);
assert.strictEqual(loadGroupConfig(gid).name, 'Kindpair Team');

fs.rmSync(tmpDir, { recursive: true, force: true });

console.log('group name tests passed');
