const assert = require('assert');

const {
  buildCliProviderPrompt,
  parseCliProviderResponse
} = require('../src/providers/cli-text-provider');
const { codexCliArgs, effectiveCodexModel } = require('../src/providers/codex-provider');
const { geminiCliArgs } = require('../src/providers/gemini-cli-provider');
const { normalizeOpinionProviders, SUPERIOR_OPINION_PROVIDERS } = require('../src/services/gemini');

const tools = [
  {
    type: 'function',
    function: {
      name: 'search_web',
      description: 'Search the web.',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query']
      }
    }
  }
];

const prompt = buildCliProviderPrompt(
  [{ role: 'user', content: 'Find current DeepSeek docs' }],
  tools,
  'Codex'
);
assert.match(prompt, /You are Codex/);
assert.match(prompt, /_call: tool_name/);
assert.match(prompt, /search_web/);
assert.match(prompt, /Find current DeepSeek docs/);

const parsedToolResponse = parseCliProviderResponse(
  '_call: search_web {"query":"DeepSeek docs"}',
  tools,
  'codex'
);
assert.deepStrictEqual(parsedToolResponse.message.tool_calls, [
  {
    id: parsedToolResponse.message.tool_calls[0].id,
    type: 'function',
    function: {
      name: 'search_web',
      arguments: { query: 'DeepSeek docs' }
    }
  }
]);

assert.strictEqual(effectiveCodexModel('codex'), '');
assert.strictEqual(effectiveCodexModel('codex-cli'), '');
assert.strictEqual(effectiveCodexModel('gpt-5'), 'gpt-5');
assert.deepStrictEqual(codexCliArgs('gpt-5', '/tmp/out.txt'), [
  'exec',
  '--sandbox',
  'read-only',
  '--full-auto',
  '--skip-git-repo-check',
  '--ephemeral',
  '--output-last-message',
  '/tmp/out.txt',
  '-m',
  'gpt-5',
  '-'
]);

assert.deepStrictEqual(geminiCliArgs('gemini-test'), [
  '--approval-mode',
  'plan',
  '--skip-trust',
  '--output-format',
  'text',
  '-m',
  'gemini-test',
  '-p',
  'Answer the request from stdin.'
]);

assert.deepStrictEqual(normalizeOpinionProviders([]), SUPERIOR_OPINION_PROVIDERS);
assert.deepStrictEqual(normalizeOpinionProviders(['codex', 'bad', 'gemini_cli']), [
  'codex',
  'gemini_cli'
]);

console.log('cli provider tests passed');
