const { loadGroupConfig } = require('../../group-config');
const { maybeHandleAgentCommand } = require('./agent-commands');
const { maybeHandleFeedCommand } = require('./feed-commands');
const { maybeHandlePrivacyCommand } = require('./privacy-command');
const {
  handleHelp,
  handleBotToggle,
  handleMcpCommands,
  handleBotGroups,
  handleBotMode,
  handleBotPersona,
  handleBotModel,
  handleBotProvider,
  handleBotDeepseek,
  handleBotSchedule,
  handleBotToggles
} = require('./group-config-handlers');
const { handleBotAdmin } = require('./group-admin-handlers');
const { handleBotSticker, handleBotTrigger, handleSurprise } = require('./group-sticker-handlers');
const { handleAiAgent } = require('./group-ai-handlers');
const {
  handleDigest,
  handleNews,
  handleWeather,
  handleCurrency,
  handleSearch,
  handlePoll,
  handleTodo,
  handleWatch
} = require('./group-utility-handlers');

const AI_CMD_LIST = [
  '!summary',
  '!tasks',
  '!decide',
  '!translate',
  '!mood',
  '!followups',
  '!roast',
  '!vibecheck',
  '!fact',
  '!8ball',
  '!pin',
  '!tldr',
  '!debate',
  '!redefine'
];

const GROUP_COMMANDS = [
  {
    test: (cmd) => cmd === '!help' || cmd === '!commands',
    handler: (ctx) => handleHelp(ctx.sock, ctx.from, ctx.msg)
  },
  {
    test: (cmd) => cmd === '!bot on' || cmd === '!bot off' || cmd === '!bot status',
    handler: (ctx) => handleBotToggle(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.sender, ctx.gc)
  },
  {
    test: (cmd) => cmd === '!mcp list' || cmd === '!mcp tools',
    handler: (ctx) => handleMcpCommands(ctx.sock, ctx.from, ctx.msg, ctx.cmd)
  },
  {
    test: (cmd) => cmd === '!bot groups' || cmd === '!bot users',
    handler: (ctx) =>
      handleBotGroups(ctx.sock, ctx.from, ctx.msg, ctx.cmd, (chats) =>
        require('../message-utils').cacheGroupListMetadata(chats)
      )
  },
  {
    test: (cmd) => cmd.startsWith('!bot admin'),
    handler: (ctx) =>
      handleBotAdmin(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.text, ctx.sender, ctx.gc)
  },
  {
    test: (cmd) => cmd.startsWith('!bot sticker'),
    handler: (ctx) =>
      handleBotSticker(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.text, ctx.sender, ctx.gc)
  },
  {
    test: (cmd) =>
      cmd === '!bot mode' ||
      cmd === '!bot mode llm' ||
      cmd === '!bot mode regex' ||
      cmd === '!bot coder' ||
      cmd === '!bot mode coder',
    handler: (ctx) => handleBotMode(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.sender, ctx.gc)
  },
  {
    test: (cmd) => cmd.startsWith('!bot trigger'),
    handler: (ctx) =>
      handleBotTrigger(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.text, ctx.sender, ctx.gc)
  },
  {
    test: (cmd) => cmd === '!surprise' || cmd === '!bot surprise',
    handler: (ctx) =>
      handleSurprise(
        ctx.sock,
        ctx.from,
        ctx.msg,
        ctx.cmd,
        ctx.sender,
        ctx.gc,
        ctx.addMessageToHistory
      )
  },
  {
    test: (cmd) => AI_CMD_LIST.some((c) => cmd.startsWith(c)),
    handler: (ctx) =>
      handleAiAgent(
        ctx.sock,
        ctx.from,
        ctx.msg,
        ctx.cmd,
        ctx.text,
        ctx.sender,
        ctx.addMessageToHistory
      )
  },
  {
    test: (cmd) => cmd === '!digest',
    handler: (ctx) =>
      handleDigest(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.sender, ctx.addMessageToHistory)
  },
  {
    test: (cmd) => cmd === '!news',
    handler: (ctx) =>
      handleNews(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.sender, ctx.addMessageToHistory)
  },
  {
    test: (cmd) => cmd === '!weather' || cmd.startsWith('!weather '),
    handler: (ctx) => handleWeather(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.text)
  },
  {
    test: (cmd) => cmd === '!currency',
    handler: (ctx) => handleCurrency(ctx.sock, ctx.from, ctx.msg, ctx.cmd)
  },
  {
    test: (cmd) => cmd.startsWith('!search '),
    handler: (ctx) => handleSearch(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.text)
  },
  {
    test: (cmd) => cmd.startsWith('!poll '),
    handler: (ctx) => handlePoll(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.text)
  },
  {
    test: (cmd) => cmd.startsWith('!todo '),
    handler: (ctx) => handleTodo(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.text, ctx.sender)
  },
  {
    test: (cmd) => cmd.startsWith('!watch '),
    handler: (ctx) => handleWatch(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.text, ctx.sender)
  },
  {
    test: (cmd) => cmd.startsWith('!bot persona'),
    handler: (ctx) =>
      handleBotPersona(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.text, ctx.sender, ctx.gc)
  },
  {
    test: (cmd) => cmd.startsWith('!bot model'),
    handler: (ctx) =>
      handleBotModel(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.text, ctx.sender, ctx.gc)
  },
  {
    test: (cmd) => /^!bot privacy\b/.test(cmd),
    handler: (ctx) =>
      maybeHandlePrivacyCommand(ctx.sock, ctx.from, ctx.msg, ctx.text, { canChange: false })
  },
  {
    test: (cmd) => cmd.startsWith('!bot provider'),
    handler: (ctx) =>
      handleBotProvider(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.text, ctx.sender, ctx.gc)
  },
  {
    test: (cmd) => cmd.startsWith('!bot deepseek thinking'),
    handler: (ctx) =>
      handleBotDeepseek(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.text, ctx.sender, ctx.gc)
  },
  {
    test: (cmd) => cmd.startsWith('!bot digest ') || cmd.startsWith('!bot news '),
    handler: (ctx) =>
      handleBotSchedule(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.text, ctx.sender, ctx.gc)
  },
  {
    test: (cmd) =>
      cmd === '!bot autogreet' ||
      cmd === '!bot autoask' ||
      cmd === '!bot react' ||
      cmd === '!bot read' ||
      cmd === '!bot typing',
    handler: (ctx) => handleBotToggles(ctx.sock, ctx.from, ctx.msg, ctx.cmd, ctx.sender, ctx.gc)
  }
];

async function handleGroupMessage(
  sock,
  msg,
  text,
  cmd,
  sender,
  hasVoice,
  hasImage,
  imageDesc,
  voiceText,
  addMessageToHistory,
  quotedText
) {
  const from = msg.key.remoteJid;
  const gc = loadGroupConfig(from);

  if (await maybeHandleAgentCommand(sock, from, msg, text, cmd, sender, from)) return true;
  if (await maybeHandleFeedCommand(sock, from, msg, text, cmd, sender, from)) return true;

  const ctx = { sock, from, msg, cmd, text, sender, gc, addMessageToHistory };
  for (const route of GROUP_COMMANDS) {
    if (route.test(cmd)) return route.handler(ctx);
  }

  return false;
}

module.exports = { handleGroupMessage };
