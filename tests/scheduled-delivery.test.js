const assert = require('assert');
process.env.OWNER_NUMBER = '100000000000001@lid';

const {
  resolveScheduledChatJid,
  formatScheduledSenderLabel,
  buildScheduledPayload
} = require('../src/scheduled-delivery');

assert.strictEqual(resolveScheduledChatJid('dm_100000000000001'), '100000000000001@lid');
assert.strictEqual(resolveScheduledChatJid('120363000000000000@g.us'), '120363000000000000@g.us');
assert.strictEqual(resolveScheduledChatJid('dm_994501234567'), '994501234567@s.whatsapp.net');

assert.strictEqual(formatScheduledSenderLabel('dm_100000000000001'), '');
assert.strictEqual(formatScheduledSenderLabel('994501234567@s.whatsapp.net'), '@994501234567 — ');

assert.deepStrictEqual(
  buildScheduledPayload({
    type: 'reminder',
    sender: 'dm_100000000000001',
    message: 'Grafananı yoxlamağı unutma!'
  }),
  { text: '⏰ *Reminder!* Grafananı yoxlamağı unutma!' }
);

assert.deepStrictEqual(
  buildScheduledPayload({
    type: 'message',
    sender: '994501234567@s.whatsapp.net',
    message: 'Deploy vaxtıdır'
  }),
  { text: '📬 *Scheduled message from 994501234567:*\n\nDeploy vaxtıdır' }
);

console.log('scheduled delivery tests passed');
