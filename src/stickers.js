const fs = require('fs');
const https = require('https');
const sharp = require('sharp');
const { DEFAULT_STICKER_URL } = require('./config');
const config = require('./config');
const { serviceBreaker } = require('./services/breakers'); // keys are read live (the panel can change them)
const { loadGroupConfig } = require('./group-config');
const { downloadFile, convertToWebp } = require('./media');

let stickerBufferCache = null;

function clearStickerCache() {
  stickerBufferCache = null;
}

async function getStickerBuffer() {
  if (stickerBufferCache) return stickerBufferCache;
  const mediaBuffer = await downloadFile(DEFAULT_STICKER_URL);
  stickerBufferCache = await convertToWebp(mediaBuffer);
  return stickerBufferCache;
}

async function getGroupStickerBuffer(gid) {
  const config = loadGroupConfig(gid);
  if (config.stickerPath && fs.existsSync(config.stickerPath)) {
    const buf = fs.readFileSync(config.stickerPath);
    const meta = await sharp(buf).metadata();
    if (meta.format === 'webp') return buf;
    return convertToWebp(buf);
  }
  if (config.stickerUrl) {
    try {
      const buf = await downloadFile(config.stickerUrl);
      return await convertToWebp(buf);
    } catch {}
  }
  return getStickerBuffer();
}

async function getStickerBufferForPath(filePath, fallbackGid = 'default') {
  if (!filePath || !fs.existsSync(filePath)) return getGroupStickerBuffer(fallbackGid);
  const buf = fs.readFileSync(filePath);
  const meta = await sharp(buf).metadata();
  if (meta.format === 'webp') return buf;
  return convertToWebp(buf);
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function searchGiphy(query, type = 'stickers') {
  if (!config.GIPHY_API_KEY) return null;
  const url = `https://api.giphy.com/v1/${type}/search?api_key=${config.GIPHY_API_KEY}&q=${encodeURIComponent(query)}&limit=8&rating=r`;
  const breaker = serviceBreaker('giphy');
  if (!breaker.allow()) return null;
  try {
    const res = await new Promise((resolve, reject) => {
      https.get(url, resolve).on('error', reject);
    });
    if (res.statusCode !== 200) {
      breaker.failure(res.statusCode);
      res.resume();
      return null;
    }
    breaker.success();
    let data = '';
    for await (const chunk of res) data += chunk;
    const json = JSON.parse(data);
    const gifs = json.data || [];
    if (gifs.length === 0) return null;
    const pick = gifs[Math.floor(Math.random() * Math.min(gifs.length, 8))];
    return pick?.images?.original?.url || pick?.images?.downsized?.url || null;
  } catch (err) {
    breaker.failure(err);
    return null;
  }
}

async function searchStickerOnline(query) {
  const stickerUrl = await searchGiphy(query, 'stickers');
  if (stickerUrl) return stickerUrl;
  const gifUrl = await searchGiphy(query, 'gifs');
  return gifUrl;
}

module.exports = {
  clearStickerCache,
  getGroupStickerBuffer,
  getStickerBufferForPath,
  escapeRegex,
  searchStickerOnline
};
