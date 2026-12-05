const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { logger } = require('./logger');

const DEFAULT_MAX_DEPTH = 5;
const DEFAULT_TIMEOUT_MS = 300000;

const EXCLUDED_DIRS = new Set([
  'node_modules',
  '.venv',
  'venv',
  'vendor',
  '__pycache__',
  '.tox',
  '.git',
  '.hg',
  '.svn',
  'build',
  'dist',
  '.next',
  '.cache',
  'target',
  'elixir_build'
]);

class ReasonixManager {
  constructor(options = {}) {
    this.cachePath = path.resolve(options.cachePath || './reasonix-projects.json');
    this.maxDepth = options.maxDepth || Number(process.env.REASONIX_MAX_DEPTH) || DEFAULT_MAX_DEPTH;
    this.reasonixCommand = options.reasonixCommand || process.env.REASONIX_COMMAND || 'reasonix';
    this.defaultTimeout =
      options.defaultTimeout || Number(process.env.REASONIX_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
    this.rootDir = options.rootDir || process.env.REASONIX_WORKSPACE || '';

    this.projects = [];
    this.sessions = new Map();
    this._sessionCounter = 0;

    this._loadCache();
  }

  // ─── Cache ───────────────────────────────────────────────

  _loadCache() {
    try {
      if (fs.existsSync(this.cachePath)) {
        const data = JSON.parse(fs.readFileSync(this.cachePath, 'utf8'));
        this.projects = Array.isArray(data) ? data : [];
        logger.info(`[REASONIX] Loaded ${this.projects.length} projects from cache`);
      }
    } catch (err) {
      logger.warn(`[REASONIX] Failed to load project cache: ${err.message}`);
    }
  }

  _saveCache() {
    try {
      fs.mkdirSync(path.dirname(this.cachePath), { recursive: true });
      fs.writeFileSync(this.cachePath, JSON.stringify(this.projects, null, 2));
    } catch (err) {
      logger.warn(`[REASONIX] Failed to save project cache: ${err.message}`);
    }
  }

  // ─── Discovery ───────────────────────────────────────────

  async discover(dir) {
    const target = dir || this.rootDir;
    if (!target) throw new Error('No directory provided. Set REASONIX_WORKSPACE or pass a path.');
    const resolved = path.resolve(target);
    if (!fs.existsSync(resolved)) throw new Error(`Directory not found: ${resolved}`);

    logger.info(`[REASONIX] Discovering git repos in ${resolved} (max depth: ${this.maxDepth})`);
    const found = [];
    this._walkDir(resolved, found, 0);

    const existing = new Map(this.projects.map((p) => [p.name, p]));
    for (const project of found) {
      if (existing.has(project.name) && existing.get(project.name).excluded) continue;
      existing.set(project.name, { ...project, excluded: false });
    }

    this.projects = Array.from(existing.values());
    this._saveCache();
    logger.info(
      `[REASONIX] Discovered ${found.length} projects (${this.projects.length} total after merge)`
    );
    return this.projects;
  }

  _walkDir(dir, found, depth) {
    if (depth > this.maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    if (entries.some((e) => e.name === '.git' && e.isDirectory())) {
      const name = path.basename(dir);
      const branch = this._getBranch(dir);
      found.push({ name, path: dir, branch: branch || 'unknown' });
      return;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (EXCLUDED_DIRS.has(entry.name)) continue;
      if (entry.name.startsWith('.')) continue;
      this._walkDir(path.join(dir, entry.name), found, depth + 1);
    }
  }

  _getBranch(repoPath) {
    try {
      const head = fs.readFileSync(path.join(repoPath, '.git', 'HEAD'), 'utf8').trim();
      const refMatch = head.match(/^ref:\s+refs\/heads\/(.+)$/);
      return refMatch ? refMatch[1] : 'detached';
    } catch {
      return 'unknown';
    }
  }

  // ─── Projects ────────────────────────────────────────────

  listProjects() {
    return this.projects.filter((p) => !p.excluded);
  }

  getProject(name) {
    return this.projects.find((p) => p.name === name && !p.excluded) || null;
  }

  addProject(name, projectPath) {
    const resolved = path.resolve(projectPath);
    if (!fs.existsSync(resolved)) throw new Error(`Path not found: ${resolved}`);
    if (!fs.existsSync(path.join(resolved, '.git'))) throw new Error(`Not a git repo: ${resolved}`);

    const idx = this.projects.findIndex((p) => p.name === name);
    const project = {
      name,
      path: resolved,
      branch: this._getBranch(resolved) || 'unknown',
      excluded: false
    };

    if (idx >= 0) {
      this.projects[idx] = { ...this.projects[idx], ...project };
    } else {
      this.projects.push(project);
    }
    this._saveCache();
    return project;
  }

  removeProject(name) {
    const idx = this.projects.findIndex((p) => p.name === name);
    if (idx < 0) return false;
    this.projects.splice(idx, 1);
    this._saveCache();
    return true;
  }

  excludeProject(name) {
    const project = this.projects.find((p) => p.name === name);
    if (!project) return false;
    project.excluded = true;
    this._saveCache();
    return true;
  }

  // ─── Sessions ────────────────────────────────────────────

  async createSession(projectName, task, options = {}) {
    const project = this.getProject(projectName);
    if (!project) {
      const available = this.listProjects()
        .map((p) => p.name)
        .join(', ');
      throw new Error(
        `Project "${projectName}" not found. Available: ${available || 'none. Use !projects scan <path> to discover.'}`
      );
    }

    const id = ++this._sessionCounter;
    const chatKey = options.gid || 'unknown';
    const timeoutMs = options.timeout || this.defaultTimeout;

    const session = {
      id,
      project: project.name,
      projectPath: project.path,
      task,
      chatKey,
      status: 'running',
      createdAt: Date.now(),
      completedAt: null,
      result: null,
      error: null,
      diff: null,
      approvedAt: null,
      commitMessage: null
    };

    this.sessions.set(id, session);
    logger.info(`[REASONIX] Session #${id}: "${task}" on ${projectName}`);

    this._runReasonix(id, timeoutMs, options.onComplete);

    return { id, status: 'running', project: project.name };
  }

  _runReasonix(sessionId, timeoutMs, onComplete) {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    const child = spawn(this.reasonixCommand, ['run', session.task], {
      cwd: session.projectPath,
      env: { ...process.env },
      stdio: ['pipe', 'pipe', 'pipe']
    });
    session.childProcess = child;

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGTERM');
      this._completeSession(
        sessionId,
        'failed',
        null,
        `Timed out after ${timeoutMs}ms`,
        onComplete
      );
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      this._completeSession(sessionId, 'failed', null, err.message, onComplete);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);

      if (code === 0) {
        this._completeSession(sessionId, 'done', stdout || stderr, null, onComplete);
      } else {
        const detail = stderr || stdout || `exit code ${code}`;
        this._completeSession(sessionId, 'failed', null, detail, onComplete);
      }
    });

