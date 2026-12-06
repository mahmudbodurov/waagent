const assert = require('assert');
const http = require('http');
const os = require('os');
const path = require('path');

process.env.OWNER_NUMBER = '100000000000001@lid';
process.env.HISTORY_DB_PATH = path.join(os.tmpdir(), `wpbot-privacy-${process.pid}.db`);
process.env.ENV_FILE_PATH = path.join(os.tmpdir(), `wpbot-privacy-${process.pid}.env`);
for (const key of ['LLM_PRIVACY', 'LLM_PRIVACY_ALLOW', 'LLM_PRIVACY_TRUST', 'GEMINI_PAID_TIER']) {
  delete process.env[key];
}
process.env.OPENAI_API_KEY = 'test-openai-key';
process.env.OPENROUTER_API_KEY = 'test-openrouter-key';
process.env.LMSTUDIO_API_URL = 'http://127.0.0.1:1234/v1';
process.env.OPENCODE_API_URL = 'https://opencode.ai/zen/v1';

const privacy = require('../src/providers/privacy');
const {
  buildRequestBody,
  openRouterProviderPrefs
} = require('../src/providers/openai-compatible-providers');
const {
  toAnthropicMessages,
  buildAnthropicRequest,
  parseAnthropicResponse
} = require('../src/providers/anthropic-provider');
const { commandCodeArgs } = require('../src/providers/commandcode-provider');
const { runPrivacyCommand } = require('../src/bot/handlers/privacy-command');
const { providerChoiceError } = require('../src/bot/provider-helpers');
const { lanHostname } = require('../src/feeds/setup-server');
const { linkMessages } = require('../src/feeds/link-message');

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function main() {
  // --- Privacy levels: default no_training blocks providers that may train.
  assert.strictEqual(privacy.privacyLevel(), 'no_training');
  assert.strictEqual(privacy.evaluateProvider('deepseek', 'deepseek-chat').allowed, false);
  assert.match(privacy.evaluateProvider('deepseek').reason, /DeepSeek/);
  assert.strictEqual(privacy.evaluateProvider('gemini').allowed, false);
  assert.strictEqual(privacy.evaluateProvider('opencode', 'big-pickle').allowed, false);
  assert.strictEqual(privacy.evaluateProvider('opencode', 'some-paid-model').allowed, true);
  assert.strictEqual(privacy.evaluateProvider('openai').allowed, true);
  assert.strictEqual(privacy.evaluateProvider('anthropic').allowed, true);
  assert.strictEqual(privacy.evaluateProvider('lmstudio').allowed, true);
  assert.strictEqual(privacy.evaluateProvider('codex').allowed, false);
  assert.strictEqual(privacy.evaluateProvider('unknown-thing').allowed, false);

  process.env.GEMINI_PAID_TIER = 'true';
  assert.strictEqual(privacy.evaluateProvider('gemini').allowed, true);
  delete process.env.GEMINI_PAID_TIER;

  // zdr is stricter: OpenAI keeps data 30 days unless the owner says they have ZDR.
  assert.strictEqual(privacy.evaluateProvider('openai', null, 'zdr').allowed, false);
  assert.strictEqual(privacy.evaluateProvider('ollama', null, 'zdr').allowed, true);
  assert.strictEqual(privacy.evaluateProvider('openrouter', null, 'zdr').allowed, true);
  process.env.LLM_PRIVACY_TRUST = 'openai:zdr';
  assert.strictEqual(privacy.evaluateProvider('openai', null, 'zdr').allowed, true);
  delete process.env.LLM_PRIVACY_TRUST;
  assert.strictEqual(privacy.evaluateProvider('deepseek', null, 'off').allowed, true);

  process.env.LLM_PRIVACY_ALLOW = 'deepseek';
  const allowed = privacy.evaluateProvider('deepseek');
  assert.strictEqual(allowed.allowed, true);
  assert.strictEqual(allowed.overridden, true);
  delete process.env.LLM_PRIVACY_ALLOW;

  // --- Provider switch is refused with the reason.
  assert.match(providerChoiceError('deepseek'), /won't send/);
  assert.match(providerChoiceError('nope'), /Unknown provider/);
  assert.strictEqual(providerChoiceError('openai'), null);

  // --- !bot privacy command: show anywhere, change only as owner, persists to .env.
  assert.match(runPrivacyCommand('!bot privacy', { canChange: false }), /⛔ deepseek/);
  assert.match(runPrivacyCommand('!bot privacy zdr', { canChange: false }), /Only the owner/);
  assert.strictEqual(runPrivacyCommand('hello', { canChange: true }), null);
  runPrivacyCommand('!bot privacy allow deepseek', { canChange: true });
  assert.strictEqual(process.env.LLM_PRIVACY_ALLOW, 'deepseek');
  assert.strictEqual(providerChoiceError('deepseek'), null);
  runPrivacyCommand('!bot privacy deny deepseek', { canChange: true });
  assert.strictEqual(process.env.LLM_PRIVACY_ALLOW, '');
  runPrivacyCommand('!bot privacy trust openai zdr', { canChange: true });
  assert.strictEqual(process.env.LLM_PRIVACY_TRUST, 'openai:zdr');
  runPrivacyCommand('!bot privacy untrust openai', { canChange: true });
  assert.strictEqual(process.env.LLM_PRIVACY_TRUST, '');
  runPrivacyCommand('!bot privacy zdr', { canChange: true });
  assert.strictEqual(privacy.privacyLevel(), 'zdr');
  runPrivacyCommand('!bot privacy no-training', { canChange: true });
  assert.strictEqual(privacy.privacyLevel(), 'no_training');

  // --- OpenRouter routing prefs follow the privacy level.
  assert.deepStrictEqual(openRouterProviderPrefs('zdr'), { data_collection: 'deny', zdr: true });
  assert.deepStrictEqual(openRouterProviderPrefs('no_training'), { data_collection: 'deny' });
  assert.strictEqual(openRouterProviderPrefs('off'), undefined);
  const orBody = buildRequestBody('openrouter', [{ role: 'user', content: 'hi' }], 0.5, {
    tools: []
  }).body;
  assert.deepStrictEqual(orBody.provider, { data_collection: 'deny' });

  // OpenAI: no stored completions, no temperature (GPT-6 reasoning models reject it).
  const oaBody = buildRequestBody('openai', [{ role: 'user', content: 'hi' }], 0.7, {
    tools: []
  }).body;
  assert.strictEqual(oaBody.store, false);
  assert.strictEqual(oaBody.temperature, undefined);
  assert.strictEqual(oaBody.reasoning_effort, 'none');

  // OpenAI-compatible call against a fake local server.
  let seen = null;
  const server = await listen((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen = { url: req.url, auth: req.headers.authorization, body: JSON.parse(body) };
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('x-zero-data-retention', 'true');
      res.end(
        JSON.stringify({
          choices: [{ message: { content: 'pong' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 3, completion_tokens: 1 }
        })
      );
    });
  });
  const config = require('../src/config');
  config.OPENAI_API_URL = `http://127.0.0.1:${server.address().port}/v1`;
  const { callOpenAIChat } = require('../src/providers/openai-compatible-providers');
  const result = await callOpenAIChat([{ role: 'user', content: 'ping' }], 0.2, { tools: [] });
  server.close();
  assert.strictEqual(seen.url, '/v1/chat/completions');
  assert.strictEqual(seen.auth, 'Bearer test-openai-key');
  assert.strictEqual(result.message.content, 'pong');
  assert.strictEqual(result.zeroDataRetention, true);

  // --- Anthropic message conversion.
  const converted = toAnthropicMessages([
    { role: 'system', content: 'Be brief.' },
    { role: 'user', content: 'weather?' },
    {
      role: 'assistant',
      content: '',
      tool_calls: [
        { id: 'call:1', function: { name: 'get_weather', arguments: '{"city":"Baku"}' } }
      ]
    },
    { role: 'tool', tool_call_id: 'call:1', content: 'sunny' },
    { role: 'assistant', content: 'It is sunny.' }
  ]);
  assert.strictEqual(converted.system, 'Be brief.');
  assert.strictEqual(converted.messages[0].role, 'user');
  const toolUse = converted.messages[1].content.find((b) => b.type === 'tool_use');
  assert.strictEqual(toolUse.id, 'call_1');
  assert.deepStrictEqual(toolUse.input, { city: 'Baku' });
  assert.strictEqual(converted.messages[2].content[0].type, 'tool_result');
  assert.strictEqual(converted.messages[2].content[0].tool_use_id, 'call_1');
  assert.strictEqual(converted.messages.at(-1).role, 'user', 'no assistant prefill');

  // A tool_use without a result still gets one, so the API does not reject the history.
  const orphan = toAnthropicMessages([
    { role: 'user', content: 'x' },
    { role: 'assistant', content: '', tool_calls: [{ function: { name: 'a', arguments: {} } }] },
    { role: 'user', content: 'y' }
  ]);
  assert.strictEqual(orphan.messages[2].content[0].type, 'tool_result');

  const request = buildAnthropicRequest([{ role: 'user', content: 'hi' }], { tools: [] });
  assert.strictEqual(request.model, 'claude-haiku-5-5', 'the cheapest Claude model is the default');
  assert.strictEqual(request.fallbacks, 'default');
  assert.strictEqual(request.temperature, undefined);
  assert.strictEqual(request.thinking, undefined);

  const parsed = parseAnthropicResponse({
    content: [
      { type: 'thinking', thinking: 'hidden' },
      { type: 'text', text: 'Hi' },
      { type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: { city: 'Baku' } }
    ],
    stop_reason: 'tool_use',
    usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 2 }
  });
  assert.strictEqual(parsed.message.content, 'Hi');
  assert.strictEqual(parsed.message.tool_calls[0].function.name, 'get_weather');
  assert.strictEqual(parsed.usage.inputTokens, 12);
  const refused = parseAnthropicResponse({ content: [], stop_reason: 'refusal', usage: {} });
  assert.match(refused.message.content, /declined/);

  // --- Command Code CLI never runs in --yolo mode.
  const args = commandCodeArgs('some-model');
  assert.ok(args.includes('-p') && args.includes('--skip-onboarding'));
  assert.deepStrictEqual(args.slice(-2), ['-m', 'some-model']);
  assert.ok(!args.includes('--yolo'));

  // --- Router refuses instead of sending chat data to a blocked provider.
  const { callProvider } = require('../src/providers/router');
  await assert.rejects(
    callProvider([{ role: 'user', content: 'hi' }], 0.2, null, { providerOverride: 'deepseek' }),
    (err) => err.privacyBlocked === true && /deepseek/.test(err.message)
  );

  // --- Setup links: WhatsApp-tappable host and URL alone in its own message.
  assert.strictEqual(lanHostname('192.168.31.250', 'sslip'), '192-168-31-250.sslip.io');
  assert.strictEqual(lanHostname('192.168.31.250', 'ip'), '192.168.31.250');
  assert.strictEqual(lanHostname('192.168.31.250', 'bot.lan'), 'bot.lan');
  const [info, url] = linkMessages('Connect', {
    url: 'http://192-168-1-5.sslip.io:3311/s/abc',
    ipUrl: 'http://192.168.1.5:3311/s/abc',
    expiresAt: Date.now() + 15 * 60000,
    reach: ''
  });
  assert.strictEqual(url, 'http://192-168-1-5.sslip.io:3311/s/abc');
  assert.match(info, /192\.168\.1\.5:3311/);

  require('fs').rmSync(process.env.ENV_FILE_PATH, { force: true });
  console.log('providers-privacy tests passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
