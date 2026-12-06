const crypto = require('crypto');
const config = require('../config');
const { downloadImageBuffer, readVideoMedia, framesInSheet } = require('../media');
const { transcribeAudio } = require('./transcription');
const { getCachedImageDescription, saveCachedImageDescription } = require('../history');
const { logger } = require('../logger');
const { serviceBreaker } = require('../services/breakers');
const { evaluateProvider } = require('../providers/privacy');
const { httpRequest, chatCompletionsUrl } = require('../providers/opencode-provider');

const imageDescCache = new Map();
const IMAGE_DESC_CACHE_LIMIT = 500;
const DEFAULT_VISION_PROVIDERS = ['ollama', 'openai', 'anthropic', 'grok', 'openrouter'];

async function readBody(res) {
  let data = '';
  for await (const chunk of res) data += chunk;
  return data;
}

function postJson(url, payload, headers) {
  const body = JSON.stringify(payload);
  return httpRequest(url, body, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    ...headers
  });
}

async function ollamaVision(base64, prompt) {
  const res = await postJson(
    config.OLLAMA_CHAT_URL,
    {
      model: config.VISION_MODEL,
      messages: [{ role: 'user', content: prompt, images: [base64] }],
      stream: false,
      options: { temperature: 0.3 }
    },
    { Authorization: `Bearer ${config.OLLAMA_API_KEY}` }
  );
  const json = JSON.parse(await readBody(res));
  if (json.error || res.statusCode >= 400) {
    throw new Error(`HTTP ${res.statusCode}: ${String(json.error || '').slice(0, 300)}`);
  }
  return json.message?.content;
}

