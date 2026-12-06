// Vision falls back to the next provider when one fails, and skips providers without a key.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wpbot-vision-'));
process.env.OWNER_NUMBER = '100000000000001@lid';
process.env.HISTORY_DB_PATH = path.join(TMP, 'history.db');
process.env.LLM_PRIVACY = 'no_training';
process.env.OLLAMA_API_KEY = 'test-ollama';
process.env.OPENAI_API_KEY = 'test-openai';
delete process.env.ANTHROPIC_API_KEY;
delete process.env.XAI_API_KEY;
delete process.env.GROK_API_KEY;
delete process.env.OPENROUTER_API_KEY;
delete process.env.VISION_PROVIDERS;
delete process.env.LLM_PRIVACY_ALLOW;

const vision = require('../src/bot/vision');
const { resetServiceBreakers } = require('../src/services/breakers');

async function main() {
  const calls = [];
  vision.VISION_BACKENDS.ollama.run = async () => {
    calls.push('ollama');
    throw new Error('HTTP 402: Add usage credits');
  };
  vision.VISION_BACKENDS.openai.run = async (base64, prompt) => {
    calls.push('openai');
    assert.strictEqual(base64, Buffer.from('img').toString('base64'));
    assert.strictEqual(prompt, 'what is this');
    return ' a cat ';
  };
  vision.VISION_BACKENDS.anthropic.run = async () => {
    calls.push('anthropic');
    return 'never';
  };

  assert.strictEqual(await vision.analyzeImage(Buffer.from('img'), 'what is this'), 'a cat');
  assert.deepStrictEqual(calls, ['ollama', 'openai'], 'anthropic has no key, so it is skipped');

  process.env.VISION_PROVIDERS = 'openai, nope, ollama';
  assert.deepStrictEqual(vision.visionProviderOrder(), ['openai', 'ollama']);
  delete process.env.VISION_PROVIDERS;

  // Every provider failing gives null, not an exception.
  vision.VISION_BACKENDS.openai.run = async () => {
    throw new Error('HTTP 500');
  };
  assert.strictEqual(await vision.analyzeImage(Buffer.from('img2'), 'x'), null);

  resetServiceBreakers();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log('ok - vision fallback');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
