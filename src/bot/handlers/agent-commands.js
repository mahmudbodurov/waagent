const { handleReasonixCommands } = require('./reasonix-commands');

const {
  listChatSessions,
  setActiveChatSession,
  clearActiveChatSession,
  createChatSessionBoundary,
  listAgentSkills,
  getAgentSkill,
  setAgentSkillEnabled,
  upsertAgentSkill,
  saveAgentMemory,
  searchAgentMemories,
  saveAgentFactDirection,
  listAgentFactDirections,
  setAgentFactDirectionActive,
  deleteAgentFactDirection,
  listScheduledJobs,
  createScheduledJob,
  getTokenUsageSummary
} = require('../../history');
const { isGroupAdmin } = require('../../group-config');
const { PROVIDER_NAMES } = require('../../config');
const {
  formatLocalTime,
  formatMemoryList,
  formatFactDirectionList,
  formatSkillList,
  formatScheduleList,
  formatChatSessionList,
  formatUsageList,
  parseReminder
} = require('../formatters');

async function handleSessions(sock, from, msg, cmd, text, sender, scopeKey, isGroupScope) {
  const requireSessionAdmin = async () => {
    if (isGroupScope && !isGroupAdmin(from, sender)) {
      await sock.sendMessage(
        from,
        { text: '⛔ Only admin can change this chat session checkpoint.' },
        { quoted: msg }
      );
      return false;
    }
    return true;
  };

  if (
    cmd === '!sessions' ||
    cmd === '!session' ||
    cmd === '!timelapses' ||
    cmd === '!timelapse' ||
    cmd === '!bot sessions'
  ) {
    const rows = listChatSessions(scopeKey, 20);
    await sock.sendMessage(
      from,
      {
        text: `Session checkpoints:\n\n${formatChatSessionList(rows)}\n\nUse !session <id> to switch back, or !session all to use full recent history.`
      },
      { quoted: msg }
    );
    return true;
  }

  if (
    cmd.startsWith('!session ') ||
    cmd.startsWith('!timelapse ') ||
    cmd.startsWith('!bot session ')
  ) {
    if (!(await requireSessionAdmin())) return true;
    const raw = text
      .replace(/^!bot\s+session\s+/i, '')
      .replace(/^!session\s+/i, '')
      .replace(/^!timelapse\s+/i, '')
      .trim();
    if (/^(all|full|none|off)$/i.test(raw)) {
      clearActiveChatSession(scopeKey);
      await sock.sendMessage(
        from,
        { text: '📜 Session checkpoint disabled. History will use the normal recent window.' },
        { quoted: msg }
      );
      return true;
    }
    const sessionId = Number.parseInt(raw, 10);
    const session = Number.isFinite(sessionId) ? setActiveChatSession(scopeKey, sessionId) : null;
    await sock.sendMessage(
      from,
      {
        text: session
          ? `📜 Switched history to checkpoint #${session.id}: ${session.label} (${formatLocalTime(session.startedAt)} Asia/Baku).`
          : `No session checkpoint found for "${raw}". Use !sessions to list available checkpoints.`
      },
      { quoted: msg }
    );
    return true;
  }

  if (
    cmd === '!clear' ||
    cmd === '!reset' ||
    cmd === '!newsession' ||
    cmd === '!new-session' ||
    cmd === '!bot clear' ||
    cmd === '!bot reset'
  ) {
    if (!(await requireSessionAdmin())) return true;
    const session = createChatSessionBoundary(scopeKey, { createdBy: sender });
    await sock.sendMessage(
      from,
      {
        text: session
          ? `🧹 New session checkpoint #${session.id} started. History and chat memory now start from ${formatLocalTime(session.startedAt)} Asia/Baku. Previous context was kept; use !sessions and !session <id> to switch back.`
          : 'Session checkpoint was not created.'
      },
      { quoted: msg }
    );
    return true;
  }

  return false;
}

