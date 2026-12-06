const fs = require('fs');
const path = require('path');
const {
  isGroupAdmin,
  loadGroupConfig,
  saveGroupConfig,
  groupDir,
  triggerStickerPath
} = require('../../group-config');
const { listAllowedDmUsers, setDmUserAllowed, getMessageHistory } = require('../../history');
const { downloadFile, convertToWebp, downloadMediaFromMessage } = require('../../media');
const { getDmProvider, setDmProvider, setDmModel } = require('../../providers/router');
const { getDmDeepSeekConfig, setDmDeepSeekConfig } = require('../../dm-config');
const { callLLMWithTools } = require('../../llm');
const { searchStickerOnline } = require('../../stickers');
const { mcpManager } = require('../../mcp/mcp-client');
const {
  addServerToRegistry,
  removeServerFromRegistry,
  updateServerEnabled
} = require('../../mcp/mcp-registry');
const {
  providerDisplayName,
  providerChoiceError,
  sendProviderModelSelection,
  parseModelCommand,
  parseDeepSeekThinkingCommand,
  deepSeekThinkingText,
  isBotModeCommand
} = require('../provider-helpers');
const { cacheGroupListMetadata } = require('../message-utils');
const { OWNER_NUMBER } = require('../../config');

async function handleDmDma(sock, from, msg, cmd, text, sender, isOwner) {
  if (cmd === '!bot dm list') {
    return handleDmList(sock, from, msg);
  }

  if (
    cmd.startsWith('!bot dm allow ') ||
    cmd.startsWith('!bot dm add ') ||
    cmd.startsWith('!bot dm activate ') ||
    cmd.startsWith('!bot dm deny ') ||
    cmd.startsWith('!bot dm remove ') ||
    cmd.startsWith('!bot dm revoke ') ||
    cmd.startsWith('!bot dm block ')
  ) {
    return handleDmAllowDeny(sock, from, msg, cmd, text, sender, isOwner);
  }

  return false;
}

async function handleDmList(sock, from, msg) {
  const users = listAllowedDmUsers({ includeDisabled: true });
  const lines = users.map((user) => {
    const status = user.enabled ? '✅ allowed' : '⛔ blocked';
    const name = user.name ? ` (${user.name})` : '';
    return `• ${user.userId}${name} - ${status}`;
  });
  await sock.sendMessage(
    from,
    {
      text: `📋 DM users:\n👑 ${OWNER_NUMBER.replace(/@.*$/, '')} (owner)\n${lines.length ? lines.join('\n') : 'No extra users configured.'}`
    },
    { quoted: msg }
  );
  return true;
}

async function handleDmAllowDeny(sock, from, msg, cmd, text, sender, isOwner) {
  if (!isOwner) {
    await sock.sendMessage(from, { text: '⛔ Owner only.' }, { quoted: msg });
    return true;
  }
  const match = text.trim().match(/^!bot\s+dm\s+(\S+)\s+(\S+)(?:\s+(.+))?$/i);
  if (!match) {
    await sock.sendMessage(
      from,
      {
        text: '⚠️ Use:\n!bot dm allow <phone|jid> [name]\n!bot dm deny <phone|jid>\n!bot dm list'
      },
      { quoted: msg }
    );
    return true;
  }
  const action = match[1].toLowerCase();
  const target = match[2];
  const name = match[3] || undefined;
  const enabled = ['allow', 'add', 'activate'].includes(action);
  const user = setDmUserAllowed(target, enabled, { name, createdBy: sender });
  await sock.sendMessage(
    from,
    {
      text: enabled
        ? `✅ ${user.userId}${user.name ? ` (${user.name})` : ''} can now DM the bot.`
        : `⛔ ${user.userId} can no longer DM the bot.`
    },
    { quoted: msg }
  );
  return true;
}

