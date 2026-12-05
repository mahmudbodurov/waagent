const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wpbot-group-stickers-'));
process.env.GROUPS_DIR = tmpDir;

const { groupDir, triggerStickerFileName, triggerStickerPath } = require('../src/group-config');

assert.strictEqual(
  groupDir('120363408783826030@g.us'),
  path.join(tmpDir, '120363408783826030@g.us')
);
assert.strictEqual(groupDir('../bad/group'), path.join(tmpDir, '.._bad_group'));

assert.strictEqual(triggerStickerFileName('hello world'), 'trigger_hello_world.webp');
assert.strictEqual(triggerStickerFileName('buy/sell:now?'), 'trigger_buy_sell_now.webp');
assert.strictEqual(triggerStickerFileName(''), 'trigger_trigger.webp');

const unsafePath = triggerStickerPath('120363408783826030@g.us', '../../buy/sell:now?');
assert.strictEqual(path.dirname(unsafePath), groupDir('120363408783826030@g.us'));
assert.strictEqual(path.basename(unsafePath), 'trigger_.._.._buy_sell_now.webp');

fs.rmSync(tmpDir, { recursive: true, force: true });

console.log('group sticker path tests passed');
