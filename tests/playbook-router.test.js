const assert = require('assert');

const {
  getLexicalRelevantPlaybooks,
  resetPlaybookRouterState,
  resolveSemanticSelections,
  selectRelevantPlaybooks,
  shortlistPlaybooks
} = require('../src/playbook-router');

function skill(name, description, instructions, extra = {}) {
  return {
    name,
    description,
    instructions,
    toolHints: extra.toolHints || '',
    enabled: extra.enabled !== false,
    updatedAt: extra.updatedAt || 1
  };
}

async function testSemanticMatchWithoutSharedKeywords() {
  resetPlaybookRouterState();
  const skills = [
    skill(
      'history_recovery',
      'Recover older messages when the current excerpt is insufficient.',
      'Use get_chat_history with narrow sender, date, and topic filters.',
      { toolHints: 'get_chat_history' }
    ),
    skill(
      'deep_research_brief',
      'Source-backed investigation for current facts.',
      'Use deep_research and cite sources.',
      { toolHints: 'deep_research' }
    )
  ];
  const prompt = 'Nigar invoice haqda dunen ne demisdi?';
  assert.deepStrictEqual(getLexicalRelevantPlaybooks(prompt, skills, 3), []);

  const selected = await selectRelevantPlaybooks(prompt, skills, {
    semanticSelector: async () => [
      { name: 'history_recovery', confidence: 0.91, reason: 'Needs old chat context' }
    ]
  });

  assert.deepStrictEqual(
    selected.map((item) => item.name),
    ['history_recovery']
  );
}

async function testNoMatchStaysEmpty() {
  resetPlaybookRouterState();
  const skills = [skill('schedule_followup', 'Create reminders.', 'Use create_scheduled_message.')];
  const selected = await selectRelevantPlaybooks('sadəcə salam ver', skills, {
    semanticSelector: async () => []
  });
  assert.deepStrictEqual(selected, []);
}

async function testDisabledAndLowConfidenceAreExcluded() {
  const skills = [
    skill('disabled_skill', 'Disabled.', 'Should not be selected.', { enabled: false }),
    skill('enabled_skill', 'Enabled.', 'Can be selected.')
  ];
  const candidates = shortlistPlaybooks('enabled', skills, 8);
  assert.deepStrictEqual(
    candidates.map((item) => item.name),
    ['enabled_skill']
  );
  assert.deepStrictEqual(
    resolveSemanticSelections(
      [
        { name: 'disabled_skill', confidence: 0.99, reason: 'No' },
        { name: 'enabled_skill', confidence: 0.2, reason: 'Too weak' }
      ],
      candidates,
      { maxSelected: 3, minConfidence: 0.6 }
    ),
    []
  );
}

async function testSemanticFailureFallsBackToLexical() {
  resetPlaybookRouterState();
  const skills = [skill('repo_skill', 'Use after reading a useful repo.', 'Distill repo steps.')];
  const selected = await selectRelevantPlaybooks('repo skill', skills, {
    semanticSelector: async () => {
      throw new Error('local model unavailable');
    },
    failureCooldownMs: 0
  });
  assert.deepStrictEqual(
    selected.map((item) => item.name),
    ['repo_skill']
  );
}

async function testNonLmStudioProviderStillUsesSemanticSelector() {
  resetPlaybookRouterState();
  let calls = 0;
  const skills = [
    skill(
      'history_recovery',
      'Recover older messages when current excerpt is insufficient.',
      'Use get_chat_history.'
    )
  ];
  const selected = await selectRelevantPlaybooks('what did Nigar say yesterday?', skills, {
    provider: 'opencode',
    model: 'selector-model',
    semanticSelector: async (_prompt, _candidates, options) => {
      calls++;
      assert.strictEqual(options.provider, 'opencode');
      assert.strictEqual(options.model, 'selector-model');
      return [{ name: 'history_recovery', confidence: 0.9, reason: 'Needs older chat' }];
    }
  });
  assert.strictEqual(calls, 1);
  assert.deepStrictEqual(
    selected.map((item) => item.name),
    ['history_recovery']
  );
}

async function testSemanticResultIsCached() {
  resetPlaybookRouterState();
  let calls = 0;
  const skills = [skill('history_recovery', 'Recover older messages.', 'Use get_chat_history.')];
  const options = {
    semanticSelector: async () => {
      calls++;
      return [{ name: 'history_recovery', confidence: 0.9, reason: 'Needs history' }];
    }
  };
  await selectRelevantPlaybooks('what did he say before?', skills, options);
  await selectRelevantPlaybooks('what did he say before?', skills, options);
  assert.strictEqual(calls, 1);
}

async function testSemanticFailureCooldownSkipsRepeatedTimeouts() {
  resetPlaybookRouterState();
  let calls = 0;
  const skills = [skill('repo_skill', 'Use after reading a useful repo.', 'Distill repo steps.')];
  const options = {
    failureCooldownMs: 60000,
    semanticSelector: async () => {
      calls++;
      throw new Error('timeout');
    }
  };
  await selectRelevantPlaybooks('repo skill', skills, options);
  await selectRelevantPlaybooks('repo skill', skills, options);
  assert.strictEqual(calls, 1);
}

(async () => {
  await testSemanticMatchWithoutSharedKeywords();
  await testNoMatchStaysEmpty();
  await testDisabledAndLowConfidenceAreExcluded();
  await testSemanticFailureFallsBackToLexical();
  await testNonLmStudioProviderStillUsesSemanticSelector();
  await testSemanticResultIsCached();
  await testSemanticFailureCooldownSkipsRepeatedTimeouts();
  console.log('playbook router tests passed');
})();
