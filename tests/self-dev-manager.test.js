const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wpbot-self-dev-'));
process.env.HISTORY_DB_PATH = path.join(testRoot, 'history.db');
process.env.SELF_DEV_WORKTREE_PATH = path.join(testRoot, 'dev-wpbot');
process.env.SELF_DEV_RELEASE_PATH = path.join(testRoot, 'kernel-release.json');

const { initHistoryDb, getKernelReleaseState, saveKernelReleaseState } = require('../src/history');
const { SelfDevManager } = require('../src/self-dev-manager');

function makeRunner(responses = {}) {
  const calls = [];
  const runner = async (command, args = [], options = {}) => {
    const key = [command, ...args].join(' ');
    calls.push({ command, args, cwd: options.cwd, input: options.input || '' });
    const value = responses[key];
    if (typeof value === 'function') return value({ command, args, options, calls });
    if (value) return { code: 0, stdout: '', stderr: '', ...value };
    return { code: 0, stdout: '', stderr: '' };
  };
  runner.calls = calls;
  return runner;
}

function managerWith(runner, extra = {}) {
  return new SelfDevManager({
    rootDir: testRoot,
    devWorktreePath: process.env.SELF_DEV_WORKTREE_PATH,
    releasePath: process.env.SELF_DEV_RELEASE_PATH,
    runCommand: runner,
    now: () => 1700000000000,
    logger: { info() {}, warn() {}, error() {} },
    ...extra
  });
}

async function testReleaseStatePersists() {
  saveKernelReleaseState({
    stableCommit: 'stable-a',
    devCommit: 'dev-a',
    status: 'validating',
    healthResult: 'tests running',
    failureReason: ''
  });

  assert.deepStrictEqual(getKernelReleaseState(), {
    stableCommit: 'stable-a',
    previousStableCommit: null,
    devCommit: 'dev-a',
    status: 'validating',
    healthResult: 'tests running',
    failureReason: null,
    promotedAt: null,
    validatedAt: null,
    createdAt: 1700000000000,
    updatedAt: 1700000000000
  });
}

async function testPassingDevCommitPromotesStable() {
  const runner = makeRunner({
    'git rev-parse HEAD': { stdout: 'stable-a\n' }
  });
  const manager = managerWith(runner);
  saveKernelReleaseState({
    stableCommit: 'stable-a',
    devCommit: 'dev-b',
    status: 'dev_committed'
  });

  await manager.validateAndPromote('dev-b');

  const state = getKernelReleaseState();
  assert.strictEqual(state.stableCommit, 'dev-b');
  assert.strictEqual(state.previousStableCommit, 'stable-a');
  assert.strictEqual(state.devCommit, 'dev-b');
  assert.strictEqual(state.status, 'stable');
  assert.strictEqual(state.healthResult, 'passed');
  assert.strictEqual(state.failureReason, null);
  assert.strictEqual(state.promotedAt, 1700000000000);
  assert.ok(fs.existsSync(process.env.SELF_DEV_RELEASE_PATH));
  assert.strictEqual(
    JSON.parse(fs.readFileSync(process.env.SELF_DEV_RELEASE_PATH, 'utf8')).stableCommit,
    'dev-b'
  );
  assert.ok(runner.calls.some((call) => call.command === 'npm' && call.args.join(' ') === 'test'));
  assert.ok(
    runner.calls.some((call) => call.command === 'npm' && call.args.join(' ') === 'run lint')
  );
  assert.ok(
    runner.calls.some(
      (call) => call.command === 'node' && call.args.join(' ') === 'scripts/kernel-smoke.js'
    )
  );
}

async function testAutoPromotionDetectsNewDevHead() {
  fs.mkdirSync(process.env.SELF_DEV_WORKTREE_PATH, { recursive: true });
  const runner = makeRunner({
    'git rev-parse HEAD': ({ options }) => ({
      code: 0,
      stdout: options.cwd === process.env.SELF_DEV_WORKTREE_PATH ? 'dev-c\n' : 'stable-a\n'
    })
  });
  const manager = managerWith(runner);
  saveKernelReleaseState({
    stableCommit: 'stable-a',
    devCommit: 'old-dev',
    status: 'dev_ready'
  });

  const state = await manager.checkDevHeadForPromotion();

  assert.strictEqual(state.stableCommit, 'dev-c');
  assert.strictEqual(state.previousStableCommit, 'stable-a');
  assert.strictEqual(state.status, 'stable');
  assert.strictEqual(
    JSON.parse(fs.readFileSync(process.env.SELF_DEV_RELEASE_PATH, 'utf8')).stableCommit,
    'dev-c'
  );
}