async function handleSkills(sock, from, msg, cmd, text) {
  if (cmd === '!skills' || cmd === '!playbooks' || cmd === '!bot skills') {
    await sock.sendMessage(
      from,
      { text: `Reusable playbooks:\n\n${formatSkillList(listAgentSkills())}` },
      { quoted: msg }
    );
    return true;
  }

  if (cmd.startsWith('!skill show ')) {
    const name = text.replace(/^!skill\s+show\s+/i, '').trim();
    const skill = getAgentSkill(name);
    await sock.sendMessage(
      from,
      {
        text: skill
          ? `Playbook ${skill.name} (${skill.enabled ? 'enabled' : 'disabled'}):\n\n${skill.description}\n\n${skill.instructions}${skill.toolHints ? `\n\nTools: ${skill.toolHints}` : ''}`
          : `No playbook found named "${name}".`
      },
      { quoted: msg }
    );
    return true;
  }

  if (cmd.startsWith('!skill disable ') || cmd.startsWith('!skill enable ')) {
    const enabled = cmd.startsWith('!skill enable ');
    const name = text.replace(/^!skill\s+(?:enable|disable)\s+/i, '').trim();
    const skill = setAgentSkillEnabled(name, enabled);
    await sock.sendMessage(
      from,
      {
        text: skill
          ? `${skill.name} is now ${skill.enabled ? 'enabled' : 'disabled'}.`
          : `No playbook found named "${name}".`
      },
      { quoted: msg }
    );
    return true;
  }

  if (cmd.startsWith('!skill add ')) {
    const raw = text.replace(/^!skill\s+add\s+/i, '').trim();
    const parts = raw.split('|').map((part) => part.trim());
    if (parts.length < 3) {
      await sock.sendMessage(
        from,
        {
          text: 'Usage: !skill add <name> | <description> | <instructions> | <tool hints>'
        },
        { quoted: msg }
      );
      return true;
    }
    const skill = upsertAgentSkill({
      name: parts[0],
      description: parts[1],
      instructions: parts[2],
      toolHints: parts[3] || '',
      scope: 'global',
      enabled: true
    });
    await sock.sendMessage(
      from,
      { text: skill ? `Saved playbook ${skill.name}.` : 'Playbook was not saved.' },
      { quoted: msg }
    );
    return true;
  }

  return false;
}

function factDirectionKindForCommand(cmd) {
  if (
    cmd.startsWith('!instruction') ||
    cmd.startsWith('!instructions') ||
    cmd.startsWith('!direction') ||
    cmd.startsWith('!directions') ||
    cmd.startsWith('!rule') ||
    cmd.startsWith('!rules')
  ) {
    return 'direction';
  }
  return 'fact';
}

function factDirectionLabel(kind) {
  return kind === 'direction' ? 'instruction' : 'fact';
}

function stripFactDirectionCommand(text) {
  return String(text || '')
    .replace(/^!(?:facts?|instructions?|directions?|rules?)\s*/i, '')
    .trim();
}

