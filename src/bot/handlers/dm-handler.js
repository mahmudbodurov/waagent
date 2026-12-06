const { isOwnerNumber } = require('../../config');
const { isPanelCommand, maybeHandleAdminPanelCommand } = require('./admin-panel-command');
const { recordSeenDmUser, isAllowedDmUser } = require('../../history');
const { getDmHistoryKey } = require('../message-utils');
const { maybeHandleAgentCommand } = require('./agent-commands');
const { maybeHandleFeedCommand } = require('./feed-commands');
const { maybeHandlePrivacyCommand } = require('./privacy-command');
const { maybeHandleKernelCommand } = require('./kernel-command');
const {
  handleDmDma,
  handleDmHelp,
  handleDmBotStatus,
  handleDmSticker,
  handleDmMode,
  handleDmAdmin,
  handleDmTrigger,
  handleDmSurprise,
  handleDmMcp,
  handleDmNews,
  handleDmDigest,
  handleDmModel,
  handleDmDeepseek,
  handleDmProvider
} = require('./dm-sub-handlers');

const DM_COMMANDS = [
  {
    test: (cmd) =>
      cmd === '!bot dm list' ||
      cmd.startsWith('!bot dm allow') ||
      cmd.startsWith('!bot dm deny') ||
      cmd.startsWith('!bot dm add') ||
      cmd.startsWith('!bot dm remove'),
    handler: (ctx) =>
      handleDmDma(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.text, ctx.sender, ctx.isOwner)
  },
  {
    test: (cmd) => cmd === '!help' || cmd === '!commands',
    handler: (ctx) => handleDmHelp(ctx.sock, ctx.from, ctx.msg)
  },
  {
    test: (cmd) =>
      cmd === '!bot status' ||
      cmd === '!bot groups' ||
      cmd.startsWith('!bot on ') ||
      cmd.startsWith('!bot off ') ||
      cmd.startsWith('!bot users '),
    handler: (ctx) => handleDmBotStatus(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.text)
  },
  {
    test: (cmd) => cmd.startsWith('!bot sticker '),
    handler: (ctx) => handleDmSticker(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.text, ctx.sender)
  },
  {
    test: (cmd) => cmd.includes('!bot mode') || cmd.includes('!bot coder'),
    handler: (ctx) => handleDmMode(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.text, ctx.sender)
  },
  {
    test: (cmd) => isPanelCommand(cmd),
    handler: (ctx) =>
      maybeHandleAdminPanelCommand(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.isOwner)
  },
  {
    test: (cmd) => cmd.startsWith('!bot admin'),
    handler: (ctx) => handleDmAdmin(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.text, ctx.sender)
  },
  {
    test: (cmd) => cmd.startsWith('!bot trigger'),
    handler: (ctx) => handleDmTrigger(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.text, ctx.sender)
  },
  {
    test: (cmd) => cmd.startsWith('!bot surprise '),
    handler: (ctx) => handleDmSurprise(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.text)
  },
  {
    test: (cmd) => cmd.startsWith('!mcp'),
    handler: (ctx) => handleDmMcp(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.text)
  },
  {
    test: (cmd) => cmd === '!news',
    handler: (ctx) => handleDmNews(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.dmKey)
  },
  {
    test: (cmd) => cmd === '!digest',
    handler: (ctx) => handleDmDigest(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.dmKey)
  },
  {
    test: (cmd) => cmd.startsWith('!bot model'),
    handler: (ctx) => handleDmModel(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.text, ctx.dmKey)
  },
  {
    test: (cmd) => cmd.startsWith('!bot deepseek thinking'),
    handler: (ctx) => handleDmDeepseek(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.text)
  },
  {
    test: (cmd) => /^!bot privacy\b/.test(cmd),
    handler: (ctx) =>
      maybeHandlePrivacyCommand(ctx.sock, ctx.from, ctx.msg, ctx.text, { canChange: ctx.isOwner })
  },
  {
    test: (cmd) => cmd.startsWith('!bot provider'),
    handler: (ctx) => handleDmProvider(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.text, ctx.dmKey)
  },
  {
    test: (cmd) => cmd === '!roast',
    handler: async (ctx) => {
      const { getMessageHistory } = require('../../history');
      const { askLLMRoast } = require('../../llm');
      const result = await askLLMRoast(getMessageHistory(ctx.dmKey));
      await ctx.sock.sendMessage(
        ctx.from,
        { text: result || 'No roast available.' },
        { quoted: ctx.msg }
      );
      return true;
    }
  }
];

async function handleDmMessage(sock, msg, text, cmd, sender, hasVoice, hasMedia) {
  const from = msg.key.remoteJid;
  const pushName = msg.pushName;
  recordSeenDmUser(sender, { name: pushName, createdBy: 'incoming-dm' });
  if (!isAllowedDmUser(sender)) return true;
  const isOwner = isOwnerNumber(sender);
  const dmKey = getDmHistoryKey(sender);
  if (!text.trim() && !hasVoice && !hasMedia) return true;

  if (await maybeHandleAgentCommand(sock, from, msg, text, cmd, sender, dmKey)) return true;
  if (await maybeHandleFeedCommand(sock, from, msg, text, cmd, sender, dmKey)) return true;
  if (await maybeHandleKernelCommand(sock, from, msg, text, cmd, sender)) return true;

  const ctx = { sock, from, msg, cmd, text, sender, isOwner, dmKey };
  for (const route of DM_COMMANDS) {
    if (route.test(cmd)) return route.handler(ctx);
  }

  return false;
}

module.exports = { handleDmMessage };
