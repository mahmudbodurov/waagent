// Admin panel bulk delete: facts, scheduled jobs, groups, DMs, MCP servers and built-in tools.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wpbot-bulk-delete-'));
process.env.OWNER_NUMBER = '994501234567';
process.env.HISTORY_DB_PATH = path.join(TMP, 'history.db');
process.env.BUILTIN_TOOLS_CONFIG_PATH = path.join(TMP, 'builtin-tools.json');

const history = require('../src/history');
const { initDb } = require('../src/db');
const { loadGroupConfig, saveGroupConfig, listGroupConfigs } = require('../src/group-config');
const { setDmNameConfig, listDmConfigs } = require('../src/dm-config');
const { bulkDelete } = require('../src/admin-ui/bulk-delete');
const { isBuiltinToolEnabled } = require('../src/tools/builtin-registry');
const { LLM_TOOLS, getToolName } = require('../src/tools/definitions');

async function main() {
  initDb();
  history.initHistoryDb();

  const a = history.saveAgentFactDirection('global', 'The office opens at nine', { kind: 'fact' });
  const b = history.saveAgentFactDirection('global', 'Answer briefly', { kind: 'direction' });
  const keep = history.saveAgentFactDirection('global', 'Keep this one', { kind: 'fact' });
  assert.deepStrictEqual(await bulkDelete('facts', [a.id, String(b.id), 99999]), {
    kind: 'facts',
    deleted: 2,
    skipped: []
  });
  const left = history.listAgentFactDirections('global', {
    allScopes: true,
    includeInactive: true
  });
  assert.deepStrictEqual(
    left.map((row) => row.id),
    [keep.id]
  );

  const job = history.createScheduledJob('dm_994501234567', 'message', 'hi', Date.now() + 60000);
  const jobId = job.id || job;
  assert.strictEqual((await bulkDelete('jobs', [jobId])).deleted, 1);
  assert.ok(!history.getScheduledJob(jobId), 'the job row is gone');

  const gid = '120363000000000001@g.us';
  saveGroupConfig(gid, { ...loadGroupConfig(gid), active: true });
  assert.ok(listGroupConfigs().some((g) => g.gid === gid));
  assert.strictEqual((await bulkDelete('groups', [gid])).deleted, 1);
  assert.ok(!listGroupConfigs().some((g) => g.gid === gid));

  const friend = '994551234567';
  setDmNameConfig(friend, 'Friend');
  history.setDmUserAllowed(friend, true, { name: 'Friend' });
  const dmResult = await bulkDelete('dms', [friend, '994501234567']);
  assert.strictEqual(dmResult.deleted, 1);
  assert.deepStrictEqual(dmResult.skipped, ['994501234567'], "the owner's DM is protected");
  assert.ok(!listDmConfigs().some((dm) => dm.senderNum === friend));
  assert.strictEqual(history.getAllowedDmUser(friend), null);

  assert.deepStrictEqual((await bulkDelete('mcp', ['not-registered'])).skipped, ['not-registered']);

  const tool = { name: getToolName(LLM_TOOLS.find((t) => isBuiltinToolEnabled(getToolName(t)))) };
  const toolResult = await bulkDelete('builtinTools', [tool.name, 'no_such_tool']);
  assert.strictEqual(toolResult.deleted, 1);
  assert.deepStrictEqual(toolResult.skipped, ['no_such_tool']);
  assert.strictEqual(isBuiltinToolEnabled(tool.name), false);

  await assert.rejects(() => bulkDelete('facts', []), /Nothing selected/);
  await assert.rejects(() => bulkDelete('everything', ['1']), /Unknown kind/);

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log('ok - admin bulk delete');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
