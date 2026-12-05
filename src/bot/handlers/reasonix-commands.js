const reasonixService = require('../../services/reasonix');

function formatProjectList(projects) {
  if (projects.length === 0)
    return 'No projects registered. Use `!projects scan <path>` to discover git repos.';
  return projects.map((p, i) => `${i + 1}. *${p.name}* — \`${p.path}\` (${p.branch})`).join('\n');
}

function formatSessionStatus(s) {
  const elapsed = s.completedAt
    ? ` ${Math.round((s.completedAt - s.createdAt) / 1000)}s`
    : ` ${Math.round((Date.now() - s.createdAt) / 1000)}s running`;
  const statusIcon =
    s.status === 'done'
      ? '✅'
      : s.status === 'failed'
        ? '❌'
        : s.status === 'running'
          ? '🔄'
          : s.status === 'cancelled'
            ? '✋'
            : '⬜';
  return `${statusIcon} #${s.id} — *${s.project}* — "${s.task.slice(0, 60)}" — ${s.status}${elapsed}`;
}

async function handleReasonixCommands(sock, from, msg, cmd, text, sender) {
  // ─── !projects ──────────────────────────────────────

  if (cmd === '!projects' || cmd === '!project') {
    const projects = reasonixService.listProjects();
    const lines = ['📁 *Reasonix Projects*', '', formatProjectList(projects)];
    if (projects.length > 0) {
      lines.push(
        '',
        'Commands:',
        '`!projects scan <path>` — discover repos',
        '`!projects add <name> <path>` — manual add',
        '`!projects remove <name>` — unregister',
        '`!projects exclude <name>` — blacklist'
      );
    }
    await sock.sendMessage(from, { text: lines.join('\n') }, { quoted: msg });
    return true;
  }

  if (cmd.startsWith('!projects scan ') || cmd.startsWith('!project scan ')) {
    const dir = text.replace(/^!(?:projects?)\s+scan\s+/i, '').trim();
    if (!dir) {
      await sock.sendMessage(
        from,
        { text: 'Usage: `!projects scan <directory-path>`' },
        { quoted: msg }
      );
      return true;
    }
    await sock.sendMessage(from, { text: `🔍 Scanning ${dir} for git repos...` }, { quoted: msg });
    try {
      const projects = await reasonixService.discoverProjects(dir);
      const lines = [`✅ Found ${projects.length} project(s).`, '', formatProjectList(projects)];
      await sock.sendMessage(from, { text: lines.join('\n') }, { quoted: msg });
    } catch (err) {
      await sock.sendMessage(from, { text: `❌ Scan failed: ${err.message}` }, { quoted: msg });
    }
    return true;
  }

  if (cmd.startsWith('!projects add ') || cmd.startsWith('!project add ')) {
    const rest = text.replace(/^!(?:projects?)\s+add\s+/i, '').trim();
    const match = rest.match(/^(\S+)\s+(.+)$/);
    if (!match) {
      await sock.sendMessage(
        from,
        {
          text: 'Usage: `!projects add <name> <path>`\nExample: `!projects add wpbot /Users/me/code/wpbot`'
        },
        { quoted: msg }
      );
      return true;
    }
    const name = match[1];
    const projectPath = match[2];
    try {
      const project = reasonixService.addProject(name, projectPath);
      await sock.sendMessage(
        from,
        { text: `✅ Added project *${project.name}* at \`${project.path}\` (${project.branch})` },
        { quoted: msg }
      );
    } catch (err) {
      await sock.sendMessage(
        from,
        { text: `❌ Failed to add project: ${err.message}` },
        { quoted: msg }
      );
    }
    return true;
  }

  const removeOrExcludeMatch = cmd.match(/^!(?:projects?)\s+(remove|exclude)\s+(.+)$/i);
  if (removeOrExcludeMatch) {
    const action = removeOrExcludeMatch[1].toLowerCase();
    const name = removeOrExcludeMatch[2].trim();
    const ok =
      action === 'remove'
        ? reasonixService.removeProject(name)
        : reasonixService.excludeProject(name);
    await sock.sendMessage(
      from,
      {
        text: ok
          ? `✅ Project *${name}* ${action === 'remove' ? 'removed' : 'excluded'}.`
          : `❌ Project *${name}* not found.`
      },
      { quoted: msg }
    );
    return true;
  }

  // ─── !reasonix-status ─────────────────────────────--

  if (cmd === '!reasonix-status' || cmd === '!reasonix list' || cmd === '!reasonix sessions') {
    const sessions = reasonixService.listSessions(from);
    if (sessions.length === 0) {
      await sock.sendMessage(
        from,
        { text: 'No Reasonix sessions for this chat.' },
        { quoted: msg }
      );
      return true;
    }
    const lines = ['🔄 *Reasonix Sessions*', '', ...sessions.map(formatSessionStatus)];
    await sock.sendMessage(from, { text: lines.join('\n') }, { quoted: msg });
    return true;
  }

  // ─── !reasonix-cancel <id> ──────────────────────────

  if (cmd.startsWith('!reasonix cancel ') || cmd.startsWith('!reasonix-cancel ')) {
    const idStr = text.replace(/^!(?:reasonix\s+cancel|reasonix-cancel)\s+/i, '').trim();
    const id = Number(idStr);
    if (!Number.isFinite(id)) {
      await sock.sendMessage(
        from,
        { text: 'Usage: `!reasonix-cancel <session-id>`' },
        { quoted: msg }
      );
      return true;
    }
    const ok = reasonixService.cancelSession(id);
    await sock.sendMessage(
      from,
      { text: ok ? `✋ Session #${id} cancelled.` : `❌ Session #${id} not found or not running.` },
      { quoted: msg }
    );
    return true;
  }

  // ─── !reasonix-diff <id> ───────────────────────────

  if (cmd.startsWith('!reasonix diff ') || cmd.startsWith('!reasonix-diff ')) {
    const idStr = text.replace(/^!(?:reasonix\s+diff|reasonix-diff)\s+/i, '').trim();
    const id = Number(idStr);
    if (!Number.isFinite(id)) {
      await sock.sendMessage(
        from,
        { text: 'Usage: `!reasonix-diff <session-id>`' },
        { quoted: msg }
      );
      return true;
    }
    try {
      const diff = await reasonixService.getReasonixDiff(id);
      const truncated = diff.length > 4000 ? diff.slice(0, 4000) + '\n\n... (truncated)' : diff;
      await sock.sendMessage(
        from,
        { text: `📝 *Diff for session #${id}*\n\n${truncated}` },
        { quoted: msg }
      );
    } catch (err) {
      await sock.sendMessage(from, { text: `❌ ${err.message}` }, { quoted: msg });
    }
    return true;
  }

  // ─── !reasonix-approve <id> [message] ──────────────

  if (cmd.startsWith('!reasonix approve ') || cmd.startsWith('!reasonix-approve ')) {
    const rest = text.replace(/^!(?:reasonix\s+approve|reasonix-approve)\s+/i, '').trim();
    const parts = rest.split(/\s+/);
    const id = Number(parts[0]);
    if (!Number.isFinite(id)) {
      await sock.sendMessage(
        from,
        { text: 'Usage: `!reasonix-approve <session-id> [commit message]`' },
        { quoted: msg }
      );
      return true;
    }
    const message = parts.slice(1).join(' ').trim() || undefined;
    try {
      const session = await reasonixService.approveReasonix(id, message);
      await sock.sendMessage(
        from,
        {
          text: `✅ Session #${session.id} approved and committed.\nCommit: ${session.commitMessage}`
        },
        { quoted: msg }
      );
    } catch (err) {
      await sock.sendMessage(from, { text: `❌ ${err.message}` }, { quoted: msg });
    }
    return true;
  }

  // ─── !reasonix-discard <id> ────────────────────────

  if (cmd.startsWith('!reasonix discard ') || cmd.startsWith('!reasonix-discard ')) {
    const idStr = text.replace(/^!(?:reasonix\s+discard|reasonix-discard)\s+/i, '').trim();
    const id = Number(idStr);
    if (!Number.isFinite(id)) {
      await sock.sendMessage(
        from,
        { text: 'Usage: `!reasonix-discard <session-id>`' },
        { quoted: msg }
      );
      return true;
    }
    try {
      const session = await reasonixService.discardReasonix(id);
      await sock.sendMessage(
        from,
        { text: `🗑️ Session #${session.id} discarded. Changes reverted.` },
        { quoted: msg }
      );
    } catch (err) {
      await sock.sendMessage(from, { text: `❌ ${err.message}` }, { quoted: msg });
    }
    return true;
  }

  return false;
}

module.exports = { handleReasonixCommands };
