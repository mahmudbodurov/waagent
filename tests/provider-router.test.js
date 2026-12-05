const assert = require('assert');
const fs = require('fs');

process.env.DM_CONFIG_PATH = '/private/tmp/wpbot-provider-router-test-dm-config.json';
try {
  fs.unlinkSync(process.env.DM_CONFIG_PATH);
} catch {}

const {
  getProviderForGid,
  getModelForGid,
  getDeepSeekConfigForGid,
  orderProviders,
  setDmModel,
  setDmProvider
} = require('../src/providers/router');
const { setDmDeepSeekConfig } = require('../src/dm-config');

function namesFor(preferred) {
  return orderProviders(
    [
      ['Ollama', async () => {}],
      ['Gemini', async () => {}],
      ['Gemini CLI', async () => {}],
      ['DeepSeek', async () => {}],
      ['Codex', async () => {}],
      ['OpenCode', async () => {}],
      ['LM Studio', async () => {}]
    ],
    preferred
  ).map(([name]) => name);
}

assert.deepStrictEqual(namesFor('ollama'), [
  'Ollama',
  'OpenCode',
  'DeepSeek',
  'LM Studio',
  'Gemini',
  'Codex',
  'Gemini CLI'
]);

assert.deepStrictEqual(namesFor('gemini'), [
  'Gemini',
  'OpenCode',
  'Ollama',
  'DeepSeek',
  'LM Studio',
  'Codex',
  'Gemini CLI'
]);

assert.deepStrictEqual(namesFor('gemini_cli'), [
  'Gemini CLI',
  'OpenCode',
  'Ollama',
  'DeepSeek',
  'LM Studio',
  'Gemini',
  'Codex'
]);

assert.deepStrictEqual(namesFor('deepseek'), [
  'DeepSeek',
  'OpenCode',
  'Ollama',
  'LM Studio',
  'Gemini',
  'Codex',
  'Gemini CLI'
]);

assert.deepStrictEqual(namesFor('codex'), [
  'Codex',
  'OpenCode',
  'Ollama',
  'DeepSeek',
  'LM Studio',
  'Gemini',
  'Gemini CLI'
]);

assert.deepStrictEqual(namesFor('opencode'), [
  'OpenCode',
  'Ollama',
  'DeepSeek',
  'LM Studio',
  'Gemini',
  'Codex',
  'Gemini CLI'
]);

assert.deepStrictEqual(namesFor('lmstudio'), [
  'LM Studio',
  'OpenCode',
  'Ollama',
  'DeepSeek',
  'Gemini',
  'Codex',
  'Gemini CLI'
]);

setDmModel('994501234567', 'opencode', 'ring-2.6-1t-free');
assert.strictEqual(getModelForGid('opencode', 'dm_994501234567'), 'ring-2.6-1t-free');
setDmProvider('994501234567', 'LMStudio');
assert.strictEqual(getProviderForGid('dm_994501234567'), 'lmstudio');
setDmDeepSeekConfig('994501234567', {
  thinking: 'enabled',
  reasoningEffort: 'high'
});
assert.deepStrictEqual(getDeepSeekConfigForGid('dm_994501234567'), {
  thinking: 'enabled',
  reasoningEffort: 'high'
});

console.log('provider router tests passed');
