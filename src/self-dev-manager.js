const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const {
  SELF_DEV_AUTO_PROMOTE,
  SELF_DEV_BRANCH,
  SELF_DEV_EDIT_COMMAND,
  SELF_DEV_RELEASE_PATH,
  SELF_DEV_RESTART_COMMAND,
  SELF_DEV_WORKTREE_PATH
} = require('./config');
const { logger: defaultLogger } = require('./logger');
const { getKernelReleaseState, saveKernelReleaseState } = require('./history');

function splitCommand(commandText) {
  const text = String(commandText || '').trim();
  if (!text) return [];
  const parts = [];
  let current = '';
  let quote = null;
  let escaping = false;
  for (const ch of text) {
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (ch === '\\') {
      escaping = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) {
        parts.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }
  if (current) parts.push(current);
  return parts;
}

function runProcess(command, args = [], options = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, ...(options.env || {}) },
      windowsHide: true
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timeoutMs = options.timeoutMs || 0;
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            if (settled) return;
            settled = true;
            child.kill('SIGTERM');
            resolve({ code: 124, stdout, stderr: `${stderr}\nTimed out after ${timeoutMs}ms` });
          }, timeoutMs)
        : null;
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ code: 127, stdout, stderr: err.message });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? 0, stdout, stderr });
    });
    if (options.input) {
      child.stdin.write(options.input);
    }
    child.stdin.end();
  });
}

function assertOk(result, label) {
  if (result.code === 0) return result;
  const output = [result.stderr, result.stdout].filter(Boolean).join('\n').trim();
  throw new Error(`${label} failed${output ? `: ${output}` : ''}`);
}

function oneLine(text) {
  return String(text || '')
    .trim()
    .replace(/\s+/g, ' ');
}

class SelfDevManager {
  constructor(options = {}) {
    this.rootDir = path.resolve(options.rootDir || path.resolve(__dirname, '..'));
    this.devWorktreePath = path.resolve(
      options.devWorktreePath || path.resolve(this.rootDir, SELF_DEV_WORKTREE_PATH)
    );
    this.devBranch = options.devBranch || SELF_DEV_BRANCH;
    this.releasePath = path.resolve(
      options.releasePath || path.resolve(this.rootDir, SELF_DEV_RELEASE_PATH)
    );
    this.editCommand = options.editCommand || SELF_DEV_EDIT_COMMAND;
    this.restartCommand = options.restartCommand ?? SELF_DEV_RESTART_COMMAND;
    this.autoPromote = options.autoPromote ?? SELF_DEV_AUTO_PROMOTE;
    this.runCommand = options.runCommand || runProcess;
    this.now = options.now || Date.now;
    this.logger = options.logger || defaultLogger;
    this.stateStore = options.stateStore || {
      get: getKernelReleaseState,
      save: saveKernelReleaseState
    };
  }

  async run(command, args = [], options = {}) {
    return this.runCommand(command, args, options);
  }

  async git(args, cwd = this.rootDir) {
    return this.run('git', args, { cwd });
  }

  async getHead(cwd = this.rootDir) {
    const result = assertOk(await this.git(['rev-parse', 'HEAD'], cwd), 'git rev-parse HEAD');
    return result.stdout.trim();
  }

  async getStableCommit() {
    const state = this.stateStore.get();
    if (state?.stableCommit) return state.stableCommit;
    const stableCommit = await this.getHead(this.rootDir);
    this.stateStore.save({
      stableCommit,
      status: 'stable',
      healthResult: 'current checkout',
      failureReason: null
    });
    return stableCommit;
  }

  getStatus() {
    return this.stateStore.get();
  }

  async ensureDevWorktree() {
    const stableCommit = await this.getStableCommit();
    if (!fs.existsSync(this.devWorktreePath)) {
      fs.mkdirSync(path.dirname(this.devWorktreePath), { recursive: true });
      assertOk(
        await this.git([
          'worktree',
          'add',
          '-B',
          this.devBranch,
          this.devWorktreePath,
          stableCommit
        ]),
        'git worktree add'
      );
    }
    const devCommit = await this.getHead(this.devWorktreePath);
    return this.stateStore.save({
      stableCommit,
      devCommit,
      status: 'dev_ready',
      healthResult: 'dev worktree ready',
      failureReason: null
    });
  }

  async resetDevWorktree() {
    const stableCommit = await this.getStableCommit();
    if (fs.existsSync(this.devWorktreePath)) {
      assertOk(
        await this.git(['worktree', 'remove', '--force', this.devWorktreePath]),
        'git worktree remove'
      );
    }
    fs.mkdirSync(path.dirname(this.devWorktreePath), { recursive: true });
    assertOk(
      await this.git(['worktree', 'add', '-B', this.devBranch, this.devWorktreePath, stableCommit]),
      'git worktree add'
    );
    const devCommit = await this.getHead(this.devWorktreePath);
    return this.stateStore.save({
      stableCommit,
      devCommit,
      status: 'dev_ready',
      healthResult: 'dev reset from stable',
      failureReason: null,
      validatedAt: null
    });
  }

