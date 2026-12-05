const http = require('http');
const {STT_API} = require('../config');
const {logger} = require('../logger');

const voiceTranscriptCache = new Map();

async function transcribeAudio(audioBuffer) {
    try {
        logger.info(`[STT] Transcribing voice note (${(audioBuffer.length / 1024).toFixed(0)}KB)`);
        const boundary = '----FormBoundary' + Date.now();
        const parts = [];
        parts.push(
            `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="voice.ogg"\r\nContent-Type: audio/ogg\r\n\r\n`
        );
        const footer = `\r\n--${boundary}\r\nContent-Disposition: form-data; name="response_format"\r\n\r\njson\r\n--${boundary}\r\nContent-Disposition: form-data; name="language"\r\n\r\naz\r\n--${boundary}--\r\n`;
        const bodyBuf = Buffer.concat([Buffer.from(parts[0]), audioBuffer, Buffer.from(footer)]);
        const url = new URL('/v1/audio/transcriptions', STT_API);
        const res = await new Promise((resolve, reject) => {
            const req = http.request(
                {
                    hostname: url.hostname,
                    port: url.port,
                    path: url.pathname,
                    method: 'POST',
                    headers: {
                        'Content-Type': `multipart/form-data; boundary=${boundary}`,
                        'Content-Length': bodyBuf.length,
                        timeout: 30000
                    }
                },
                resolve
            );
            req.on('error', reject);
            req.on('timeout', () => {
                req.destroy();
                reject(new Error('STT request timed out'));
            });
            req.write(bodyBuf);
            req.end();
        });
        let data = '';
        for await (const chunk of res) data += chunk;
        if (res.statusCode !== 200) {
            logger.error(`[STT] API returned ${res.statusCode}: ${data.substring(0, 200)}`);
            return null;
        }
        const json = JSON.parse(data);
        const text = (json.text || '').trim();
        logger.info(`[STT] Transcript: ${text.substring(0, 80)}`);
        return text || null;
    } catch (err) {
        logger.error(`[STT] Transcription failed: ${err.message}`);
        return null;
    }
}

module.exports = {
    voiceTranscriptCache,
    transcribeAudio
};
