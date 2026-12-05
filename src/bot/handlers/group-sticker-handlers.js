const fs = require('fs');
const path = require('path');
const {
  isGroupAdmin,
  saveGroupConfig,
  groupDir,
  triggerStickerPath
} = require('../../group-config');
const { downloadFile, convertToWebp, downloadMediaFromMessage } = require('../../media');
const { clearStickerCache, escapeRegex, searchStickerOnline } = require('../../stickers');
const { askLLMForRegex, askLLMForSurprise } = require('../../llm');
const { getMessageHistory } = require('../../history');

async function handleBotSticker(sock, from, msg, cmd, text, sender, gc) {
  if (!cmd.startsWith('!bot sticker')) return false;

  if (!isGroupAdmin(from, sender)) {
    await sock.sendMessage(from, { text: '⛔ Only admin.' }, { quoted: msg });
    return true;
  }

  const urlMatch = text.match(/^!bot\s+sticker\s+(https?:\/\/\S+)/i);
  if (urlMatch) {
    return handleStickerUrl(sock, from, msg, urlMatch[1], gc);
  }

  const hasMedia =
    msg.message?.imageMessage ||
    msg.message?.stickerMessage ||
    msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.imageMessage ||
    msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.stickerMessage;

  if (hasMedia) {
    return handleStickerMedia(sock, from, msg, gc);
  }

  await sock.sendMessage(
    from,
    {
      text: `🎨 Group sticker:\n• File: ${gc.stickerPath && fs.existsSync(gc.stickerPath) ? 'saved' : 'default'}\n• URL: ${gc.stickerUrl || 'none'}\n\nSend image/sticker with !bot sticker or !bot sticker <URL>`
    },
    { quoted: msg }
  );
  return true;
}

async function handleStickerUrl(sock, from, msg, url, gc) {
  try {
    const buf = await downloadFile(url);
    const wbuf = await convertToWebp(buf);
    const dir = groupDir(from);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    gc.stickerPath = path.join(dir, 'sticker.webp');
    gc.stickerUrl = url;
    fs.writeFileSync(gc.stickerPath, wbuf);
    saveGroupConfig(from);
    clearStickerCache();
    await sock.sendMessage(from, { sticker: wbuf }, { quoted: msg });
  } catch {
    await sock.sendMessage(from, { text: '⚠️ Failed to download sticker.' }, { quoted: msg });
  }
  return true;
}

async function handleStickerMedia(sock, from, msg, gc) {
  try {
    const wbuf = await downloadMediaFromMessage(sock, msg);
    if (!wbuf) {
      await sock.sendMessage(from, { text: '⚠️ Could not download media.' }, { quoted: msg });
      return true;
    }
    const dir = groupDir(from);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    gc.stickerPath = path.join(dir, 'sticker.webp');
    gc.stickerUrl = null;
    fs.writeFileSync(gc.stickerPath, wbuf);
    saveGroupConfig(from);
    clearStickerCache();
    await sock.sendMessage(from, { text: '✅ Sticker saved for this group!' }, { quoted: msg });
    await sock.sendMessage(from, { sticker: wbuf });
  } catch {
    await sock.sendMessage(from, { text: '⚠️ Failed to save sticker.' }, { quoted: msg });
  }
  return true;
}

async function handleBotTrigger(sock, from, msg, cmd, text, sender, gc) {
  if (!cmd.startsWith('!bot trigger')) return false;

  if (cmd.startsWith('!bot trigger remove ')) {
    return handleTriggerRemove(sock, from, msg, text, sender, gc);
  }

  if (cmd === '!bot trigger list') {
    return handleTriggerList(sock, from, msg, gc);
  }

  return handleTriggerAdd(sock, from, msg, text, sender, gc);
}

async function handleTriggerRemove(sock, from, msg, text, sender, gc) {
  if (!isGroupAdmin(from, sender)) {
    await sock.sendMessage(from, { text: '⛔ Only admin.' }, { quoted: msg });
    return true;
  }
  const word = text
    .replace(/^!bot\s+trigger\s+remove\s+/i, '')
    .trim()
    .toLowerCase();
  if (gc.triggers.has(word)) {
    const e = gc.triggers.get(word);
    if (e.stickerPath && fs.existsSync(e.stickerPath)) fs.unlinkSync(e.stickerPath);
    gc.triggers.delete(word);
    saveGroupConfig(from);
    await sock.sendMessage(from, { text: `🗑️ Trigger "${word}" removed.` }, { quoted: msg });
  } else {
    await sock.sendMessage(from, { text: `⚠️ "${word}" not found.` }, { quoted: msg });
  }
  return true;
}

