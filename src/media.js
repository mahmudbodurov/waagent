const http = require('http');
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawnSync } = require('child_process');
const sharp = require('sharp');
const { downloadContentFromMessage } = require('@whiskeysockets/baileys');

function downloadFile(url) {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https') ? https : http;
    client
      .get(url, { followRedirect: true }, (res) => {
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
  const t = sharp(buf, { animated: isAnim }).resize(512, 512, {
    fit: 'contain',
    background: { r: 0, g: 0, b: 0, alpha: 0 }
  });
  if (isAnim) t.webp({ animated: true, loop: 0 });
  else t.webp({ quality: 75 });
  return t.toBuffer();
}

const SHEET_FRAMES = 6;
const SHEET_CELL = 320;
const sheetFrameCounts = new WeakMap();

/** How many frames the image returned by downloadImageBuffer / readVideoMedia shows (1 = a still). */
function framesInSheet(buffer) {
  return (buffer && sheetFrameCounts.get(buffer)) || 1;
}

/** Puts several frames, in time order, on one image (3 per row) so a vision model sees the motion. */
async function buildContactSheet(frames) {
  const cols = frames.length <= 3 ? frames.length : 3;
  const rows = Math.ceil(frames.length / cols);
  const cells = await Promise.all(
    frames.map((frame) =>
      sharp(frame)
        .resize(SHEET_CELL, SHEET_CELL, { fit: 'contain', background: '#ffffff' })
        .png()
        .toBuffer()
    )
  );
  const sheet = await sharp({
    create: {
      width: cols * SHEET_CELL,
      height: rows * SHEET_CELL,
      channels: 3,
      background: '#ffffff'
    }
  })
    .composite(
      cells.map((input, i) => ({
        input,
        left: (i % cols) * SHEET_CELL,
        top: Math.floor(i / cols) * SHEET_CELL
      }))
    )
    .png()
    .toBuffer();
  sheetFrameCounts.set(sheet, frames.length);
  return sheet;
}

/** A still image of a sticker; an animated one becomes a sheet of evenly spaced frames. */
async function stickerToImage(buf) {
  const meta = await sharp(buf).metadata();
  const pages = meta.pages || 1;
  if (pages <= 1) return sharp(buf).png().toBuffer();
  const count = Math.min(SHEET_FRAMES, pages);
  const frames = [];
  for (let i = 0; i < count; i++) {
    const page = Math.min(pages - 1, Math.floor(((i + 0.5) * pages) / count));
    frames.push(await sharp(buf, { page }).png().toBuffer());
  }
  return buildContactSheet(frames);
}

async function downloadImageBuffer(sock, msg) {
  const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
  const image = msg.message?.imageMessage || quoted?.imageMessage;
  const sticker = !image && (msg.message?.stickerMessage || quoted?.stickerMessage);
  if (!image && !sticker) return null;
  const stream = await downloadContentFromMessage(image || sticker, image ? 'image' : 'sticker');
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const buf = Buffer.concat(chunks);
  // Vision APIs reject animated WebP; send a PNG (animated stickers: a sheet of several frames).
  return sticker ? stickerToImage(buf) : buf;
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

const MAX_VIDEO_BYTES = 30 * 1024 * 1024;
let ffmpegDir;

/** Directory holding ffmpeg/ffprobe ('' = on PATH, null = missing). A launchd service has a short PATH. */
function findFfmpegDir() {
  if (ffmpegDir === undefined) {
    ffmpegDir = null;
    for (const dir of ['', '/opt/homebrew/bin/', '/usr/local/bin/', '/usr/bin/']) {
      if (spawnSync(`${dir}ffmpeg`, ['-version'], { stdio: 'ignore' }).status === 0) {
        ffmpegDir = dir;
        break;
      }
    }
  }
  return ffmpegDir;
}

function hasFfmpeg() {
  return findFfmpegDir() !== null;
}

/** The video (or round video note) sent in this message or the one it replies to. */
function getVideoMessage(msg) {
  const m = msg?.message || {};
  const quoted = m.extendedTextMessage?.contextInfo?.quotedMessage || {};
  return m.videoMessage || m.ptvMessage || quoted.videoMessage || quoted.ptvMessage || null;
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    execFile(
      `${findFfmpegDir() || ''}ffmpeg`,
      ['-y', '-loglevel', 'error', ...args],
      { timeout: 60000 },
      (err) => (err ? reject(err) : resolve())
    );
  });
}

function videoDurationSeconds(input) {
  const out = spawnSync(
    `${findFfmpegDir() || ''}ffprobe`,
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', input],
    { encoding: 'utf8', timeout: 20000 }
  );
  const seconds = Number.parseFloat(String(out.stdout || '').trim());
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
}

/** Evenly spaced frames across the video; falls back to one frame at the start. */
async function extractVideoFrames(input, dir) {
  const duration = videoDurationSeconds(input);
  const count = duration < 1.5 ? 1 : SHEET_FRAMES;
  const frames = [];
  for (let i = 0; i < count; i++) {
    const at = count === 1 ? 0 : (duration * (i + 0.5)) / count;
    const out = path.join(dir, `frame${i}.jpg`);
    await runFfmpeg(['-ss', at.toFixed(2), '-i', input, '-frames:v', '1', out]).catch(() => {});
    if (fs.existsSync(out)) frames.push(fs.readFileSync(out));
  }
  return frames;
}

function thumbnailOf(video) {
  const t = video?.jpegThumbnail;
  if (!t || t.length === 0) return null;
  return Buffer.isBuffer(t) ? t : Buffer.from(t, typeof t === 'string' ? 'base64' : undefined);
}

/**
 * A still frame and the audio track (OGG/Opus) of a video message. Without ffmpeg, or for very
 * large videos, only WhatsApp's small preview image is available and `audio` is null.
 */
async function readVideoMedia(msg) {
  const video = getVideoMessage(msg);
  if (!video) return null;
  const thumbnail = thumbnailOf(video);
  if (!hasFfmpeg() || Number(video.fileLength || 0) > MAX_VIDEO_BYTES) {
    return { frame: thumbnail, audio: null };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wpbot-video-'));
  try {
    const stream = await downloadContentFromMessage(video, 'video');
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    const input = path.join(dir, 'in.mp4');
    fs.writeFileSync(input, Buffer.concat(chunks));
    const frames = await extractVideoFrames(input, dir);
    const audioPath = path.join(dir, 'audio.ogg');
    const audio = await runFfmpeg([
      '-i',
      input,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-c:a',
      'libopus',
      audioPath
    ])
      .then(() => fs.readFileSync(audioPath))
      .catch(() => null); // no audio track
    let frame = thumbnail;
    if (frames.length === 1) [frame] = frames;
    else if (frames.length > 1) frame = await buildContactSheet(frames).catch(() => frames[0]);
    return { frame, audio: audio && audio.length > 0 ? audio : null };
  } catch {
    return { frame: thumbnail, audio: null };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = {
  downloadFile,
  framesInSheet,
  buildContactSheet,
  stickerToImage,
  extractVideoFrames,
  getVideoMessage,
  readVideoMedia,
  hasFfmpeg,
  convertToWebp,
  downloadImageBuffer,
  getAudioBuffer,
  downloadMediaFromMessage
};
