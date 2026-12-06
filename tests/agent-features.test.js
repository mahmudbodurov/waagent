const assert = require('assert');
process.env.OWNER_NUMBER = process.env.OWNER_NUMBER || '100000000000001@lid';
const fs = require('fs');
const os = require('os');
const path = require('path');

const dbPath = path.join(os.tmpdir(), `wpbot-agent-features-${process.pid}.db`);
const builtinToolsConfigPath = path.join(os.tmpdir(), `wpbot-builtin-tools-${process.pid}.json`);
const shellSandboxPath = path.join(os.tmpdir(), `wpbot-shell-sandbox-${process.pid}`);
process.env.HISTORY_DB_PATH = dbPath;
process.env.BUILTIN_TOOLS_CONFIG_PATH = builtinToolsConfigPath;
process.env.SHELL_SANDBOX_DIR = shellSandboxPath;

const {
  initHistoryDb,
  addMessageToHistory,
  addSentImageSource,
  getMessageHistory,
  getSentImageSources,
  createChatSessionBoundary,
  listChatSessions,
  setActiveChatSession,
  clearActiveChatSession,
  getMessagesForLlmHistoryTool,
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
  buildAgentContextBlock,
  createScheduledJob,
  getDueScheduledJobs,
  claimScheduledJob,
  markScheduledJobDelivered,
  listScheduledJobs,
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
  getTokenUsageSummary,
  recordPromptedTools,
  getPromptedToolSummary,
  getPromptedToolSetSummary,
  getPromptedToolEventSummary
} = require('../src/history');
const { getDb } = require('../src/db');
const { evaluateWatchCondition } = require('../src/services/watchers');
const { executeToolCall } = require('../src/tools/executor');
const { maybeHandleAgentCommand } = require('../src/bot/handlers/agent-commands');
const { LLM_TOOLS, buildToolUseInstruction, getMergedTools } = require('../src/tools/definitions');
const { OWNER_NUMBER } = require('../src/config');
const { loadGroupConfig, saveGroupConfig, shouldSkipSulkReply } = require('../src/group-config');
const { getPersonaPrompt } = require('../src/llm');
const { getCurrentTimeContext } = require('../src/time-context');
const {
  resetBuiltinToolRegistryForTests,
  serializeBuiltinToolGroups,
  setBuiltinToolGroupEnabled,
  setBuiltinToolEnabled
} = require('../src/tools/builtin-registry');