async function handleDmHelp(sock, from, msg) {
  await sock.sendMessage(
    from,
    {
      text: `🤖 Bot Commands (DM):

⚡ General:
!bot status — list active groups
!bot groups — list all groups
!bot on <groupJID> — activate bot in a group
!bot off <groupJID> — deactivate bot
!bot users <groupJID> — list group members
!bot dm allow <phone|jid> [name] — allow a user to DM the bot (owner only)
!bot dm deny <phone|jid> — block an allowed DM user (owner only)
!bot dm list — list DM users (owner only)
!bot kernel status — show stable/dev self-development state (owner only)
!bot kernel develop <goal> — edit dev kernel, commit, validate, and promote if healthy
!bot kernel reset-dev — recreate dev kernel from stable

🎨 Per-Group Sticker:
!bot sticker <groupJID> — set default sticker (send with image)
!bot sticker <groupJID> <URL> — set sticker from URL

🎉 Surprise:
!bot surprise <groupJID> — AI picks a sticker based on recent chat
!surprise (in group) — same as above

🤖 AI Agents (in group):
!summary — summarize recent chat
!tasks — extract action items
!decide <topic> — what was decided about X?
!translate <lang> — translate quoted message
!ask <question> — ask AI about chat context or your feeds ("what's new on LinkedIn?")
!mood — group vibe check
!followups — pending commitments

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
📰 !digest — daily digest
📰 !news — daily news summary

🛠️ !bot panel — one-time login link to the admin web panel (owner)
✈️ !bot telegram — one-time link that pairs your Telegram account as owner

📰 Feeds (X / LinkedIn / Facebook / RSS):
!feed list / !feed check — sources / last 24h
!feed setup email — connect your mailbox via a one-time link (owner)
!feed detect — follow every platform found in your mailbox (owner)
!feed add x @name @name2 — follow X accounts (free with RSSHub)
!feed add x https://x.com/i/lists/<id> — follow an X List
!feed add rss <url> [label] — follow any RSS/Atom feed
!feed import x — import who you follow from your X archive (free)
!feed notify <id> on|off / !feed remove <id>
!feed guide linkedin|facebook|x|email — step-by-step help
Never type passwords here; use the !feed setup link.

🔧 Per-Group Triggers:
!bot trigger <groupJID> <word> — add trigger (send with image)
!bot trigger list <groupJID> — list triggers
!bot trigger remove <groupJID> <word> — remove trigger

⚙️ Per-Group Detection:
!bot mode <groupJID> — show mode
!bot mode <groupJID> llm — AI only
!bot mode <groupJID> regex — regex + AI fallback

🎭 Per-Group Persona:
!bot persona — show current persona
!bot persona <name> — set persona (default, insult, interstellar, hal, pirate, philosopher, bro, coder, interviewer)
!bot coder — enable coder mode

👮 Admin:
!bot admin add <groupJID> @user — add group admin
!bot admin add <groupJID> 994501234567
!bot admin add <groupJID> @all — add all members
!bot admin remove <groupJID> @user — remove admin
!bot admin list <groupJID> — list group admins

🔌 MCP Management:
!mcp list — list connected MCP servers
!mcp tools — list all MCP tools
!mcp add <name> <command> [args...] — add MCP server
!mcp remove <name> — remove MCP server
!mcp enable <name> — enable MCP server
!mcp disable <name> — disable MCP server`
    },
    { quoted: msg }
  );
  return true;
}

async function handleDmBotStatus(sock, from, msg, cmd, text) {
  if (cmd === '!bot status') {
    const chats = Object.values(await sock.groupFetchAllParticipating());
    cacheGroupListMetadata(chats);
    const activeGroups = chats.filter((c) => loadGroupConfig(c.id).active);
    const lines =
      activeGroups.map((c) => `✅ ${c.subject} (${c.id})`).join('\n') || 'No active groups.';
    await sock.sendMessage(from, { text: `📋 Active groups:\n\n${lines}` }, { quoted: msg });
    return true;
  }

  if (cmd === '!bot groups') {
    const chats = Object.values(await sock.groupFetchAllParticipating());
    cacheGroupListMetadata(chats);
    const lines = chats
      .map((c) => {
        const gc = loadGroupConfig(c.id);
        return `${gc.active ? '✅' : '⛔'} ${c.subject} (${c.id})`;
      })
      .join('\n');
    await sock.sendMessage(from, { text: `📋 Groups:\n\n${lines}` }, { quoted: msg });
    return true;
  }

  if (cmd.startsWith('!bot on ') || cmd.startsWith('!bot off ')) {
    return handleBotOnOff(sock, from, msg, cmd, text);
  }

  if (cmd.startsWith('!bot users ')) {
    return handleBotUsers(sock, from, msg, text);
  }

  return false;
}

