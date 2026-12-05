const assert = require('assert');
const os = require('os');
const path = require('path');

process.env.HISTORY_DB_PATH = path.join(os.tmpdir(), `wpbot-reclaim-${process.pid}.db`);

const {
  initHistoryDb,
  createScheduledJob,
  claimScheduledJob,
  getScheduledJob,
  reclaimStaleScheduledJobs
} = require('../src/history');

initHistoryDb();

const fireAt = Date.now() + 60_000;

// Recurring job stranded in 'sending' must be requeued so it fires again.
const recurring = createScheduledJob('dm_111', 'recurring_task', 'daily news', fireAt, '', {
  recurrenceIntervalSeconds: 86_400
});
assert.ok(claimScheduledJob(recurring.id), 'recurring job should claim');
assert.strictEqual(getScheduledJob(recurring.id).status, 'sending');

// One-off job stranded in 'sending' must be failed.
const oneOff = createScheduledJob('dm_111', 'task', 'send philosophy', fireAt, '');
assert.ok(claimScheduledJob(oneOff.id), 'one-off job should claim');
assert.strictEqual(getScheduledJob(oneOff.id).status, 'sending');

// A still-pending job must be left alone.
const pending = createScheduledJob('dm_111', 'task', 'untouched', fireAt, '');
assert.strictEqual(getScheduledJob(pending.id).status, 'pending');

// Negative maxAge makes the cutoff sit in the future so freshly-claimed jobs
// count as stale — deterministic without sleeping.
const reclaimed = reclaimStaleScheduledJobs(-100_000);
assert.strictEqual(reclaimed, 2, 'two sending jobs should be reclaimed');

assert.strictEqual(getScheduledJob(recurring.id).status, 'pending', 'recurring requeued');
assert.strictEqual(getScheduledJob(oneOff.id).status, 'failed', 'one-off failed');
assert.match(getScheduledJob(oneOff.id).failure, /Stranded in sending/);
assert.strictEqual(getScheduledJob(pending.id).status, 'pending', 'pending untouched');

// A large threshold leaves freshly-claimed jobs alone.
claimScheduledJob(recurring.id);
assert.strictEqual(reclaimStaleScheduledJobs(10 * 60 * 1000), 0, 'fresh job not reclaimed');
assert.strictEqual(getScheduledJob(recurring.id).status, 'sending');

console.log('reclaim stale jobs tests passed');