function openAICompatibleVision({ url, apiKey, model, extra = {}, headers = {} }) {
  return async (base64, prompt) => {
    const res = await postJson(
      chatCompletionsUrl(url()),
      {
        model: model(),
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${base64}` } }
            ]
          }
        ],
        stream: false,
        ...extra
      },
      { Authorization: `Bearer ${apiKey()}`, ...headers }
    );
    const data = await readBody(res);
    if (res.statusCode >= 400) throw new Error(`HTTP ${res.statusCode}: ${data.slice(0, 300)}`);
    return JSON.parse(data).choices?.[0]?.message?.content;
  };
}

/** Vision backends in fallback order. Each needs its key and must pass the privacy gate. */
const VISION_BACKENDS = {
  ollama: {
    apiKey: () => config.OLLAMA_API_KEY,
    model: () => config.VISION_MODEL,
    run: ollamaVision
  },
  openai: {
    apiKey: () => config.OPENAI_API_KEY,
    model: () => process.env.OPENAI_VISION_MODEL || config.OPENAI_MODEL,
    run: openAICompatibleVision({
      url: () => config.OPENAI_API_URL,
      apiKey: () => config.OPENAI_API_KEY,
      model: () => process.env.OPENAI_VISION_MODEL || config.OPENAI_MODEL,
      extra: { store: false }
    })
  },
  anthropic: {
    apiKey: () => config.ANTHROPIC_API_KEY,
    model: () => config.ANTHROPIC_MODEL,
    run: async (base64, prompt) => {
      const { callAnthropicChat } = require('../providers/anthropic-provider');
      const result = await callAnthropicChat(
        [{ role: 'user', content: prompt, images: [base64] }],
        0.3,
        { tools: [] }
      );
      return result.message?.content;
    }
  },
  grok: {
    apiKey: () => config.GROK_API_KEY,
    model: () => process.env.GROK_VISION_MODEL || config.GROK_MODEL,
    run: openAICompatibleVision({
      url: () => config.GROK_API_URL,
      apiKey: () => config.GROK_API_KEY,
      model: () => process.env.GROK_VISION_MODEL || config.GROK_MODEL
    })
  },
  openrouter: {
    apiKey: () => config.OPENROUTER_API_KEY,
    model: () => config.OPENROUTER_MODEL,
    run: openAICompatibleVision({
      url: () => config.OPENROUTER_API_URL,
      apiKey: () => config.OPENROUTER_API_KEY,
      model: () => config.OPENROUTER_MODEL,
      headers: { 'X-Title': 'waagent' }
    })
  }
};

function visionProviderOrder() {
  const raw = String(process.env.VISION_PROVIDERS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((name) => VISION_BACKENDS[name]);
  return raw.length ? raw : DEFAULT_VISION_PROVIDERS;
}

async function analyzeImage(imageBuffer, prompt = 'Describe this image in detail.') {
  const base64 = imageBuffer.toString('base64');
  logger.info(
    `[VISION] Analyzing image (${(imageBuffer.length / 1024).toFixed(0)}KB) prompt="${prompt.substring(0, 60)}..."`
  );
  const skipped = [];
  for (const name of visionProviderOrder()) {
    const backend = VISION_BACKENDS[name];
    if (!backend.apiKey()) continue;
    const privacy = evaluateProvider(name, backend.model());
    if (!privacy.allowed) {
      skipped.push(`${name}: privacy`);
      continue;
    }
    const breaker = serviceBreaker(`vision:${name}`);
    if (!breaker.allow()) {
      skipped.push(`${name}: paused after errors`);
      continue;
    }
    try {
      const result = String((await backend.run(base64, prompt)) || '').trim();
      breaker.success();
      if (!result) {
        skipped.push(`${name}: empty answer`);
        continue;
      }
      logger.info(`[VISION] ${name} result: ${result.substring(0, 100).replace(/\n/g, ' ')}`);
      return result;
    } catch (err) {
      breaker.failure(err);
      skipped.push(`${name}: ${err.message.slice(0, 120)}`);
      logger.error(`[VISION] ${name} failed: ${err.message}`);
    }
  }
  logger.error(
    `[VISION] No vision provider could read the image${skipped.length ? ` (${skipped.join('; ')})` : ' (no provider key set)'}`
  );
  return null;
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
  const { imageHash, promptHash, cacheKey } = getImageAnalysisCacheKeys(imageBuffer, prompt);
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
  const frames = framesInSheet(imgBuf);
  const desc = await analyzeImageWithCache(
    imgBuf,
    frames > 1
      ? `This is an animated sticker shown as ${frames} frames in time order (left to right, top to bottom). Describe what it shows and what happens in it, and any text. Use the same language as any text in it. Be factual and brief.`
      : 'Describe this image concisely. Use the same language as any text in the image. Be factual and brief.'
  );
  rememberImageDescription(msgKey, desc);
  return desc;
}

/**
 * Describes a video message: what a frame shows and, when ffmpeg is installed, what is said in it.
 * Returns null when there is no video in the message.
 */
async function getVideoDescription(sock, msg) {
  const msgKey = `video:${msg.key.id}`;
  if (imageDescCache.has(msgKey)) return imageDescCache.get(msgKey);
  const media = await readVideoMedia(msg);
  if (!media) return null;
  const frames = framesInSheet(media.frame);
  const frameDesc = media.frame
    ? await analyzeImageWithCache(
        media.frame,
        frames > 1
          ? `This is a video shown as ${frames} frames in time order (left to right, top to bottom). Describe who or what is in it, what happens, and any visible text. Be factual and brief.`
          : 'This is a still frame from a video. Describe it concisely: who or what is in it and any visible text. Be factual and brief.'
      ).catch(() => null)
    : null;
  const speech = media.audio ? await transcribeAudio(media.audio).catch(() => null) : null;
  const parts = [
    `a video; ${frameDesc ? `${frames > 1 ? 'it shows' : 'a frame from it shows'}: ${frameDesc}` : 'its picture could not be read'}`
  ];
  if (speech) parts.push(`speech in the video: "${speech}"`);
  else if (!media.audio) parts.push('the sound was not transcribed');
  const desc = parts.join('; ');
  rememberImageDescription(msgKey, desc);
  return desc;
}

module.exports = {
  imageDescCache,
  getVideoDescription,
  analyzeImage,
  VISION_BACKENDS,
  visionProviderOrder,
  hashText,
  getImageAnalysisCacheKeys,
  rememberImageDescription,
  analyzeImageWithCache,
  getImageDescription
};