async function handleBotOnOff(sock, from, msg, cmd, text) {
  const isOn = cmd.startsWith('!bot on ');
  const gid = text.replace(/^!bot\s+(?:on|off)\s+/i, '').trim();
  if (!gid.endsWith('@g.us')) {
    await sock.sendMessage(from, { text: '⚠️ Invalid group JID.' }, { quoted: msg });
    return true;
  }
  const gc = loadGroupConfig(gid);
  gc.active = isOn;
  saveGroupConfig(gid);
  await sock.sendMessage(
    from,
    { text: isOn ? `✅ Bot activated in ${gid}` : `⛔ Bot deactivated in ${gid}` },
    { quoted: msg }
  );
  return true;
}

async function handleBotUsers(sock, from, msg, text) {
  const gid = text.replace(/^!bot\s+users\s+/i, '').trim();
  try {
    const m = await sock.groupMetadata(gid);
    const lines = (m.participants || [])
      .map(
        (p, i) =>
          `${i + 1}. ${(p.id || p.jid).replace(/@.*$/, '')} ${p.admin ? (p.admin === 'superadmin' ? '👑' : '⭐') : ''}`
      )
      .join('\n');
    await sock.sendMessage(
      from,
      { text: `📋 ${m.subject} (${(m.participants || []).length}):\n\n${lines}` },
      { quoted: msg }
    );
  } catch {
    await sock.sendMessage(from, { text: '⚠️ Could not fetch members.' }, { quoted: msg });
  }
  return true;
}

async function handleDmSticker(sock, from, msg, cmd, text, sender) {
  if (!cmd.startsWith('!bot sticker ')) return false;

  const parts = text.replace(/^!bot\s+sticker\s+/i, '').trim();
  const urlMatch = parts.match(/^(.+?)\s+(https?:\/\/\S+)$/i);
  const gid = urlMatch ? urlMatch[1].trim() : parts.split(/\s+/)[0];
  const stickerUrl = urlMatch ? urlMatch[2] : null;

  if (!gid.endsWith('@g.us')) {
    await sock.sendMessage(from, { text: '⚠️ Specify group JID first.' }, { quoted: msg });
    return true;
  }
  if (!isGroupAdmin(gid, sender)) {
    await sock.sendMessage(from, { text: '⛔ Not an admin for that group.' }, { quoted: msg });
    return true;
  }

  const gc = loadGroupConfig(gid);
  const dir = groupDir(gid);

  if (stickerUrl) {
    return handleDmStickerUrl(sock, from, msg, gc, gid, dir, stickerUrl);
  }

  const hasMedia =
    msg.message?.imageMessage ||
    msg.message?.stickerMessage ||
    msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.imageMessage ||
    msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.stickerMessage;

  if (hasMedia) {
    return handleDmStickerMedia(sock, from, msg, gc, gid, dir);
  }

  await sock.sendMessage(
    from,
    {
      text: `🎨 Sticker for group:\n• File: ${gc.stickerPath && fs.existsSync(gc.stickerPath) ? 'saved' : 'default'}\n• URL: ${gc.stickerUrl || 'none'}`
    },
    { quoted: msg }
  );
  return true;
}

async function handleDmStickerUrl(sock, from, msg, gc, gid, dir, stickerUrl) {
  try {
    const buf = await downloadFile(stickerUrl);
    const wbuf = await convertToWebp(buf);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const sp = path.join(dir, 'sticker.webp');
    fs.writeFileSync(sp, wbuf);
    gc.stickerPath = sp;
    gc.stickerUrl = stickerUrl;
    saveGroupConfig(gid);
    await sock.sendMessage(from, { sticker: wbuf }, { quoted: msg });
  } catch {
    await sock.sendMessage(from, { text: '⚠️ Failed to download sticker.' }, { quoted: msg });
  }
  return true;
}