async function handleFactDirections(sock, from, msg, cmd, text, sender, scopeKey) {
  const isFactDirectionCommand = /^!(?:facts?|instructions?|directions?|rules?)(?:\s|$)/i.test(
    text || ''
  );
  if (!isFactDirectionCommand) return false;

  const kind = factDirectionKindForCommand(cmd);
  const label = factDirectionLabel(kind);
  const raw = stripFactDirectionCommand(text);
  if (cmd === '!fact' && !raw) return false;

  if (!raw || /^(list|show|ls)$/i.test(raw)) {
    const rows = listAgentFactDirections(scopeKey, {
      kind,
      includeInactive: true,
      limit: 50
    });
    await sock.sendMessage(
      from,
      {
        text: `Standing ${label}s:\n\n${formatFactDirectionList(rows)}\n\nAdd one with !${label} add <text>.`
      },
      { quoted: msg }
    );
    return true;
  }

  const deactivateMatch = raw.match(/^(?:off|disable|deactivate|inactive)\s+#?(\d+)$/i);
  if (deactivateMatch) {
    const row = setAgentFactDirectionActive(scopeKey, Number(deactivateMatch[1]), false);
    await sock.sendMessage(
      from,
      {
        text: row
          ? `Set ${label} #${row.id} inactive.`
          : `${label[0].toUpperCase() + label.slice(1)} #${deactivateMatch[1]} was not found.`
      },
      { quoted: msg }
    );
    return true;
  }

  const activateMatch = raw.match(/^(?:on|enable|activate|active)\s+#?(\d+)$/i);
  if (activateMatch) {
    const row = setAgentFactDirectionActive(scopeKey, Number(activateMatch[1]), true);
    await sock.sendMessage(
      from,
      {
        text: row
          ? `Set ${label} #${row.id} active.`
          : `${label[0].toUpperCase() + label.slice(1)} #${activateMatch[1]} was not found.`
      },
      { quoted: msg }
    );
    return true;
  }

  const deleteMatch = raw.match(/^(?:delete|remove|forget)\s+#?(\d+)$/i);
  if (deleteMatch) {
    const deleted = deleteAgentFactDirection(scopeKey, Number(deleteMatch[1]));
    await sock.sendMessage(
      from,
      {
        text: deleted
          ? `Deleted ${label} #${deleteMatch[1]}.`
          : `${label[0].toUpperCase() + label.slice(1)} #${deleteMatch[1]} was not found.`
      },
      { quoted: msg }
    );
    return true;
  }

  const content = raw.replace(/^(?:add|remember|save)\s+/i, '').trim();
  if (!content) {
    await sock.sendMessage(
      from,
      { text: `Usage: !${label} add <standing ${label}>` },
      { quoted: msg }
    );
    return true;
  }
  if (/(api[_ -]?key|password|secret|token|credential)/i.test(content)) {
    await sock.sendMessage(
      from,
      {
        text: `${label[0].toUpperCase() + label.slice(1)} was not saved: sensitive credentials must not be stored.`
      },
      { quoted: msg }
    );
    return true;
  }

  const row = saveAgentFactDirection(scopeKey, content, {
    kind,
    createdBy: sender
  });
  await sock.sendMessage(
    from,
    {
      text: row
        ? `Saved ${label} #${row.id}: ${row.content}`
        : `${label[0].toUpperCase() + label.slice(1)} was not saved.`
    },
    { quoted: msg }
  );
  return true;
}

async function handleMemory(sock, from, msg, cmd, text, sender, scopeKey) {
  if (cmd.startsWith('!memory remember ')) {
    const content = text.replace(/^!memory\s+remember\s+/i, '').trim();
    if (!content) {
      await sock.sendMessage(
        from,
        { text: 'Usage: !memory remember <stable preference/rule/fact>' },
        { quoted: msg }
      );
      return true;
    }
    const memory = saveAgentMemory(scopeKey, content, {
      category: 'manual',
      createdBy: sender
    });
    await sock.sendMessage(
      from,
      { text: memory ? `Memory saved #${memory.id}.` : 'Memory was not saved.' },
      { quoted: msg }
    );
    return true;
  }

  if (cmd.startsWith('!memory search') || cmd === '!memory') {
    const query = text.replace(/^!memory(?:\s+search)?\s*/i, '').trim();
    const rows = searchAgentMemories(scopeKey, query, { limit: 10 });
    await sock.sendMessage(
      from,
      {
        text: `Durable memories${query ? ` matching "${query}"` : ''}:\n\n${formatMemoryList(rows)}`
      },
      { quoted: msg }
    );
    return true;
  }

  return false;
}

async function handleSchedule(sock, from, msg, cmd, text, sender, scopeKey) {
  if (cmd === '!schedule list' || cmd === '!reminders') {
    const rows = listScheduledJobs(scopeKey, { status: 'pending', limit: 20 });
    await sock.sendMessage(
      from,
      { text: `Pending scheduled jobs:\n\n${formatScheduleList(rows)}` },
      { quoted: msg }
    );
    return true;
  }

  if (cmd.startsWith('!remind ') || cmd.startsWith('!bot remind ')) {
    const reminderText = text.replace(/^!bot\s+remind\s+/i, '').replace(/^!remind\s+/i, '');
    const parsed = parseReminder(reminderText);
    if (!parsed) {
      await sock.sendMessage(from, { text: 'Usage: !remind <5m/1h/1d> <text>' }, { quoted: msg });
      return true;
    }
    const fireAt = Date.now() + parsed.ms;
    const job = createScheduledJob(scopeKey, 'reminder', parsed.msg, fireAt, sender);
    await sock.sendMessage(
      from,
      {
        text: job
          ? `Reminder #${job.id} set for ${formatLocalTime(fireAt)} Asia/Baku.`
          : 'Reminder was not saved.'
      },
      { quoted: msg }
    );
    return true;
  }

  if (cmd.startsWith('!schedule ') && cmd !== '!schedule list') {
    const schedText = text.replace(/^!schedule\s+/i, '').trim();
    const parsed = parseReminder(schedText);
    if (!parsed) {
      await sock.sendMessage(
        from,
        { text: 'Usage: !schedule <5m/1h/1d> <message>' },
        { quoted: msg }
      );
      return true;
    }
    const fireAt = Date.now() + parsed.ms;
    const job = createScheduledJob(scopeKey, 'message', parsed.msg, fireAt, sender);
    await sock.sendMessage(
      from,
      {
        text: job
          ? `Scheduled message #${job.id} for ${formatLocalTime(fireAt)} Asia/Baku.`
          : 'Scheduled message was not saved.'
      },
      { quoted: msg }
    );
    return true;
  }

  return false;
}

async function handleUsage(sock, from, msg, cmd, text, scopeKey) {
  if (cmd === '!usage' || cmd.startsWith('!usage ')) {
    const parts = text.trim().split(/\s+/).slice(1);
    const isGlobal = parts.includes('all') || parts.includes('global');
    const provider = parts.find((part) => PROVIDER_NAMES.includes(part.toLowerCase()));
    const hoursPart = parts.find((part) => /^\d+h$/i.test(part));
    const since = hoursPart ? Date.now() - parseInt(hoursPart, 10) * 60 * 60 * 1000 : undefined;
    const rows = getTokenUsageSummary({
      gid: isGlobal ? null : scopeKey,
      provider,
      since
    });
    await sock.sendMessage(
      from,
      {
        text: `Token usage${isGlobal ? ' (all chats)' : ''}${provider ? ` for ${provider}` : ''}${hoursPart ? `, last ${hoursPart}` : ''}:\n\n${formatUsageList(rows)}`
      },
      { quoted: msg }
    );
    return true;
  }

  return false;
}

async function maybeHandleAgentCommand(sock, from, msg, text, cmd, sender, scopeKey) {
  const isGroupScope = from.endsWith('@g.us');

  if (await handleSessions(sock, from, msg, cmd, text, sender, scopeKey, isGroupScope)) return true;
  if (await handleSkills(sock, from, msg, cmd, text)) return true;
  if (await handleFactDirections(sock, from, msg, cmd, text, sender, scopeKey)) return true;
  if (await handleMemory(sock, from, msg, cmd, text, sender, scopeKey)) return true;
  if (await handleSchedule(sock, from, msg, cmd, text, sender, scopeKey)) return true;
  if (await handleUsage(sock, from, msg, cmd, text, scopeKey)) return true;
  if (await handleReasonixCommands(sock, from, msg, cmd, text, sender)) return true;

  return false;
}

module.exports = { maybeHandleAgentCommand };
