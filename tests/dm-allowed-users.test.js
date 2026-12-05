const assert = require('assert');
process.env.OWNER_NUMBER = '100000000000001@lid';
const fs = require('fs');

process.env.HISTORY_DB_PATH = '/private/tmp/wpbot-dm-allowed-users-test.db';
for (const suffix of ['', '-wal', '-shm']) {
  try {
    fs.unlinkSync(process.env.HISTORY_DB_PATH + suffix);
  } catch {}
}

const {
  initHistoryDb,
  isAllowedDmUser,
  listAllowedDmUsers,
  normalizeDmUserId,
  recordSeenDmUser,
  setDmUserAllowed
} = require('../src/history');
const { OWNER_NUMBER } = require('../src/config');

initHistoryDb();

assert.strictEqual(normalizeDmUserId('+994 50-123-45-67@s.whatsapp.net'), '994501234567');
assert.strictEqual(isAllowedDmUser(OWNER_NUMBER), true);
assert.strictEqual(isAllowedDmUser('100000000000001@s.whatsapp.net'), true);
assert.strictEqual(isAllowedDmUser('994501234567@s.whatsapp.net'), false);

recordSeenDmUser('994501234567@s.whatsapp.net', {
  name: 'Seen User',
  createdBy: 'incoming-dm'
});
assert.strictEqual(isAllowedDmUser('994501234567@s.whatsapp.net'), false);
assert.strictEqual(listAllowedDmUsers().length, 0);
assert.deepStrictEqual(
  listAllowedDmUsers({ includeDisabled: true }).map((user) => ({
    userId: user.userId,
    name: user.name,
    enabled: user.enabled,
    createdBy: user.createdBy
  })),
  [
    {
      userId: '994501234567',
      name: 'Seen User',
      enabled: false,
      createdBy: 'incoming-dm'
    }
  ]
);

setDmUserAllowed('994501234567@s.whatsapp.net', true, {
  name: 'Test User',
  createdBy: OWNER_NUMBER
});
assert.strictEqual(isAllowedDmUser('994501234567@lid'), true);
assert.deepStrictEqual(listAllowedDmUsers(), [
  {
    userId: '994501234567',
    name: 'Test User',
    enabled: true,
    createdBy: 'incoming-dm',
    createdAt: listAllowedDmUsers()[0].createdAt,
    updatedAt: listAllowedDmUsers()[0].updatedAt
  }
]);

setDmUserAllowed('994501234567', false);
assert.strictEqual(isAllowedDmUser('994501234567@s.whatsapp.net'), false);
assert.strictEqual(listAllowedDmUsers().length, 0);
assert.strictEqual(listAllowedDmUsers({ includeDisabled: true })[0].enabled, false);

console.log('dm allowed users tests passed');