async function handleDmStickerMedia(sock, from, msg, gc, gid, dir) {
  try {
    const wbuf = await downloadMediaFromMessage(sock, msg);
    if (!wbuf) {
      await sock.sendMessage(from, { text: '⚠️ Could not download media.' }, { quoted: msg });
      return true;
    }
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const sp = path.join(dir, 'sticker.webp');
    fs.writeFileSync(sp, wbuf);
    gc.stickerPath = sp;
    gc.stickerUrl = null;
    saveGroupConfig(gid);
    await sock.sendMessage(from, { text: '✅ Sticker set for group!' }, { quoted: msg });
    await sock.sendMessage(from, { sticker: wbuf });
  } catch {
    await sock.sendMessage(from, { text: '⚠️ Failed to save sticker.' }, { quoted: msg });
  }
  return true;
}

async function handleDmMode(sock, from, msg, cmd, text, sender) {
  if (!isBotModeCommand(text)) return false;

  const parts = text.trim().split(/\s+/);
  const gid = parts.find((p) => p.endsWith('@g.us'));
  if (!gid) {
    await sock.sendMessage(from, { text: '⚠️ Specify group JID.' }, { quoted: msg });
    return true;
  }

  const gc = loadGroupConfig(gid);
  if (cmd.endsWith('llm') || cmd.endsWith('regex')) {
    return handleModeSet(sock, from, msg, cmd, gid, sender, gc);
  }

  await sock.sendMessage(
    from,
    {
      text: `${gid}: ${gc.llmOnly ? '🤖 LLM only' : '🔤 regex + LLM fallback'}\n\n!bot mode <groupJID> llm\n!bot mode <groupJID> regex`
    },
    { quoted: msg }
  );
  return true;
}

async function handleModeSet(sock, from, msg, cmd, gid, sender, gc) {
  if (!isGroupAdmin(gid, sender)) {
    await sock.sendMessage(from, { text: '⛔ Not an admin.' }, { quoted: msg });
    return true;
  }
  gc.llmOnly = cmd.endsWith('llm');
  saveGroupConfig(gid);
  await sock.sendMessage(
    from,
    { text: gc.llmOnly ? `🤖 ${gid}: LLM only mode.` : `🔤 ${gid}: regex + LLM fallback.` },
    { quoted: msg }
  );
  return true;
}

async function handleDmAdmin(sock, from, msg, cmd, text, sender) {
  if (!cmd.startsWith('!bot admin')) return false;

  if (cmd.startsWith('!bot admin add ') || cmd.startsWith('!bot admin remove ')) {
    return handleDmAdminModify(sock, from, msg, cmd, text, sender);
  }

  if (cmd.includes('!bot admin list')) {
    return handleDmAdminList(sock, from, msg, text);
  }

  return false;
}

async function handleDmAdminModify(sock, from, msg, cmd, text, sender) {
  const isAdd = cmd.startsWith('!bot admin add');
  const rest = text.replace(/^!bot\s+admin\s+(?:add|remove)\s+/i, '').trim();
  const gid = rest.split(/\s+/).find((p) => p.endsWith('@g.us'));
  if (!gid) {
    await sock.sendMessage(from, { text: '⚠️ Specify group JID.' }, { quoted: msg });
    return true;
  }
  if (!isGroupAdmin(gid, sender)) {
    await sock.sendMessage(from, { text: '⛔ Not an admin for that group.' }, { quoted: msg });
    return true;
  }

  const gc = loadGroupConfig(gid);
  const targetIds = [];
  const phoneMatch = rest.match(/(\d{7,15})/);
  if (phoneMatch) targetIds.push(phoneMatch[1] + '@s.whatsapp.net');
  const mentioned = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
  for (const jid of mentioned) targetIds.push(jid);

  if (targetIds.length === 0) {
    await sock.sendMessage(from, { text: '⚠️ Specify user.' }, { quoted: msg });
    return true;
  }

  const results = [];
  for (const tid of targetIds) {
    const d = tid.replace(/@.*$/, '');
    if (isAdd) {
      if (!gc.admins.includes(tid)) {
        gc.admins.push(tid);
        results.push(`✅ ${d} added`);
      } else {
        results.push(`⚠️ ${d} already admin`);
      }
    } else {
      const idx = gc.admins.indexOf(tid);
      if (idx >= 0) {
        gc.admins.splice(idx, 1);
        results.push(`✅ ${d} removed`);
      } else {
        results.push(`⚠️ ${d} not admin`);
      }
    }
  }
  saveGroupConfig(gid);
  await sock.sendMessage(from, { text: results.join('\n') }, { quoted: msg });
  return true;
}

