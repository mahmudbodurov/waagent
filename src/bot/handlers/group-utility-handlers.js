const {showTyping, hideTyping} = require('../../chat-effects');
const {getMessageHistory, addMessageToHistory: addMessageToHistoryBase} = require('../../history');
const {getWeather} = require('../../services/weather');
const {getCurrency} = require('../../services/currency');
const {webSearch} = require('../../services/search');
const {fetchAllNews} = require('../../services/news');
const {callLLMWithTools, askLLMSummary} = require('../../llm');
const {todos, watchKeywords, saveTodos, saveWatch} = require('../../persistent-state');
const {logger} = require('../../logger');

async function handleDigest(sock, from, msg, cmd, sender, addMessageToHistory) {
    if (cmd === '!digest') {
        addMessageToHistory(from, sender, msg.message?.conversation || '', null);
        const ctx = getMessageHistory(from);
        if (ctx.length < 5) {
            await sock.sendMessage(from, {text: '⚠️ Not enough chat history for a digest.'}, {quoted: msg});
            return true;
        }
        await showTyping(sock, from);
        const result = await askLLMSummary(ctx);
        await hideTyping(sock, from);
        if (result) {
            await sock.sendMessage(from, {text: `📰 *Daily Digest:*\n\n${result}`}, {quoted: msg});
        }
        return true;
    }

    return false;
}

async function handleNews(sock, from, msg, cmd, sender, addMessageToHistory) {
    if (cmd === '!news') {
        const newsItems = await fetchAllNews();
        if (!newsItems.length) {
            await sock.sendMessage(from, {text: '⚠️ Could not fetch news right now.'}, {quoted: msg});
            return true;
        }
        const ctx = getMessageHistory(from);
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
            toolCallJson: JSON.stringify({
                function: {name: 'get_news', arguments: '{}'}
            }),
            quotedText: JSON.stringify({params: {}, result: `Latest news:\n${lines}`})
        });
        const summary = await callLLMWithTools('', 0.3, ctx, from, () => {});
        if (summary?.text) {
            await sock.sendMessage(from, {text: `📰 *News Update:*\n\n${summary.text}`}, {quoted: msg});
        }
        return true;
    }

    return false;
}

async function handleWeather(sock, from, msg, cmd, text) {
    if (cmd === '!weather' || cmd.startsWith('!weather ')) {
        const city = text.replace(/^!weather\s*/i, '').trim() || 'Baku';
        await showTyping(sock, from);
        const result = await getWeather(city);
        await hideTyping(sock, from);
        await sock.sendMessage(from, {text: result || '⚠️ Could not get weather.'}, {quoted: msg});
        return true;
    }

    return false;
}

async function handleCurrency(sock, from, msg, cmd) {
    if (cmd === '!currency') {
        await showTyping(sock, from);
        const result = await getCurrency();
        await hideTyping(sock, from);
        await sock.sendMessage(from, {text: result || '⚠️ Could not get rates.'}, {quoted: msg});
        return true;
    }

    return false;
}

async function handleSearch(sock, from, msg, cmd, text) {
    if (cmd.startsWith('!search ')) {
        const query = text.replace(/^!search\s+/i, '').trim();
        if (!query) {
            await sock.sendMessage(from, {text: 'Usage: !search <query>'}, {quoted: msg});
            return true;
        }
        await showTyping(sock, from);
        const result = await webSearch(query);
        await hideTyping(sock, from);
        await sock.sendMessage(from, {text: result || '⚠️ No results.'}, {quoted: msg});
        return true;
    }

    return false;
}

async function handlePoll(sock, from, msg, cmd, text) {
    if (cmd.startsWith('!poll ')) {
        const raw = text.replace(/^!poll\s+/i, '').trim();
        const parts = raw.split('|').map((p) => p.trim());
        if (parts.length < 3) {
            await sock.sendMessage(
                from,
                {text: 'Usage: !poll <question> | <opt1> | <opt2> | ...'},
                {quoted: msg}
            );
            return true;
        }
        const question = parts[0];
        const options = parts.slice(1);
        const lines = options.map((opt, i) => `${i + 1}. ${opt}`).join('\n');
        await sock.sendMessage(
            from,
            {text: `📊 *Poll:* ${question}\n\n${lines}\n\nReact with numbers to vote!`},
            {quoted: msg}
        );
        return true;
    }

    return false;
}

async function handleTodo(sock, from, msg, cmd, text, sender) {
    if (cmd.startsWith('!todo ')) {
        const action = text.replace(/^!todo\s+/i, '').trim().split(/\s+/)[0]?.toLowerCase();
        const content = text.replace(/^!todo\s+(?:add|done|remove)\s+/i, '').trim();
        if (action === 'add' && content) {
            todos.set(Date.now().toString(), {text: content, done: false, sender, timestamp: Date.now()});
            saveTodos();
            await sock.sendMessage(from, {text: `✅ Todo added: ${content}`}, {quoted: msg});
        } else if (action === 'done' && content) {
            let found = false;
            for (const [k, v] of todos) {
                if (v.text.toLowerCase().includes(content.toLowerCase())) {
                    v.done = true;
                    found = true;
                    break;
                }
            }
            saveTodos();
            await sock.sendMessage(
                from,
                {text: found ? '✅ Todo completed.' : '⚠️ Todo not found.'},
                {quoted: msg}
            );
        } else if (action === 'remove' && content) {
            let found = false;
            for (const [k, v] of todos) {
                if (v.text.toLowerCase().includes(content.toLowerCase())) {
                    todos.delete(k);
                    found = true;
                    break;
                }
            }
            saveTodos();
            await sock.sendMessage(
                from,
                {text: found ? '✅ Todo removed.' : '⚠️ Todo not found.'},
                {quoted: msg}
            );
        } else if (action === 'list' || !action) {
            const pending = [];
            const done = [];
            for (const [, v] of todos) {
                if (v.done) done.push(v);
                else pending.push(v);
            }
            const lines = [
                ...pending.map((t) => `⬜ ${t.text}`),
                ...done.map((t) => `✅ ${t.text}`)
            ];
            await sock.sendMessage(
                from,
                {text: lines.length ? `📋 Todos:\n${lines.join('\n')}` : 'No todos.'},
                {quoted: msg}
            );
        } else {
            await sock.sendMessage(
                from,
                {text: 'Usage: !todo add <text> | !todo done <text> | !todo remove <text> | !todo list'},
                {quoted: msg}
            );
        }
        return true;
    }

    return false;
}

async function handleWatch(sock, from, msg, cmd, text, sender) {
    if (cmd.startsWith('!watch ')) {
        const keyword = text.replace(/^!watch\s+/i, '').trim();
        if (!keyword) {
            await sock.sendMessage(from, {text: 'Usage: !watch <keyword>'}, {quoted: msg});
            return true;
        }
        watchKeywords.set(Date.now().toString(), {keyword, chatKey: from, sender, timestamp: Date.now()});
        saveWatch();
        await sock.sendMessage(
            from,
            {text: `👁 Watching for "${keyword}". You'll get a DM when it appears.`},
            {quoted: msg}
        );
        return true;
    }

    return false;
}

module.exports = {
    handleDigest,
    handleNews,
    handleWeather,
    handleCurrency,
    handleSearch,
    handlePoll,
    handleTodo,
    handleWatch
};
