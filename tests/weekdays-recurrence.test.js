// Weekday-only recurring tasks skip Saturday and Sunday (Asia/Baku).
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wpbot-weekdays-'));
process.env.HISTORY_DB_PATH = path.join(TMP, 'history.db');
const {
  initHistoryDb,
  createScheduledJob,
  getScheduledJob,
  markScheduledJobDelivered
} = require('../src/history');
initHistoryDb();

const DAY = 24 * 60 * 60 * 1000;
// Friday 2030-01-04 07:00 Baku = 03:00 UTC
const friday = Date.UTC(2030, 0, 4, 3, 0, 0);
const job = createScheduledJob('dm_994501234567', 'recurring_task', 'digest', friday, '', {
  intervalSeconds: 86400,
  weekdaysOnly: true
});
markScheduledJobDelivered(job.id);
const next = getScheduledJob(job.id).fireAt;
assert.ok(next >= Date.now(), 'rescheduled');
const day = new Date(next + 4 * 60 * 60 * 1000).getUTCDay();
assert.ok(day >= 1 && day <= 5, `next run is a weekday, got ${day}`);
assert.strictEqual((next - friday) % DAY, 0, 'same clock time');
fs.rmSync(TMP, { recursive: true, force: true });
console.log('weekdays recurrence tests passed');
