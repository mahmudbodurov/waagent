const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { normalizeOwner, parseEnv, setEnvValue } = require('../scripts/setup');

assert.strictEqual(normalizeOwner('+994 50-123-45-67'), '994501234567@s.whatsapp.net');
assert.strictEqual(normalizeOwner('100000000000001@lid'), '100000000000001@lid');
assert.strictEqual(normalizeOwner('abc'), null);

assert.deepStrictEqual(parseEnv('A=1\n# B=2\nC="x y"\n'), { A: '1', C: 'x y' });
assert.strictEqual(setEnvValue('A=\nB=2\n', 'A', 'z'), 'A=z\nB=2\n');
assert.strictEqual(setEnvValue('#A=old\n', 'A', 'z'), 'A=z\n');
assert.strictEqual(setEnvValue('B=2', 'A', 'z'), 'B=2\nA=z\n');

// End-to-end in a temp copy so the real .env is never touched.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wpbot-setup-'));
fs.mkdirSync(path.join(tmp, 'scripts'));
fs.mkdirSync(path.join(tmp, 'node_modules'));
const root = path.join(__dirname, '..');
fs.copyFileSync(path.join(root, 'scripts/setup.js'), path.join(tmp, 'scripts/setup.js'));
fs.copyFileSync(path.join(root, '.env.example'), path.join(tmp, '.env.example'));
fs.copyFileSync(
  path.join(root, 'mcp-registry.example.json'),
  path.join(tmp, 'mcp-registry.example.json')
);

const run = (...a) => {
  try {
    return {
      code: 0,
      out: execFileSync('node', ['scripts/setup.js', ...a], { cwd: tmp, encoding: 'utf8' })
    };
  } catch (err) {
    return { code: err.status, out: err.stdout };
  }
};

let r = run('--check', '--json');
assert.strictEqual(r.code, 1);
assert.strictEqual(JSON.parse(r.out).ready, false);
assert.ok(!fs.existsSync(path.join(tmp, '.env')), '--check must not write files');

r = run(
  '--owner=994501234567',
  '--provider=gemini',
  '--set',
  'GEMINI_API_KEY=secret-value',
  '--json'
);
assert.strictEqual(r.code, 0, r.out);
assert.ok(!r.out.includes('secret-value'), 'secrets must not be printed');
const env = parseEnv(fs.readFileSync(path.join(tmp, '.env'), 'utf8'));
assert.strictEqual(env.OWNER_NUMBER, '994501234567@s.whatsapp.net');
assert.strictEqual(env.LLM_PROVIDER, 'gemini');
assert.ok(fs.existsSync(path.join(tmp, 'mcp-registry.json')));

fs.rmSync(tmp, { recursive: true, force: true });
console.log('setup script tests passed');
