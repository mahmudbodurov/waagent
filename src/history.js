const { getDb } = require('./db');
const { isOwnerNumber, stripJidSuffix } = require('./config');
const { getLexicalRelevantPlaybooks, selectRelevantPlaybooks } = require('./playbook-router');

const HISTORY_TIME_ZONE = 'Asia/Baku';
const DEFAULT_MARKET_CHANGE_PERCENT_ABS = 5;
const CONTEXT_MESSAGE_LIMIT = Math.min(
  Math.max(Number.parseInt(process.env.CONTEXT_MESSAGE_LIMIT, 10) || 30, 1),
  200
);
const HISTORY_HOURS = Math.min(
  Math.max(Number.parseInt(process.env.HISTORY_HOURS, 10) || 168, 1),
  8760
);
const CONTEXT_RECENT_MINUTES = Math.min(
  Math.max(Number.parseInt(process.env.CONTEXT_RECENT_MINUTES, 10) || 60, 1),
  10080
);
const CONTEXT_RECENT_MS = CONTEXT_RECENT_MINUTES * 60 * 1000;
const DEFAULT_CONTEXT_EXCLUDED_TOOL_NAMES = [
  'tool_discovery',
  'get_news',
  'search_web',
  'deep_research',
  'fetch_url',
  'read_webpage',
  'get_weather',
  'get_currency',
  'convert_currency',
  'ask_opinion',
  'ask_codex',
  'ask_gemini',
  'get_chat_history'
];
const AGENT_CONTEXT_LIMIT = Math.min(
  Math.max(Number.parseInt(process.env.AGENT_CONTEXT_LIMIT, 10) || 6, 1),
  20
);

const nameCache = new Map();

function getHistoryDb() {
  return getDb();
}

function participantIdentityKeys(identity) {
  const raw = String(identity || '').trim();
  if (!raw) return [];
  const short = raw.replace(/@.*$/, '');
  const keys = [raw];
  if (short && short !== raw) keys.push(short);
  if (short) {
    keys.push(`${short}@s.whatsapp.net`);
    keys.push(`${short}@lid`);
  }
  return [...new Set(keys.filter(Boolean))];
}

function cleanParticipantName(name) {
  const text = String(name || '').trim();
  if (!text) return '';
  if (/@(?:s\.whatsapp\.net|g\.us|lid)$/.test(text)) return '';
  return text.slice(0, 120);
}

function rememberParticipantName(identity, name) {
  const cleanName = cleanParticipantName(name);
  if (!identity || !cleanName) return false;
  const keys = participantIdentityKeys(identity);
  for (const key of keys) nameCache.set(key, cleanName);
  try {
    const db = getHistoryDb();
    const now = Date.now();
    const stmt = db.prepare(
      `INSERT INTO participant_names (identity, name, updatedAt)
             VALUES (?, ?, ?) ON CONFLICT(identity) DO
            UPDATE SET name = excluded.name,
                updatedAt = excluded.updatedAt`
    );
    for (const key of keys) stmt.run(key, cleanName, now);
  } catch {
    // Name persistence is best-effort; message persistence should not fail because of it.
  }
  return true;
}

function lookupParticipantName(identity) {
  for (const key of participantIdentityKeys(identity)) {
    const cached = nameCache.get(key);
    if (cached) return cached;
  }
  try {
    const db = getHistoryDb();
    for (const key of participantIdentityKeys(identity)) {
      const row = db.prepare('SELECT name FROM participant_names WHERE identity = ?').get(key);
      if (row?.name) {
        nameCache.set(key, row.name);
        return row.name;
      }
    }
  } catch {}
  return null;
}

function senderName(sender, fallbackName = '') {
  if (!sender) return 'unknown';
  const short = sender.replace(/@.*$/, '');
  const fallback = cleanParticipantName(fallbackName);
  if (fallback) {
    rememberParticipantName(sender, fallback);
    return fallback;
  }
  const cached = lookupParticipantName(sender);
  if (cached) return cached;
  return `user${short.slice(-4)}`;
}

