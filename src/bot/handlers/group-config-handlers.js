const fs = require('fs');
const path = require('path');
const { OWNER_NUMBER, PERSONAS } = require('../../config');
const { loadGroupConfig, saveGroupConfig, isGroupAdmin, groupDir } = require('../../group-config');
const { downloadFile, convertToWebp, downloadMediaFromMessage } = require('../../media');
const { clearStickerCache } = require('../../stickers');
const { mcpManager } = require('../../mcp/mcp-client');
const {
  providerDisplayName,
  providerChoiceError,
  sendProviderModelSelection,
  parseModelCommand,
  parseDeepSeekThinkingCommand,
  deepSeekThinkingText,
  isBotModeCommand
} = require('../provider-helpers');
const { logger } = require('../../logger');

function normalizeBotScheduleTime(value) {
  const text = String(value || '')
    .trim()
    .toLowerCase();
  if (text === 'off') return null;
  const match = text.match(/^(\d{1,2}):([0-5]\d)$/);
  if (!match) return undefined;
  const hour = Number(match[1]);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return undefined;
  return `${String(hour).padStart(2, '0')}:${match[2]}`;
}

async function handleHelp(sock, from, msg) {
  await sock.sendMessage(
    from,
    {
      text: `🤖 Bot Commands (in group):

⚡ !bot on/off/status
🎨 !bot sticker (send with image) / !bot sticker <URL>
🎉 !surprise — AI sticker based on conversation
📝 !summary / !tldr — summarize recent chat
📋 !tasks — extract action items
🎯 !decide <topic> — what was decided about X?
🌍 !translate <lang> — translate quoted message
🔥 !roast — roast someone (or yourself!)
🎭 !vibecheck — rate the group energy
🧠 !fact — fun fact related to chat
🎱 !8ball <question> — magic 8-ball
📷 !describe [custom prompt] — analyze image (send/reply with image)
🎤 !transcribe — transcribe voice note
⚖️ !debate <topic> — argue both sides
📖 !redefine <word> — funny redefinition
📌 !pin — extract links/phones/addresses
📊 !poll <question> | <opt1> | <opt2> | ...
⏰ !remind <5m/1h/1d> <text> — set a reminder
📬 !schedule <5m/1h/1d> <msg> — schedule a message
🧠 !memory remember <text> — save durable memory
🧠 !memory search <query> — search durable memory
📌 !fact add <text> — save standing fact
📌 !instruction add <text> — save standing instruction
📌 !facts / !instructions — list standing items
🧹 !clear — start a fresh chat session checkpoint
📜 !sessions / !session <id> — list or switch checkpoints
🧩 !skills — list reusable playbooks
📊 !usage [all/provider/24h] — token metrics
💬 !ask <question> — ask AI about chat context or your feeds ("what's new on X?")
📷 !describe [prompt] — analyze image
🎤 !transcribe — transcribe voice note
🎭 !mood — group vibe check
📬 !followups — pending commitments
📰 !digest — daily digest
📰 !news — daily news summary
🌤 !weather [city] — current weather
💱 !currency — CBA exchange rates
🔍 !search <query> — web search
📋 !todo add/done/remove/list — personal task list
👁 !watch <keyword> — get DM alert when keyword appears
🔧 !bot trigger <word> (send with image)
   !bot trigger list / !bot trigger remove <word>
👮 !bot admin add/remove @user / @all / phone
   !bot admin list
⚙️ !bot mode llm / !bot mode regex
⚙️ !bot digest HH:MM — set auto-digest time
⚙️ !bot news HH:MM — set auto-news time
🎭 !bot persona <name> — set bot personality
💻 !bot coder — enable coder mode
⚙️ !bot autogreet — toggle new member greetings
⚙️ !bot autoask — toggle auto-answer questions
👁️ !bot read — toggle read receipts
⌨️ !bot typing — toggle typing indicator
🎭 !bot persona — show/set bot personality
📰 !feed — follow X / LinkedIn / Facebook / RSS (admins change, everyone reads)
   !feed list / !feed check — sources / last 24h
   !feed add x @name @name2 / !feed add rss <url>
   !feed add x https://x.com/i/lists/<id>
   !feed notify <id> on|off / !feed remove <id>
   !feed guide linkedin|facebook|x|email
🔌 !mcp list — list MCP servers
🔧 !mcp tools — list MCP tools

DM me for group-specific config! Send !help in DM.`
    },
    { quoted: msg }
  );
  return true;
}

