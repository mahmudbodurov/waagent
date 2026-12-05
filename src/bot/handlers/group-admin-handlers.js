const {OWNER_NUMBER} = require('../../config');
const {isGroupAdmin, loadGroupConfig, saveGroupConfig, cacheGroupMetadata} = require('../../group-config');
const {logger} = require('../../logger');

async function handleBotAdmin(sock, from, msg, cmd, text, sender, gc) {
    if (!cmd.startsWith('!bot admin')) return false;

    if (cmd === '!bot admin') {
        return handleAdminHelp(sock, from, msg);
    }

    if (cmd.startsWith('!bot admin add') || cmd.startsWith('!bot admin remove')) {
        return handleAdminModify(sock, from, msg, cmd, text, sender, gc);
    }

    if (cmd === '!bot admin list') {
        return handleAdminList(sock, from, msg, gc);
    }

    return false;
}

async function handleAdminHelp(sock, from, msg) {
    await sock.sendMessage(
        from,
        {
            text: `📋 Admin commands:\n\n!bot admin add @user / @all / phone\n!bot admin remove @user / phone\n!bot admin list`
        },
        {quoted: msg}
    );
    return true;
}

async function handleAdminModify(sock, from, msg, cmd, text, sender, gc) {
    if (!isGroupAdmin(from, sender)) {
        await sock.sendMessage(from, {text: '⛔ Only admin.'}, {quoted: msg});
        return true;
    }

    const isAdd = cmd.startsWith('!bot admin add');
    const targetIds = await resolveAdminTargets(sock, from, msg, text, sender);

    if (targetIds.length === 0) {
        await sock.sendMessage(from, {text: '⚠️ @mention, reply, phone, or @all.'}, {quoted: msg});
        return true;
    }

    const results = applyAdminChanges(gc, targetIds, isAdd);
    saveGroupConfig(from);
    await sock.sendMessage(from, {text: results.join('\n'), mentions: targetIds}, {quoted: msg});
    return true;
}

async function resolveAdminTargets(sock, from, msg, text, sender) {
    const targetIds = [];
    const mentioned = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
    const participant = msg.message?.extendedTextMessage?.contextInfo?.participant;

    if (text.toLowerCase().includes('@all')) {
        try {
            const m = await sock.groupMetadata(from);
            cacheGroupMetadata(from, m);
            for (const p of m.participants || []) {
                const jid = p.id || p.jid;
                if (jid && jid !== sender) targetIds.push(jid);
            }
        } catch {
            await sock.sendMessage(from, {text: '⚠️ Could not fetch members.'}, {quoted: msg});
        }
    } else {
        for (const jid of mentioned) targetIds.push(jid);
        if (participant && !targetIds.includes(participant)) targetIds.push(participant);
        const phoneMatch = text.match(/!bot\s+admin\s+(?:add|remove)\s+(\d{7,15})/);
        if (phoneMatch) targetIds.push(phoneMatch[1] + '@s.whatsapp.net');
    }

    return targetIds;
}

function applyAdminChanges(gc, targetIds, isAdd) {
    const results = [];
    for (const tid of targetIds) {
        const d = tid.replace(/@.*$/, '');
        if (isAdd) {
            if (!gc.admins.includes(tid)) {
                gc.admins.push(tid);
                results.push(`✅ @${d}`);
            } else {
                results.push(`⚠️ @${d} already admin`);
            }
        } else {
            const idx = gc.admins.indexOf(tid);
            if (idx >= 0) {
                gc.admins.splice(idx, 1);
                results.push(`✅ @${d} removed`);
            } else {
                results.push(`⚠️ @${d} not admin`);
            }
        }
    }
    return results;
}

async function handleAdminList(sock, from, msg, gc) {
    try {
        const m = await sock.groupMetadata(from);
        cacheGroupMetadata(from, m);
        const p = m.participants || [];
        const ownerNum = OWNER_NUMBER.replace(/@.*$/, '');
        const ownerName =
            p.find((x) => (x.id || x.jid).replace(/@.*$/, '') === ownerNum)?.notify || ownerNum;
        const lines = [
            `👑 @${ownerNum} (${ownerName}) - owner`,
            ...gc.admins.map((id) => {
                const pp = p.find((x) => (x.id || x.jid) === id);
                return `• @${id.replace(/@.*$/, '')} (${pp?.notify || pp?.name || id.replace(/@.*$/, '')})`;
            })
        ];
        await sock.sendMessage(
            from,
            {
                text: `📋 Group admins:\n${lines.join('\n')}`,
                mentions: [OWNER_NUMBER, ...gc.admins]
            },
            {quoted: msg}
        );
    } catch {
        const lines = gc.admins.map((id) => `• ${id.replace(/@.*$/, '')}`);
        await sock.sendMessage(
            from,
            {
                text: `📋 Group admins:\n👑 ${OWNER_NUMBER.replace(/@.*$/, '')} (owner)\n${lines.join('\n')}`
            },
            {quoted: msg}
        );
    }
    return true;
}

module.exports = {handleBotAdmin};
