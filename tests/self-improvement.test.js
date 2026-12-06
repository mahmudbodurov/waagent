// Skill learning saves reusable playbooks; read_bot_logs is owner-only and hides secrets.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wpbot-self-improve-'));
process.env.OWNER_NUMBER = '994501234567@s.whatsapp.net';
process.env.HISTORY_DB_PATH = path.join(TMP, 'history.db');
delete process.env.SKILL_LEARNING;

const { initHistoryDb, getAgentSkill } = require('../src/history');
initHistoryDb();
const learning = require('../src/skill-learning');
const { LOG_DIR, getCurrentLogFilePath } = require('../src/logger');
const {
  diagnosticsToolHandlers,
  recentLogLines
} = require('../src/tools/executor/diagnostics-handlers');

const steps = [
  { name: 'tool_discovery', content: 'found' },
  { name: 'web_search', params: { q: 'x' }, content: 'results' },
  { name: 'read_url', params: { url: 'https://example.com' }, content: 'page' },
  { name: 'read_url', params: { url: 'https://example.org' }, content: 'page 2' }
];
const good = {
  action: 'create',
  name: 'compare_product_prices',
  description: 'Compare prices of a product across shops',
  instructions:
    '1. Search the web for the product. 2. Read the top shop pages. 3. List prices with sources.',
  toolHints: 'web_search, read_url'
};

async function main() {
  // Too few useful steps: nothing to learn.
  assert.strictEqual(learning.learnableSteps({ text: 'ok' }, steps.slice(0, 2)), null);
  assert.strictEqual(learning.learnableSteps({ text: 'ok' }, steps).length, 3);

  let prompts = 0;
  const saved = await learning.learnFromLoop(
    { text: 'Here are the prices' },
    { prompt: 'compare iphone prices', gid: 'dm_994501234567', toolResults: steps },
    {
      now: 1_000_000,
      callModel: async (prompt) => {
        prompts += 1;
        assert.match(prompt, /web_search/);
        assert.doesNotMatch(prompt, /tool_discovery\(/);
        return `Sure:\n${JSON.stringify(good)}`;
      }
    }
  );
  assert.strictEqual(saved.name, 'compare_product_prices');
  assert.match(getAgentSkill('compare_product_prices').description, /\(learned\)/);

  // Cooldown: a second run right after does not call the model.
  await learning.learnFromLoop(
    { text: 'x' },
    { prompt: 'p', gid: 'g', toolResults: steps },
    { now: 1_000_001, callModel: async () => (prompts += 1) }
  );
  assert.strictEqual(prompts, 1);

  // Bad decisions are refused.
  assert.strictEqual(
    learning.applyDecision({ ...good, name: 'new_one', instructions: 'short' }),
    null
  );
  assert.strictEqual(
    learning.applyDecision({
      ...good,
      name: 'p2',
      instructions: `${good.instructions} key sk-proj-abcdefghijklmnopqrstuvwx`
    }),
    null
  );
  assert.strictEqual(
    learning.applyDecision({
      ...good,
      name: 'p3',
      instructions: `${good.instructions} Message 994501234567.`
    }),
    null
  );
  assert.strictEqual(learning.applyDecision({ ...good, action: 'update', name: 'missing' }), null);
  assert.strictEqual(learning.applyDecision(good), null, 'create does not overwrite');
  assert.ok(
    learning.applyDecision({
      ...good,
      action: 'update',
      instructions: `${good.instructions} 4. Note delivery cost.`
    })
  );
  assert.strictEqual(learning.parseDecision('no json here'), null);

  // read_bot_logs
  const file = getCurrentLogFilePath();
  const existed = fs.existsSync(file);
  const before = existed ? fs.readFileSync(file) : null;
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.appendFileSync(
    file,
    '[2026-01-01T00:00:00.000Z] [ERROR] [VISION] selftest ollama failed: HTTP 402\n' +
      '[2026-01-01T00:00:00.000Z] [INFO] [VISION] selftest info line\n' +
      '[2026-01-01T00:00:00.000Z] [ERROR] [X] selftest leaked sk-proj-abcdefghijklmnopqrstuvwx\n'
  );
  try {
    const errors = recentLogLines({ level: 'error', query: 'selftest' });
    assert.strictEqual(errors.length, 2);
    assert.match(errors[0], /HTTP 402/);
    assert.match(errors[1], /line hidden/);
    assert.strictEqual(recentLogLines({ level: 'all', query: 'selftest' }).length, 3);

    const owner = await diagnosticsToolHandlers.read_bot_logs(
      { query: 'selftest' },
      { gid: 'dm_994501234567', sender: '994501234567@s.whatsapp.net' }
    );
    assert.match(owner.content, /HTTP 402/);
    const stranger = await diagnosticsToolHandlers.read_bot_logs(
      { query: 'selftest' },
      { gid: 'dm_994500000000', sender: '994500000000@s.whatsapp.net' }
    );
    assert.match(stranger.content, /^Refused/);
    const group = await diagnosticsToolHandlers.read_bot_logs(
      {},
      { gid: '120363000000000000@g.us', sender: '994501234567@s.whatsapp.net' }
    );
    assert.match(group.content, /^Refused/);
  } finally {
    if (existed) fs.writeFileSync(file, before);
    else fs.rmSync(file, { force: true });
  }

  // restart_bot: owner-only, exits after a delay so the reply can go out first
  const { restartBotTool } = require('../src/tools/executor/diagnostics-handlers');
  const refused = await restartBotTool(
    {},
    { gid: 'dm_994500000000', sender: '994500000000@s.whatsapp.net' },
    () => assert.fail('stranger must not restart the bot')
  );
  assert.match(refused.content, /^Refused/);
  let exitCode = null;
  const realSetTimeout = global.setTimeout;
  global.setTimeout = (fn) => {
    fn();
    return { unref() {} };
  };
  try {
    const ok = await restartBotTool(
      { reason: 'test' },
      { gid: 'dm_994501234567', sender: '994501234567@s.whatsapp.net' },
      (code) => {
        exitCode = code;
      }
    );
    assert.match(ok.content, /Restarting/);
    assert.strictEqual(exitCode, 0);
    const again = await restartBotTool(
      {},
      { gid: 'dm_994501234567', sender: '994501234567@s.whatsapp.net' },
      () => {}
    );
    assert.match(again.content, /already scheduled/);
  } finally {
    global.setTimeout = realSetTimeout;
  }

  // The control socket's strict umask must not leak into the rest of the process.
  process.env.ADMIN_UI_CONTROL_SOCKET = path.join(TMP, 'ctl.sock');
  const umaskBefore = process.umask();
  const server = require('../src/admin-ui/control-socket').startControlSocket({
    createLink: async () => ({})
  });
  assert.strictEqual(process.umask(), umaskBefore, 'umask restored synchronously');
  await new Promise((resolve) => server.on('listening', resolve));
  assert.strictEqual(fs.statSync(process.env.ADMIN_UI_CONTROL_SOCKET).mode & 0o777, 0o600);
  server.close();

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log('ok - self improvement (skill learning, read_bot_logs, restart_bot)');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