async function handleDmAdminList(sock, from, msg, text) {
  const parts = text.trim().split(/\s+/);
  const gid = parts.find((p) => p.endsWith('@g.us'));
  if (!gid) {
    await sock.sendMessage(from, { text: '⚠️ Specify group JID.' }, { quoted: msg });
    return true;
  }
  const gc = loadGroupConfig(gid);
  const lines = gc.admins.length
    ? gc.admins.map((a) => `• ${a.replace(/@.*$/, '')}`).join('\n')
    : 'No admins configured.';
  await sock.sendMessage(from, { text: `👮 Admins for ${gid}:\n${lines}` }, { quoted: msg });
  return true;
}

async function handleDmTrigger(sock, from, msg, cmd, text, sender) {
  if (!cmd.startsWith('!bot trigger')) return false;

  if (cmd.startsWith('!bot trigger remove ') || cmd.startsWith('!bot trigger list ')) {
    return handleDmTriggerRemoveOrList(sock, from, msg, cmd, text, sender);
  }

  return handleDmTriggerAdd(sock, from, msg, text, sender);
}

async function handleDmTriggerRemoveOrList(sock, from, msg, cmd, text, sender) {
  const isRemove = cmd.startsWith('!bot trigger remove ');
  const rest = text.replace(/^!bot\s+trigger\s+(?:remove|list)\s+/i, '').trim();
  const gid = rest.split(/\s+/).find((p) => p.endsWith('@g.us'));
  if (!gid) {
    await sock.sendMessage(from, { text: '⚠️ Specify group JID.' }, { quoted: msg });
    return true;
  }
  if (!isGroupAdmin(gid, sender)) {
    await sock.sendMessage(from, { text: '⛔ Not an admin for that group.' }, { quoted: msg });
    return true;
  }

  const gc = loadGroupConfig(gid);
  if (!isRemove) {
    const triggers = [...(gc.triggers?.entries?.() || [])].map(([word]) => `• ${word}`);
    await sock.sendMessage(
      from,
      {
        text: triggers.length
          ? `🔧 Triggers for ${gid}:\n${triggers.join('\n')}`
          : 'No triggers set.'
      },
      { quoted: msg }
    );
    return true;
  }

  const word = rest.replace(gid, '').trim().toLowerCase();
  if (!word) {
    await sock.sendMessage(from, { text: '⚠️ Specify trigger word.' }, { quoted: msg });
    return true;
  }
  gc.triggers?.delete?.(word);
  saveGroupConfig(gid);
  await sock.sendMessage(from, { text: `✅ Trigger "${word}" removed.` }, { quoted: msg });
  return true;
}