async function handleTriggerList(sock, from, msg, gc) {
  if (gc.triggers.size === 0) {
    await sock.sendMessage(
      from,
      { text: '📋 No triggers. Send !bot trigger <word> with image.' },
      { quoted: msg }
    );
  } else {
    const lines = [...gc.triggers.entries()].map(
      ([w, v]) =>
        `• "${w}" → sticker: ${v.stickerPath && fs.existsSync(v.stickerPath) ? '✅' : '❌'}`
    );
    await sock.sendMessage(from, { text: `📋 Triggers:\n\n${lines.join('\n')}` }, { quoted: msg });
  }
  return true;
}

async function handleTriggerAdd(sock, from, msg, text, sender, gc) {
  if (!isGroupAdmin(from, sender)) {
    await sock.sendMessage(from, { text: '⛔ Only admin.' }, { quoted: msg });
    return true;
  }
  const word = text.replace(/^!bot\s+trigger\s*/i, '').trim();
  if (!word || word === 'list' || word.startsWith('remove')) return false;

  const { stickerPath, webpBuffer } = await saveTriggerSticker(sock, from, msg, word);

  await sock.sendMessage(from, { text: `🤖 Setting up "${word}"...` }, { quoted: msg });
  const finalRegex = await buildTriggerRegex(word);

  gc.triggers.set(word.toLowerCase(), { regex: finalRegex, stickerPath });
  saveGroupConfig(from);
  await sock.sendMessage(
    from,
    {
      text: `✅ Trigger "${word}" added!\n🎨 Sticker: ${stickerPath ? 'saved' : 'default'}`
    },
    { quoted: msg }
  );
  if (webpBuffer) await sock.sendMessage(from, { sticker: webpBuffer });
  return true;
}

async function saveTriggerSticker(sock, from, msg, word) {
  const hasMedia =
    msg.message?.imageMessage ||
    msg.message?.stickerMessage ||
    msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.imageMessage ||
    msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.stickerMessage;

  if (!hasMedia) return { stickerPath: '', webpBuffer: null };

  try {
    const webpBuffer = await downloadMediaFromMessage(sock, msg);
    if (!webpBuffer) return { stickerPath: '', webpBuffer: null };

    const dir = groupDir(from);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const stickerPath = triggerStickerPath(from, word);
    fs.writeFileSync(stickerPath, webpBuffer);
    return { stickerPath, webpBuffer };
  } catch {
    await sock.sendMessage(from, { text: '⚠️ Could not save sticker.' }, { quoted: msg });
    return { stickerPath: '', webpBuffer: null };
  }
}

async function buildTriggerRegex(word) {
  const regexStr = await askLLMForRegex(word);
  if (regexStr) {
    try {
      new RegExp(regexStr);
      return new RegExp(regexStr, 'i');
    } catch {
      return new RegExp(`\\b${escapeRegex(word)}\\b`, 'i');
    }
  }
  return new RegExp(`\\b${escapeRegex(word)}\\b`, 'i');
}

async function handleSurprise(sock, from, msg, cmd, sender, gc, addMessageToHistory) {
  if (cmd !== '!surprise' && cmd !== '!bot surprise') return false;

  const text = msg.message?.conversation || msg.message?.extendedTextMessage?.text || '';
  addMessageToHistory(from, sender, text, null);
  const ctx = getMessageHistory(from);
  const query = ctx.length > 0 ? await askLLMForSurprise(ctx, [...gc.triggers.keys()], null) : null;
  const searchTerm =
    query ||
    (ctx.length > 0
      ? ctx
          .map((m) => m.text)
          .slice(-3)
          .join(' ')
      : 'funny surprise');
  const stickerUrl = await searchStickerOnline(searchTerm);
  if (!stickerUrl) {
    await sock.sendMessage(
      from,
      { text: '⚠️ Could not find a sticker. Set GIPHY_API_KEY in .env' },
      { quoted: msg }
    );
    return true;
  }
  try {
    const buf = await downloadFile(stickerUrl);
    const wbuf = await convertToWebp(buf);
    await sock.sendMessage(from, { sticker: wbuf }, { quoted: msg });
  } catch {
    await sock.sendMessage(from, { text: '⚠️ Failed to download sticker.' }, { quoted: msg });
  }
  return true;
}

module.exports = { handleBotSticker, handleBotTrigger, handleSurprise };
