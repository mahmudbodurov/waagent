const { logger } = require('../../logger');
const ios = require('../../services/ios-device');
const { persistToolResult } = require('./shared');

function toolResult(gid, name, content, params) {
  persistToolResult(gid, name, content, params);
  return { role: 'tool', name, content, params };
}

/** iPhone control is owner-only and only from a private chat (WhatsApp DM, Telegram DM, web). */
function refusal(gid, sender) {
  const { isOwnerNumber } = require('../../config');
  if (!/^dm_/.test(String(gid || '')) || !isOwnerNumber(sender)) {
    return 'Refused: only the bot owner can control the iPhone, and only in a private chat.';
  }
  if (!ios.isIosConfigured()) {
    return 'iPhone control is not configured. Set IOS_WDA_URL (e.g. http://127.0.0.1:8100) after starting WebDriverAgent — see docs/ios.md.';
  }
  return null;
}

function iosTool(name, run) {
  return async (args = {}, context = {}) => {
    const { gid, sender } = context;
    logger.info(`[LLM] Tool call: ${name}(${JSON.stringify(args).slice(0, 120)})`);
    const refused = refusal(gid, sender);
    if (refused) return toolResult(gid, name, refused, args);
    try {
      return toolResult(gid, name, await run(args, context), args);
    } catch (err) {
      logger.warn(`[IOS] ${name} failed: ${err.message}`);
      return { ...toolResult(gid, name, `Error: ${err.message}`, args), error: true };
    }
  };
}

const iosToolHandlers = {
  ios_status: iosTool('ios_status', () => ios.getStatus()),
  ios_screen: iosTool('ios_screen', () => ios.describeScreen()),
  ios_screenshot: iosTool('ios_screenshot', async (args, { collectedImages }) => {
    const buffer = await ios.takeScreenshot();
    if (Array.isArray(collectedImages)) {
      collectedImages.push({ buffer, caption: args.caption || 'iPhone screen' });
    }
    return 'The screenshot will be sent to the chat. You cannot see it; use ios_screen to read the screen.';
  }),
  ios_tap: iosTool('ios_tap', (args) =>
    ios.tap({ x: args.x, y: args.y, label: args.label, long: args.long === true })
  ),
  ios_swipe: iosTool('ios_swipe', (args) => ios.swipe(args)),
  ios_type: iosTool('ios_type', (args) =>
    ios.typeText({ text: args.text, submit: args.submit === true })
  ),
  ios_press_button: iosTool('ios_press_button', (args) => ios.pressButton(args.button)),
  ios_open_app: iosTool('ios_open_app', (args) => ios.openApp(args.app)),
  ios_lock: iosTool('ios_lock', (args) => ios.lockDevice(args.locked !== false))
};

module.exports = { iosToolHandlers };
