// When every provider fails, the owner gets the reason per provider; setup errors are not retried.
const assert = require('assert');

process.env.OWNER_NUMBER = '100000000000001@lid';

const { parseProviderFailures, providerFailureHint } = require('../src/providers/failure-hint');
const { withRetry } = require('../src/providers/resilience');

async function main() {
  const routerError =
    'All providers failed — OpenAI: OpenAI API key is not set; Ollama: Ollama chat failed with 402: {"error":"Add usage credits or subscribe"}\n; LM Studio: ECONNREFUSED';

  assert.deepStrictEqual(parseProviderFailures(routerError), [
    { provider: 'OpenAI', reason: 'no API key set' },
    { provider: 'Ollama', reason: 'out of credits / quota' },
    { provider: 'LM Studio', reason: 'not running / not installed' }
  ]);
  const hint = providerFailureHint(routerError);
  assert.match(hint, /• Ollama — out of credits/);
  assert.match(hint, /Settings/);
  assert.strictEqual(providerFailureHint('something else broke'), null);
  console.log('ok - provider failures become a short reason per provider');

  for (const message of ['OpenAI API key is not set', 'ECONNREFUSED']) {
    let calls = 0;
    await assert.rejects(
      withRetry(
        async () => {
          calls++;
          throw new Error(message);
        },
        { baseDelay: 1 }
      )
    );
    assert.strictEqual(calls, 1, `${message} must not be retried`);
  }
  let calls = 0;
  await assert.rejects(
    withRetry(
      async () => {
        calls++;
        throw new Error('socket hang up');
      },
      { baseDelay: 1 }
    )
  );
  assert.strictEqual(calls, 3, 'transient errors are still retried');
  console.log('ok - missing keys and closed apps fail fast; transient errors retry');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