async function handleBotToggle(sock, from, msg, cmd, sender, gc) {
  if (cmd === '!bot on') {
    if (!isGroupAdmin(from, sender)) {
      await sock.sendMessage(from, { text: '⛔ Only admin can activate.' }, { quoted: msg });
      return true;
    }
    gc.active = true;
    saveGroupConfig(from);
    await sock.sendMessage(from, { text: '✅ Bot activated!' }, { quoted: msg });
    return true;
  }

  if (cmd === '!bot off') {
    if (!isGroupAdmin(from, sender)) {
      await sock.sendMessage(from, { text: '⛔ Only admin can deactivate.' }, { quoted: msg });
      return true;
    }
    gc.active = false;
    saveGroupConfig(from);
    await sock.sendMessage(from, { text: '⛔ Bot deactivated.' }, { quoted: msg });
    return true;
  }

  if (cmd === '!bot status') {
    await sock.sendMessage(
      from,
      {
        text: gc.active
          ? `✅ Bot is active.\n😊 React: ${gc.autoReact ? 'ON' : 'OFF'}\n👁️ Read: ${gc.autoRead ? 'ON' : 'OFF'}\n⌨️ Typing: ${gc.autoTyping ? 'ON' : 'OFF'}\n👋 Greet: ${gc.autoGreet ? 'ON' : 'OFF'}\n💬 Ask: ${gc.autoAsk ? 'ON' : 'OFF'}\n🎭 Persona: ${gc.persona}`
          : '⛔ Bot inactive. Send !bot on'
      },
      { quoted: msg }
    );
    return true;
  }

  return false;
}

async function handleMcpCommands(sock, from, msg, cmd) {
  if (cmd === '!mcp list') {
    const servers = mcpManager.getServers();
    const names = Object.keys(servers);
    if (names.length === 0) {
      await sock.sendMessage(from, { text: '🔌 No MCP servers connected.' }, { quoted: msg });
    } else {
      const lines = names.map((n) => {
        const s = servers[n];
        return `${s.connected ? '✅' : '❌'} ${n} — ${s.toolCount} tool(s)`;
      });
      await sock.sendMessage(
        from,
        { text: `🔌 MCP Servers:\n${lines.join('\n')}` },
        { quoted: msg }
      );
    }
    return true;
  }

  if (cmd === '!mcp tools') {
    const tools = mcpManager.getMcpTools();
    if (tools.length === 0) {
      await sock.sendMessage(from, { text: '🔌 No MCP tools available.' }, { quoted: msg });
    } else {
      const lines = tools.map(
        (t) => `  • ${t.function.name} — ${t.function.description || 'no description'}`
      );
      await sock.sendMessage(
        from,
        { text: `🔧 MCP Tools (${tools.length}):\n${lines.join('\n')}` },
        { quoted: msg }
      );
    }
    return true;
  }

  return false;
}

async function handleBotGroups(sock, from, msg, cmd, cacheGroupListMetadata) {
  if (cmd === '!bot groups') {
    const chats = Object.values(await sock.groupFetchAllParticipating());
    cacheGroupListMetadata(chats);
    const lines = chats.map((c) => `${c.id} — ${c.subject}`).join('\n');
    await sock.sendMessage(from, { text: lines || 'No groups.' }, { quoted: msg });
    return true;
  }

  if (cmd === '!bot users') {
    try {
      const m = await sock.groupMetadata(from);
      const lines = (m.participants || [])
        .map(
          (p, i) =>
            `${i + 1}. ${(p.id || p.jid).replace(/@.*$/, '')} ${p.admin ? (p.admin === 'superadmin' ? '👑' : '⭐') : ''}`
        )
        .join('\n');
      await sock.sendMessage(
        from,
        {
          text: `📋 Members (${(m.participants || []).length}):\n\n${lines}`
        },
        { quoted: msg }
      );
    } catch {
      await sock.sendMessage(from, { text: '⚠️ Could not fetch members.' }, { quoted: msg });
    }
    return true;
  }

  return false;
}