async function handleDmTriggerAdd(sock, from, msg, text, sender) {
  const rest = text.replace(/^!bot\s+trigger\s+add\s+/i, '').trim();
  const gid = rest.split(/\s+/).find((p) => p.endsWith('@g.us'));
  if (!gid) {
    await sock.sendMessage(from, { text: '⚠️ Specify group JID.' }, { quoted: msg });
    return true;
  }
  if (!isGroupAdmin(gid, sender)) {
    await sock.sendMessage(from, { text: '⛔ Not an admin for that group.' }, { quoted: msg });
    return true;
  }

  const word = rest.replace(gid, '').trim().toLowerCase();
  if (!word) {
    await sock.sendMessage(from, { text: '⚠️ Specify trigger word.' }, { quoted: msg });
    return true;
  }

  const hasMedia =
    msg.message?.imageMessage ||
    msg.message?.stickerMessage ||
    msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.imageMessage ||
    msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.stickerMessage;
  if (!hasMedia) {
    await sock.sendMessage(
      from,
      { text: '⚠️ Send an image with the trigger command.' },
      { quoted: msg }
    );
    return true;
  }

  try {
    const wbuf = await downloadMediaFromMessage(sock, msg);
    if (!wbuf) {
      await sock.sendMessage(from, { text: '⚠️ Could not download media.' }, { quoted: msg });
      return true;
    }
    const dir = groupDir(gid);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const sp = triggerStickerPath(gid, word);
    fs.writeFileSync(sp, wbuf);
    const gc = loadGroupConfig(gid);
    if (!gc.triggers) gc.triggers = new Map();
    gc.triggers.set(word, { stickerPath: sp });
    saveGroupConfig(gid);
    await sock.sendMessage(from, { text: `✅ Trigger "${word}" added.` }, { quoted: msg });
  } catch {
    await sock.sendMessage(from, { text: '⚠️ Failed to save trigger.' }, { quoted: msg });
  }
  return true;
}

async function handleDmSurprise(sock, from, msg, cmd, text) {
  if (!cmd.startsWith('!bot surprise ')) return false;

  const gid = text.replace(/^!bot\s+surprise\s+/i, '').trim();
  if (!gid.endsWith('@g.us')) {
    await sock.sendMessage(from, { text: '⚠️ Specify group JID.' }, { quoted: msg });
    return true;
  }
  try {
    const ctx = getMessageHistory(gid);
    const sticker = await searchStickerOnline(
      ctx
        .map((m) => m.text || '')
        .join(' ')
        .substring(0, 500)
    );
    if (sticker) {
      await sock.sendMessage(gid, { sticker });
      await sock.sendMessage(from, { text: `✅ Sent surprise sticker to ${gid}` }, { quoted: msg });
    } else {
      await sock.sendMessage(from, { text: '⚠️ No sticker found.' }, { quoted: msg });
    }
  } catch (err) {
    await sock.sendMessage(from, { text: `⚠️ Error: ${err.message}` }, { quoted: msg });
  }
  return true;
}

async function handleDmMcp(sock, from, msg, cmd, text) {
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

  if (cmd.startsWith('!mcp add ')) {
    const rest = text.replace(/^!mcp\s+add\s+/i, '').trim();
    const parts = rest.split(/\s+/);
    const [name, command, ...args] = parts;
    if (!name || !command) {
      await sock.sendMessage(
        from,
        { text: '⚠️ Usage: !mcp add <name> <command> [args...]' },
        { quoted: msg }
      );
      return true;
    }
    addServerToRegistry(name, { command, args });
    await sock.sendMessage(from, { text: `✅ MCP server "${name}" added.` }, { quoted: msg });
    return true;
  }

  if (cmd.startsWith('!mcp remove ')) {
    const name = text.replace(/^!mcp\s+remove\s+/i, '').trim();
    removeServerFromRegistry(name);
    await sock.sendMessage(from, { text: `✅ MCP server "${name}" removed.` }, { quoted: msg });
    return true;
  }

  if (cmd.startsWith('!mcp enable ') || cmd.startsWith('!mcp disable ')) {
    const enabled = cmd.startsWith('!mcp enable ');
    const name = text.replace(/^!mcp\s+(?:enable|disable)\s+/i, '').trim();
    updateServerEnabled(name, enabled);
    await sock.sendMessage(
      from,
      { text: `✅ MCP server "${name}" ${enabled ? 'enabled' : 'disabled'}.` },
      { quoted: msg }
    );
    return true;
  }

  return false;
}

