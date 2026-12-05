const {logger} = require('./logger');
const {loadGroupConfig} = require('./group-config');

const REACT_COOLDOWNS = new Map();
const REACT_COOLDOWN_MS = 30;

function canReact(jid) {
    const now = Date.now();
    const lastReact = REACT_COOLDOWNS.get(jid) || 0;
    if (now - lastReact < REACT_COOLDOWN_MS) return false;
    REACT_COOLDOWNS.set(jid, now);
    return true;
}

async function showTyping(sock, jid) {
    const gc = jid.endsWith('@g.us') ? loadGroupConfig(jid) : null;
    if (gc && !gc.autoTyping) return;
    try {
        await sock.sendPresenceUpdate('composing', jid);
    } catch {
    }
}

async function hideTyping(sock, jid) {
    try {
        await sock.sendPresenceUpdate('paused', jid);
    } catch {
    }
}

async function sendResultWithMedia(sock, jid, result, quoted, textPrefix) {
    if (!result) return [];
    const sentMessages = [];
    const text = textPrefix ? `${textPrefix}${result.text}` : result.text;
    if (text) {
        sentMessages.push(await sock.sendMessage(jid, {text}, quoted ? {quoted} : undefined));
    }
    if (result.images && result.images.length > 0) {
        for (const img of result.images) {
            try {
                sentMessages.push(
                    await sock.sendMessage(
                        jid,
                        {image: img.buffer, caption: img.caption || ''},
                        quoted ? {quoted} : undefined
                    )
                );
            } catch (err) {
                logger.error(`[IMG-SEND] Failed to send image: ${err.message}`);
            }
        }
    }
    if (result.files && result.files.length > 0) {
        for (const file of result.files) {
            try {
                sentMessages.push(
                    await sock.sendMessage(
                        jid,
                        {
                            document: file.buffer,
                            fileName: file.filename || 'file',
                            mimetype: file.mimetype || 'application/octet-stream',
                            caption: file.caption || ''
                        },
                        quoted ? {quoted} : undefined
                    )
                );
            } catch (err) {
                logger.error(`[FILE-SEND] Failed to send file: ${err.message}`);
            }
        }
    }
    if (result.audio && result.audio.length > 0) {
        for (const audio of result.audio) {
            try {
                sentMessages.push(
                    await sock.sendMessage(
                        jid,
                        {audio: audio.buffer, mimetype: 'audio/ogg; codecs=opus', ptt: true},
                        quoted ? {quoted} : undefined
                    )
                );
            } catch (err) {
                logger.error(`[AUDIO-SEND] Failed to send voice note: ${err.message}`);
            }
        }
    }
    return sentMessages;
}

module.exports = {
    canReact,
    showTyping,
    hideTyping,
    sendResultWithMedia
};