async function handleBotMode(sock, from, msg, cmd, sender, gc) {
  if (cmd === '!bot mode llm') {
    if (!isGroupAdmin(from, sender)) {
      await sock.sendMessage(from, { text: '⛔ Only admin.' }, { quoted: msg });
      return true;
    }
    gc.llmOnly = true;
    saveGroupConfig(from);
    await sock.sendMessage(from, { text: '🤖 This group: LLM only.' }, { quoted: msg });
    return true;
  }

  if (cmd === '!bot mode regex') {
    if (!isGroupAdmin(from, sender)) {
      await sock.sendMessage(from, { text: '⛔ Only admin.' }, { quoted: msg });
      return true;
    }
    gc.llmOnly = false;
    saveGroupConfig(from);
    await sock.sendMessage(from, { text: '🔤 This group: regex + LLM fallback.' }, { quoted: msg });
    return true;
  }

  if (cmd === '!bot mode') {
    await sock.sendMessage(
      from,
      {
        text: `This group: ${gc.llmOnly ? '🤖 LLM only' : '🔤 regex + LLM'}\n\n!bot mode llm\n!bot mode regex`
      },
      { quoted: msg }
    );
    return true;
  }

  if (cmd === '!bot coder' || cmd === '!bot mode coder') {
    if (!isGroupAdmin(from, sender)) {
      await sock.sendMessage(from, { text: '⛔ Only admin.' }, { quoted: msg });
      return true;
    }
    gc.persona = 'coder';
    gc.llmOnly = true;
    saveGroupConfig(from);
    await sock.sendMessage(
      from,
      {
        text: '💻 Coder mode enabled. This group is now LLM-only with frontend LSP guidance for TS/JS, CSS, HTML, Tailwind, and JSON.'
      },
      { quoted: msg }
    );
    return true;
  }

  return false;
}

async function handleBotPersona(sock, from, msg, cmd, text, sender, gc) {
  if (cmd.startsWith('!bot persona')) {
    const persona = text.replace(/^!bot\s+persona\s*/i, '').trim();
    if (!persona) {
      await sock.sendMessage(
        from,
        {
          text: `🎭 Current persona: ${gc.persona || 'default'}\n\nAvailable: ${Object.keys(PERSONAS).join(', ')}`
        },
        { quoted: msg }
      );
      return true;
    }
    if (!PERSONAS[persona]) {
      await sock.sendMessage(
        from,
        { text: `⚠️ Unknown persona. Available: ${Object.keys(PERSONAS).join(', ')}` },
        { quoted: msg }
      );
      return true;
    }
    if (!isGroupAdmin(from, sender)) {
      await sock.sendMessage(from, { text: '⛔ Only admin.' }, { quoted: msg });
      return true;
    }
    gc.persona = persona;
    saveGroupConfig(from);
    await sock.sendMessage(from, { text: `🎭 Persona set to "${persona}".` }, { quoted: msg });
    return true;
  }

  return false;
}

async function handleBotModel(sock, from, msg, cmd, text, sender, gc) {
  if (cmd.startsWith('!bot model')) {
    const currentProvider = gc.provider || 'ollama';
    const parsed = parseModelCommand(text, currentProvider);
    if (parsed.showOnly) {
      await sendProviderModelSelection(sock, from, msg, 'Group', parsed.provider, from);
      return true;
    }
    if (!isGroupAdmin(from, sender)) {
      await sock.sendMessage(from, { text: '⛔ Only admin.' }, { quoted: msg });
      return true;
    }
    const modelError = providerChoiceError(parsed.provider, parsed.model);
    if (modelError) {
      await sock.sendMessage(from, { text: modelError }, { quoted: msg });
      return true;
    }
    gc.provider = parsed.provider;
    if (parsed.model) {
      if (!gc.models) gc.models = {};
      gc.models[parsed.provider] = parsed.model;
    }
    saveGroupConfig(from);
    await sock.sendMessage(
      from,
      {
        text: parsed.model
          ? `✅ Model set to ${providerDisplayName(parsed.provider)}/${parsed.model}.`
          : `✅ Provider set to ${providerDisplayName(parsed.provider)}.`
      },
      { quoted: msg }
    );
    return true;
  }

  return false;
}

async function handleBotProvider(sock, from, msg, cmd, text, sender, gc) {
  if (cmd.startsWith('!bot provider')) {
    const provider = text
      .replace(/^!bot\s+provider\s*/i, '')
      .trim()
      .toLowerCase();
    if (!provider) {
      await sendProviderModelSelection(sock, from, msg, 'Group', gc.provider || 'ollama', from);
      return true;
    }
    if (!isGroupAdmin(from, sender)) {
      await sock.sendMessage(from, { text: '⛔ Only admin.' }, { quoted: msg });
      return true;
    }
    const providerError = providerChoiceError(provider, gc.models?.[provider]);
    if (providerError) {
      await sock.sendMessage(from, { text: providerError }, { quoted: msg });
      return true;
    }
    gc.provider = provider;
    saveGroupConfig(from);
    await sock.sendMessage(
      from,
      { text: `✅ Provider set to ${providerDisplayName(provider)}.` },
      { quoted: msg }
    );
    return true;
  }

  return false;
}