    child.stdin.end();
  }

  async _completeSession(sessionId, status, result, error, onComplete) {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    session.status = status;
    session.completedAt = Date.now();
    session.result = result;
    session.error = error;
    delete session.childProcess;

    if (status === 'done') {
      try {
        session.diff = await this._getGitDiff(session.projectPath);
      } catch (err) {
        logger.warn(`[REASONIX] Session #${sessionId} diff failed: ${err.message}`);
      }
    }

    logger.info(
      `[REASONIX] Session #${sessionId} ${status}${result ? ` (${result.length}b output)` : ''}`
    );

    if (onComplete) {
      try {
        onComplete(this._safeSession(session));
      } catch (err) {
        logger.error(`[REASONIX] onComplete callback failed: ${err.message}`);
      }
    }
  }

  _safeSession(session) {
    const { childProcess: _, ...safe } = session;
    return safe;
  }

  getSession(id) {
    const session = this.sessions.get(Number(id));
    return session ? this._safeSession(session) : null;
  }

  listSessions(chatKey) {
    const all = Array.from(this.sessions.values()).map((s) => this._safeSession(s));
    if (chatKey) return all.filter((s) => s.chatKey === chatKey);
    return all;
  }

  cancelSession(id) {
    const session = this.sessions.get(Number(id));
    if (!session) return false;
    if (session.status !== 'running') return false;
    try {
      session.childProcess?.kill('SIGTERM');
    } catch {}
    session.status = 'cancelled';
    session.completedAt = Date.now();
    delete session.childProcess;
    return true;
  }

  async _getGitDiff(repoPath) {
    const diffStat = await this._execGit(repoPath, ['diff', '--stat']);
    if (!diffStat.trim()) return 'No changes.';

    const diffFull = await this._execGit(repoPath, ['diff']);
    const statLines = diffStat
      .split('\n')
      .filter((l) => l.trim())
      .slice(0, 5)
      .join('\n');
    const truncated =
      diffFull.length > 4000 ? diffFull.slice(0, 4000) + '\n... (truncated)' : diffFull;
    return `${statLines}\n\n${truncated}`;
  }

  _execGit(repoPath, args) {
    return new Promise((resolve, reject) => {
      const child = spawn('git', args, {
        cwd: repoPath,
        stdio: ['pipe', 'pipe', 'pipe']
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString();
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
      });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve(stdout);
        else reject(new Error(stderr || stdout || `git exited ${code}`));
      });
      child.stdin.end();
    });
  }

  async getDiff(sessionId) {
    const session = this.sessions.get(Number(sessionId));
    if (!session) throw new Error(`Session #${sessionId} not found.`);
    if (session.diff && (session.status === 'done' || session.status === 'approved')) {
      return session.diff;
    }
    if (session.status === 'done') {
      session.diff = await this._getGitDiff(session.projectPath);
      return session.diff;
    }
    throw new Error(
      `Session #${sessionId} is ${session.status}. Diff is only available after completion.`
    );
  }

  async approveSession(sessionId, message) {
    const session = this.sessions.get(Number(sessionId));
    if (!session) throw new Error(`Session #${sessionId} not found.`);
    if (session.status !== 'done') {
      throw new Error(
        `Session #${sessionId} is ${session.status}. Only done sessions can be approved.`
      );
    }

    const commitMsg = message || `reasonix: ${session.task.slice(0, 72)}`;
    await this._execGit(session.projectPath, ['add', '-A']);
    await this._execGit(session.projectPath, ['commit', '-m', commitMsg]);

    session.status = 'approved';
    session.approvedAt = Date.now();
    session.commitMessage = commitMsg;
    return this._safeSession(session);
  }

  async discardSession(sessionId) {
    const session = this.sessions.get(Number(sessionId));
    if (!session) throw new Error(`Session #${sessionId} not found.`);
    if (session.status !== 'done') {
      throw new Error(
        `Session #${sessionId} is ${session.status}. Only done sessions can be discarded.`
      );
    }

    await this._execGit(session.projectPath, ['restore', '.']);
    session.status = 'discarded';
    return this._safeSession(session);
  }
}

module.exports = { ReasonixManager };
