const http = require('http');
const {execSync} = require('child_process');
const {logger} = require('../logger');
const {TTS_API_URL, TTS_VOICE, TTS_BACKEND} = require('../config');

function ttsApiUrl() {
    return new URL('/v1/audio/speech', TTS_API_URL);
}

function callTtsApi(text, options = {}) {
    const url = ttsApiUrl();
    const body = JSON.stringify({
        text,
        voice: options.voice || TTS_VOICE,
        backend: options.backend || TTS_BACKEND,
        speed: options.speed || 1.0,
        language: options.language || 'en'
    });
    return new Promise((resolve, reject) => {
        const req = http.request(
            {
                hostname: url.hostname,
                port: url.port,
                path: url.pathname,
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    'content-length': Buffer.byteLength(body)
                },
                timeout: 120000
            },
            (res) => {
                const chunks = [];
                res.on('data', (c) => chunks.push(c));
                res.on('end', () => {
                    const buf = Buffer.concat(chunks);
                    if (res.statusCode !== 200) {
                        return reject(
                            new Error(`TTS API returned ${res.statusCode}: ${buf.toString().slice(0, 200)}`)
                        );
                    }
                    resolve(buf);
                });
                res.on('error', reject);
            }
        );
        req.on('error', reject);
        req.on('timeout', () => {
            req.destroy();
            reject(new Error('TTS request timed out'));
        });
        req.write(body);
        req.end();
    });
}

function convertWavToOggOpus(wavBuffer) {
    const inputPath = `/tmp/tts_input_${Date.now()}.wav`;
    const outputPath = `/tmp/tts_output_${Date.now()}.ogg`;
    try {
        require('fs').writeFileSync(inputPath, wavBuffer);
        execSync(
            `ffmpeg -y -i "${inputPath}" -codec:a libopus -b:a 24k -ar 24000 -ac 1 "${outputPath}" 2>/dev/null`,
            {timeout: 15000}
        );
        const oggBuffer = require('fs').readFileSync(outputPath);
        return oggBuffer;
    } finally {
        try {
            require('fs').unlinkSync(inputPath);
        } catch {
        }
        try {
            require('fs').unlinkSync(outputPath);
        } catch {
        }
    }
}

async function synthesizeSpeech(text, options = {}) {
    if (!text || !text.trim()) {
        throw new Error('Empty text for TTS synthesis');
    }
    const trimmedText = text.trim().slice(0, 2000);
    logger.info(
        `[TTS] Synthesizing "${trimmedText.substring(0, 60)}..." (voice=${options.voice || TTS_VOICE}, backend=${options.backend || TTS_BACKEND})`
    );
    const wavBuffer = await callTtsApi(trimmedText, options);
    logger.info(`[TTS] Got WAV response (${wavBuffer.length} bytes), converting to OGG Opus`);
    const oggBuffer = convertWavToOggOpus(wavBuffer);
    logger.info(`[TTS] Converted to OGG Opus (${oggBuffer.length} bytes)`);
    return oggBuffer;
}

module.exports = {synthesizeSpeech};
