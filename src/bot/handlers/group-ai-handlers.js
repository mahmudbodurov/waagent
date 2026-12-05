const {showTyping, hideTyping} = require('../../chat-effects');
const {getMessageHistory} = require('../../history');
const {
    askLLMSummary,
    askLLMTasks,
    askLLMDecide,
    askLLMTranslate,
    askLLMMood,
    askLLMFollowups,
    askLLMRoast,
    askLLMVibecheck,
    askLLMFact,
    askLLM8ball,
    askLLMPin,
    askLLMTldr,
    askLLMDebate,
    askLLMRedefine
} = require('../../llm');
const {logger} = require('../../logger');

const AI_COMMANDS = {
    '!summary': handleSummary,
    '!tasks': handleTasks,
    '!mood': handleMood,
    '!followups': handleFollowups,
    '!roast': handleRoast,
    '!vibecheck': handleVibecheck,
    '!fact': handleFact,
    '!pin': handlePin,
    '!tldr': handleTldr
};

const AI_PREFIX_COMMANDS = {
    '!decide': handleDecide,
    '!translate': handleTranslate,
    '!8ball': handle8Ball,
    '!debate': handleDebate,
    '!redefine': handleRedefine
};

async function handleAiAgent(sock, from, msg, cmd, text, sender, addMessageToHistory) {
    if (AI_COMMANDS[cmd]) {
        return AI_COMMANDS[cmd](sock, from, msg, text, sender, addMessageToHistory);
    }

    for (const [prefix, handler] of Object.entries(AI_PREFIX_COMMANDS)) {
        if (cmd.startsWith(prefix)) {
            return handler(sock, from, msg, cmd, text, sender, addMessageToHistory);
        }
    }

    return false;
}

async function withTyping(sock, from, fn) {
    await showTyping(sock, from);
    try {
        return await fn();
    } finally {
        await hideTyping(sock, from);
    }
}

async function handleSummary(sock, from, msg, text, sender, addMessageToHistory) {
    addMessageToHistory(from, sender, text, null);
    const ctx = getMessageHistory(from);
    if (ctx.length < 3) {
        await sock.sendMessage(from, {text: '📝 Not enough messages to summarize.'}, {quoted: msg});
        return true;
    }
    const result = await withTyping(sock, from, () => askLLMSummary(ctx));
    if (!result) {
        await sock.sendMessage(from, {text: '⚠️ Could not generate summary.'}, {quoted: msg});
        return true;
    }
    await sock.sendMessage(from, {text: `📝 *Summary:*\n\n${result}`}, {quoted: msg});
    return true;
}

async function handleTasks(sock, from, msg, text, sender, addMessageToHistory) {
    addMessageToHistory(from, sender, text, null);
    const ctx = getMessageHistory(from);
    const result = await withTyping(sock, from, () => askLLMTasks(ctx));
    if (!result) {
        await sock.sendMessage(from, {text: '⚠️ Could not extract tasks.'}, {quoted: msg});
        return true;
    }
    await sock.sendMessage(from, {text: `📋 *Action Items:*\n\n${result}`}, {quoted: msg});
    return true;
}

async function handleDecide(sock, from, msg, cmd, text, sender, addMessageToHistory) {
    addMessageToHistory(from, sender, text, null);
    const topic = text.replace(/^!decide\s+/i, '').trim();
    if (!topic) {
        await sock.sendMessage(from, {text: 'Usage: !decide <topic>'}, {quoted: msg});
        return true;
    }
    const ctx = getMessageHistory(from);
    const result = await withTyping(sock, from, () => askLLMDecide(topic, ctx));
    await sock.sendMessage(from, {text: result || '⚠️ Could not decide.'}, {quoted: msg});
    return true;
}

async function handleTranslate(sock, from, msg, cmd, text, sender, addMessageToHistory) {
    addMessageToHistory(from, sender, text, null);
    const lang = text.replace(/^!translate\s+/i, '').trim();
    const ctx = getMessageHistory(from);
    const result = await withTyping(sock, from, () => askLLMTranslate(lang, ctx));
    await sock.sendMessage(from, {text: result || '⚠️ Could not translate.'}, {quoted: msg});
    return true;
}