function safeJson(value) {
  if (!value) return null;
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

function parseJsonObject(value, fallback = null) {
  if (!value) return fallback;
  if (typeof value === 'object') return value;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function normalizeDmUserId(identity) {
  const id = stripJidSuffix(identity).replace(/[^\dA-Za-z]/g, '');
  return id || '';
}

function normalizeMessageKey(key) {
  if (!key) return null;
  const id = key.id || key.stanzaId || null;
  const remoteJid = key.remoteJid || null;
  const participant = key.participant || null;
  if (!id && !remoteJid && !participant && key.fromMe === undefined) {
    return null;
  }
  return {
    remoteJid,
    id,
    participant,
    fromMe: !!key.fromMe
  };
}

function timestampToNumber(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string' && value.trim()) return Number(value);
  if (typeof value.toNumber === 'function') return value.toNumber();
  if (typeof value.valueOf === 'function') {
    const resolved = value.valueOf();
    if (resolved !== value) return timestampToNumber(resolved);
  }
  return null;
}

function normalizeTimestampMs(value) {
  const numeric = timestampToNumber(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  const ms = numeric < 100000000000 ? numeric * 1000 : numeric;
  const earliestReasonable = Date.UTC(2000, 0, 1);
  const latestReasonable = Date.UTC(2100, 0, 1);
  if (ms < earliestReasonable || ms > latestReasonable) return null;
  return Math.trunc(ms);
}

function messageTimestamp(metadata) {
  return normalizeTimestampMs(metadata?.timestamp) || Date.now();
}

function addColumnIfMissing(table, column, type) {
  const db = getHistoryDb();
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (columns.some((row) => row.name === column)) return;
  db.prepare(
    `ALTER TABLE ${table}
            ADD COLUMN ${column} ${type}`
  ).run();
}

async function refreshNameCache(sock, gid) {
  try {
    const meta = await sock.groupMetadata(gid);
    for (const p of meta.participants || []) {
      const jid = p.id || p.jid;
      const name = p.notify || p.name || p.subject || jid.replace(/@.*$/, '').slice(-4);
      rememberParticipantName(jid, name);
    }
  } catch {}
}

function initHistoryDb() {
  getHistoryDb();
  seedDefaultAgentSkills();
}

const DEFAULT_AGENT_SKILLS = [
  {
    name: 'deep_research_brief',
    description:
      'Research a non-trivial current topic with multiple queries, source fetching, and cited conclusions.',
    instructions:
      'Use deep_research with depth=high. Provide model-chosen searchQueries when the topic has several angles. Answer with direct conclusion, key findings, caveats, and sources.',
    toolHints: 'deep_research, search_web, read_webpage'
  },
  {
    name: 'read_js_webpage',
    description:
      'Read pages that may need JavaScript rendering or anti-bot/content extraction checks.',
    instructions:
      'Try fetch_url for simple static URLs. Use read_webpage when the user asks to read a page, fetch_url has thin content, or the page is likely JS-rendered.',
    toolHints: 'fetch_url, read_webpage'
  },
  {
    name: 'recover_chat_context',
    description:
      'Recover older decisions, images, tool outputs, or quoted context when the recent excerpt is insufficient.',
    instructions:
      'Use get_chat_history with the narrowest useful query, sender, time window, and include_images/include_tools flags. For claims about whether the bot sent, said, or repeated something earlier, look it up before answering. Put dates in time_window or timestamp filters and topic words in query; do not treat a narrow no-result as proof the message is absent. Do not guess from the recent excerpt when the needed context is missing.',
    toolHints: 'get_chat_history'
  },
  {
    name: 'remember_user_preference',
    description:
      'Save durable user or chat preferences only when the user explicitly asks you to remember something or states a stable preference.',
    instructions:
      'Use save_memory for stable preferences, project facts, group rules, or repeated instructions. Keep each memory concise and scoped to the current chat unless it clearly applies globally.',
    toolHints: 'save_memory, search_memory'
  },
  {
    name: 'schedule_followup',
    description:
      'Create a durable reminder, scheduled WhatsApp message, one-shot future bot task, or recurring bot task.',
    instructions:
      'Use create_scheduled_message only for future WhatsApp text reminders/messages. Use create_scheduled_task when the user asks the bot to do future work or an action later, including tool-using work, checks, research, shell/device/app/API actions, or multi-step jobs. Use create_recurring_task when the user asks the bot to repeat future work, such as daily, weekly, hourly, every 30 minutes, or recurring checks/research/summaries. Use reschedule_scheduled_job, with list_scheduled_jobs first if needed, when the user asks to change an existing scheduled job. Preserve the actual requested task as the scheduled task instruction; do not convert it into reminder wording. When the user gives a local clock time, pass the original phrase as time_text. If scheduling fails, report the failure instead of claiming success.',
    toolHints:
      'create_scheduled_message, create_scheduled_task, create_recurring_task, reschedule_scheduled_job, list_scheduled_jobs'
  },
  {
    name: 'frontend_lsp_coder_mode',
    description: 'Guide frontend coding sessions with the standard IDE language-server stack.',
    instructions:
      'When the user asks for coder mode, frontend IDE setup, editor diagnostics, or language servers, recommend JavaScript/TypeScript via vtsls or typescript-language-server, CSS/SCSS/Less via vscode-css-language-server/cssls, HTML via vscode-html-language-server/html, Tailwind via tailwindcss-language-server, and JSON via vscode-json-language-server/jsonls. Prefer concrete config snippets and verification commands over generic advice.',
    toolHints: 'execute_command, get_chat_history, search_web'
  },
  {
    name: 'implementation_planner',
    description:
      'Turn ambiguous or multi-file coding requests into a requirement restatement, risk scan, and step-by-step implementation plan.',
    instructions:
      'Use when the user asks for a plan, starts a complex feature, requests architectural/refactoring work, or requirements are unclear. Restate the target behavior, identify dependencies and risks, break the work into concrete phases, and ask for confirmation before code changes when the user explicitly requested planning only. If the user asked you to implement directly, keep the plan brief and then proceed.',
    toolHints: 'get_chat_history, execute_command'
  },
  {
    name: 'tdd_workflow',
    description:
      'Use a red-green-refactor workflow for new features, bug fixes, and risky behavior changes.',
    instructions:
      'Follow a red-green-refactor loop: define the expected behavior first, add or update a focused failing test when practical, run it to confirm the failure is meaningful, implement the smallest production change that passes, then refactor only while tests stay green. Prefer fixing source code over weakening tests unless the test is clearly stale or contradicts the current contract.',
    toolHints: 'execute_command, get_chat_history'
  },
  {
    name: 'code_review_checklist',
    description:
      'Review uncommitted code for correctness, security, maintainability, and missing tests.',
    instructions:
      'Inspect changed files and prioritize findings by severity. Check for hardcoded secrets, injection/path traversal risks, missing input validation, weak error handling, oversized functions, stale TODOs, console logging, and missing tests for new behavior. Report file and line references first, then concise suggested fixes. Do not approve changes with critical security issues.',
    toolHints: 'execute_command, get_chat_history'
  },
  {
    name: 'build_error_resolver',
    description:
      'Debug failing builds, lint, type checks, or tests one concrete error group at a time.',
    instructions:
      'Run the relevant build/test command, group failures by file and root cause, inspect nearby code before editing, apply one focused fix, then rerun the smallest command that proves the error is resolved. Stop and explain if the same error persists after repeated attempts or a fix would widen scope unexpectedly.',
    toolHints: 'execute_command, get_chat_history'
  },
  {
    name: 'documentation_sync',
    description:
      'Update project documentation from source-of-truth files after behavior, commands, or configuration change.',
    instructions:
      'Use source files as authority. For Node projects, inspect package.json scripts and environment/config files before documenting workflows. Update command references, setup steps, testing procedures, and runbook notes to match current code. Call out obsolete docs for manual review instead of inventing unsupported behavior.',
    toolHints: 'execute_command, fetch_url, read_webpage'
  },
  {
    name: 'security_review',
    description:
      'Perform a security-focused review before commits or when auth, secrets, filesystem, shell, network, or user input handling changes.',
    instructions:
      'Check that secrets are not hardcoded or stored, user input is validated, SQL uses parameters, filesystem paths are guarded, shell execution is narrowly scoped, authorization is explicit, and errors do not leak sensitive data. If credentials appear exposed, stop normal work, recommend rotation, and search for similar leaks.',
    toolHints: 'execute_command, get_chat_history'
  },
  {
    name: 'backend_interview_trainer',
    description:
      'High-pressure Senior/Staff backend interview trainer with random questions, strict 0-5 scoring, and progress tracking.',
    instructions:
      'Use when the user asks for backend interview practice, mock interview, code interviewer, random interview questions, Java/Spring/Kafka/Postgres/Redis/Kubernetes interview prep, scoring, or progress report. Primary language is Azerbaijani; keep established English terms untranslated (race condition, lost update, tail latency, cache stampede, idempotency, fencing token, backpressure, retry amplification). Be direct, no motivational speeches, dry humor only. Loop: ask exactly ONE concise interview-like question and wait. After the answer, give verdict (Duzdur / Yaxinsan / Qismen duzdur / termin sehvdir / trap basqadir), then Score: X/5, then 2-6 short bullets max (core idea correct? terminology correct? Senior sufficient? missing edge case?), then one Interview answer line the user can say aloud, then immediately ask the next question. Keep each turn compact for WhatsApp and 20-60 second answers (what it is, why it matters, failure mode, trade-off). Never batch questions unless asked. Jump randomly between topics like a real interviewer (e.g. AtomicInteger, then Postgres index, then K8s probes, then p99, then equals/hashCode, then Kafka); do not follow a clean curriculum. Mix difficulty unpredictably L1 fundamental to L5 staff/architecture; do not let many L1 5/5 answers fake seniority. Cover 15 domains: Java core, concurrency (volatile/CAS/AtomicInteger/ConcurrentHashMap/pools/JMM), JVM/GC/memory, Spring (IoC/lifecycle/scopes/proxies/self-invocation/@Transactional propagation+rollback/long-tx+external-call traps), JPA/Hibernate (persistence context/N+1/fetch strategies/locking), PostgreSQL/SQL (B-tree/composite leftmost/covering/partial/index-only/EXPLAIN/MVCC/isolation/locking/pagination), Kafka/messaging (partitions/lag/offsets/delivery semantics/idempotent consumer/DLQ/rebalance/outbox/inbox/CDC), Redis/caching (aside/write-through/stampede/hot-key/TTL-jitter/locks/rate-limit/outage fallback), distributed systems (CAP/quorum/retries/backoff+jitter/breaker/bulkhead/idempotency-key/saga-only-when-fitting), data-intensive (B-tree vs LSM/sharding/Bloom/HLL/Top-K), K8s/infra (probes/requests-limits/OOMKilled/rolling/backward-compatible migration/HPA/PDB/graceful-shutdown/ShedLock/StatefulSet-is-not-auto-HA), observability (monitoring shows problem vs observability explains why; RED/USE/p50-p99/tail/SLI-SLO-SLA/burn-rate), API/HTTP design, algorithms (practical Big-O, not LeetCode-heavy). Ask production traps and incidents (one pod 500s, Redis hit-rate crash, Kafka lag not fixed by consumers, pool saturated with low CPU, heap fine but OOMKilled, slow external provider). Challenge generic answers every time: pool size (why worse?), Redis (down?), retry (amplification/idempotency?), async (ordering/consistency?), cache (invalidation?), lock (TTL expiry/fencing?), JWT (revocation?), partitioning (skew?), Saga (why not simpler?), outbox/Kafka (duplicates need idempotent consumer?). Teach terminology when idea is right but term is wrong (partial index not conditional, fencing token not incremental revision, lost update not generic race, unreachable bucket entry not orphan). If user struggles, ask 1-3 related follow-ups then return to random. Commands: "bu movzudan iki sual ver" asks two related; "random davam" resumes random; "bilmirem/?/niye/izah et" gives core concept plus one example plus interview sentence, then continues. Correct short answers get brief confirmation, no praise. Scoring 0-5: 5 correct term plus failure/trade-off plus concise; 4 correct minus one nuance; 3 partial/mixed; 2 weak; 1 mostly wrong; 0 bilmirəm/irrelevant. Rare 5+ staff signal for hidden failure modes plus trade-offs plus operational impact. Pattern name alone is 3-4 max, never 5. Track per-topic questions, average, recent trend, strong/weak concepts, repeated mistakes internally; do not print full state each turn. Levels: 0-1.4 weak, 1.5-2.4 junior, 2.5-3.2 mid, 3.3-4.0 senior-ready, 4.1-4.6 strong senior, 4.7-5.0 staff signal; need 5 questions provisional, 10 reliable. Weight recent answers more (last 5 ~50%). Adapt: score 0-2 retest same concept from a new angle soon; 3 ask a nearby trap; 4-5 go harder or switch topic. Mark weakness on score<=2 twice or repeated term/pattern misuse; mark mastered on 3+ questions with recent >=4 including a trap, then retest rarely. On progress/score/neceyem/zeif/report show compact report: overall score plus level plus trend, strongest, weakest, repeated mistakes, next-15-question focus. On summary request add totals, hardest correct, top 3 strengths/weaknesses, improved concepts, 5 review items, plus honest readiness (Not ready/Mid-ready/Senior borderline/Senior-ready/Strong Senior/Staff potential). Modes: mock/pressure mode scores silently, interrogates with why and what-if-it-fails, reports at end; rapid/suretli uses very short questions and 1-2 sentence corrections; review weak topics prioritizes lowest averages and new wording. Use save_memory/search_memory for durable weak-topic and score-trend notes only when the user asks to remember progress; use get_chat_history when recent context is insufficient.',
    toolHints: 'save_memory, search_memory, get_chat_history'
  }
];

function seedDefaultAgentSkills() {
  if (!getHistoryDb()) return;
  const now = Date.now();
  const stmt = getHistoryDb().prepare(
    `INSERT INTO agent_skills (name, description, instructions, toolHints, scope, enabled, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, 'global', 1, ?, ?) ON CONFLICT(name) DO NOTHING`
  );
  for (const skill of DEFAULT_AGENT_SKILLS) {
    stmt.run(skill.name, skill.description, skill.instructions, skill.toolHints, now, now);
  }
}

function addMessageToHistory(gid, sender, text, quotedText, imageDesc, role, metadata = {}) {
  const messageKey = normalizeMessageKey(metadata.messageKey);
  const quotedKey = normalizeMessageKey(metadata.quotedKey);
  const senderIdentity = messageKey?.participant || sender;
  const storedSenderName =
    cleanParticipantName(metadata.senderName) || lookupParticipantName(senderIdentity);
  const storedQuotedParticipantName =
    cleanParticipantName(metadata.quotedParticipantName) ||
    cleanParticipantName(metadata.quotedSenderName) ||
    lookupParticipantName(quotedKey?.participant);
  if (storedSenderName) rememberParticipantName(senderIdentity, storedSenderName);
  if (storedQuotedParticipantName && quotedKey?.participant) {
    rememberParticipantName(quotedKey.participant, storedQuotedParticipantName);
  }
  const stmt = getHistoryDb().prepare(
    `INSERT INTO messages (gid, role, sender, text, quotedText, imageDesc,
                               messageRemoteJid, messageId, messageParticipant, messageFromMe, messageKeyJson,
                               quotedRemoteJid, quotedId, quotedParticipant, quotedKeyJson,
                               senderName, quotedParticipantName,
                               toolCallId, toolCallJson, toolReasoningContent,
                               timestamp)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  stmt.run(
    gid,
    role || 'user',
    String(sender || '').replace(/@.*$/, ''),
    text,
    quotedText || null,
    imageDesc || null,
    messageKey?.remoteJid || null,
    messageKey?.id || null,
    messageKey?.participant || null,
    messageKey?.fromMe ? 1 : 0,
    safeJson(messageKey),
    quotedKey?.remoteJid || null,
    quotedKey?.id || null,
    quotedKey?.participant || null,
    safeJson(quotedKey),
    storedSenderName || null,
    storedQuotedParticipantName || null,
    metadata.toolCallId || null,
    safeJson(metadata.toolCallJson),
    metadata.toolReasoningContent || null,
    messageTimestamp(metadata)
  );
}

function addBotMessage(gid, text, metadata = {}) {
  addMessageToHistory(gid, 'bot', text, null, null, 'bot', metadata);
}

function formatToolParams(params) {
  if (!params || (typeof params === 'object' && Object.keys(params).length === 0)) {
    return null;
  }
  if (typeof params === 'string') return params.substring(0, 500);
  try {
    return JSON.stringify(params).substring(0, 500);
  } catch {
    return String(params).substring(0, 500);
  }
}

function parseToolHistoryPayload(value) {
  const payload = parseJsonObject(value, null);
  if (!payload || !Object.prototype.hasOwnProperty.call(payload, 'result')) {
    return null;
  }
  return {
    params: payload.params ?? null,
    result: String(payload.result ?? '')
  };
}

function buildToolHistoryPayload(params, result) {
  return safeJson({
    params: params ?? {},
    result: String(result ?? '')
  });
}

function getToolMessageParamsText(m) {
  const payload = parseToolHistoryPayload(m?.quotedText);
  if (payload) return formatToolParams(payload.params);
  return m?.quotedText || null;
}

function getToolMessageResultText(m) {
  const payload = parseToolHistoryPayload(m?.quotedText);
  return payload ? payload.result : null;
}

function isToolCallMessage(m) {
  return m.role === 'tool' && m.sender === 'tool';
}

function isToolResultMessage(m) {
  return m.role === 'tool-result' || (m.role === 'tool' && m.sender === 'tool-result');
}

function addToolResult(gid, toolName, result, params, metadata = {}) {
  if (!gid) return;
  const resultText = String(result ?? '');
  addMessageToHistory(
    gid,
    'tool',
    toolName,
    buildToolHistoryPayload(params, resultText),
    null,
    'tool',
    metadata
  );
}

function editLastMessageFromSender(gid, sender, newText, messageKey) {
  const cleanSender = sender.replace(/@.*$/, '');
  const normalizedKey = normalizeMessageKey(messageKey);
  if (normalizedKey?.id) {
    const exactRow = getHistoryDb()
      .prepare(
        `SELECT id
                 FROM messages
                 WHERE gid = ?
                   AND messageId = ?
                   AND coalesce(messageRemoteJid, '') = coalesce(?, '')
                   AND coalesce(messageParticipant, '') = coalesce(?, '')
                 ORDER BY timestamp DESC
                     LIMIT 1`
      )
      .get(
        gid,
        normalizedKey.id,
        normalizedKey.remoteJid || null,
        normalizedKey.participant || null
      );
    if (exactRow) {
      getHistoryDb().prepare('UPDATE messages SET text = ? WHERE id = ?').run(newText, exactRow.id);
      return true;
    }
  }
  const row = getHistoryDb()
    .prepare('SELECT id FROM messages WHERE gid = ? AND sender = ? ORDER BY timestamp DESC LIMIT 1')
    .get(gid, cleanSender);
  if (row) {
    getHistoryDb().prepare('UPDATE messages SET text = ? WHERE id = ?').run(newText, row.id);
    return true;
  }
  return false;
}

function normalizeContextHistoryLimit(limit) {
  if (limit === null || limit === false) return null;
  const parsed = Number.parseInt(limit, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return CONTEXT_MESSAGE_LIMIT;
  return Math.min(parsed, CONTEXT_MESSAGE_LIMIT);
}

function normalizeExcludedContextToolNames(value) {
  if (value === false || value === null) return [];
  if (Array.isArray(value)) {
    return [...new Set(value.map((name) => String(name || '').trim()).filter(Boolean))];
  }
  return DEFAULT_CONTEXT_EXCLUDED_TOOL_NAMES;
}

function getMessageHistory(gid, options = {}) {
  const activeStart = getActiveChatSessionStart(gid);
  const since = activeStart || Date.now() - HISTORY_HOURS * 60 * 60 * 1000;
  const includeTools = options.includeTools !== false && options.include_tools !== false;
  const limit = normalizeContextHistoryLimit(options.limit);
  const conditions = ['gid = ?', 'timestamp >= ?'];
  const params = [gid, since];
  if (!includeTools) {
    conditions.push("role NOT IN ('tool', 'tool-result')");
  } else {
    const excludedTools = normalizeExcludedContextToolNames(options.excludeContextTools);
    if (excludedTools.length > 0) {
      conditions.push(
        `(role NOT IN ('tool', 'tool-result') OR (role = 'tool' AND sender = 'tool' AND text NOT IN (${excludedTools.map(() => '?').join(', ')})))`
      );
      params.push(...excludedTools);
    }
  }
  const selectSql = `SELECT id,
                              gid,
                              role,
                              sender,
                              text,
                              quotedText,
                              imageDesc,
                              messageRemoteJid,
                              messageId,
                              messageParticipant,
                              messageFromMe,
                              senderName,
                              quotedRemoteJid,
                              quotedId,
                              quotedParticipant,
                              quotedParticipantName,
                              toolCallId,
                              toolCallJson,
                              toolReasoningContent, timestamp
                       FROM messages
                       WHERE ${conditions.join(' AND ')}`;
  if (limit === null) {
    return getHistoryDb()
      .prepare(`${selectSql} ORDER BY timestamp ASC, id ASC`)
      .all(...params);
  }
  const recentSince = Math.max(since, Date.now() - CONTEXT_RECENT_MS);
  const recentRows = getHistoryDb()
    .prepare(`${selectSql} AND timestamp >= ? ORDER BY timestamp ASC, id ASC`)
    .all(...params, recentSince);
  if (recentRows.length >= limit) return recentRows;
  return getHistoryDb()
    .prepare(
      `SELECT *
             FROM (${selectSql} ORDER BY timestamp DESC, id DESC LIMIT ?)
             ORDER BY timestamp ASC, id ASC`
    )
    .all(...params, limit);
}

function getActiveChatSession(chatKey) {
  if (!getHistoryDb() || !chatKey) return null;
  return (
    getHistoryDb()
      .prepare(
        `SELECT b.id, b.chatKey, b.label, b.startedAt, b.createdAt, b.createdBy
                 FROM chat_session_state s
                          JOIN chat_session_boundaries b
                               ON b.id = s.activeBoundaryId
                                   AND b.chatKey = s.chatKey
                 WHERE s.chatKey = ?`
      )
      .get(normalizeScope(chatKey)) || null
  );
}

function getActiveChatSessionStart(chatKey) {
  return getActiveChatSession(chatKey)?.startedAt || null;
}

function listChatSessions(chatKey, limit = 20) {
  if (!getHistoryDb() || !chatKey) return [];
  const active = getActiveChatSession(chatKey);
  return getHistoryDb()
    .prepare(
      `SELECT id, chatKey, label, startedAt, createdAt, createdBy
             FROM chat_session_boundaries
             WHERE chatKey = ?
             ORDER BY startedAt DESC, id DESC LIMIT ?`
    )
    .all(normalizeScope(chatKey), Math.min(Math.max(Number(limit) || 20, 1), 100))
    .map((row) => ({
      ...row,
      active: active?.id === row.id
    }));
}

function setActiveChatSession(chatKey, boundaryId) {
  if (!getHistoryDb() || !chatKey || !boundaryId) return null;
  const normalizedKey = normalizeScope(chatKey);
  const boundary = getHistoryDb()
    .prepare(
      `SELECT id, chatKey, label, startedAt, createdAt, createdBy
             FROM chat_session_boundaries
             WHERE chatKey = ?
               AND id = ?`
    )
    .get(normalizedKey, Number(boundaryId));
  if (!boundary) return null;
  getHistoryDb()
    .prepare(
      `INSERT INTO chat_session_state (chatKey, activeBoundaryId, updatedAt)
             VALUES (?, ?, ?) ON CONFLICT(chatKey) DO
            UPDATE SET
                activeBoundaryId = excluded.activeBoundaryId,
                updatedAt = excluded.updatedAt`
    )
    .run(normalizedKey, boundary.id, Date.now());
  return { ...boundary, active: true };
}

function clearActiveChatSession(chatKey) {
  if (!getHistoryDb() || !chatKey) return false;
  const result = getHistoryDb()
    .prepare('DELETE FROM chat_session_state WHERE chatKey = ?')
    .run(normalizeScope(chatKey));
  return result.changes > 0;
}

function createChatSessionBoundary(chatKey, options = {}) {
  if (!getHistoryDb() || !chatKey) {
    return null;
  }
  const normalizedKey = normalizeScope(chatKey);
  const now = Date.now();
  const startedAt = normalizeTimestampMs(options.startedAt) || now;
  const countRow = getHistoryDb()
    .prepare('SELECT count(*) AS count FROM chat_session_boundaries WHERE chatKey = ?')
    .get(normalizedKey);
  const label = String(options.label || '').trim() || `Session ${Number(countRow?.count || 0) + 1}`;
  const createdBy = options.createdBy ? String(options.createdBy).replace(/@.*$/, '') : null;
  const create = getHistoryDb().transaction(() => {
    const result = getHistoryDb()
      .prepare(
        `INSERT INTO chat_session_boundaries
                     (chatKey, label, startedAt, createdAt, createdBy)
                 VALUES (?, ?, ?, ?, ?)`
      )
      .run(normalizedKey, label, startedAt, now, createdBy);
    return setActiveChatSession(normalizedKey, result.lastInsertRowid);
  });
  return create();
}

function clampHistoryLimit(limit) {
  const parsed = Number.parseInt(limit, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return CONTEXT_MESSAGE_LIMIT;
  return Math.min(parsed, 200);
}

const SEARCH_TEXT_FOLDS = [
  ['İ', 'i'],
  ['I', 'i'],
  ['ı', 'i'],
  ['Ə', 'e'],
  ['ə', 'e'],
  ['Ğ', 'g'],
  ['ğ', 'g'],
  ['Ü', 'u'],
  ['ü', 'u'],
  ['Ö', 'o'],
  ['ö', 'o'],
  ['Ş', 's'],
  ['ş', 's'],
  ['Ç', 'c'],
  ['ç', 'c']
];

function normalizeSearchText(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[Iı]/g, 'i')
    .replace(/[Əə]/g, 'e')
    .toLowerCase();
}

function normalizedSearchSqlExpression(column) {
  const folded = SEARCH_TEXT_FOLDS.reduce(
    (expr, [from, to]) => `replace(${expr}, '${from}', '${to}')`,
    column
  );
  return `lower(${folded})`;
}

function tokenizeSearchQueryPart(part) {
  return [
    ...new Set(
      normalizeSearchText(part)
        .match(/#?[a-z0-9]+/g)
        ?.map((word) => word.replace(/^#/, ''))
        .filter(Boolean) || []
    )
  ];
}

function parseSearchQueryBranches(query) {
  const branches = String(query || '')
    .split(/\s+\bOR\b\s+/i)
    .map(tokenizeSearchQueryPart)
    .filter((words) => words.length > 0);
  if (branches.length > 0) return branches;
  const words = tokenizeSearchQueryPart(query);
  return words.length > 0 ? [words] : [];
}

function getMessagesForLlmHistoryTool(gid, options = {}) {
  const limit = clampHistoryLimit(options.limit);
  const query = String(options.query || '').trim();
  const senderFilter = String(options.sender || '').trim();
  const includeTools = !!options.include_tools;
  const activeStart = options.ignore_session_boundary ? null : getActiveChatSessionStart(gid);

  const conditions = ['gid = ?'];
  const params = [gid];

  if (activeStart) {
    conditions.push('timestamp >= ?');
    params.push(activeStart);
  }

  if (!includeTools) {
    conditions.push("role NOT IN ('tool', 'tool-result')");
  }

  if (query) {
    const columnClauses = [
      normalizedSearchSqlExpression('text'),
      normalizedSearchSqlExpression("coalesce(quotedText, '')"),
      normalizedSearchSqlExpression("coalesce(imageDesc, '')"),
      normalizedSearchSqlExpression('sender'),
      normalizedSearchSqlExpression("coalesce(senderName, '')"),
      normalizedSearchSqlExpression("coalesce(messageId, '')"),
      normalizedSearchSqlExpression("coalesce(quotedId, '')")
    ];
    const branchGroups = [];
    for (const words of parseSearchQueryBranches(query)) {
      const wordGroups = [];
      for (const word of words) {
        const likes = columnClauses.map((col) => `${col} LIKE ?`).join(' OR ');
        wordGroups.push(`(${likes})`);
        for (let i = 0; i < columnClauses.length; i++) {
          params.push(`%${word}%`);
        }
      }
      branchGroups.push(`(${wordGroups.join(' AND ')})`);
    }
    if (branchGroups.length > 0) conditions.push(`(${branchGroups.join(' OR ')})`);
  }

  if (senderFilter) {
    const cleanSender = senderFilter.replace(/@.*$/, '').toLowerCase();
    conditions.push("(lower(sender) LIKE ? OR lower(coalesce(senderName, '')) LIKE ?)");
    params.push(`%${cleanSender}%`, `%${senderFilter.toLowerCase()}%`);
  }

  const hours = Number.isFinite(options.hours) ? Math.max(1, options.hours) : null;
  if (hours !== null) {
    conditions.push('timestamp > ?');
    params.push(Date.now() - hours * 60 * 60 * 1000);
  }

  const beforeTs = Number.isFinite(options.before_timestamp) ? options.before_timestamp : null;
  if (beforeTs !== null) {
    conditions.push('timestamp <= ?');
    params.push(beforeTs);
  }

  const afterTs = Number.isFinite(options.after_timestamp) ? options.after_timestamp : null;
  if (afterTs !== null) {
    conditions.push('timestamp >= ?');
    params.push(afterTs);
  }

  params.push(limit);

  const rows = getHistoryDb()
    .prepare(
      `SELECT id,
                    gid,
                    role,
                    sender,
                    text,
                    quotedText,
                    imageDesc,
                    messageRemoteJid,
                    messageId,
                    messageParticipant,
                    messageFromMe,
                    senderName,
                    quotedRemoteJid,
                    quotedId,
                    quotedParticipant,
                    quotedParticipantName,
                    timestamp
             FROM messages
             WHERE ${conditions.join(' AND ')}
             ORDER BY timestamp DESC, id DESC
                 LIMIT ?`
    )
    .all(...params);
  return rows.reverse();
}

function addSentImageSource(chatKey, source, query, createdAt = Date.now()) {
  if (!source) return;
  try {
    getHistoryDb()
      .prepare(
        'INSERT INTO sent_image_sources (chatKey, source, query, createdAt) VALUES (?, ?, ?, ?)'
      )
      .run(chatKey, source, query || null, Math.trunc(createdAt));
  } catch {}
}

function getSentImageSources(chatKey) {
  try {
    const activeStart = getActiveChatSessionStart(chatKey);
    if (activeStart) {
      return getHistoryDb()
        .prepare(
          'SELECT source FROM sent_image_sources WHERE chatKey = ? AND createdAt >= ? ORDER BY createdAt DESC'
        )
        .all(chatKey, activeStart)
        .map((row) => row.source);
    }
    return getHistoryDb()
      .prepare('SELECT source FROM sent_image_sources WHERE chatKey = ? ORDER BY createdAt DESC')
      .all(chatKey)
      .map((row) => row.source);
  } catch {
    return [];
  }
}

function normalizeScope(scope) {
  const raw = String(scope || '').trim();
  return raw || 'global';
}

function saveAgentMemory(scope, content, options = {}) {
  if (!getHistoryDb() || !content) return null;
  const now = Date.now();
  const category = String(options.category || 'general').trim() || 'general';
  const createdBy = options.createdBy ? String(options.createdBy).replace(/@.*$/, '') : null;
  const result = getHistoryDb()
    .prepare(
      `INSERT INTO agent_memories (scope, category, content, createdBy, createdAt, updatedAt)
             VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(normalizeScope(scope), category, String(content).trim(), createdBy, now, now);
  return {
    id: result.lastInsertRowid,
    scope: normalizeScope(scope),
    category,
    content: String(content).trim(),
    createdBy,
    createdAt: now,
    updatedAt: now
  };
}

function getAgentMemory(scope, id) {
  if (!getHistoryDb()) return null;
  const memoryId = Number(id);
  if (!Number.isFinite(memoryId)) return null;
  const row = getHistoryDb()
    .prepare(
      `SELECT id,
                    scope,
                    category,
                    content,
                    createdBy,
                    createdAt,
                    updatedAt,
                    lastUsedAt
             FROM agent_memories
             WHERE id = ?
               AND scope IN ('global', ?)`
    )
    .get(memoryId, normalizeScope(scope));
  if (row) {
    getHistoryDb()
      .prepare('UPDATE agent_memories SET lastUsedAt = ? WHERE id = ?')
      .run(Date.now(), row.id);
  }
  return row || null;
}

function updateAgentMemory(scope, id, updates = {}) {
  if (!getHistoryDb()) return null;
  const existing = getAgentMemory(scope, id);
  if (!existing) return null;
  const content =
    updates.content === undefined ? existing.content : String(updates.content || '').trim();
  if (!content) return null;
  const category =
    updates.category === undefined
      ? existing.category
      : String(updates.category || '').trim() || 'general';
  const nextScope = updates.scope === undefined ? existing.scope : normalizeScope(updates.scope);
  const now = Date.now();
  getHistoryDb()
    .prepare(
      `UPDATE agent_memories
             SET scope     = ?,
                 category  = ?,
                 content   = ?,
                 updatedAt = ?
             WHERE id = ?
               AND scope IN ('global', ?)`
    )
    .run(nextScope, category, content, now, existing.id, normalizeScope(scope));
  return getAgentMemory(nextScope === 'global' ? scope : nextScope, existing.id);
}

function deleteAgentMemory(scope, id) {
  if (!getHistoryDb()) return false;
  const memoryId = Number(id);
  if (!Number.isFinite(memoryId)) return false;
  const result = getHistoryDb()
    .prepare("DELETE FROM agent_memories WHERE id = ? AND scope IN ('global', ?)")
    .run(memoryId, normalizeScope(scope));
  return result.changes > 0;
}

function searchAgentMemories(scope, query = '', options = {}) {
  if (!getHistoryDb()) return [];
  const limit = Math.min(
    Math.max(Number.parseInt(options.limit, 10) || AGENT_CONTEXT_LIMIT, 1),
    50
  );
  const normalizedScope = normalizeScope(scope);
  const conditions = ["scope IN ('global', ?)"];
  const params = [normalizedScope];
  const activeStart = options.ignore_session_boundary
    ? null
    : getActiveChatSessionStart(normalizedScope);
  if (activeStart) {
    conditions.push("(scope = 'global' OR updatedAt >= ?)");
    params.push(activeStart);
  }
  const trimmedQuery = String(query || '')
    .trim()
    .toLowerCase();

  if (options.category) {
    conditions.push('category = ?');
    params.push(String(options.category).trim());
  }
  if (trimmedQuery) {
    const like = `%${trimmedQuery}%`;
    conditions.push('(lower(content) LIKE ? OR lower(category) LIKE ?)');
    params.push(like, like);
  }

  params.push(limit);
  const rows = getHistoryDb()
    .prepare(
      `SELECT id,
                    scope,
                    category,
                    content,
                    createdBy,
                    createdAt,
                    updatedAt,
                    lastUsedAt
             FROM agent_memories
             WHERE ${conditions.join(' AND ')}
             ORDER BY updatedAt DESC, id DESC LIMIT ?`
    )
    .all(...params);
  if (rows.length > 0) {
    const now = Date.now();
    const update = getHistoryDb().prepare('UPDATE agent_memories SET lastUsedAt = ? WHERE id = ?');
    for (const row of rows) update.run(now, row.id);
  }
  return rows.reverse();
}

function normalizeFactDirectionKind(kind) {
  const raw = String(kind || '')
    .trim()
    .toLowerCase();
  return raw === 'direction' || raw === 'instruction' || raw === 'rule' ? 'direction' : 'fact';
}

function normalizeFactDirectionStatus(status) {
  const raw = String(status || '')
    .trim()
    .toLowerCase();
  if (raw === 'inactive' || raw === 'deleted') return raw;
  return 'active';
}

function saveAgentFactDirection(scope, content, options = {}) {
  if (!getHistoryDb() || !content) return null;
  const now = Date.now();
  const normalizedScope = normalizeScope(scope);
  const kind = normalizeFactDirectionKind(options.kind);
  const createdBy = options.createdBy ? String(options.createdBy).replace(/@.*$/, '') : null;
  const result = getHistoryDb()
    .prepare(
      `INSERT INTO agent_fact_directions
                 (scope, kind, content, status, createdBy, createdAt, updatedAt)
             VALUES (?, ?, ?, 'active', ?, ?, ?)`
    )
    .run(normalizedScope, kind, String(content).trim(), createdBy, now, now);
  return getAgentFactDirection(normalizedScope, result.lastInsertRowid);
}

function getAgentFactDirection(scope, id, options = {}) {
  if (!getHistoryDb()) return null;
  const rowId = Number(id);
  if (!Number.isFinite(rowId)) return null;
  const conditions = ['id = ?', "scope IN ('global', ?)"];
  const params = [rowId, normalizeScope(scope)];
  if (!options.includeDeleted) {
    conditions.push("status != 'deleted'");
  }
  const row = getHistoryDb()
    .prepare(
      `SELECT id,
                    scope,
                    kind,
                    content,
                    status,
                    createdBy,
                    createdAt,
                    updatedAt,
                    deletedAt
             FROM agent_fact_directions
             WHERE ${conditions.join(' AND ')}`
    )
    .get(...params);
  return row || null;
}

function updateAgentFactDirection(scope, id, updates = {}) {
  if (!getHistoryDb()) return null;
  const existing = getAgentFactDirection(scope, id);
  if (!existing) return null;
  const content =
    updates.content === undefined ? existing.content : String(updates.content || '').trim();
  if (!content) return null;
  const kind =
    updates.kind === undefined ? existing.kind : normalizeFactDirectionKind(updates.kind);
  const nextScope = updates.scope === undefined ? existing.scope : normalizeScope(updates.scope);
  const status =
    updates.status === undefined ? existing.status : normalizeFactDirectionStatus(updates.status);
  const now = Date.now();
  const deletedAt = status === 'deleted' ? existing.deletedAt || now : null;
  getHistoryDb()
    .prepare(
      `UPDATE agent_fact_directions
             SET scope     = ?,
                 kind      = ?,
                 content   = ?,
                 status    = ?,
                 updatedAt = ?,
                 deletedAt = ?
             WHERE id = ?
               AND scope IN ('global', ?)`
    )
    .run(nextScope, kind, content, status, now, deletedAt, existing.id, normalizeScope(scope));
  return getAgentFactDirection(nextScope === 'global' ? scope : nextScope, existing.id, {
    includeDeleted: status === 'deleted'
  });
}

function setAgentFactDirectionActive(scope, id, active) {
  return updateAgentFactDirection(scope, id, {
    status: active ? 'active' : 'inactive'
  });
}

function deleteAgentFactDirection(scope, id) {
  const deleted = updateAgentFactDirection(scope, id, { status: 'deleted' });
  return !!deleted && deleted.status === 'deleted';
}

function listAgentFactDirections(scope, options = {}) {
  if (!getHistoryDb()) return [];
  const conditions = [];
  const params = [];
  if (!options.allScopes) {
    const normalizedScope = normalizeScope(scope);
    conditions.push("scope IN ('global', ?)");
    params.push(normalizedScope);
  }
  if (options.kind) {
    conditions.push('kind = ?');
    params.push(normalizeFactDirectionKind(options.kind));
  }
  if (!options.includeInactive) {
    conditions.push("status = 'active'");
  } else if (!options.includeDeleted) {
    conditions.push("status != 'deleted'");
  }
  const limit = options.limit ? Math.min(Math.max(Number(options.limit) || 100, 1), 500) : null;
  if (limit) params.push(limit);
  const sql = `SELECT id,
                        scope,
                        kind,
                        content,
                        status,
                        createdBy,
                        createdAt,
                        updatedAt,
                        deletedAt
                 FROM agent_fact_directions ${conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''}
                 ORDER BY scope ASC, kind ASC, updatedAt ASC, id ASC ${limit ? ' LIMIT ?' : ''}`;
  return getHistoryDb()
    .prepare(sql)
    .all(...params);
}

function listAgentSkills(options = {}) {
  if (!getHistoryDb()) return [];
  const includeDisabled = !!options.includeDisabled;
  const rows = getHistoryDb()
    .prepare(
      `SELECT name,
                    description,
                    instructions,
                    toolHints,
                    scope,
                    enabled,
                    createdAt,
                    updatedAt
             FROM agent_skills
             WHERE (? = 1 OR enabled = 1)
             ORDER BY name ASC`
    )
    .all(includeDisabled ? 1 : 0);
  return rows.map((row) => ({ ...row, enabled: !!row.enabled }));
}

function getAgentSkill(name) {
  if (!getHistoryDb() || !name) return null;
  const row = getHistoryDb()
    .prepare(
      `SELECT name,
                    description,
                    instructions,
                    toolHints,
                    scope,
                    enabled,
                    createdAt,
                    updatedAt
             FROM agent_skills
             WHERE name = ?`
    )
    .get(String(name).trim());
  return row ? { ...row, enabled: !!row.enabled } : null;
}

function upsertAgentSkill(skill) {
  if (!getHistoryDb() || !skill?.name || !skill?.instructions) return null;
  const now = Date.now();
  const name = String(skill.name)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .substring(0, 80);
  if (!name) return null;
  const description = String(skill.description || '').trim() || name;
  const instructions = String(skill.instructions).trim();
  const toolHints = skill.toolHints ? String(skill.toolHints).trim() : null;
  const scope = normalizeScope(skill.scope);
  const enabled = skill.enabled === false ? 0 : 1;
  getHistoryDb()
    .prepare(
      `INSERT INTO agent_skills (name, description, instructions, toolHints, scope, enabled, createdAt, updatedAt)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(name) DO
            UPDATE SET description = excluded.description,
                instructions = excluded.instructions,
                toolHints = excluded.toolHints,
                scope = excluded.scope,
                enabled = excluded.enabled,
                updatedAt = excluded.updatedAt`
    )
    .run(name, description, instructions, toolHints, scope, enabled, now, now);
  return getAgentSkill(name);
}

function setAgentSkillEnabled(name, enabled) {
  if (!getHistoryDb() || !name) return null;
  const normalizedName = String(name).trim();
  const result = getHistoryDb()
    .prepare('UPDATE agent_skills SET enabled = ?, updatedAt = ? WHERE name = ?')
    .run(enabled ? 1 : 0, Date.now(), normalizedName);
  return result.changes > 0 ? getAgentSkill(normalizedName) : null;
}

function getRelevantAgentSkills(prompt, limit = 3) {
  return getLexicalRelevantPlaybooks(prompt, listAgentSkills(), limit);
}

function collectAgentMemories(scope, prompt = '') {
  if (!getHistoryDb()) return [];
  const matchedMemories = searchAgentMemories(scope, prompt, {
    limit: AGENT_CONTEXT_LIMIT
  });
  const recentMemories =
    matchedMemories.length >= AGENT_CONTEXT_LIMIT
      ? []
      : searchAgentMemories(scope, '', {
          limit: AGENT_CONTEXT_LIMIT - matchedMemories.length
        });
  const memoryIds = new Set();
  const memories = [];
  for (const memory of [...matchedMemories, ...recentMemories]) {
    if (memoryIds.has(memory.id)) continue;
    memoryIds.add(memory.id);
    memories.push(memory);
  }
  return memories;
}

function formatAgentContextBlock(factDirections, memories, skills) {
  const sections = [];
  if (factDirections.length > 0) {
    sections.push(
      'Always-active facts and directions:\n' +
        factDirections
          .map((item) => `- #${item.id} [${item.scope}/${item.kind}] ${item.content}`)
          .join('\n')
    );
  }
  if (memories.length > 0) {
    sections.push(
      'Relevant durable memory:\n' +
        memories
          .map((memory) => `- [${memory.scope}/${memory.category}] ${memory.content}`)
          .join('\n')
    );
  }
  if (skills.length > 0) {
    sections.push(
      'Reusable playbooks:\n' +
        skills
          .map((skill) => {
            const tools = skill.toolHints ? ` Tools: ${skill.toolHints}.` : '';
            return `- ${skill.name}: ${skill.instructions}${tools}`;
          })
          .join('\n')
    );
  }
  return sections.length > 0 ? `\n\n${sections.join('\n\n')}` : '';
}

function buildAgentContextBlock(scope, prompt = '') {
  if (!getHistoryDb()) return '';
  const factDirections = listAgentFactDirections(scope);
  const memories = collectAgentMemories(scope, prompt);
  const skills = getRelevantAgentSkills(prompt, 3);
  return formatAgentContextBlock(factDirections, memories, skills);
}

async function buildAgentContextBlockAsync(scope, prompt = '', options = {}) {
  if (!getHistoryDb()) return '';
  const factDirections = listAgentFactDirections(scope);
  const memories = collectAgentMemories(scope, prompt);
  const skills = await selectRelevantPlaybooks(
    prompt,
    listAgentSkills(),
    options.playbookRouter || {}
  );
  return formatAgentContextBlock(factDirections, memories, skills);
}

const BAKU_OFFSET_MS = 4 * 60 * 60 * 1000;

/** Moves a timestamp forward to the next Monday-Friday (Asia/Baku, no DST) at the same clock time. */
function skipWeekend(ms) {
  let value = ms;
  for (let i = 0; i < 3; i++) {
    const day = new Date(value + BAKU_OFFSET_MS).getUTCDay();
    if (day !== 0 && day !== 6) break;
    value += 24 * 60 * 60 * 1000;
  }
  return value;
}

function normalizeScheduledRecurrence(options = {}) {
  const recurrenceIntervalSeconds = Number(
    options.recurrenceIntervalSeconds || options.intervalSeconds || options.interval_seconds
  );
  const recurrenceLimit = Number(options.recurrenceLimit || options.repeatLimit);
  const recurrenceUntil = Number(options.recurrenceUntil || options.repeatUntil);
  return {
    recurrenceIntervalSeconds:
      Number.isFinite(recurrenceIntervalSeconds) && recurrenceIntervalSeconds > 0
        ? Math.trunc(recurrenceIntervalSeconds)
        : null,
    recurrenceLimit:
      Number.isFinite(recurrenceLimit) && recurrenceLimit > 0 ? Math.trunc(recurrenceLimit) : null,
    recurrenceUntil:
      Number.isFinite(recurrenceUntil) && recurrenceUntil > 0 ? Math.trunc(recurrenceUntil) : null,
    recurrenceWeekdaysOnly: options.weekdaysOnly ? 1 : 0
  };
}

function createScheduledJob(chatKey, type, message, fireAt, sender = '', options = {}) {
  if (!getHistoryDb() || !chatKey || !message || !Number.isFinite(fireAt)) return null;
  const now = Date.now();
  const normalizedType = String(type || 'message').trim() || 'message';
  const recurrence = normalizeScheduledRecurrence(options);
  const result = getHistoryDb()
    .prepare(
      `INSERT INTO scheduled_jobs
             (chatKey, type, message, sender, fireAt, status, createdAt, updatedAt,
              recurrenceIntervalSeconds, recurrenceCount, recurrenceLimit, recurrenceUntil,
              recurrenceWeekdaysOnly)
             VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, 0, ?, ?, ?)`
    )
    .run(
      normalizeScope(chatKey),
      normalizedType,
      String(message).trim(),
      sender ? String(sender).replace(/@.*$/, '') : null,
      Math.trunc(fireAt),
      now,
      now,
      recurrence.recurrenceIntervalSeconds,
      recurrence.recurrenceLimit,
      recurrence.recurrenceUntil,
      recurrence.recurrenceWeekdaysOnly
    );
  return getScheduledJob(result.lastInsertRowid);
}

function getLlmContinuationRun(id) {
  if (!getHistoryDb() || !id) return null;
  return (
    getHistoryDb()
      .prepare(
        `SELECT id,
                        gid,
                        targetJid,
                        prompt,
                        temperature,
                        source,
                        status,
                        attempts,
                        createdAt,
                        updatedAt,
                        completedAt,
                        failure
                 FROM llm_continuation_runs
                 WHERE id = ?`
      )
      .get(Number(id)) || null
  );
}

function createLlmContinuationRun({ gid, targetJid, prompt, temperature = 0.4, source = '' }) {
  if (!getHistoryDb() || !gid || !targetJid || !prompt) return null;
  const now = Date.now();
  const result = getHistoryDb()
    .prepare(
      `INSERT INTO llm_continuation_runs
             (gid, targetJid, prompt, temperature, source, status, attempts, createdAt, updatedAt)
             VALUES (?, ?, ?, ?, ?, 'running', 1, ?, ?)`
    )
    .run(
      normalizeScope(gid),
      String(targetJid),
      String(prompt),
      Number.isFinite(temperature) ? temperature : 0.4,
      source ? String(source).slice(0, 120) : null,
      now,
      now
    );
  return getLlmContinuationRun(result.lastInsertRowid);
}

function claimLlmContinuationRun(id) {
  if (!getHistoryDb() || !id) return null;
  const now = Date.now();
  const result = getHistoryDb()
    .prepare(
      `UPDATE llm_continuation_runs
             SET status    = 'running',
                 attempts  = attempts + 1,
                 updatedAt = ?,
                 failure   = NULL
             WHERE id = ?
               AND status IN ('pending', 'running')`
    )
    .run(now, Number(id));
  return result.changes > 0 ? getLlmContinuationRun(id) : null;
}

function completeLlmContinuationRun(id) {
  if (!getHistoryDb() || !id) return false;
  const now = Date.now();
  const result = getHistoryDb()
    .prepare(
      `UPDATE llm_continuation_runs
             SET status      = 'completed',
                 updatedAt   = ?,
                 completedAt = ?,
                 failure     = NULL
             WHERE id = ?`
    )
    .run(now, now, Number(id));
  return result.changes > 0;
}

function failLlmContinuationRun(id, failure) {
  if (!getHistoryDb() || !id) return false;
  const now = Date.now();
  const result = getHistoryDb()
    .prepare(
      `UPDATE llm_continuation_runs
             SET status    = 'failed',
                 updatedAt = ?,
                 failure   = ?
             WHERE id = ?`
    )
    .run(now, String(failure || 'unknown failure').slice(0, 1000), Number(id));
  return result.changes > 0;
}

function listRecoverableLlmContinuationRuns(options = {}) {
  if (!getHistoryDb()) return [];
  const before = Number.isFinite(options.before) ? options.before : Date.now();
  const since = Number.isFinite(options.since) ? options.since : 0;
  const limit = Math.min(Math.max(Number(options.limit) || 10, 1), 100);
  return getHistoryDb()
    .prepare(
      `SELECT id,
                    gid,
                    targetJid,
                    prompt,
                    temperature,
                    source,
                    status,
                    attempts,
                    createdAt,
                    updatedAt,
                    completedAt,
                    failure
             FROM llm_continuation_runs
             WHERE status IN ('pending', 'running')
               AND updatedAt < ?
               AND createdAt >= ?
             ORDER BY updatedAt ASC, id ASC LIMIT ?`
    )
    .all(before, since, limit);
}

function getScheduledJob(id) {
  if (!getHistoryDb() || !id) return null;
  return getHistoryDb()
    .prepare(
      `SELECT id,
                    chatKey,
                    type,
                    message,
                    sender,
                    fireAt,
                    status,
                    createdAt,
                    updatedAt,
                    deliveredAt,
                    failure,
                    recurrenceIntervalSeconds,
                    recurrenceCount,
                    recurrenceLimit,
                    recurrenceUntil,
                    recurrenceWeekdaysOnly
             FROM scheduled_jobs
             WHERE id = ?`
    )
    .get(id);
}

function listScheduledJobs(chatKey, options = {}) {
  if (!getHistoryDb()) return [];
  const limit = Math.min(Math.max(Number.parseInt(options.limit, 10) || 20, 1), 100);
  const status = String(options.status || 'pending').trim();
  if (!chatKey || options.allChats) {
    return getHistoryDb()
      .prepare(
        `SELECT id,
                        chatKey,
                        type,
                        message,
                        sender,
                        fireAt,
                        status,
                        createdAt,
                        updatedAt,
                        deliveredAt,
                        failure,
                        recurrenceIntervalSeconds,
                        recurrenceCount,
                        recurrenceLimit,
                        recurrenceUntil,
                        recurrenceWeekdaysOnly
                 FROM scheduled_jobs
                 WHERE (? = 'all' OR status = ?)
                 ORDER BY fireAt ASC, id ASC LIMIT ?`
      )
      .all(status, status, limit);
  }
  return getHistoryDb()
    .prepare(
      `SELECT id,
                    chatKey,
                    type,
                    message,
                    sender,
                    fireAt,
                    status,
                    createdAt,
                    updatedAt,
                    deliveredAt,
                    failure,
                    recurrenceIntervalSeconds,
                    recurrenceCount,
                    recurrenceLimit,
                    recurrenceUntil,
                    recurrenceWeekdaysOnly
             FROM scheduled_jobs
             WHERE chatKey = ?
               AND (? = 'all' OR status = ?)
             ORDER BY fireAt ASC, id ASC LIMIT ?`
    )
    .all(normalizeScope(chatKey), status, status, limit);
}

function getDueScheduledJobs(now = Date.now(), limit = 25) {
  if (!getHistoryDb()) return [];
  return getHistoryDb()
    .prepare(
      `SELECT id,
                    chatKey,
                    type,
                    message,
                    sender,
                    fireAt,
                    status,
                    createdAt,
                    updatedAt,
                    deliveredAt,
                    failure,
                    recurrenceIntervalSeconds,
                    recurrenceCount,
                    recurrenceLimit,
                    recurrenceUntil,
                    recurrenceWeekdaysOnly
             FROM scheduled_jobs
             WHERE status = 'pending'
               AND fireAt <= ?
             ORDER BY fireAt ASC, id ASC LIMIT ?`
    )
    .all(now, limit);
}

function claimScheduledJob(id) {
  if (!getHistoryDb() || !id) return false;
  const result = getHistoryDb()
    .prepare(
      "UPDATE scheduled_jobs SET status = 'sending', updatedAt = ? WHERE id = ? AND status = 'pending'"
    )
    .run(Date.now(), id);
  return result.changes > 0;
}

function getNextRecurringFireAt(job, now = Date.now()) {
  const intervalSeconds = Number(job?.recurrenceIntervalSeconds);
  if (!Number.isFinite(intervalSeconds) || intervalSeconds <= 0) return null;
  const nextRunCount = Number(job.recurrenceCount || 0) + 1;
  const recurrenceLimit = Number(job.recurrenceLimit);
  if (Number.isFinite(recurrenceLimit) && recurrenceLimit > 0 && nextRunCount >= recurrenceLimit) {
    return null;
  }
  const intervalMs = Math.trunc(intervalSeconds) * 1000;
  let nextFireAt = Number(job.fireAt) + intervalMs;
  if (!Number.isFinite(nextFireAt)) return null;
  while (nextFireAt <= now) {
    nextFireAt += intervalMs;
  }
  if (job.recurrenceWeekdaysOnly) nextFireAt = skipWeekend(nextFireAt);
  const recurrenceUntil = Number(job.recurrenceUntil);
  if (Number.isFinite(recurrenceUntil) && recurrenceUntil > 0 && nextFireAt > recurrenceUntil) {
    return null;
  }
  return Math.trunc(nextFireAt);
}

function markScheduledJobDelivered(id) {
  if (!getHistoryDb() || !id) return;
  const now = Date.now();
  const job = getScheduledJob(id);
  const nextFireAt = getNextRecurringFireAt(job, now);
  if (nextFireAt) {
    getHistoryDb()
      .prepare(
        `UPDATE scheduled_jobs
             SET status      = 'pending',
                 fireAt      = ?,
                 recurrenceCount = recurrenceCount + 1,
                 deliveredAt = ?,
                 updatedAt   = ?,
                 failure     = NULL
             WHERE id = ?`
      )
      .run(nextFireAt, now, now, id);
    return;
  }
  getHistoryDb()
    .prepare(
      "UPDATE scheduled_jobs SET status = 'delivered', deliveredAt = ?, updatedAt = ?, failure = NULL WHERE id = ?"
    )
    .run(now, now, id);
}

function markScheduledJobFailed(id, failure) {
  if (!getHistoryDb() || !id) return;
  getHistoryDb()
    .prepare("UPDATE scheduled_jobs SET status = 'failed', updatedAt = ?, failure = ? WHERE id = ?")
    .run(Date.now(), String(failure || '').substring(0, 500), id);
}

// A job is moved to 'sending' the moment it is claimed and only leaves that
// state once its (possibly long) LLM turn finishes. If the process crashes or
// restarts mid-run the row is stranded in 'sending' forever — getDueScheduledJobs
// only selects 'pending', so a recurring job silently stops firing. Reclaim any
// 'sending' job that has been stuck longer than maxAgeMs: requeue recurring jobs
// (so they fire again) and fail one-off jobs (their LLM run, if any, is recovered
// separately by the llm-continuation resumer).
function reclaimStaleScheduledJobs(maxAgeMs = 10 * 60 * 1000) {
  if (!getHistoryDb()) return 0;
  const parsedMaxAgeMs = Number(maxAgeMs);
  const cutoff = Date.now() - (Number.isFinite(parsedMaxAgeMs) ? parsedMaxAgeMs : 0);
  const stale = getHistoryDb()
    .prepare(
      "SELECT id, recurrenceIntervalSeconds FROM scheduled_jobs WHERE status = 'sending' AND updatedAt < ?"
    )
    .all(cutoff);
  if (stale.length === 0) return 0;
  const now = Date.now();
  const requeue = getHistoryDb().prepare(
    "UPDATE scheduled_jobs SET status = 'pending', fireAt = ?, updatedAt = ?, failure = NULL WHERE id = ?"
  );
  const fail = getHistoryDb().prepare(
    "UPDATE scheduled_jobs SET status = 'failed', updatedAt = ?, failure = ? WHERE id = ?"
  );
  let reclaimed = 0;
  for (const job of stale) {
    const interval = Number(job.recurrenceIntervalSeconds);
    if (Number.isFinite(interval) && interval > 0) {
      requeue.run(now, now, job.id);
    } else {
      fail.run(now, 'Stranded in sending state (process restart); marked failed', job.id);
    }
    reclaimed += 1;
  }
  return reclaimed;
}

function cancelScheduledJob(id, chatKey) {
  if (!getHistoryDb() || !id) return false;
  const result = getHistoryDb()
    .prepare(
      `UPDATE scheduled_jobs
             SET status    = 'cancelled',
                 updatedAt = ?
             WHERE id = ?
               AND status = 'pending'
               AND (? IS NULL OR chatKey = ?)`
    )
    .run(Date.now(), id, chatKey || null, chatKey ? normalizeScope(chatKey) : null);
  return result.changes > 0;
}

function rescheduleScheduledJob(id, chatKey, updates = {}) {
  if (!getHistoryDb() || !id || !chatKey) return null;
  const existing = getScheduledJob(id);
  if (!existing || existing.status !== 'pending' || existing.chatKey !== normalizeScope(chatKey)) {
    return null;
  }
  const fireAt = Number(updates.fireAt);
  if (!Number.isFinite(fireAt)) return null;
  const message =
    updates.message === undefined ? existing.message : String(updates.message || '').trim();
  if (!message) return null;
  const type =
    updates.type === undefined
      ? existing.type
      : String(updates.type || existing.type).trim() || existing.type;
  const now = Date.now();
  getHistoryDb()
    .prepare(
      `UPDATE scheduled_jobs
             SET type      = ?,
                 message   = ?,
                 fireAt    = ?,
                 updatedAt = ?,
                 failure   = NULL
             WHERE id = ?
               AND chatKey = ?
               AND status = 'pending'`
    )
    .run(type, message, Math.trunc(fireAt), now, id, normalizeScope(chatKey));
  return getScheduledJob(id);
}

function hydrateWatcher(row) {
  if (!row) return null;
  const type = normalizeWatchType(row.type);
  return {
    ...row,
    type,
    condition: normalizeWatchCondition(type, parseJsonObject(row.conditionJson, {}))
  };
}

function hydrateWatchObservation(row) {
  if (!row) return null;
  return {
    ...row,
    value: parseJsonObject(row.valueJson, {}),
    evidence: parseJsonObject(row.evidenceJson, {})
  };
}

function normalizeWatchType(type) {
  const normalized = String(type || '')
    .trim()
    .toLowerCase();
  return normalized === 'market' ? 'market' : 'product';
}

function normalizeWatchFrequency(minutes) {
  const parsed = Number.parseInt(minutes, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return 60;
  return Math.min(Math.max(parsed, 5), 1440);
}

function normalizeWatchCondition(type, condition = {}) {
  const normalizedType = normalizeWatchType(type);
  const source = condition && typeof condition === 'object' ? condition : {};
  const normalized = {};

  const targetPrice = Number(source.targetPrice);
  if (Number.isFinite(targetPrice)) {
    normalized.targetPrice = targetPrice;
    normalized.priceDirection =
      source.priceDirection === 'below' ? 'below' : normalizedType === 'market' ? 'above' : 'below';
  }

  const changePercentAbs = Number(source.changePercentAbs);
  if (normalizedType === 'market' && Number.isFinite(changePercentAbs) && changePercentAbs > 0) {
    normalized.changePercentAbs = changePercentAbs;
  }

  if (source.stockStatus === 'in_stock' || source.stockStatus === 'out_of_stock') {
    normalized.stockStatus = source.stockStatus;
  }

  if (
    normalizedType === 'market' &&
    normalized.targetPrice === undefined &&
    normalized.changePercentAbs === undefined
  ) {
    normalized.changePercentAbs = DEFAULT_MARKET_CHANGE_PERCENT_ABS;
  }

  return normalized;
}

function createWatcher(input = {}) {
  if (!getHistoryDb() || !input.chatKey || !input.target) return null;
  const now = Date.now();
  const type = normalizeWatchType(input.type);
  const condition = normalizeWatchCondition(type, input.condition || {});
  const frequencyMinutes = normalizeWatchFrequency(input.frequencyMinutes);
  const result = getHistoryDb()
    .prepare(
      `INSERT INTO watchers
             (chatKey, createdBy, type, label, target, conditionJson, frequencyMinutes, status, nextCheckAt, createdAt,
              updatedAt)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`
    )
    .run(
      normalizeScope(input.chatKey),
      input.createdBy ? String(input.createdBy).replace(/@.*$/, '') : null,
      type,
      String(input.label || input.target)
        .trim()
        .substring(0, 200),
      String(input.target).trim(),
      safeJson(condition),
      frequencyMinutes,
      now,
      now,
      now
    );
  return getWatcher(result.lastInsertRowid);
}

function getWatcher(id) {
  if (!getHistoryDb() || !id) return null;
  return hydrateWatcher(
    getHistoryDb()
      .prepare(
        `SELECT id,
                        chatKey,
                        createdBy,
                        type,
                        label,
                        target,
                        conditionJson,
                        frequencyMinutes,
                        status,
                        lastCheckedAt,
                        nextCheckAt,
                        createdAt,
                        updatedAt
                 FROM watchers
                 WHERE id = ?`
      )
      .get(id)
  );
}

function listWatchers(chatKey, options = {}) {
  if (!getHistoryDb() || !chatKey) return [];
  const status = String(options.status || 'active').trim();
  const type = String(options.type || 'all').trim();
  const limit = Math.min(Math.max(Number.parseInt(options.limit, 10) || 20, 1), 100);
  return getHistoryDb()
    .prepare(
      `SELECT id,
                    chatKey,
                    createdBy,
                    type,
                    label,
                    target,
                    conditionJson,
                    frequencyMinutes,
                    status,
                    lastCheckedAt,
                    nextCheckAt,
                    createdAt,
                    updatedAt
             FROM watchers
             WHERE chatKey = ?
               AND (? = 'all' OR status = ?)
               AND (? = 'all' OR type = ?)
             ORDER BY updatedAt DESC, id DESC LIMIT ?`
    )
    .all(normalizeScope(chatKey), status, status, type, type, limit)
    .map(hydrateWatcher);
}

function getDueWatchers(now = Date.now(), limit = 10) {
  if (!getHistoryDb()) return [];
  return getHistoryDb()
    .prepare(
      `SELECT id,
                    chatKey,
                    createdBy,
                    type,
                    label,
                    target,
                    conditionJson,
                    frequencyMinutes,
                    status,
                    lastCheckedAt,
                    nextCheckAt,
                    createdAt,
                    updatedAt
             FROM watchers
             WHERE status = 'active'
               AND nextCheckAt <= ?
             ORDER BY nextCheckAt ASC, id ASC LIMIT ?`
    )
    .all(now, limit)
    .map(hydrateWatcher);
}

function updateWatcherSchedule(id, checkedAt = Date.now()) {
  const watcher = getWatcher(id);
  if (!watcher) return null;
  const nextCheckAt = checkedAt + normalizeWatchFrequency(watcher.frequencyMinutes) * 60 * 1000;
  getHistoryDb()
    .prepare(
      `UPDATE watchers
             SET lastCheckedAt = ?,
                 nextCheckAt   = ?,
                 updatedAt     = ?
             WHERE id = ?`
    )
    .run(checkedAt, nextCheckAt, Date.now(), id);
  return getWatcher(id);
}

function setWatcherStatus(id, status, chatKey = null) {
  if (!getHistoryDb() || !id) return false;
  const normalizedStatus = String(status || 'active').trim();
  const result = getHistoryDb()
    .prepare(
      `UPDATE watchers
             SET status    = ?,
                 updatedAt = ?
             WHERE id = ?
               AND (? IS NULL OR chatKey = ?)`
    )
    .run(
      normalizedStatus,
      Date.now(),
      id,
      chatKey ? normalizeScope(chatKey) : null,
      chatKey ? normalizeScope(chatKey) : null
    );
  return result.changes > 0;
}

function repairMarketWatchConditions(chatKey = null) {
  if (!getHistoryDb()) return 0;
  const rows = getHistoryDb()
    .prepare(
      `SELECT id, chatKey, type, conditionJson
             FROM watchers
             WHERE type = 'market'
               AND (? IS NULL OR chatKey = ?)`
    )
    .all(chatKey ? normalizeScope(chatKey) : null, chatKey ? normalizeScope(chatKey) : null);
  let changed = 0;

  for (const row of rows) {
    const normalized = normalizeWatchCondition(row.type, parseJsonObject(row.conditionJson, {}));
    const nextJson = safeJson(normalized);
    if (nextJson === row.conditionJson) continue;
    getHistoryDb()
      .prepare('UPDATE watchers SET conditionJson = ?, updatedAt = ? WHERE id = ?')
      .run(nextJson, Date.now(), row.id);
    changed += 1;
  }

  return changed;
}

function recordWatchObservation(watcherId, observation = {}) {
  if (!getHistoryDb() || !watcherId) return null;
  const checkedAt = observation.checkedAt || Date.now();
  const result = getHistoryDb()
    .prepare(
      `INSERT INTO watch_observations
                 (watcherId, checkedAt, valueJson, evidenceJson, confidence, rawSummary)
             VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(
      watcherId,
      Math.trunc(checkedAt),
      safeJson(observation.value || {}),
      safeJson(observation.evidence || {}),
      observation.confidence ? String(observation.confidence) : null,
      observation.rawSummary ? String(observation.rawSummary).substring(0, 4000) : null
    );
  return getWatchObservation(result.lastInsertRowid);
}

function getWatchObservation(id) {
  if (!getHistoryDb() || !id) return null;
  return hydrateWatchObservation(
    getHistoryDb()
      .prepare(
        `SELECT id, watcherId, checkedAt, valueJson, evidenceJson, confidence, rawSummary
                 FROM watch_observations
                 WHERE id = ?`
      )
      .get(id)
  );
}

function listWatchObservations(watcherId, limit = 10) {
  if (!getHistoryDb() || !watcherId) return [];
  const resolvedLimit = Math.min(Math.max(Number.parseInt(limit, 10) || 10, 1), 100);
  return getHistoryDb()
    .prepare(
      `SELECT id, watcherId, checkedAt, valueJson, evidenceJson, confidence, rawSummary
             FROM watch_observations
             WHERE watcherId = ?
             ORDER BY checkedAt DESC, id DESC LIMIT ?`
    )
    .all(watcherId, resolvedLimit)
    .map(hydrateWatchObservation);
}

function getLatestWatchObservation(watcherId) {
  return listWatchObservations(watcherId, 1)[0] || null;
}

function recordWatchAlert(watcherId, observationId, reason) {
  if (!getHistoryDb() || !watcherId || !reason) return null;
  const now = Date.now();
  const result = getHistoryDb()
    .prepare(
      `INSERT INTO watch_alerts (watcherId, observationId, sentAt, reason)
             VALUES (?, ?, ?, ?)`
    )
    .run(watcherId, observationId || null, now, String(reason).substring(0, 1000));
  return {
    id: result.lastInsertRowid,
    watcherId,
    observationId: observationId || null,
    sentAt: now,
    reason
  };
}

function getLastWatchAlert(watcherId) {
  if (!getHistoryDb() || !watcherId) return null;
  return getHistoryDb()
    .prepare(
      `SELECT id, watcherId, observationId, sentAt, reason
             FROM watch_alerts
             WHERE watcherId = ?
             ORDER BY sentAt DESC, id DESC LIMIT 1`
    )
    .get(watcherId);
}

function tokenNumber(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? Math.trunc(numeric) : 0;
}

function weatherUsageDateKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: HISTORY_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function getWeatherProviderUsage(provider, dateKey = weatherUsageDateKey()) {
  if (!getHistoryDb() || !provider) return { date: dateKey, count: 0 };
  const row = getHistoryDb()
    .prepare(
      `SELECT count
             FROM weather_provider_usage
             WHERE provider = ?
               AND date = ?`
    )
    .get(String(provider), dateKey);
  return { date: dateKey, count: Number(row?.count) || 0 };
}

function canUseWeatherProvider(provider, limit, dateKey = weatherUsageDateKey()) {
  const max = Number(limit);
  if (!getHistoryDb() || !provider || !Number.isFinite(max) || max <= 0) return false;
  return getWeatherProviderUsage(provider, dateKey).count < Math.trunc(max);
}

function recordWeatherProviderUsage(provider, dateKey = weatherUsageDateKey()) {
  if (!getHistoryDb() || !provider) return { date: dateKey, count: 0 };
  const now = Date.now();
  getHistoryDb()
    .prepare(
      `INSERT INTO weather_provider_usage (provider, date, count, updatedAt)
             VALUES (?, ?, 1, ?) ON CONFLICT(provider, date) DO
            UPDATE SET
                count = count + 1,
                updatedAt = excluded.updatedAt`
    )
    .run(String(provider), dateKey, now);
  return getWeatherProviderUsage(provider, dateKey);
}

function releaseWeatherProviderUsage(provider, dateKey = weatherUsageDateKey()) {
  if (!getHistoryDb() || !provider) return { date: dateKey, count: 0 };
  getHistoryDb()
    .prepare(
      `UPDATE weather_provider_usage
             SET count     = max(count - 1, 0),
                 updatedAt = ?
             WHERE provider = ?
               AND date = ?`
    )
    .run(Date.now(), String(provider), dateKey);
  return getWeatherProviderUsage(provider, dateKey);
}

function reserveWeatherProviderUsage(provider, limit, dateKey = weatherUsageDateKey()) {
  const max = Number(limit);
  if (!getHistoryDb() || !provider || !Number.isFinite(max) || max <= 0) {
    return { date: dateKey, count: 0, allowed: false, limit: Math.max(0, Math.trunc(max) || 0) };
  }
  const cappedLimit = Math.trunc(max);
  const reserve = getHistoryDb().transaction(() => {
    const current = getWeatherProviderUsage(provider, dateKey);
    if (current.count >= cappedLimit) {
      return {
        ...current,
        allowed: false,
        limit: cappedLimit
      };
    }
    const usage = recordWeatherProviderUsage(provider, dateKey);
    return {
      ...usage,
      allowed: true,
      limit: cappedLimit
    };
  });
  return reserve();
}

function recordTokenUsage(entry = {}) {
  if (!getHistoryDb() || !entry.provider || !entry.usage) return null;
  const usage = entry.usage;
  const inputTokens = tokenNumber(usage.inputTokens);
  const outputTokens = tokenNumber(usage.outputTokens);
  const totalTokens = tokenNumber(usage.totalTokens) || inputTokens + outputTokens;
  const cacheHitTokens = tokenNumber(usage.cacheHitTokens);
  const cacheMissTokens =
    usage.cacheMissTokens === undefined || usage.cacheMissTokens === null
      ? Math.max(inputTokens - cacheHitTokens, 0)
      : tokenNumber(usage.cacheMissTokens);

  const reasoningTokens = tokenNumber(usage.reasoningTokens);

  const result = getHistoryDb()
    .prepare(
      `INSERT INTO llm_token_usage
             (gid, provider, model, inputTokens, outputTokens, totalTokens,
              cacheHitTokens, cacheMissTokens, reasoningTokens, requestCount, createdAt)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
    )
    .run(
      entry.gid || null,
      String(entry.provider),
      entry.model ? String(entry.model) : null,
      inputTokens,
      outputTokens,
      totalTokens,
      cacheHitTokens,
      cacheMissTokens,
      reasoningTokens,
      Date.now()
    );
  return result.lastInsertRowid;
}

function normalizeToolNames(toolNames) {
  const names = [];
  const seen = new Set();
  for (const rawName of toolNames || []) {
    const name = String(rawName || '').trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

function recordPromptedTools(entry = {}) {
  if (!getHistoryDb()) return null;
  const toolNames = normalizeToolNames(entry.toolNames);
  const now = Number.isFinite(entry.createdAt) ? Number(entry.createdAt) : Date.now();
  const insertEvent = getHistoryDb().prepare(
    `INSERT INTO llm_tool_prompt_events
             (gid, toolNamesJson, toolCount, createdAt)
         VALUES (?, ?, ?, ?)`
  );
  const insertItem = getHistoryDb().prepare(
    `INSERT INTO llm_tool_prompt_items
             (eventId, gid, toolName, createdAt)
         VALUES (?, ?, ?, ?)`
  );
  const gid = entry.gid || null;
  const save = getHistoryDb().transaction(() => {
    const result = insertEvent.run(gid, safeJson(toolNames), toolNames.length, now);
    const eventId = result.lastInsertRowid;
    for (const toolName of toolNames) {
      insertItem.run(eventId, gid, toolName, now);
    }
    return eventId;
  });
  return save();
}

function getPromptedToolSummary(options = {}) {
  if (!getHistoryDb()) return [];
  const gid = options.gid || null;
  const since = Number.isFinite(options.since) ? options.since : null;
  const conditions = ['1 = 1'];
  const params = [];
  if (gid) {
    conditions.push('gid = ?');
    params.push(gid);
  }
  if (since) {
    conditions.push('createdAt >= ?');
    params.push(since);
  }
  return getHistoryDb()
    .prepare(
      `SELECT toolName,
                    COUNT(*)       AS promptCount,
                    MAX(createdAt) AS lastPromptedAt
             FROM llm_tool_prompt_items
             WHERE ${conditions.join(' AND ')}
             GROUP BY toolName
             ORDER BY promptCount DESC, lastPromptedAt DESC`
    )
    .all(...params);
}

function getPromptedToolSetSummary(options = {}) {
  if (!getHistoryDb()) return [];
  const gid = options.gid || null;
  const since = Number.isFinite(options.since) ? options.since : null;
  const limit = Math.min(Math.max(Number(options.limit) || 20, 1), 100);
  const conditions = ['1 = 1'];
  const params = [];
  if (gid) {
    conditions.push('gid = ?');
    params.push(gid);
  }
  if (since) {
    conditions.push('createdAt >= ?');
    params.push(since);
  }
  params.push(limit);
  return getHistoryDb()
    .prepare(
      `SELECT id,
                    gid,
                    toolNamesJson,
                    toolCount,
                    createdAt
             FROM llm_tool_prompt_events
             WHERE ${conditions.join(' AND ')}
             ORDER BY createdAt DESC, id DESC LIMIT ?`
    )
    .all(...params)
    .map((row) => ({
      ...row,
      toolNames: parseJsonObject(row.toolNamesJson, [])
    }));
}

function getPromptedToolEventSummary(options = {}) {
  if (!getHistoryDb()) {
    return { promptedTurns: 0, exposures: 0, averageToolCount: 0, lastPromptedAt: null };
  }
  const gid = options.gid || null;
  const since = Number.isFinite(options.since) ? options.since : null;
  const conditions = ['1 = 1'];
  const params = [];
  if (gid) {
    conditions.push('gid = ?');
    params.push(gid);
  }
  if (since) {
    conditions.push('createdAt >= ?');
    params.push(since);
  }
  const row = getHistoryDb()
    .prepare(
      `SELECT COUNT(*)       AS promptedTurns,
                    SUM(toolCount) AS exposures,
                    AVG(toolCount) AS averageToolCount,
                    MAX(createdAt) AS lastPromptedAt
             FROM llm_tool_prompt_events
             WHERE ${conditions.join(' AND ')}`
    )
    .get(...params);
  return {
    promptedTurns: Number(row?.promptedTurns) || 0,
    exposures: Number(row?.exposures) || 0,
    averageToolCount: Number(row?.averageToolCount) || 0,
    lastPromptedAt: Number(row?.lastPromptedAt) || null
  };
}

function getUsageSummaryByGroup(since = null) {
  if (!getHistoryDb()) return {};
  const conditions = ['gid IS NOT NULL'];
  const params = [];
  if (since) {
    conditions.push('createdAt >= ?');
    params.push(since);
  }
  const rows = getHistoryDb()
    .prepare(
      `SELECT gid,
                    sum(requestCount)    AS requests,
                    sum(totalTokens)     AS totalTokens,
                    sum(inputTokens)     AS inputTokens,
                    sum(outputTokens)    AS outputTokens,
                    sum(cacheHitTokens)  AS cacheHitTokens,
                    sum(cacheMissTokens) AS cacheMissTokens,
                    max(createdAt)       AS lastUsedAt
             FROM llm_token_usage
             WHERE ${conditions.join(' AND ')}
             GROUP BY gid
             ORDER BY totalTokens DESC`
    )
    .all(...params);
  const map = {};
  for (const row of rows) {
    map[row.gid] = {
      requests: Number(row.requests) || 0,
      totalTokens: Number(row.totalTokens) || 0,
      inputTokens: Number(row.inputTokens) || 0,
      outputTokens: Number(row.outputTokens) || 0,
      cacheHitTokens: Number(row.cacheHitTokens) || 0,
      cacheMissTokens: Number(row.cacheMissTokens) || 0,
      lastUsedAt: Number(row.lastUsedAt) || null
    };
  }
  return map;
}

function getToolUsageSummary(gid, since = null) {
  if (!getHistoryDb()) return [];
  const conditions = ["role = 'tool'", "sender = 'tool'"];
  const params = [];
  if (gid) {
    conditions.push('gid = ?');
    params.push(gid);
  }
  if (since) {
    conditions.push('timestamp >= ?');
    params.push(since);
  }
  return getHistoryDb()
    .prepare(
      `SELECT text           AS toolName,
                    COUNT(*)       AS callCount,
                    MAX(timestamp) AS lastCalledAt
             FROM messages
             WHERE ${conditions.join(' AND ')}
             GROUP BY text
             ORDER BY callCount DESC`
    )
    .all(...params);
}

function getTokenUsageSummary(options = {}) {
  if (!getHistoryDb()) return [];
  const gid = options.gid || null;
  const provider = options.provider ? String(options.provider) : null;
  const since = Number.isFinite(options.since) ? options.since : null;
  const conditions = ['1 = 1'];
  const params = [];
  if (gid) {
    conditions.push('gid = ?');
    params.push(gid);
  }
  if (provider) {
    conditions.push('provider = ?');
    params.push(provider);
  }
  if (since) {
    conditions.push('createdAt >= ?');
    params.push(since);
  }
  return getHistoryDb()
    .prepare(
      `SELECT provider,
                    coalesce(model, '')  AS model,
                    sum(requestCount)    AS requests,
                    sum(inputTokens)     AS inputTokens,
                    sum(outputTokens)    AS outputTokens,
                    sum(totalTokens)     AS totalTokens,
                    sum(cacheHitTokens)  AS cacheHitTokens,
                    sum(cacheMissTokens) AS cacheMissTokens,
                    max(createdAt)       AS lastUsedAt
             FROM llm_token_usage
             WHERE ${conditions.join(' AND ')}
             GROUP BY provider, model
             ORDER BY totalTokens DESC, requests DESC`
    )
    .all(...params);
}

function getCachedImageDescription(cacheKey) {
  if (!cacheKey) return null;
  try {
    const row = getHistoryDb()
      .prepare('SELECT description FROM image_description_cache WHERE cacheKey = ?')
      .get(cacheKey);
    if (!row) return null;
    getHistoryDb()
      .prepare('UPDATE image_description_cache SET lastUsedAt = ? WHERE cacheKey = ?')
      .run(Date.now(), cacheKey);
    return row.description;
  } catch {
    return null;
  }
}

function saveCachedImageDescription(cacheKey, imageHash, promptHash, description) {
  if (!cacheKey || !imageHash || !promptHash || !description) return;
  try {
    const now = Date.now();
    getHistoryDb()
      .prepare(
        `INSERT INTO image_description_cache
                     (cacheKey, imageHash, promptHash, description, createdAt, lastUsedAt)
                 VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(cacheKey) DO
                UPDATE SET
                    description = excluded.description,
                    lastUsedAt = excluded.lastUsedAt`
      )
      .run(cacheKey, imageHash, promptHash, description, now, now);
  } catch {}
}

function formatMsg(m) {
  if (isToolCallMessage(m)) {
    const params = getToolMessageParamsText(m);
    const result = getToolMessageResultText(m);
    const paramsText = params ? ` ${params}` : '';
    const resultText = result ? ` -> ${result.substring(0, 150)}` : '';
    return `[Called ${m.text}${paramsText}${resultText}]`;
  }
  if (isToolResultMessage(m)) return `[${m.sender}: ${m.text.substring(0, 150)}]`;
  let s = `${displayNameForMessage(m)}: ${m.text}`;
  const reply = formatReplyTarget(m);
  if (reply) s += ` (${reply})`;
  return s;
}

function shortMessageId(id) {
  if (!id) return '';
  return String(id).slice(-8);
}

function formatReplyTarget(m) {
  if (!m.quotedText && !m.quotedId && !m.quotedParticipant) return '';
  const target = m.quotedParticipant
    ? `${senderName(m.quotedParticipant, m.quotedParticipantName)}'s message`
    : 'quoted message';
  const idText = m.quotedId ? ` #${shortMessageId(m.quotedId)}` : '';
  const quotedAt = formatTimestamp(findQuotedMessageTimestamp(m));
  const timeText = quotedAt ? ` at ${quotedAt}` : '';
  const text = m.quotedText ? `: "${m.quotedText}"` : '';
  return `reply to ${target}${idText}${timeText}${text}`;
}

function findQuotedMessageTimestamp(m) {
  if (!getHistoryDb() || (!m.quotedId && !m.quotedText)) return null;
  try {
    if (m.quotedId) {
      const row = getHistoryDb()
        .prepare(
          `SELECT timestamp
                     FROM messages
                     WHERE messageId = ?
                       AND (? IS NULL
                        OR messageRemoteJid = ?)
                       AND (? IS NULL
                        OR messageParticipant = ?)
                     ORDER BY timestamp DESC
                         LIMIT 1`
        )
        .get(
          m.quotedId,
          m.quotedRemoteJid || null,
          m.quotedRemoteJid || null,
          m.quotedParticipant || null,
          m.quotedParticipant || null
        );
      if (row?.timestamp) return row.timestamp;
    }
    if (m.gid && m.quotedText) {
      const row = getHistoryDb()
        .prepare(
          `SELECT timestamp
                     FROM messages
                     WHERE gid = ?
                       AND text = ?
                     ORDER BY timestamp DESC
                         LIMIT 1`
        )
        .get(m.gid, m.quotedText);
      if (row?.timestamp) return row.timestamp;
    }
    return null;
  } catch {
    return null;
  }
}

function formatTimestamp(timestamp) {
  const ms = normalizeTimestampMs(timestamp);
  if (!ms) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: HISTORY_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  })
    .formatToParts(new Date(ms))
    .reduce((acc, part) => {
      if (part.type !== 'literal') acc[part.type] = part.value;
      return acc;
    }, {});
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute} ${HISTORY_TIME_ZONE}`;
}

function formatTimePrefix(m) {
  const formatted = formatTimestamp(m.timestamp);
  return formatted ? `[${formatted}] ` : '';
}

function formatMsgWithMeta(m) {
  if (isToolCallMessage(m)) {
    const params = getToolMessageParamsText(m);
    const result = getToolMessageResultText(m);
    const paramsText = params ? ` params=${params}` : '';
    const resultText = result ? ` result=${result.substring(0, 200)}` : '';
    return `${formatTimePrefix(m)}[Tool: ${m.text}${paramsText}${resultText}]`;
  }
  if (isToolResultMessage(m))
    return `${formatTimePrefix(m)}[Tool result: ${m.text.substring(0, 200)}]`;
  let s =
    formatTimePrefix(m) +
    (m.role === 'bot' ? `Bot: ${m.text}` : `${displayNameForMessage(m)}: ${m.text}`);
  if (m.imageDesc) s += `\n[Image: ${m.imageDesc}]`;
  const reply = formatReplyTarget(m);
  if (reply) s += ` (${reply})`;
  return s;
}

function displayNameForMessage(m) {
  return senderName(m.messageParticipant || m.sender, m.senderName);
}

function formatHistory(ctx) {
  return ctx.map(formatMsg).join('\n');
}

function formatHistoryWithMeta(ctx) {
  return ctx.map(formatMsgWithMeta).join('\n');
}

function pruneOldMessages() {
  if (!getHistoryDb()) return;
  const cutoff = Date.now() - HISTORY_HOURS * 60 * 60 * 1000;
  // const result = getHistoryDb().prepare("DELETE FROM messages WHERE timestamp < ?").run(cutoff);
  // if (result.changes > 0) {
  //     logger.info(`[HISTORY] Pruned ${result.changes} old message(s)`);
  // }
}

function isBotMessageByMessageId(gid, messageId) {
  if (!getHistoryDb() || !gid || !messageId) return false;
  const row = getHistoryDb()
    .prepare(
      `SELECT id
             FROM messages
             WHERE gid = ?
               AND messageId = ?
               AND messageFromMe = 1 LIMIT 1`
    )
    .get(gid, messageId);
  return !!row;
}

function getContextMessageLimit() {
  return CONTEXT_MESSAGE_LIMIT;
}

function getContextRecentMinutes() {
  return CONTEXT_RECENT_MINUTES;
}

function getDefaultContextExcludedToolNames() {
  return [...DEFAULT_CONTEXT_EXCLUDED_TOOL_NAMES];
}

function getHistoryHours() {
  return HISTORY_HOURS;
}

function serializeDmAllowedUser(row) {
  return {
    userId: row.userId,
    name: row.name || null,
    enabled: Boolean(row.enabled),
    createdBy: row.createdBy || null,
    createdAt: Number(row.createdAt) || null,
    updatedAt: Number(row.updatedAt) || null
  };
}

function getAllowedDmUser(identity) {
  const userId = normalizeDmUserId(identity);
  if (!userId) return null;
  const row = getHistoryDb()
    .prepare(
      `SELECT userId, name, enabled, createdBy, createdAt, updatedAt
             FROM dm_allowed_users
             WHERE userId = ?`
    )
    .get(userId);
  return row ? serializeDmAllowedUser(row) : null;
}

function listAllowedDmUsers({ includeDisabled = false } = {}) {
  const where = includeDisabled ? '' : 'WHERE enabled = 1';
  return getHistoryDb()
    .prepare(
      `SELECT userId, name, enabled, createdBy, createdAt, updatedAt
             FROM dm_allowed_users ${where}
             ORDER BY enabled DESC, updatedAt DESC, userId ASC`
    )
    .all()
    .map(serializeDmAllowedUser);
}

function setDmUserAllowed(identity, enabled, { name, createdBy } = {}) {
  const userId = normalizeDmUserId(identity);
  if (!userId) throw new Error('Missing DM user id');
  const now = Date.now();
  const existing = getAllowedDmUser(userId);
  const cleanName =
    name === undefined
      ? existing?.name || null
      : String(name || '')
          .trim()
          .slice(0, 100) || null;
  if (existing) {
    getHistoryDb()
      .prepare(
        `UPDATE dm_allowed_users
                 SET name      = ?,
                     enabled   = ?,
                     createdBy = COALESCE(createdBy, ?),
                     updatedAt = ?
                 WHERE userId = ?`
      )
      .run(cleanName, enabled ? 1 : 0, createdBy || null, now, userId);
  } else {
    getHistoryDb()
      .prepare(
        `INSERT INTO dm_allowed_users
                     (userId, name, enabled, createdBy, createdAt, updatedAt)
                 VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(userId, cleanName, enabled ? 1 : 0, createdBy || null, now, now);
  }
  return getAllowedDmUser(userId);
}

function recordSeenDmUser(identity, { name, createdBy } = {}) {
  const userId = normalizeDmUserId(identity);
  if (!userId) return null;
  const now = Date.now();
  const existing = getAllowedDmUser(userId);
  const cleanName = name ? String(name).trim().slice(0, 100) : null;
  if (existing) {
    const nextName = cleanName || existing.name;
    if (nextName === existing.name) return existing;
    getHistoryDb()
      .prepare(
        `UPDATE dm_allowed_users
                 SET name      = ?,
                     updatedAt = ?
                 WHERE userId = ?`
      )
      .run(nextName, now, userId);
    return getAllowedDmUser(userId);
  }
  getHistoryDb()
    .prepare(
      `INSERT INTO dm_allowed_users
                 (userId, name, enabled, createdBy, createdAt, updatedAt)
             VALUES (?, ?, 0, ?, ?, ?)`
    )
    .run(userId, cleanName, createdBy || null, now, now);
  return getAllowedDmUser(userId);
}

function isAllowedDmUser(sender) {
  if (isOwnerNumber(sender)) return true;
  const user = getAllowedDmUser(sender);
  return Boolean(user?.enabled);
}

function normalizeKernelReleaseRow(row) {
  if (!row) return null;
  return {
    stableCommit: row.stable_commit || null,
    previousStableCommit: row.previous_stable_commit || null,
    devCommit: row.dev_commit || null,
    status: row.status || 'unknown',
    healthResult: row.health_result || null,
    failureReason: row.failure_reason || null,
    promotedAt: row.promoted_at || null,
    validatedAt: row.validated_at || null,
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null
  };
}

function getKernelReleaseState() {
  const row = getHistoryDb().prepare('SELECT * FROM kernel_releases WHERE id = 1').get();
  return normalizeKernelReleaseRow(row);
}

function saveKernelReleaseState(patch = {}) {
  const now = Date.now();
  const current = getKernelReleaseState();
  const has = (field) => Object.prototype.hasOwnProperty.call(patch, field);
  const next = {
    stableCommit: has('stableCommit') ? patch.stableCommit || null : current?.stableCommit || null,
    previousStableCommit: has('previousStableCommit')
      ? patch.previousStableCommit || null
      : current?.previousStableCommit || null,
    devCommit: has('devCommit') ? patch.devCommit || null : current?.devCommit || null,
    status: has('status') && patch.status ? String(patch.status) : current?.status || 'unknown',
    healthResult: has('healthResult') ? patch.healthResult || null : current?.healthResult || null,
    failureReason: has('failureReason')
      ? patch.failureReason || null
      : current?.failureReason || null,
    promotedAt: has('promotedAt') ? patch.promotedAt || null : current?.promotedAt || null,
    validatedAt: has('validatedAt') ? patch.validatedAt || null : current?.validatedAt || null,
    createdAt: current?.createdAt || patch.createdAt || now,
    updatedAt: patch.updatedAt || now
  };
  getHistoryDb()
    .prepare(
      `INSERT INTO kernel_releases (id, stable_commit, previous_stable_commit, dev_commit, status,
                                          health_result, failure_reason, promoted_at, validated_at, created_at,
                                          updated_at)
             VALUES (1, @stableCommit, @previousStableCommit, @devCommit, @status,
                     @healthResult, @failureReason, @promotedAt, @validatedAt, @createdAt,
                     @updatedAt) ON CONFLICT(id) DO
            UPDATE SET
                stable_commit = excluded.stable_commit,
                previous_stable_commit = excluded.previous_stable_commit,
                dev_commit = excluded.dev_commit,
                status = excluded.status,
                health_result = excluded.health_result,
                failure_reason = excluded.failure_reason,
                promoted_at = excluded.promoted_at,
                validated_at = excluded.validated_at,
                updated_at = excluded.updated_at`
    )
    .run(next);
  return getKernelReleaseState();
}

/** Permanently removes facts/directions by id (the admin panel's bulk delete). */
function purgeAgentFactDirections(ids) {
  const clean = [
    ...new Set((ids || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))
  ];
  if (!getHistoryDb() || clean.length === 0) return 0;
  const stmt = getHistoryDb().prepare('DELETE FROM agent_fact_directions WHERE id = ?');
  return getHistoryDb().transaction(() => clean.reduce((n, id) => n + stmt.run(id).changes, 0))();
}

/** Permanently removes scheduled jobs by id; a pending job removed here never fires. */
function purgeScheduledJobs(ids) {
  const clean = [
    ...new Set((ids || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))
  ];
  if (!getHistoryDb() || clean.length === 0) return 0;
  const stmt = getHistoryDb().prepare('DELETE FROM scheduled_jobs WHERE id = ?');
  return getHistoryDb().transaction(() => clean.reduce((n, id) => n + stmt.run(id).changes, 0))();
}

/** Forgets a DM user: their access entry (the owner always keeps access). */
function removeAllowedDmUser(identity) {
  const userId = normalizeDmUserId(identity);
  if (!userId || !getHistoryDb()) return false;
  return (
    getHistoryDb().prepare('DELETE FROM dm_allowed_users WHERE userId = ?').run(userId).changes > 0
  );
}

module.exports = {
  skipWeekend,
  purgeAgentFactDirections,
  purgeScheduledJobs,
  removeAllowedDmUser,
  nameCache,
  senderName,
  rememberParticipantName,
  normalizeDmUserId,
  refreshNameCache,
  initHistoryDb,
  addMessageToHistory,
  addBotMessage,
  addToolResult,
  editLastMessageFromSender,
  getMessageHistory,
  createChatSessionBoundary,
  getActiveChatSession,
  listChatSessions,
  setActiveChatSession,
  clearActiveChatSession,
  getMessagesForLlmHistoryTool,
  addSentImageSource,
  getSentImageSources,
  saveAgentMemory,
  getAgentMemory,
  updateAgentMemory,
  deleteAgentMemory,
  searchAgentMemories,
  saveAgentFactDirection,
  getAgentFactDirection,
  updateAgentFactDirection,
  setAgentFactDirectionActive,
  deleteAgentFactDirection,
  listAgentFactDirections,
  listAgentSkills,
  getAgentSkill,
  upsertAgentSkill,
  setAgentSkillEnabled,
  getRelevantAgentSkills,
  buildAgentContextBlock,
  buildAgentContextBlockAsync,
  createLlmContinuationRun,
  getLlmContinuationRun,
  claimLlmContinuationRun,
  completeLlmContinuationRun,
  failLlmContinuationRun,
  listRecoverableLlmContinuationRuns,
  createScheduledJob,
  getScheduledJob,
  listScheduledJobs,
  getDueScheduledJobs,
  claimScheduledJob,
  markScheduledJobDelivered,
  markScheduledJobFailed,
  reclaimStaleScheduledJobs,
  cancelScheduledJob,
  rescheduleScheduledJob,
  createWatcher,
  getWatcher,
  listWatchers,
  getDueWatchers,
  updateWatcherSchedule,
  normalizeWatchCondition,
  repairMarketWatchConditions,
  setWatcherStatus,
  recordWatchObservation,
  listWatchObservations,
  getLatestWatchObservation,
  recordWatchAlert,
  getLastWatchAlert,
  recordTokenUsage,
  recordPromptedTools,
  getPromptedToolSummary,
  getPromptedToolSetSummary,
  getPromptedToolEventSummary,
  weatherUsageDateKey,
  getWeatherProviderUsage,
  canUseWeatherProvider,
  recordWeatherProviderUsage,
  releaseWeatherProviderUsage,
  reserveWeatherProviderUsage,
  getAllowedDmUser,
  listAllowedDmUsers,
  setDmUserAllowed,
  recordSeenDmUser,
  isAllowedDmUser,
  getKernelReleaseState,
  saveKernelReleaseState,
  getTokenUsageSummary,
  getUsageSummaryByGroup,
  getToolUsageSummary,
  getCachedImageDescription,
  saveCachedImageDescription,
  formatHistoryWithMeta,
  formatMsgWithMeta,
  isToolCallMessage,
  getToolMessageResultText,
  getToolMessageParamsText,
  pruneOldMessages,
  getContextMessageLimit,
  isBotMessageByMessageId
};
