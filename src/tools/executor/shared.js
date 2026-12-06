const { addSentImageSource, formatHistoryWithMeta } = require('../../history');
const {
  evaluateWatchCondition,
  observeWatcher,
  summarizeObservation
} = require('../../services/watchers');
const { recordWatchObservation } = require('../../history');

const WAIT_TOOL_MAX_MS = Math.min(
  Math.max(Number.parseInt(process.env.WAIT_TOOL_MAX_MS, 10) || 30000, 100),
  300000
);

function stringifyToolParams(params) {
  if (!params || (typeof params === 'object' && Object.keys(params).length === 0)) {
    return '';
  }
  if (typeof params === 'string') return params;
  try {
    return JSON.stringify(params);
  } catch {
    return String(params);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resolveWaitDurationMs(args = {}) {
  const milliseconds = Number(args.milliseconds ?? args.ms);
  const seconds = Number(args.seconds ?? args.duration_seconds ?? args.duration);
  const requestedMs =
    Number.isFinite(milliseconds) && milliseconds > 0
      ? milliseconds
      : Number.isFinite(seconds) && seconds > 0
        ? seconds * 1000
        : 1000;
  return Math.min(Math.max(Math.round(requestedMs), 0), WAIT_TOOL_MAX_MS);
}

function requestedWaitDurationMs(args = {}) {
  const milliseconds = Number(args.milliseconds ?? args.ms);
  if (Number.isFinite(milliseconds) && milliseconds > 0) {
    return Math.round(milliseconds);
  }
  const seconds = Number(args.seconds ?? args.duration_seconds ?? args.duration);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.round(seconds * 1000);
  }
  return 1000;
}

function rememberImageSource(chatKey, source, query) {
  if (!source) return;
  addSentImageSource(chatKey, source, query);
}

/**
 * True when this tool turn is the bot owner's private chat. `sender` comes from the incoming
 * message; scheduled and resumed turns have none, so an owner DM key (dm_<owner id>) counts too.
 */
function isOwnerPrivateChat(gid, sender) {
  const { isOwnerNumber } = require('../../config');
  const key = String(gid || '');
  if (!key.startsWith('dm_')) return false;
  if (sender) return isOwnerNumber(sender);
  return isOwnerNumber(key.slice(3));
}

function persistToolResult(gid, toolName, result, params = {}) {
  // Tool persistence is centralized in callLLMWithTools where the
  // provider tool_call_id and reasoning content are available.
}

function buildChatHistoryToolContent(rows, params) {
  if (!rows || rows.length === 0) {
    const target = params.query
      ? ` matching "${params.query}"`
      : ' before the latest Recent chat excerpt';
    return `No stored chat history found${target}.`;
  }

  const label = params.query
    ? `Stored chat history matching "${params.query}"`
    : 'Stored chat history before the latest Recent chat excerpt';
  return `${label} (${rows.length} messages):\n${formatHistoryWithMeta(rows)}`;
}

function formatLocalTime(ms) {
  if (!Number.isFinite(ms)) return 'unknown time';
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

function formatMemoryRows(rows) {
  if (!rows || rows.length === 0) return 'No durable memories found.';
  return rows.map((row) => `#${row.id} [${row.scope}/${row.category}] ${row.content}`).join('\n');
}

function formatFactDirectionRows(rows) {
  if (!rows || rows.length === 0) return 'No facts or directions found.';
  return rows
    .map((row) => `#${row.id} [${row.status}] [${row.scope}/${row.kind}] ${row.content}`)
    .join('\n');
}

function formatScheduledRows(rows) {
  if (!rows || rows.length === 0) return 'No scheduled jobs found.';
  return rows
    .map((row) => {
      const recurrence = row.recurrenceIntervalSeconds
        ? ` every ${row.recurrenceIntervalSeconds}s (${row.recurrenceCount || 0} run(s))`
        : '';
      return `#${row.id} ${row.type} ${row.status} at ${formatLocalTime(row.fireAt)} Asia/Baku${recurrence}: ${row.message}`;
    })
    .join('\n');
}

function formatWatchCondition(condition = {}) {
  const parts = [];
  if (condition.targetPrice !== undefined) {
    const direction = condition.priceDirection === 'above' ? '>=' : '<=';
    parts.push(`price ${direction} ${condition.targetPrice}`);
  }
  if (condition.changePercentAbs !== undefined) {
    parts.push(`move >= ${condition.changePercentAbs}%`);
  }
  if (condition.stockStatus) {
    parts.push(`stock ${condition.stockStatus}`);
  }
  return parts.length > 0 ? parts.join(', ') : 'manual checks only';
}

function formatWatcherRows(rows) {
  if (!rows || rows.length === 0) return 'No watches found.';
  return rows
    .map(
      (row) =>
        `#${row.id} [${row.status}] ${row.type} ${row.label} -> ${row.target}; ${formatWatchCondition(row.condition)}; every ${row.frequencyMinutes}m`
    )
    .join('\n');
}

function formatObservationRows(rows) {
  if (!rows || rows.length === 0) return 'No watch observations found.';
  return rows
    .map((row) => {
      const value = row.value || {};
      const price =
        value.price !== undefined && value.price !== null
          ? `${value.price} ${value.currency || ''}`.trim()
          : 'price unknown';
      const change =
        typeof value.changePercent === 'number'
          ? `, change ${value.changePercent.toFixed(2)}%`
          : '';
      const status = value.stockStatus ? `, stock ${value.stockStatus}` : '';
      const url = row.evidence?.url ? `, source ${row.evidence.url}` : '';
      return `#${row.id} ${formatLocalTime(row.checkedAt)} Asia/Baku: ${price}${change}${status}${url}`;
    })
    .join('\n');
}

async function runWatchCheck(watcher) {
  const observation = await observeWatcher(watcher);
  const saved = recordWatchObservation(watcher.id, observation);
  const outcome = evaluateWatchCondition(watcher, observation);
  return { watcher, observation: saved || observation, outcome };
}

function formatTokenUsageRows(rows) {
  if (!rows || rows.length === 0) return 'No token usage metrics found.';
  const totals = rows.reduce(
    (acc, row) => {
      acc.requests += Number(row.requests) || 0;
      acc.inputTokens += Number(row.inputTokens) || 0;
      acc.outputTokens += Number(row.outputTokens) || 0;
      acc.totalTokens += Number(row.totalTokens) || 0;
      acc.cacheHitTokens += Number(row.cacheHitTokens) || 0;
      acc.cacheMissTokens += Number(row.cacheMissTokens) || 0;
      acc.reasoningTokens += Number(row.reasoningTokens) || 0;
      return acc;
    },
    {
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      cacheHitTokens: 0,
      cacheMissTokens: 0,
      reasoningTokens: 0
    }
  );
  const lines = rows.map((row) => {
    let line = `- ${row.provider}${row.model ? `/${row.model}` : ''}: requests=${row.requests || 0}, input=${row.inputTokens || 0}, output=${row.outputTokens || 0}, total=${row.totalTokens || 0}, cache_hit=${row.cacheHitTokens || 0}, cache_miss=${row.cacheMissTokens || 0}`;
    if (row.reasoningTokens) {
      line += `, reasoning=${row.reasoningTokens}`;
    }
    return line;
  });
  let summary = `Total: requests=${totals.requests}, input=${totals.inputTokens}, output=${totals.outputTokens}, total=${totals.totalTokens}, cache_hit=${totals.cacheHitTokens}, cache_miss=${totals.cacheMissTokens}`;
  if (totals.reasoningTokens) {
    summary += `, reasoning=${totals.reasoningTokens}`;
  }
  lines.unshift(summary);
  return lines.join('\n');
}

function looksSensitive(text) {
  return /(api[_ -]?key|password|secret|token|credential|private[_ -]?key|bearer\s+[a-z0-9._-]+)/i.test(
    String(text || '')
  );
}

function clampPlaybookText(text, maxLength) {
  return String(text || '')
    .trim()
    .substring(0, maxLength);
}

module.exports = {
  WAIT_TOOL_MAX_MS,
  stringifyToolParams,
  sleep,
  resolveWaitDurationMs,
  requestedWaitDurationMs,
  rememberImageSource,
  persistToolResult,
  isOwnerPrivateChat,
  buildChatHistoryToolContent,
  formatLocalTime,
  formatMemoryRows,
  formatFactDirectionRows,
  formatScheduledRows,
  formatWatchCondition,
  formatWatcherRows,
  formatObservationRows,
  runWatchCheck,
  summarizeObservation,
  formatTokenUsageRows,
  looksSensitive,
  clampPlaybookText
};