(async () => {
  try {
    initHistoryDb();

    const skills = listAgentSkills();
    assert.ok(
      skills.some((skill) => skill.name === 'deep_research_brief'),
      'default deep research playbook should be seeded'
    );
    assert.ok(
      getAgentSkill('schedule_followup'),
      'schedule follow-up playbook should be available'
    );
    assert.match(
      getAgentSkill('schedule_followup').instructions,
      /Use create_scheduled_task when the user asks the bot to do future work/
    );
    const frontendLspSkill = getAgentSkill('frontend_lsp_coder_mode');
    assert.ok(frontendLspSkill, 'frontend LSP coder playbook should be available');
    assert.match(frontendLspSkill.instructions, /vtsls/);
    assert.match(frontendLspSkill.instructions, /tailwindcss-language-server/);
    const plannerSkill = getAgentSkill('implementation_planner');
    assert.ok(plannerSkill, 'implementation planner playbook should be available');
    assert.match(plannerSkill.instructions, /Restate the target behavior/);
    const tddSkill = getAgentSkill('tdd_workflow');
    assert.ok(tddSkill, 'TDD workflow playbook should be available');
    assert.match(tddSkill.instructions, /red-green-refactor/);
    const reviewSkill = getAgentSkill('code_review_checklist');
    assert.ok(reviewSkill, 'code review checklist playbook should be available');
    assert.match(reviewSkill.instructions, /hardcoded secrets/);
    const buildFixSkill = getAgentSkill('build_error_resolver');
    assert.ok(buildFixSkill, 'build error resolver playbook should be available');
    assert.match(buildFixSkill.instructions, /Run the relevant build\/test command/);
    const docsSkill = getAgentSkill('documentation_sync');
    assert.ok(docsSkill, 'documentation sync playbook should be available');
    assert.match(docsSkill.instructions, /source files as authority/);
    const securitySkill = getAgentSkill('security_review');
    assert.ok(securitySkill, 'security review playbook should be available');
    assert.match(securitySkill.instructions, /filesystem paths are guarded/);

    const customSkill = upsertAgentSkill({
      name: 'Repo Skill!',
      description: 'Use after reading a useful repo.',
      instructions: 'Distill the repo into operational steps and caveats.',
      toolHints: 'fetch_url, read_webpage'
    });
    assert.strictEqual(customSkill.name, 'repo_skill');
    assert.strictEqual(customSkill.enabled, true);
    assert.match(
      buildAgentContextBlock('chat-1', 'repo skill'),
      /Distill the repo into operational steps/
    );
    assert.match(
      buildAgentContextBlock('chat-1', 'please review this diff for hardcoded secrets'),
      /code_review_checklist/
    );
    assert.strictEqual(setAgentSkillEnabled('repo_skill', false).enabled, false);
    assert.ok(
      !listAgentSkills().some((skill) => skill.name === 'repo_skill'),
      'disabled playbooks should not be listed by default'
    );
    assert.strictEqual(setAgentSkillEnabled('repo_skill', true).enabled, true);

    const oldTs = Date.now() - 2000;
    const boundaryTs = Date.now() - 1000;
    const newTs = Date.now();
    addMessageToHistory('chat-1', 'tester', 'Old context', null, null, 'user', {
      timestamp: oldTs
    });
    addMessageToHistory('chat-1', 'bot', 'Old answer', null, null, 'bot', {
      timestamp: oldTs + 1
    });
    addSentImageSource('chat-1', 'https://example.com/old.jpg', 'old image', oldTs);
    assert.strictEqual(getMessageHistory('chat-1').length, 2);
    assert.deepStrictEqual(getSentImageSources('chat-1'), ['https://example.com/old.jpg']);
    const session = createChatSessionBoundary('chat-1', {
      startedAt: boundaryTs,
      createdBy: 'tester@s.whatsapp.net'
    });
    assert.ok(session.id);
    assert.strictEqual(getMessageHistory('chat-1').length, 0);
    assert.strictEqual(getSentImageSources('chat-1').length, 0);
    addMessageToHistory('chat-1', 'tester', 'New context', null, null, 'user', {
      timestamp: newTs
    });
    addSentImageSource('chat-1', 'https://example.com/new.jpg', 'new image', newTs);
    assert.strictEqual(getMessageHistory('chat-1').length, 1);
    assert.deepStrictEqual(getSentImageSources('chat-1'), ['https://example.com/new.jpg']);
    assert.ok(listChatSessions('chat-1').some((row) => row.id === session.id && row.active));
    assert.deepStrictEqual(getMessagesForLlmHistoryTool('chat-1', { query: 'Old', limit: 10 }), []);
    assert.strictEqual(
      getMessagesForLlmHistoryTool('chat-1', {
        query: 'Old',
        limit: 10,
        ignore_session_boundary: true
      }).length,
      2
    );
    clearActiveChatSession('chat-1');
    assert.strictEqual(getMessageHistory('chat-1').length, 3);
    assert.strictEqual(setActiveChatSession('chat-1', session.id).id, session.id);
    assert.strictEqual(getMessageHistory('chat-1').length, 1);

    const historyWindowGid = 'history-window-chat';
    const historyWindowNow = Date.now();
    addMessageToHistory(
      historyWindowGid,
      'bot',
      'old window marker should be outside the lookup window',
      null,
      null,
      'bot',
      {
        timestamp: historyWindowNow - 49 * 60 * 60 * 1000
      }
    );
    addMessageToHistory(
      historyWindowGid,
      'bot',
      'new window marker should be inside the lookup window',
      null,
      null,
      'bot',
      {
        timestamp: historyWindowNow - 2 * 60 * 60 * 1000
      }
    );
    const historyWindowResult = await executeToolCall(
      {
        function: {
          name: 'get_chat_history',
          arguments: {
            query: 'window marker',
            time_window: 'last_24_hours',
            limit: 10
          }
        }
      },
      historyWindowGid,
      historyWindowGid,
      []
    );
    assert.match(historyWindowResult.content, /new window marker/);
    assert.doesNotMatch(historyWindowResult.content, /old window marker/);
    assert.strictEqual(historyWindowResult.params.time_window, 'last_24_hours');
    assert.strictEqual(historyWindowResult.params.hours, 24);

    const localTimeParts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Baku',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(new Date());
    const localTimeValue = (type) =>
      Number(localTimeParts.find((part) => part.type === type)?.value || 0);
    const twoDaysAgoMidday =
      Date.now() -
      (2 * 24 * 60 * 60 +
        (localTimeValue('hour') - 12) * 60 * 60 +
        localTimeValue('minute') * 60 +
        localTimeValue('second')) *
        1000;
    addMessageToHistory(
      historyWindowGid,
      'bot',
      'two days ago cave allegory marker',
      null,
      null,
      'bot',
      {
        timestamp: twoDaysAgoMidday
      }
    );
    const twoDaysAgoResult = await executeToolCall(
      {
        function: {
          name: 'get_chat_history',
          arguments: {
            query: 'cave allegory marker',
            time_window: 'two_days_ago',
            limit: 10
          }
        }
      },
      historyWindowGid,
      historyWindowGid,
      []
    );
    assert.match(twoDaysAgoResult.content, /two days ago cave allegory marker/);
    assert.strictEqual(twoDaysAgoResult.params.time_window, 'two_days_ago');
    assert.ok(Number.isFinite(twoDaysAgoResult.params.after_timestamp));
    assert.ok(Number.isFinite(twoDaysAgoResult.params.before_timestamp));

    const groupJid = '120363408783826030@g.us';
    const previousSession = createChatSessionBoundary(groupJid, {
      startedAt: Date.now() - 1000,
      createdBy: OWNER_NUMBER
    });
    saveAgentMemory(groupJid, 'Temporary flight request context.', {
      category: 'project',
      createdBy: OWNER_NUMBER
    });
    saveAgentMemory('global', 'Global memory survives a chat clear.', {
      category: 'rule',
      createdBy: OWNER_NUMBER
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const sentMessages = [];
    const handledClear = await maybeHandleAgentCommand(
      {
        sendMessage: async (jid, payload) => {
          sentMessages.push({ jid, payload });
        }
      },
      groupJid,
      { key: { remoteJid: groupJid } },
      '!clear',
      '!clear',
      OWNER_NUMBER,
      groupJid
    );
    assert.strictEqual(handledClear, true);
    assert.match(sentMessages[0].payload.text, /New session checkpoint #\d+ started/);
    assert.deepStrictEqual(searchAgentMemories(groupJid, 'flight', { limit: 5 }), []);
    assert.strictEqual(searchAgentMemories(groupJid, 'survives', { limit: 5 }).length, 1);
    assert.doesNotMatch(buildAgentContextBlock(groupJid, 'salam'), /flight/);
    const newSession = listChatSessions(groupJid).find((row) => row.active);
    assert.ok(newSession);
    assert.strictEqual(setActiveChatSession(groupJid, previousSession.id).id, previousSession.id);
    assert.strictEqual(searchAgentMemories(groupJid, 'flight', { limit: 5 }).length, 1);
    assert.strictEqual(setActiveChatSession(groupJid, newSession.id).id, newSession.id);

    sentMessages.length = 0;
    const handledInstruction = await maybeHandleAgentCommand(
      {
        sendMessage: async (jid, payload) => {
          sentMessages.push({ jid, payload });
        }
      },
      groupJid,
      { key: { remoteJid: groupJid } },
      '!instruction add Always answer deployment questions with rollback notes.',
      '!instruction add always answer deployment questions with rollback notes.',
      OWNER_NUMBER,
      groupJid
    );
    assert.strictEqual(handledInstruction, true);
    assert.match(sentMessages[0].payload.text, /Saved instruction #\d+/);
    assert.ok(
      listAgentFactDirections(groupJid, { kind: 'direction' }).some((row) =>
        row.content.includes('rollback notes')
      )
    );

    sentMessages.length = 0;
    const handledFactList = await maybeHandleAgentCommand(
      {
        sendMessage: async (jid, payload) => {
          sentMessages.push({ jid, payload });
        }
      },
      groupJid,
      { key: { remoteJid: groupJid } },
      '!instructions',
      '!instructions',
      OWNER_NUMBER,
      groupJid
    );
    assert.strictEqual(handledFactList, true);
    assert.match(sentMessages[0].payload.text, /Standing instructions:/);
    assert.match(sentMessages[0].payload.text, /rollback notes/);

    const chatMemory = saveAgentMemory('chat-1', 'User prefers compact answers.', {
      category: 'preference',
      createdBy: 'tester'
    });
    assert.ok(chatMemory.id);

    saveAgentMemory('global', 'Global bot rule: avoid storing secrets.', {
      category: 'rule',
      createdBy: 'tester'
    });

    const scopedMemories = searchAgentMemories('chat-1', 'compact', { limit: 5 });
    assert.strictEqual(scopedMemories.length, 1);
    assert.strictEqual(scopedMemories[0].content, 'User prefers compact answers.');
    assert.strictEqual(
      getAgentMemory('chat-1', chatMemory.id).content,
      'User prefers compact answers.'
    );
    assert.strictEqual(getAgentMemory('chat-2', chatMemory.id), null);

    const updatedMemory = updateAgentMemory('chat-1', chatMemory.id, {
      content: 'User prefers concise answers.',
      category: 'workflow'
    });
    assert.strictEqual(updatedMemory.content, 'User prefers concise answers.');
    assert.strictEqual(updatedMemory.category, 'workflow');
    assert.strictEqual(searchAgentMemories('chat-1', 'concise', { limit: 5 })[0].id, chatMemory.id);

    const throwawayMemory = saveAgentMemory('chat-1', 'Temporary test memory.', {
      category: 'manual',
      createdBy: 'tester'
    });
    assert.strictEqual(deleteAgentMemory('chat-2', throwawayMemory.id), false);
    assert.strictEqual(deleteAgentMemory('chat-1', throwawayMemory.id), true);
    assert.strictEqual(getAgentMemory('chat-1', throwawayMemory.id), null);

    const globalMemories = searchAgentMemories('chat-1', 'secrets', { limit: 5 });
    assert.strictEqual(globalMemories.length, 1);
    assert.strictEqual(globalMemories[0].scope, 'global');

    const standingDirection = saveAgentFactDirection(
      'chat-1',
      'Before giving shopping answers, compare local availability first.',
      {
        kind: 'direction',
        createdBy: 'tester'
      }
    );
    assert.ok(standingDirection.id);
    assert.strictEqual(getAgentFactDirection('chat-1', standingDirection.id).kind, 'direction');
    assert.match(
      buildAgentContextBlock('chat-1', 'unrelated prompt'),
      /Always-active facts and directions/
    );
    assert.match(
      buildAgentContextBlock('chat-1', 'unrelated prompt'),
      /Before giving shopping answers, compare local availability first/
    );
    assert.strictEqual(listAgentFactDirections('chat-1').length, 1);
    const updatedDirection = updateAgentFactDirection('chat-1', standingDirection.id, {
      content: 'Before giving shopping answers, compare Azerbaijan local availability first.'
    });
    assert.match(updatedDirection.content, /Azerbaijan local availability/);
    assert.strictEqual(
      setAgentFactDirectionActive('chat-1', standingDirection.id, false).status,
      'inactive'
    );
    assert.doesNotMatch(
      buildAgentContextBlock('chat-1', 'shopping help'),
      /Azerbaijan local availability/
    );
    assert.strictEqual(listAgentFactDirections('chat-1').length, 0);
    assert.strictEqual(listAgentFactDirections('chat-1', { includeInactive: true }).length, 1);
    assert.strictEqual(
      setAgentFactDirectionActive('chat-1', standingDirection.id, true).status,
      'active'
    );
    assert.strictEqual(deleteAgentFactDirection('chat-1', standingDirection.id), true);
    assert.strictEqual(getAgentFactDirection('chat-1', standingDirection.id), null);
    assert.doesNotMatch(buildAgentContextBlock('chat-1', 'shopping help'), /shopping answers/);

    const contextBlock = buildAgentContextBlock(
      'chat-1',
      'Please remember and schedule a follow up'
    );
    assert.match(contextBlock, /User prefers concise answers/);
    assert.match(contextBlock, /Reusable playbooks/);

    const job = createScheduledJob(
      'chat-1',
      'reminder',
      'Check the deployment',
      Date.now() - 1000,
      'tester'
    );
    assert.ok(job.id);

    const due = getDueScheduledJobs(Date.now());
    assert.ok(due.some((row) => row.id === job.id));
    assert.strictEqual(claimScheduledJob(job.id), true);
    assert.strictEqual(claimScheduledJob(job.id), false);

    markScheduledJobDelivered(job.id);
    const pending = listScheduledJobs('chat-1', { status: 'pending' });
    assert.ok(!pending.some((row) => row.id === job.id));

    const watch = createWatcher({
      chatKey: 'chat-1',
      type: 'market',
      label: 'Apple alert',
      target: 'AAPL',
      condition: { targetPrice: 200, priceDirection: 'above' },
      frequencyMinutes: 5
    });
    assert.ok(watch.id);
    assert.strictEqual(getWatcher(watch.id).condition.targetPrice, 200);
    assert.strictEqual(listWatchers('chat-1', { type: 'market' }).length, 1);
    assert.deepStrictEqual(normalizeWatchCondition('market', { priceDirection: 'above' }), {
      changePercentAbs: 5
    });
    const passiveMarketWatch = createWatcher({
      chatKey: 'chat-1',
      type: 'market',
      label: 'NVDA monitor',
      target: 'NVDA',
      condition: { priceDirection: 'above' },
      frequencyMinutes: 30
    });
    assert.strictEqual(passiveMarketWatch.condition.changePercentAbs, 5);
    assert.deepStrictEqual(
      evaluateWatchCondition(passiveMarketWatch, {
        value: { symbol: 'NVDA', price: 100, currency: 'USD', changePercent: -6 }
      }),
      { matched: true, reason: 'change -6.00% reached 5%' }
    );
    getDb()
      .prepare('UPDATE watchers SET conditionJson = ? WHERE id = ?')
      .run(JSON.stringify({ priceDirection: 'above' }), passiveMarketWatch.id);
    assert.strictEqual(getWatcher(passiveMarketWatch.id).condition.changePercentAbs, 5);
    assert.strictEqual(repairMarketWatchConditions('chat-1'), 1);
    assert.deepStrictEqual(
      JSON.parse(
        getDb()
          .prepare('SELECT conditionJson FROM watchers WHERE id = ?')
          .get(passiveMarketWatch.id).conditionJson
      ),
      { changePercentAbs: 5 }
    );
    assert.ok(getDueWatchers(Date.now() + 1).some((row) => row.id === watch.id));
    updateWatcherSchedule(watch.id, Date.now());
    assert.ok(getWatcher(watch.id).nextCheckAt > Date.now());
    const observation = recordWatchObservation(watch.id, {
      value: { symbol: 'AAPL', price: 201, currency: 'USD' },
      evidence: { provider: 'test' },
      confidence: 'high',
      rawSummary: 'AAPL 201 USD'
    });
    assert.strictEqual(getLatestWatchObservation(watch.id).id, observation.id);
    assert.strictEqual(listWatchObservations(watch.id, 5).length, 1);
    const alert = recordWatchAlert(watch.id, observation.id, 'price reached target');
    assert.strictEqual(getLastWatchAlert(watch.id).id, alert.id);
    assert.strictEqual(setWatcherStatus(watch.id, 'cancelled', 'chat-1'), true);
    assert.strictEqual(getWatcher(watch.id).status, 'cancelled');

    recordTokenUsage({
      gid: 'chat-1',
      provider: 'opencode',
      model: 'test-model',
      usage: {
        inputTokens: 100,
        outputTokens: 25,
        totalTokens: 125,
        cacheHitTokens: 40,
        cacheMissTokens: 60
      }
    });
    recordTokenUsage({
      gid: 'chat-1',
      provider: 'opencode',
      model: 'test-model',
      usage: {
        inputTokens: 10,
        outputTokens: 5,
        totalTokens: 15,
        cacheHitTokens: 0,
        cacheMissTokens: 10
      }
    });
    const usage = getTokenUsageSummary({ gid: 'chat-1' });
    assert.strictEqual(usage.length, 1);
    assert.strictEqual(usage[0].requests, 2);
    assert.strictEqual(usage[0].inputTokens, 110);
    assert.strictEqual(usage[0].outputTokens, 30);
    assert.strictEqual(usage[0].cacheHitTokens, 40);
    assert.strictEqual(usage[0].cacheMissTokens, 70);

    const promptedEventId = recordPromptedTools({
      gid: 'chat-1',
      toolNames: ['get_chat_history', 'deep_research', 'deep_research']
    });
    assert.ok(promptedEventId);
    const promptedRows = getPromptedToolSummary({ gid: 'chat-1' });
    assert.deepStrictEqual(promptedRows.map((row) => row.toolName).sort(), [
      'deep_research',
      'get_chat_history'
    ]);
    assert.strictEqual(promptedRows[0].promptCount, 1);
    const promptedSets = getPromptedToolSetSummary({ gid: 'chat-1' });
    assert.strictEqual(promptedSets[0].toolCount, 2);
    assert.deepStrictEqual(promptedSets[0].toolNames, ['get_chat_history', 'deep_research']);
    const promptedTotal = getPromptedToolEventSummary({ gid: 'chat-1' });
    assert.strictEqual(promptedTotal.promptedTurns, 1);
    assert.strictEqual(promptedTotal.exposures, 2);

    const waitStartedAt = Date.now();
    const waitResult = await executeToolCall(
      {
        function: {
          name: 'wait',
          arguments: { milliseconds: 5, reason: 'test async pause' }
        }
      },
      null,
      'chat-1',
      []
    );
    assert.strictEqual(waitResult.name, 'wait');
    assert.match(waitResult.content, /Wait complete after \d+ms/);
    assert.match(waitResult.content, /test async pause/);
    assert.ok(Date.now() - waitStartedAt >= 1);

    const toolPolicy = buildToolUseInstruction();
    assert.match(toolPolicy, /Current user timezone: .+Current user local time:/);
    assert.match(toolPolicy, /Current Unix time ms:/);
    assert.match(toolPolicy, /call create_scheduled_task/);
    assert.match(toolPolicy, /Do not convert clear task instructions into reminder text/);
    assert.match(toolPolicy, /previously sent, said, promised, checked, or repeated/);
    assert.match(toolPolicy, /A no-result from a narrow query is not proof/);
    assert.match(toolPolicy, /generated shareable artifacts under \.\/generated\//);
    assert.match(
      toolPolicy,
      /Do not write generated user-facing artifacts into the repository root/
    );
    assert.match(toolPolicy, /call save_fact_direction instead of save_memory/);
    assert.ok(
      LLM_TOOLS.some((tool) => tool.function?.name === 'save_fact_direction'),
      'facts/directions save tool should be available'
    );
    assert.ok(
      LLM_TOOLS.some((tool) => tool.function?.name === 'set_fact_direction_active'),
      'facts/directions active toggle tool should be available'
    );
    const memoryGroup = serializeBuiltinToolGroups(LLM_TOOLS).find(
      (group) => group.id === 'chat_memory'
    );
    assert.ok(
      memoryGroup.tools.some((tool) => tool.name === 'save_fact_direction'),
      'facts/directions should be grouped with chat memory tools'
    );
    const personaPrompt = getPersonaPrompt('chat-1');

    const sulkTool = LLM_TOOLS.find((tool) => tool.function?.name === 'set_sulk_state');
    assert.ok(sulkTool, 'sulking state tool should be available');
    assert.match(sulkTool.function.description, /semantic/i);
    assert.match(sulkTool.function.description, /Do not use keyword/);
    assert.match(toolPolicy, /call set_sulk_state/);
    assert.match(toolPolicy, /Do not use keyword, regex, phrase-list, or pattern matching/);
    const setSulkResult = await executeToolCall(
      {
        function: {
          name: 'set_sulk_state',
          arguments: {
            state: 'sulking',
            reason: 'The conversation vibe made a light sulking response feel natural.',
            duration_minutes: 15
          }
        }
      },
      'sulk-chat@g.us',
      'sulk-chat@g.us',
      []
    );
    assert.strictEqual(setSulkResult.name, 'set_sulk_state');
    assert.match(setSulkResult.content, /Sulking state updated/);
    const sulkConfig = loadGroupConfig('sulk-chat@g.us');
    assert.strictEqual(sulkConfig.sulkState, 'sulking');
    assert.strictEqual(sulkConfig.sulkSkippedCount, 0);
    const sulkPrompt = getPersonaPrompt('sulk-chat@g.us');
    assert.match(sulkPrompt, /currently sulking/);
    assert.match(sulkPrompt, /conversation flow/);
    assert.doesNotMatch(sulkPrompt, /I was sulking a little/);
    assert.strictEqual(
      shouldSkipSulkReply({ ...sulkConfig, sulkSkippedCount: 0 }, { random: () => 0.01 }),
      true
    );
    assert.strictEqual(
      shouldSkipSulkReply({ ...sulkConfig, sulkSkippedCount: 2 }, { random: () => 0.01 }),
      false
    );
    const expiredSulk = loadGroupConfig('expired-sulk@g.us');
    expiredSulk.sulkState = 'sulking';
    expiredSulk.sulkUntil = Date.now() - 1000;
    expiredSulk.sulkReason = 'Expired sulk state.';
    saveGroupConfig('expired-sulk@g.us', expiredSulk);
    assert.doesNotMatch(getPersonaPrompt('expired-sulk@g.us'), /currently sulking/);
    const clearSulkResult = await executeToolCall(
      {
        function: {
          name: 'set_sulk_state',
          arguments: {
            state: 'neutral',
            reason: 'The conversation repaired naturally.'
          }
        }
      },
      'sulk-chat@g.us',
      'sulk-chat@g.us',
      []
    );
    assert.match(clearSulkResult.content, /Sulking state cleared/);
    assert.strictEqual(loadGroupConfig('sulk-chat@g.us').sulkState, 'neutral');

    const fixedTimeContext = getCurrentTimeContext(
      new Date('2026-05-23T07:33:05.000Z'),
      'Asia/Baku'
    );
    assert.match(fixedTimeContext, /Current user timezone: Asia\/Baku \(UTC\+04:00\)/);
    assert.match(fixedTimeContext, /Current UTC time: 2026-05-23T07:33:05.000Z/);
    assert.match(fixedTimeContext, /Current Unix time ms: 1779521585000/);

    const pastScheduleResult = await executeToolCall(
      {
        function: {
          name: 'create_scheduled_message',
          arguments: {
            message: 'This should not be inserted.',
            fire_at: Date.now() - 1000,
            type: 'reminder'
          }
        }
      },
      'chat-1',
      'chat-1',
      []
    );
    assert.strictEqual(pastScheduleResult.name, 'create_scheduled_message');
    assert.match(pastScheduleResult.content, /must be in the future/);
    assert.strictEqual(
      listScheduledJobs('chat-1', { status: 'pending', limit: 10 }).some(
        (job) => job.message === 'This should not be inserted.'
      ),
      false
    );

    const futureTaskAt = Date.now() + 60_000;
    const scheduledTaskResult = await executeToolCall(
      {
        function: {
          name: 'create_scheduled_task',
          arguments: {
            instruction: 'Open liked playlist and gradually raise volume.',
            fire_at: futureTaskAt
          }
        }
      },
      'chat-1',
      'chat-1',
      []
    );
    assert.strictEqual(scheduledTaskResult.name, 'create_scheduled_task');
    assert.match(scheduledTaskResult.content, /Scheduled task #\d+/);
    const scheduledTask = listScheduledJobs('chat-1', { status: 'pending', limit: 20 }).find(
      (row) => row.message === 'Open liked playlist and gradually raise volume.'
    );
    assert.ok(scheduledTask, 'future task should be stored as a scheduled job');
    assert.strictEqual(scheduledTask.type, 'task');

    const recurringTaskAt = Date.now() + 90_000;
    const recurringTaskResult = await executeToolCall(
      {
        function: {
          name: 'create_recurring_task',
          arguments: {
            instruction: 'Check the latest deployment health and summarize it.',
            fire_at: recurringTaskAt,
            frequency: 'daily',
            repeat_limit: 3
          }
        }
      },
      'chat-1',
      'chat-1',
      []
    );
    assert.strictEqual(recurringTaskResult.name, 'create_recurring_task');
    assert.match(recurringTaskResult.content, /Scheduled recurring task #\d+/);
    const recurringTask = listScheduledJobs('chat-1', { status: 'pending', limit: 40 }).find(
      (row) => row.message === 'Check the latest deployment health and summarize it.'
    );
    assert.ok(recurringTask, 'recurring task should be stored as a scheduled job');
    assert.strictEqual(recurringTask.type, 'recurring_task');
    assert.strictEqual(recurringTask.recurrenceIntervalSeconds, 24 * 60 * 60);
    assert.strictEqual(recurringTask.recurrenceLimit, 3);
    assert.strictEqual(recurringTask.recurrenceCount, 0);
    assert.strictEqual(claimScheduledJob(recurringTask.id), true);
    markScheduledJobDelivered(recurringTask.id);
    const recurringTaskAfterRun = listScheduledJobs('chat-1', {
      status: 'pending',
      limit: 60
    }).find((row) => row.id === recurringTask.id);
    assert.ok(recurringTaskAfterRun, 'recurring task should return to pending after a run');
    assert.strictEqual(recurringTaskAfterRun.recurrenceCount, 1);
    assert.ok(recurringTaskAfterRun.fireAt > recurringTask.fireAt);

    const localFuture = new Date(Date.now() + 120_000);
    const localParts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Baku',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(localFuture);
    const localHour = localParts.find((part) => part.type === 'hour').value;
    const localMinute = localParts.find((part) => part.type === 'minute').value;
    const localTimeText = `${localHour}:${localMinute}de`;
    const correctedTaskResult = await executeToolCall(
      {
        function: {
          name: 'create_scheduled_task',
          arguments: {
            instruction: 'Run the local-time fallback task.',
            fire_at: Date.now() - 60_000
          }
        }
      },
      'chat-1',
      'chat-1',
      [],
      [
        {
          role: 'user',
          sender: 'tester',
          text: `${localTimeText} Run the local-time fallback task.`,
          timestamp: Date.now()
        }
      ]
    );
    assert.match(correctedTaskResult.content, /Scheduled task #\d+/);
    const correctedTask = listScheduledJobs('chat-1', { status: 'pending', limit: 30 }).find(
      (row) => row.message === 'Run the local-time fallback task.'
    );
    assert.ok(correctedTask, "past fire_at should be corrected from the user's local time text");
    assert.strictEqual(correctedTask.type, 'task');
    assert.ok(correctedTask.fireAt > Date.now());
    const correctedParts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Baku',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(new Date(correctedTask.fireAt));
    assert.strictEqual(correctedParts.find((part) => part.type === 'hour').value, localHour);
    assert.strictEqual(correctedParts.find((part) => part.type === 'minute').value, localMinute);

    const mismatchFuture = new Date(Date.now() + 180_000);
    const mismatchParts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Baku',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(mismatchFuture);
    const mismatchHour = mismatchParts.find((part) => part.type === 'hour').value;
    const mismatchMinute = mismatchParts.find((part) => part.type === 'minute').value;
    const mismatchTaskResult = await executeToolCall(
      {
        function: {
          name: 'create_scheduled_task',
          arguments: {
            instruction: 'Run the time_text precedence task.',
            fire_at: Date.now() + 30 * 60_000,
            time_text: `${mismatchHour}:${mismatchMinute}`
          }
        }
      },
      'chat-1',
      'chat-1',
      []
    );
    assert.match(mismatchTaskResult.content, /Scheduled task #\d+/);
    const mismatchTask = listScheduledJobs('chat-1', { status: 'pending', limit: 40 }).find(
      (row) => row.message === 'Run the time_text precedence task.'
    );
    const mismatchScheduledParts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Baku',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(new Date(mismatchTask.fireAt));
    assert.strictEqual(
      mismatchScheduledParts.find((part) => part.type === 'hour').value,
      mismatchHour
    );
    assert.strictEqual(
      mismatchScheduledParts.find((part) => part.type === 'minute').value,
      mismatchMinute
    );

    const rescheduledResult = await executeToolCall(
      {
        function: {
          name: 'reschedule_scheduled_job',
          arguments: {
            id: scheduledTask.id,
            fire_at: Date.now() + 45 * 60_000,
            time_text: `${mismatchHour}:${mismatchMinute}`
          }
        }
      },
      'chat-1',
      'chat-1',
      []
    );
    assert.strictEqual(rescheduledResult.name, 'reschedule_scheduled_job');
    assert.match(rescheduledResult.content, /Rescheduled task #\d+/);
    const rescheduledTask = listScheduledJobs('chat-1', { status: 'pending', limit: 40 }).find(
      (row) => row.id === scheduledTask.id
    );
    assert.strictEqual(rescheduledTask.message, 'Open liked playlist and gradually raise volume.');

    const savedFactResult = await executeToolCall(
      {
        function: {
          name: 'save_fact_direction',
          arguments: {
            content: 'Always answer deployment questions with rollback risk first.',
            kind: 'direction'
          }
        }
      },
      'chat-1',
      'chat-1',
      []
    );
    assert.strictEqual(savedFactResult.name, 'save_fact_direction');
    assert.match(savedFactResult.content, /Saved fact\/direction #\d+/);
    const promptedDirection = listAgentFactDirections('chat-1').find((row) =>
      row.content.includes('rollback risk')
    );
    assert.ok(promptedDirection, 'tool-saved fact/direction should be stored active');
    assert.match(buildAgentContextBlock('chat-1', 'status?'), /rollback risk first/);

    const inactiveFactResult = await executeToolCall(
      {
        function: {
          name: 'set_fact_direction_active',
          arguments: {
            id: promptedDirection.id,
            active: false
          }
        }
      },
      'chat-1',
      'chat-1',
      []
    );
    assert.strictEqual(inactiveFactResult.name, 'set_fact_direction_active');
    assert.match(inactiveFactResult.content, /inactive/);
    assert.doesNotMatch(buildAgentContextBlock('chat-1', 'status?'), /rollback risk first/);

    resetBuiltinToolRegistryForTests();
    assert.ok(
      getMergedTools([]).some((tool) => tool.function?.name === 'wait'),
      'wait should be enabled by default'
    );
    assert.ok(
      !getMergedTools([]).some((tool) => tool.function?.name === 'execute_command'),
      'shell execution should be disabled by default'
    );
    setBuiltinToolEnabled('wait', false);
    assert.ok(
      !getMergedTools([]).some((tool) => tool.function?.name === 'wait'),
      'disabled built-in tools should be filtered from the runtime tool list'
    );
    assert.ok(
      LLM_TOOLS.some((tool) => tool.function?.name === 'wait'),
      'raw built-in tool definitions should remain intact for admin state'
    );
    setBuiltinToolEnabled('wait', true);
    assert.ok(
      getMergedTools([]).some((tool) => tool.function?.name === 'wait'),
      're-enabled built-in tools should return to the runtime tool list'
    );
    const automationGroup = serializeBuiltinToolGroups(LLM_TOOLS).find(
      (group) => group.id === 'automation'
    );
    assert.ok(automationGroup, 'automation built-in tool group should be present');
    assert.ok(
      automationGroup.tools.some((tool) => tool.name === 'wait'),
      'wait should be grouped under automation'
    );
    assert.ok(
      automationGroup.tools.some((tool) => tool.name === 'create_scheduled_task'),
      'scheduled task tool should be grouped under automation'
    );
    assert.ok(
      automationGroup.tools.some((tool) => tool.name === 'create_recurring_task'),
      'recurring task tool should be grouped under automation'
    );
    assert.ok(
      automationGroup.tools.some((tool) => tool.name === 'reschedule_scheduled_job'),
      'reschedule tool should be grouped under automation'
    );
    setBuiltinToolGroupEnabled('automation', false, LLM_TOOLS);
    assert.ok(
      !getMergedTools([]).some((tool) => tool.function?.name === 'wait'),
      'disabling a built-in tool group should disable every tool in that group'
    );
    setBuiltinToolEnabled('wait', true);
    assert.ok(
      getMergedTools([]).some((tool) => tool.function?.name === 'wait'),
      'individual tool toggles should still override a group-level change'
    );
    setBuiltinToolGroupEnabled('automation', true, LLM_TOOLS);
    setBuiltinToolEnabled('execute_command', true);
    assert.ok(
      getMergedTools([]).some((tool) => tool.function?.name === 'execute_command'),
      'admin-enabled shell execution should enter the runtime tool list'
    );

    const shellResult = await executeToolCall(
      {
        function: {
          name: 'execute_command',
          arguments: { script: 'printf shell-ok', timeout: 2 }
        }
      },
      null,
      'chat-1',
      []
    );
    assert.strictEqual(shellResult.name, 'execute_command');
    const shellJson = JSON.parse(shellResult.content);
    assert.strictEqual(shellJson.stdout, 'shell-ok');
    assert.strictEqual(shellJson.stderr, '');
    assert.strictEqual(shellJson.exitCode, 0);
    assert.strictEqual(shellJson.cwd, shellSandboxPath);
    assert.strictEqual(shellJson.timedOut, false);

    process.env.WPBOT_HIDDEN_VALUE = 'must-not-leak';
    const scrubbedEnvResult = await executeToolCall(
      {
        function: {
          name: 'execute_command',
          arguments: { script: 'printenv WPBOT_HIDDEN_VALUE', timeout: 2 }
        }
      },
      null,
      'chat-1',
      []
    );
    const scrubbedEnvJson = JSON.parse(scrubbedEnvResult.content);
    assert.strictEqual(scrubbedEnvJson.stdout, '');
    assert.notStrictEqual(scrubbedEnvJson.exitCode, 0);

    const blockedShellResult = await executeToolCall(
      {
        function: {
          name: 'execute_command',
          arguments: { script: 'rm -rf /tmp/wpbot-danger-test' }
        }
      },
      null,
      'chat-1',
      []
    );
    assert.match(blockedShellResult.content, /blocked/i);

    const escapedShellResult = await executeToolCall(
      {
        function: {
          name: 'execute_command',
          arguments: { script: 'ls ..' }
        }
      },
      null,
      'chat-1',
      []
    );
    assert.match(escapedShellResult.content, /sandbox/i);

    console.log('agent features tests passed');
  } finally {
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.unlinkSync(`${dbPath}${suffix}`);
      } catch {}
    }
    try {
      fs.unlinkSync(builtinToolsConfigPath);
    } catch {}
    try {
      fs.rmSync(shellSandboxPath, { recursive: true, force: true });
    } catch {}
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