  buildEditPrompt(goal) {
    return [
      'You are editing the wpbot dev worktree for a self-development cycle.',
      'Implement the requested change with narrowly scoped edits and tests.',
      'Do not read or modify secrets, WhatsApp auth sessions, .env files, or production state.',
      'Commit nothing yourself; the stable supervisor will validate and commit.',
      '',
      `Goal: ${goal}`
    ].join('\n');
  }

  async develop(goal) {
    const cleanGoal = oneLine(goal);
    if (!cleanGoal) throw new Error('Development goal is required.');
    await this.ensureDevWorktree();
    const commandParts = splitCommand(this.editCommand);
    if (commandParts.length === 0) throw new Error('SELF_DEV_EDIT_COMMAND is empty.');
    const editResult = await this.run(commandParts[0], commandParts.slice(1), {
      cwd: this.devWorktreePath,
      input: this.buildEditPrompt(cleanGoal),
      timeoutMs: 30 * 60 * 1000
    });
    if (editResult.code !== 0) {
      this.stateStore.save({
        status: 'failed',
        healthResult: 'edit failed',
        failureReason: [editResult.stderr, editResult.stdout].filter(Boolean).join('\n').trim()
      });
      throw new Error(`self-development edit failed: ${editResult.stderr || editResult.stdout}`);
    }

    const status = assertOk(
      await this.git(['status', '--porcelain'], this.devWorktreePath),
      'git status'
    ).stdout.trim();
    if (!status) {
      return this.stateStore.save({
        status: 'dev_ready',
        healthResult: 'no changes',
        failureReason: null
      });
    }

    assertOk(await this.git(['add', '-A'], this.devWorktreePath), 'git add');
    assertOk(
      await this.git(['commit', '-m', `self-dev: ${cleanGoal.slice(0, 72)}`], this.devWorktreePath),
      'git commit'
    );
    const devCommit = await this.getHead(this.devWorktreePath);
    this.stateStore.save({
      devCommit,
      status: 'dev_committed',
      healthResult: 'commit created',
      failureReason: null
    });
    if (!this.autoPromote) return this.stateStore.get();
    return this.validateAndPromote(devCommit);
  }

  async runValidationStep(command, args, label) {
    const result = await this.run(command, args, {
      cwd: this.devWorktreePath,
      timeoutMs: 10 * 60 * 1000
    });
    return assertOk(result, label);
  }

  async validateDevCommit(devCommit) {
    this.stateStore.save({
      devCommit,
      status: 'validating',
      healthResult: 'validation running',
      failureReason: null
    });
    await this.runValidationStep('npm', ['test'], 'npm test');
    await this.runValidationStep('npm', ['run', 'lint'], 'npm run lint');
    await this.runValidationStep('node', ['scripts/kernel-smoke.js'], 'kernel smoke');
    return true;
  }

  writeReleasePointer(stableCommit, previousStableCommit) {
    fs.mkdirSync(path.dirname(this.releasePath), { recursive: true });
    fs.writeFileSync(
      this.releasePath,
      `${JSON.stringify(
        {
          stableCommit,
          previousStableCommit: previousStableCommit || null,
          updatedAt: new Date(this.now()).toISOString()
        },
        null,
        2
      )}\n`
    );
  }

  async runRestartCommand() {
    const parts = splitCommand(this.restartCommand);
    if (parts.length === 0) return null;
    return assertOk(
      await this.run(parts[0], parts.slice(1), { cwd: this.rootDir, timeoutMs: 5 * 60 * 1000 }),
      'restart command'
    );
  }

  async validateAndPromote(devCommit) {
    const current = this.stateStore.get();
    const stableCommit = current?.stableCommit || (await this.getStableCommit());
    let releasePointerUpdated = false;
    try {
      await this.validateDevCommit(devCommit);
      this.writeReleasePointer(devCommit, stableCommit);
      releasePointerUpdated = true;
      await this.runRestartCommand();
      return this.stateStore.save({
        stableCommit: devCommit,
        previousStableCommit: stableCommit,
        devCommit,
        status: 'stable',
        healthResult: 'passed',
        failureReason: null,
        promotedAt: this.now(),
        validatedAt: this.now()
      });
    } catch (err) {
      if (releasePointerUpdated) {
        this.writeReleasePointer(stableCommit, current?.previousStableCommit || null);
      }
      this.stateStore.save({
        stableCommit,
        devCommit,
        status: 'failed',
        healthResult: 'failed',
        failureReason: err.message,
        validatedAt: this.now()
      });
      throw err;
    }
  }

  async promoteCurrentDev() {
    const devCommit = await this.getHead(this.devWorktreePath);
    return this.validateAndPromote(devCommit);
  }