async function handleBotDeepseek(sock, from, msg, cmd, text, sender, gc) {
  if (cmd.startsWith('!bot deepseek thinking')) {
    const parsed = parseDeepSeekThinkingCommand(text);
    if (parsed.error) {
      await sock.sendMessage(from, { text: `⚠️ ${parsed.error}` }, { quoted: msg });
      return true;
    }
    if (parsed.showOnly) {
      await sock.sendMessage(
        from,
        { text: deepSeekThinkingText('Group', gc.deepseek) },
        { quoted: msg }
      );
      return true;
    }
    if (!isGroupAdmin(from, sender)) {
      await sock.sendMessage(from, { text: '⛔ Only admin.' }, { quoted: msg });
      return true;
    }
    if (!gc.deepseek) gc.deepseek = {};
    Object.assign(gc.deepseek, parsed);
    saveGroupConfig(from);
    await sock.sendMessage(
      from,
      { text: `✅ DeepSeek thinking ${parsed.thinking || 'default'}.` },
      { quoted: msg }
    );
    return true;
  }

  return false;
}

async function handleBotSchedule(sock, from, msg, cmd, text, sender, gc) {
  if (cmd.startsWith('!bot digest ')) {
    if (!isGroupAdmin(from, sender)) {
      await sock.sendMessage(from, { text: '⛔ Only admin.' }, { quoted: msg });
      return true;
    }
    const time = normalizeBotScheduleTime(text.replace(/^!bot\s+digest\s+/i, ''));
    if (time === undefined) {
      await sock.sendMessage(from, { text: 'Usage: !bot digest HH:MM or off' }, { quoted: msg });
      return true;
    }
    gc.digestTime = time;
    saveGroupConfig(from);
    await sock.sendMessage(
      from,
      { text: time ? `📰 Auto-digest set to ${time}.` : '📰 Auto-digest disabled.' },
      { quoted: msg }
    );
    return true;
  }

  if (cmd.startsWith('!bot news ')) {
    if (!isGroupAdmin(from, sender)) {
      await sock.sendMessage(from, { text: '⛔ Only admin.' }, { quoted: msg });
      return true;
    }
    const time = normalizeBotScheduleTime(text.replace(/^!bot\s+news\s+/i, ''));
    if (time === undefined) {
      await sock.sendMessage(from, { text: 'Usage: !bot news HH:MM or off' }, { quoted: msg });
      return true;
    }
    gc.newsTime = time;
    saveGroupConfig(from);
    await sock.sendMessage(
      from,
      { text: time ? `📰 Auto-news set to ${time}.` : '📰 Auto-news disabled.' },
      { quoted: msg }
    );
    return true;
  }

  return false;
}

async function handleBotToggles(sock, from, msg, cmd, sender, gc) {
  const toggles = [
    { cmd: '!bot autogreet', key: 'autoGreet', label: '👋 Auto-greet' },
    { cmd: '!bot autoask', key: 'autoAsk', label: '💬 Auto-ask' },
    { cmd: '!bot react', key: 'autoReact', label: '😊 Auto-react' },
    { cmd: '!bot read', key: 'autoRead', label: '👁️ Auto-read' },
    { cmd: '!bot typing', key: 'autoTyping', label: '⌨️ Auto-typing' }
  ];

  for (const toggle of toggles) {
    if (cmd === toggle.cmd) {
      if (!isGroupAdmin(from, sender)) {
        await sock.sendMessage(from, { text: '⛔ Only admin.' }, { quoted: msg });
        return true;
      }
      gc[toggle.key] = !gc[toggle.key];
      saveGroupConfig(from);
      await sock.sendMessage(
        from,
        { text: `${toggle.label}: ${gc[toggle.key] ? 'ON' : 'OFF'}` },
        { quoted: msg }
      );
      return true;
    }
  }

  return false;
}

module.exports = {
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
  handleBotToggles,
  normalizeBotScheduleTime
};