async function handleMood(sock, from, msg, text, sender, addMessageToHistory) {
    addMessageToHistory(from, sender, text, null);
    const ctx = getMessageHistory(from);
    const result = await withTyping(sock, from, () => askLLMMood(ctx));
    await sock.sendMessage(from, {text: result || '⚠️ Could not check mood.'}, {quoted: msg});
    return true;
}

async function handleFollowups(sock, from, msg, text, sender, addMessageToHistory) {
    addMessageToHistory(from, sender, text, null);
    const ctx = getMessageHistory(from);
    const result = await withTyping(sock, from, () => askLLMFollowups(ctx));
    await sock.sendMessage(from, {text: result || '⚠️ No pending follow-ups.'}, {quoted: msg});
    return true;
}

async function handleRoast(sock, from, msg, text, sender, addMessageToHistory) {
    addMessageToHistory(from, sender, text, null);
    const ctx = getMessageHistory(from);
    const result = await withTyping(sock, from, () => askLLMRoast(ctx));
    await sock.sendMessage(from, {text: result || '⚠️ Could not roast.'}, {quoted: msg});
    return true;
}

async function handleVibecheck(sock, from, msg, text, sender, addMessageToHistory) {
    addMessageToHistory(from, sender, text, null);
    const ctx = getMessageHistory(from);
    const result = await withTyping(sock, from, () => askLLMVibecheck(ctx));
    await sock.sendMessage(from, {text: result || '⚠️ Could not vibecheck.'}, {quoted: msg});
    return true;
}

async function handleFact(sock, from, msg, text, sender, addMessageToHistory) {
    addMessageToHistory(from, sender, text, null);
    const ctx = getMessageHistory(from);
    const result = await withTyping(sock, from, () => askLLMFact(ctx));
    await sock.sendMessage(from, {text: result || '⚠️ Could not find a fact.'}, {quoted: msg});
    return true;
}

async function handle8Ball(sock, from, msg, cmd, text) {
    const question = text.replace(/^!8ball\s+/i, '').trim();
    const result = await askLLM8ball(question);
    await sock.sendMessage(from, {text: result}, {quoted: msg});
    return true;
}

async function handlePin(sock, from, msg, text, sender, addMessageToHistory) {
    addMessageToHistory(from, sender, text, null);
    const ctx = getMessageHistory(from);
    const result = await withTyping(sock, from, () => askLLMPin(ctx));
    await sock.sendMessage(from, {text: result || '⚠️ No pins found.'}, {quoted: msg});
    return true;
}

async function handleTldr(sock, from, msg, text, sender, addMessageToHistory) {
    addMessageToHistory(from, sender, text, null);
    const ctx = getMessageHistory(from);
    const result = await withTyping(sock, from, () => askLLMTldr(ctx));
    await sock.sendMessage(from, {text: result || '⚠️ Could not generate TLDR.'}, {quoted: msg});
    return true;
}

async function handleDebate(sock, from, msg, cmd, text, sender, addMessageToHistory) {
    addMessageToHistory(from, sender, text, null);
    const topic = text.replace(/^!debate\s+/i, '').trim();
    if (!topic) {
        await sock.sendMessage(from, {text: 'Usage: !debate <topic>'}, {quoted: msg});
        return true;
    }
    const ctx = getMessageHistory(from);
    const result = await withTyping(sock, from, () => askLLMDebate(topic, ctx));
    await sock.sendMessage(from, {text: result || '⚠️ Could not debate.'}, {quoted: msg});
    return true;
}

async function handleRedefine(sock, from, msg, cmd, text) {
    const word = text.replace(/^!redefine\s+/i, '').trim();
    if (!word) {
        await sock.sendMessage(from, {text: 'Usage: !redefine <word>'}, {quoted: msg});
        return true;
    }
    const result = await askLLMRedefine(word);
    await sock.sendMessage(from, {text: result || '⚠️ Could not redefine.'}, {quoted: msg});
    return true;
}

module.exports = {handleAiAgent};