async function handleDmNews(sock, from, msg, cmd, dmKey) {
  if (cmd !== '!news') return false;

  const { fetchAllNews } = require('../../services/news');
  const newsItems = await fetchAllNews();
  if (!newsItems.length) {
    await sock.sendMessage(from, { text: '⚠️ Could not fetch news right now.' }, { quoted: msg });
    return true;
  }
  const ctx = getMessageHistory(dmKey);
  const lines = newsItems
    .map(
      (n) =>
        `- [${n.source}] ${n.title}${n.description ? `: ${n.description.substring(0, 100)}` : ''}${n.link ? ` (${n.link})` : ''}`
    )
    .join('\n');
  ctx.push({
    role: 'tool',
    sender: 'tool',
    text: 'get_news',
    toolCallId: `call_get_news_auto_${Date.now()}`,
    toolCallJson: JSON.stringify({ function: { name: 'get_news', arguments: '{}' } }),
    quotedText: JSON.stringify({ params: {}, result: `Latest news:\n${lines}` })
  });
  const summary = await callLLMWithTools('', 0.3, ctx, dmKey, () => {});
  if (summary?.text) {
    await sock.sendMessage(from, { text: `📰 *News Update:*\n\n${summary.text}` }, { quoted: msg });
  }
  return true;
}

async function handleDmDigest(sock, from, msg, cmd, dmKey) {
  if (cmd !== '!digest') return false;

  const ctx = getMessageHistory(dmKey);
  if (ctx.length < 5) {
    await sock.sendMessage(
      from,
      { text: '⚠️ Not enough chat history for a digest.' },
      { quoted: msg }
    );
    return true;
  }
  const { askLLMSummary } = require('../../llm');
  const result = await askLLMSummary(ctx);
  if (result) {
    await sock.sendMessage(from, { text: `📰 *Daily Digest:*\n\n${result}` }, { quoted: msg });
  }
  return true;
}

async function handleDmModel(sock, from, msg, cmd, text, dmKey) {
  if (!cmd.startsWith('!bot model')) return false;

  const parsed = parseModelCommand(text, getDmProvider());
  if (parsed.showOnly) {
    await sendProviderModelSelection(sock, from, msg, 'DM', parsed.provider, dmKey);
    return true;
  }
  const modelError = providerChoiceError(parsed.provider, parsed.model);
  if (modelError) {
    await sock.sendMessage(from, { text: modelError }, { quoted: msg });
    return true;
  }
  setDmProvider(parsed.provider);
  if (parsed.model) setDmModel(parsed.model);
  await sock.sendMessage(
    from,
    {
      text: `✅ DM ${parsed.model ? 'model' : 'provider'} set to ${providerDisplayName(parsed.provider)}${parsed.model ? `/${parsed.model}` : ''}.`
    },
    { quoted: msg }
  );
  return true;
}

async function handleDmDeepseek(sock, from, msg, cmd, text) {
  if (!cmd.startsWith('!bot deepseek thinking')) return false;

  const parsed = parseDeepSeekThinkingCommand(text);
  if (parsed.error) {
    await sock.sendMessage(from, { text: `⚠️ ${parsed.error}` }, { quoted: msg });
    return true;
  }
  if (parsed.showOnly) {
    await sock.sendMessage(
      from,
      { text: deepSeekThinkingText('DM', getDmDeepSeekConfig()) },
      { quoted: msg }
    );
    return true;
  }
  setDmDeepSeekConfig(parsed);
  await sock.sendMessage(
    from,
    { text: `✅ DeepSeek thinking ${parsed.thinking || 'default'} for DM.` },
    { quoted: msg }
  );
  return true;
}

async function handleDmProvider(sock, from, msg, cmd, text, dmKey) {
  if (!cmd.startsWith('!bot provider')) return false;

  const provider = text
    .replace(/^!bot\s+provider\s*/i, '')
    .trim()
    .toLowerCase();
  if (!provider) {
    await sendProviderModelSelection(sock, from, msg, 'DM', getDmProvider(), dmKey);
    return true;
  }
  const providerError = providerChoiceError(provider);
  if (providerError) {
    await sock.sendMessage(from, { text: providerError }, { quoted: msg });
    return true;
  }
  setDmProvider(provider);
  await sock.sendMessage(
    from,
    { text: `✅ DM provider set to ${providerDisplayName(provider)}.` },
    { quoted: msg }
  );
  return true;
}

module.exports = {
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
};
