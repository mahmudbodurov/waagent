const assert = require('assert');

process.env.OWNER_NUMBER = '100000000000001@lid';

const OWNER = '100000000000001@lid';
const OTHER = '994501234567@s.whatsapp.net';

function loadConfig(value) {
  if (value === undefined) delete process.env.DM_AUTO_READ;
  else process.env.DM_AUTO_READ = value;
  delete require.cache[require.resolve('../src/config')];
  return require('../src/config');
}

let config = loadConfig(undefined);
assert.strictEqual(config.DM_AUTO_READ_MODE, 'off');
assert.strictEqual(config.shouldAutoReadDm(OWNER), false);

config = loadConfig('false');
assert.strictEqual(config.shouldAutoReadDm(OWNER), false);

config = loadConfig('true');
assert.strictEqual(config.DM_AUTO_READ, true);
assert.strictEqual(config.shouldAutoReadDm(OWNER), true);
assert.strictEqual(config.shouldAutoReadDm(OTHER), true);

config = loadConfig('owner');
assert.strictEqual(config.DM_AUTO_READ, false);
assert.strictEqual(config.shouldAutoReadDm(OWNER), true);
assert.strictEqual(config.shouldAutoReadDm(OTHER), false);

config = loadConfig(' Owner ');
assert.strictEqual(config.DM_AUTO_READ_MODE, 'owner');

console.log('dm auto-read tests passed');