async function testFailedValidationKeepsStable() {
  fs.writeFileSync(
    process.env.SELF_DEV_RELEASE_PATH,
    `${JSON.stringify({ stableCommit: 'stable-a' }, null, 2)}\n`
  );
  const runner = makeRunner({
    'npm test': { code: 1, stderr: 'tests failed' }
  });
  const manager = managerWith(runner);
  saveKernelReleaseState({
    stableCommit: 'stable-a',
    devCommit: 'dev-b',
    status: 'dev_committed'
  });

  await assert.rejects(() => manager.validateAndPromote('dev-b'), /npm test failed/);

  const state = getKernelReleaseState();
  assert.strictEqual(state.stableCommit, 'stable-a');
  assert.strictEqual(state.devCommit, 'dev-b');
  assert.strictEqual(state.status, 'failed');
  assert.match(state.failureReason, /tests failed/);
  assert.strictEqual(
    JSON.parse(fs.readFileSync(process.env.SELF_DEV_RELEASE_PATH, 'utf8')).stableCommit,
    'stable-a'
  );
}

async function testRestartFailureRestoresReleasePointer() {
  fs.writeFileSync(
    process.env.SELF_DEV_RELEASE_PATH,
    `${JSON.stringify({ stableCommit: 'stable-a' }, null, 2)}\n`
  );
  const runner = makeRunner({
    '/bin/false': { code: 1, stderr: 'restart failed' }
  });
  const manager = managerWith(runner, {
    restartCommand: '/bin/false'
  });
  saveKernelReleaseState({
    stableCommit: 'stable-a',
    devCommit: 'dev-b',
    status: 'dev_committed'
  });

  await assert.rejects(() => manager.validateAndPromote('dev-b'), /restart failed/);

  const state = getKernelReleaseState();
  assert.strictEqual(state.stableCommit, 'stable-a');
  assert.strictEqual(state.status, 'failed');
  assert.strictEqual(
    JSON.parse(fs.readFileSync(process.env.SELF_DEV_RELEASE_PATH, 'utf8')).stableCommit,
    'stable-a'
  );
}

async function testResetDevWorktreeRecreatesFromStable() {
  const resetPath = path.join(testRoot, 'reset-dev');
  fs.mkdirSync(resetPath, { recursive: true });
  const runner = makeRunner({
    'git rev-parse HEAD': { stdout: 'stable-a\n' },
    [`git worktree remove --force ${resetPath}`]: { stdout: '' },
    [`git worktree add -B self-dev/kernel ${resetPath} stable-a`]: { stdout: '' }
  });
  const manager = managerWith(runner, {
    devWorktreePath: resetPath
  });
  saveKernelReleaseState({
    stableCommit: 'stable-a',
    devCommit: 'old-dev',
    status: 'failed'
  });

  const state = await manager.resetDevWorktree();

  assert.strictEqual(state.stableCommit, 'stable-a');
  assert.strictEqual(state.devCommit, 'stable-a');
  assert.strictEqual(state.status, 'dev_ready');
  assert.ok(
    runner.calls.some(
      (call) =>
        call.command === 'git' && call.args.join(' ') === `worktree remove --force ${resetPath}`
    )
  );
  assert.ok(
    runner.calls.some(
      (call) =>
        call.command === 'git' &&
        call.args.join(' ') === `worktree add -B self-dev/kernel ${resetPath} stable-a`
    )
  );
}

(async () => {
  Date.now = () => 1700000000000;
  initHistoryDb();
  await testReleaseStatePersists();
  await testPassingDevCommitPromotesStable();
  await testAutoPromotionDetectsNewDevHead();
  await testFailedValidationKeepsStable();
  await testRestartFailureRestoresReleasePointer();
  await testResetDevWorktreeRecreatesFromStable();
  console.log('self-dev manager tests passed');
})().finally(() => {
  try {
    fs.rmSync(testRoot, { recursive: true, force: true });
  } catch {}
});
