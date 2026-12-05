const reminders = [];

function parseReminder(text) {
  const match = String(text || '')
    .trim()
    .match(/^(?:!bot\s+)?(?:remind\s+)?(\d+(?:m|h|d|s))\s+(.+)$/i);
  if (!match) return null;
  const amount = parseInt(match[1]);
  const unit = match[1].replace(/\d+/, '');
  const msg = match[2];
  const ms =
    unit === 's'
      ? amount * 1000
      : unit === 'm'
        ? amount * 60 * 1000
        : unit === 'h'
          ? amount * 3600 * 1000
          : unit === 'd'
            ? amount * 86400 * 1000
            : null;
  if (!ms) return null;
  return { ms, msg, original: `${match[1]} ${msg}` };
}

function formatLocalTime(ms) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Baku',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).format(new Date(ms));
}

function formatMemoryList(rows) {
  if (!rows || rows.length === 0) return 'No durable memories found.';
  return rows.map((row) => `#${row.id} [${row.scope}/${row.category}] ${row.content}`).join('\n');
}

function formatFactDirectionList(rows) {
  if (!rows || rows.length === 0) return 'No facts or instructions found.';
  return rows
    .map((row) => `#${row.id} [${row.status}] [${row.scope}/${row.kind}] ${row.content}`)
    .join('\n');
}

function formatSkillList(rows) {
  if (!rows || rows.length === 0) return 'No reusable playbooks found.';
  return rows.map((skill) => `- ${skill.name}: ${skill.description}`).join('\n');
}

function formatScheduleList(rows) {
  if (!rows || rows.length === 0) return 'No pending scheduled jobs.';
  return rows
    .map((row) => {
      const recurrence = row.recurrenceIntervalSeconds
        ? ` every ${row.recurrenceIntervalSeconds}s (${row.recurrenceCount || 0} run(s))`
        : '';
      return `#${row.id} ${row.type} at ${formatLocalTime(row.fireAt)} Asia/Baku${recurrence}: ${row.message}`;
    })
    .join('\n');
}

function formatChatSessionList(rows) {
  if (!rows || rows.length === 0) {
    return 'No session checkpoints yet. Current history uses the normal recent window.';
  }
  return rows
    .map((row) => {
      const marker = row.active ? '✅ ' : '';
      const creator = row.createdBy ? ` by ${row.createdBy}` : '';
      return `${marker}#${row.id} ${row.label} — ${formatLocalTime(row.startedAt)} Asia/Baku${creator}`;
    })
    .join('\n');
}

function formatUsageList(rows) {
  if (!rows || rows.length === 0) return 'No token usage metrics found.';
  const totals = rows.reduce(
    (acc, row) => {
      acc.requests += Number(row.requests) || 0;
      acc.inputTokens += Number(row.inputTokens) || 0;
      acc.outputTokens += Number(row.outputTokens) || 0;
      acc.totalTokens += Number(row.totalTokens) || 0;
      acc.cacheHitTokens += Number(row.cacheHitTokens) || 0;
      acc.cacheMissTokens += Number(row.cacheMissTokens) || 0;
      return acc;
    },
    {
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      cacheHitTokens: 0,
      cacheMissTokens: 0
    }
  );
  return [
    `Total: requests=${totals.requests}, input=${totals.inputTokens}, output=${totals.outputTokens}, total=${totals.totalTokens}, cache_hit=${totals.cacheHitTokens}, cache_miss=${totals.cacheMissTokens}`,
    ...rows.map(
      (row) =>
        `- ${row.provider}${row.model ? `/${row.model}` : ''}: requests=${row.requests || 0}, input=${row.inputTokens || 0}, output=${row.outputTokens || 0}, total=${row.totalTokens || 0}, cache_hit=${row.cacheHitTokens || 0}, cache_miss=${row.cacheMissTokens || 0}`
    )
  ].join('\n');
}

module.exports = {
  reminders,
  parseReminder,
  formatLocalTime,
  formatMemoryList,
  formatFactDirectionList,
  formatSkillList,
  formatScheduleList,
  formatChatSessionList,
  formatUsageList
};