  async rollback() {
    const state = this.stateStore.get();
    if (!state?.previousStableCommit) {
      throw new Error('No previous stable commit is recorded.');
    }
    this.writeReleasePointer(state.previousStableCommit, state.stableCommit);
    await this.runRestartCommand();
    return this.stateStore.save({
      stableCommit: state.previousStableCommit,
      previousStableCommit: state.stableCommit,
      status: 'rolled_back',
      healthResult: 'rollback pointer written',
      failureReason: null,
      promotedAt: this.now()
    });
  }

  /**
   * Self-development from chat: rebuilds the dev worktree from the live checkout's HEAD, lets the
   * coding agent edit it, commits and validates (tests, lint, smoke). Nothing changes in the live
   * checkout until applyChange() is called after the owner approves.
   */
  async proposeChange(goal) {
    const cleanGoal = oneLine(goal);
    if (!cleanGoal) throw new Error('Development goal is required.');
    const baseCommit = await this.getHead(this.rootDir);
    if (fs.existsSync(this.devWorktreePath)) {
      await this.git(['worktree', 'remove', '--force', this.devWorktreePath]);
    }
    await this.git(['worktree', 'prune']);
    fs.mkdirSync(path.dirname(this.devWorktreePath), { recursive: true });
    assertOk(
      await this.git(['worktree', 'add', '-B', this.devBranch, this.devWorktreePath, baseCommit]),
      'git worktree add'
    );
    const modules = path.join(this.rootDir, 'node_modules');
    const devModules = path.join(this.devWorktreePath, 'node_modules');
    if (fs.existsSync(modules) && !fs.existsSync(devModules)) fs.symlinkSync(modules, devModules);

    const commandParts = splitCommand(this.editCommand);
    if (commandParts.length === 0) throw new Error('SELF_DEV_EDIT_COMMAND is empty.');
    const editResult = await this.run(commandParts[0], commandParts.slice(1), {
      cwd: this.devWorktreePath,
      input: this.buildEditPrompt(cleanGoal),
      timeoutMs: 30 * 60 * 1000
    });
    if (editResult.code !== 0) {
      throw new Error(
        `the coding agent failed: ${[editResult.stderr, editResult.stdout].filter(Boolean).join('\n').trim().slice(-800)}`
      );
    }
    const status = assertOk(
      await this.git(['status', '--porcelain'], this.devWorktreePath),
      'git status'
    ).stdout.trim();
    if (!status)
      return { changed: false, baseCommit, summary: oneLine(editResult.stdout).slice(-600) };

    assertOk(await this.git(['add', '-A'], this.devWorktreePath), 'git add');
    assertOk(
      await this.git(['commit', '-m', `self-dev: ${cleanGoal.slice(0, 72)}`], this.devWorktreePath),
      'git commit'
    );
    const devCommit = await this.getHead(this.devWorktreePath);
    const diffStat = (
      await this.git(['diff', '--stat', `${baseCommit}..${devCommit}`], this.devWorktreePath)
    ).stdout.trim();
    this.stateStore.save({
      devCommit,
      status: 'validating',
      healthResult: 'validation running',
      failureReason: null
    });
    try {
      await this.validateDevCommit(devCommit);
    } catch (err) {
      this.stateStore.save({
        devCommit,
        status: 'failed',
        healthResult: 'failed',
        failureReason: err.message
      });
      return {
        changed: true,
        valid: false,
        baseCommit,
        devCommit,
        diffStat,
        error: err.message.slice(-800)
      };
    }
    this.stateStore.save({
      devCommit,
      status: 'dev_validated',
      healthResult: 'passed',
      failureReason: null,
      validatedAt: this.now()
    });
    return {
      changed: true,
      valid: true,
      baseCommit,
      devCommit,
      diffStat,
      summary: oneLine(editResult.stdout).slice(-600)
    };
  }

  /** Fast-forwards the live checkout to an approved dev commit. The caller restarts the bot. */
  async applyChange(devCommit) {
    const dirty = assertOk(
      await this.git(['status', '--porcelain', '--untracked-files=no']),
      'git status'
    ).stdout.trim();
    if (dirty) throw new Error('the live checkout has uncommitted changes; not applying.');
    const previous = await this.getHead(this.rootDir);
    assertOk(await this.git(['merge', '--ff-only', devCommit]), 'git merge --ff-only');
    return this.stateStore.save({
      stableCommit: devCommit,
      previousStableCommit: previous,
      devCommit,
      status: 'stable',
      healthResult: 'applied by owner',
      failureReason: null,
      promotedAt: this.now()
    });
  }

  async checkDevHeadForPromotion() {
    if (!fs.existsSync(this.devWorktreePath)) return this.stateStore.get();
    const devCommit = await this.getHead(this.devWorktreePath);
    const state = this.stateStore.get();
    if (!devCommit || devCommit === state?.stableCommit || devCommit === state?.devCommit) {
      return state;
    }
    this.stateStore.save({
      devCommit,
      status: 'dev_committed',
      healthResult: 'new dev HEAD detected',
      failureReason: null
    });
    return this.validateAndPromote(devCommit);
  }
}

module.exports = {
  SelfDevManager,
  runProcess,
  splitCommand
};
