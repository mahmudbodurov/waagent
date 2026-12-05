const http = require('http');
const https = require('https');
const sharp = require('sharp');
const {downloadContentFromMessage} = require('@whiskeysockets/baileys');

function downloadFile(url) {
    return new Promise((resolve, reject) => {
        const client = url.startsWith('https') ? https : http;
        client
            .get(url, {followRedirect: true}, (res) => {
                if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location)
                    return downloadFile(res.headers.location).then(resolve).catch(reject);
                if (res.statusCode >= 400) {
                    res.resume();
                    reject(new Error(`HTTP ${res.statusCode}`));
                    return;
                }
                const chunks = [];
                res.on('data', (c) => chunks.push(c));
                res.on('end', () => resolve(Buffer.concat(chunks)));
                res.on('error', reject);
            })
            .on('error', reject);
    });
}

async function convertToWebp(buf) {
    const meta = await sharp(buf).metadata();
    const isAnim = meta.pages > 1;
    const t = sharp(buf, {animated: isAnim}).resize(512, 512, {
        fit: 'contain',
        background: {r: 0, g: 0, b: 0, alpha: 0}
    });
    if (isAnim) t.webp({animated: true, loop: 0});
    else t.webp({quality: 75});
    return t.toBuffer();
}

async function downloadImageBuffer(sock, msg) {
    let stream;
    if (msg.message?.imageMessage) {
        stream = await downloadContentFromMessage(msg.message.imageMessage, 'image');
    } else if (msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.imageMessage) {
        stream = await downloadContentFromMessage(
            msg.message.extendedTextMessage.contextInfo.quotedMessage.imageMessage,
            'image'
        );
    } else return null;
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    return Buffer.concat(chunks);
}

async function getAudioBuffer(sock, msg) {
    let stream;
    if (msg.message?.audioMessage) {
        stream = await downloadContentFromMessage(msg.message.audioMessage, 'audio');
    } else if (msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.audioMessage) {
        stream = await downloadContentFromMessage(
            msg.message.extendedTextMessage.contextInfo.quotedMessage.audioMessage,
            'audio'
        );
    } else return null;
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    return Buffer.concat(chunks);
}

async function downloadMediaFromMessage(sock, msg) {
    let stream, mediaType;
    if (msg.message?.stickerMessage) {
        stream = await downloadContentFromMessage(msg.message.stickerMessage, 'sticker');
        mediaType = 'sticker';
    } else if (msg.message?.imageMessage) {
        stream = await downloadContentFromMessage(msg.message.imageMessage, 'image');
        mediaType = 'image';
    } else if (msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.stickerMessage) {
        stream = await downloadContentFromMessage(
            msg.message.extendedTextMessage.contextInfo.quotedMessage.stickerMessage,
            'sticker'
        );
        mediaType = 'sticker';
    } else if (msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.imageMessage) {
        stream = await downloadContentFromMessage(
            msg.message.extendedTextMessage.contextInfo.quotedMessage.imageMessage,
            'image'
        );
        mediaType = 'image';
    } else return null;
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    const buf = Buffer.concat(chunks);
    if (mediaType === 'sticker') return buf;
    return convertToWebp(buf);
}

module.exports = {
    downloadFile,
    convertToWebp,
    downloadImageBuffer,
    getAudioBuffer,
    downloadMediaFromMessage
};
