const crypto = require('crypto');
const https = require('https');
const {OLLAMA_CHAT_URL, OLLAMA_API_KEY, VISION_MODEL} = require('../config');
const {downloadImageBuffer} = require('../media');
const {getCachedImageDescription, saveCachedImageDescription} = require('../history');
const {logger} = require('../logger');

const imageDescCache = new Map();
const IMAGE_DESC_CACHE_LIMIT = 500;

async function analyzeImage(imageBuffer, prompt = 'Describe this image in detail.') {
    const base64 = imageBuffer.toString('base64');
    const body = JSON.stringify({
        model: VISION_MODEL,
        messages: [{role: 'user', content: prompt, images: [base64]}],
        stream: false,
        options: {temperature: 0.3}
    });
    try {
        logger.info(
            `[VISION] Analyzing image (${(imageBuffer.length / 1024).toFixed(0)}KB) prompt="${prompt.substring(0, 60)}..."`
        );
        const res = await new Promise((resolve, reject) => {
            const req = https.request(
                OLLAMA_CHAT_URL,
                {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Content-Length': Buffer.byteLength(body),
                        Authorization: 'Bearer ' + OLLAMA_API_KEY
                    }
                },
                resolve
            );
            req.on('error', reject);
            req.write(body);
            req.end();
        });
        let data = '';
        for await (const chunk of res) data += chunk;
        const json = JSON.parse(data);
        if (json.error) {
            logger.error(`[VISION] API error: ${json.error}`);
            return null;
        }
        const result = (json.message?.content || '').trim();
        logger.info(`[VISION] Result: ${result.substring(0, 100).replace(/\n/g, ' ')}`);
        return result || null;
    } catch (err) {
        logger.error(`[VISION] Error: ${err.message}`);
        return null;
    }
}

function hashText(value) {
    return crypto
        .createHash('sha256')
        .update(value || '')
        .digest('hex');
}

function getImageAnalysisCacheKeys(imageBuffer, prompt) {
    const imageHash = crypto.createHash('sha256').update(imageBuffer).digest('hex');
    const promptHash = hashText(prompt);
    return {
        imageHash,
        promptHash,
        cacheKey: hashText(`${imageHash}:${promptHash}`)
    };
}

function rememberImageDescription(cacheKey, desc) {
    if (!cacheKey || !desc) return;
    imageDescCache.set(cacheKey, desc);
    if (imageDescCache.size > IMAGE_DESC_CACHE_LIMIT) {
        const firstKey = imageDescCache.keys().next().value;
        imageDescCache.delete(firstKey);
    }
}

async function analyzeImageWithCache(imageBuffer, prompt) {
    const {imageHash, promptHash, cacheKey} = getImageAnalysisCacheKeys(imageBuffer, prompt);
    if (imageDescCache.has(cacheKey)) {
        logger.info(`[VISION] Reusing memory cache for image ${imageHash.slice(0, 12)}`);
        return imageDescCache.get(cacheKey);
    }

    const persisted = getCachedImageDescription(cacheKey);
    if (persisted) {
        logger.info(`[VISION] Reusing stored cache for image ${imageHash.slice(0, 12)}`);
        rememberImageDescription(cacheKey, persisted);
        return persisted;
    }

    const desc = await analyzeImage(imageBuffer, prompt);
    if (desc) {
        rememberImageDescription(cacheKey, desc);
        saveCachedImageDescription(cacheKey, imageHash, promptHash, desc);
    }
    return desc;
}

async function getImageDescription(sock, msg) {
    const msgKey = `msg:${msg.key.id}`;
    if (imageDescCache.has(msgKey)) return imageDescCache.get(msgKey);
    const imgBuf = await downloadImageBuffer(sock, msg);
    if (!imgBuf) return null;
    const desc = await analyzeImageWithCache(
        imgBuf,
        'Describe this image concisely. Use the same language as any text in the image. Be factual and brief.'
    );
    rememberImageDescription(msgKey, desc);
    return desc;
}

module.exports = {
    imageDescCache,
    analyzeImage,
    hashText,
    getImageAnalysisCacheKeys,
    rememberImageDescription,
    analyzeImageWithCache,
    getImageDescription
};
