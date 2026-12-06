// Video messages are described from a frame (WhatsApp's preview image when the video can't be decoded).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wpbot-video-'));
process.env.OWNER_NUMBER = '100000000000001@lid';
process.env.HISTORY_DB_PATH = path.join(TMP, 'history.db');
process.env.LLM_PRIVACY = 'no_training';
process.env.OPENAI_API_KEY = 'test-openai';
process.env.VISION_PROVIDERS = 'openai';

const media = require('../src/media');
const vision = require('../src/bot/vision');

const thumb = Buffer.from('jpeg-preview');
const bigVideo = { fileLength: 500 * 1024 * 1024, jpegThumbnail: thumb };

async function main() {
  assert.strictEqual(media.getVideoMessage({ message: { conversation: 'hi' } }), null);
  const quoted = {
    key: { id: 'v2' },
    message: {
      extendedTextMessage: {
        text: 'what is this?',
        contextInfo: { quotedMessage: { videoMessage: bigVideo } }
      }
    }
  };
  assert.strictEqual(media.getVideoMessage(quoted), bigVideo);
  assert.strictEqual(media.getVideoMessage({ message: { ptvMessage: bigVideo } }), bigVideo);

  // Too large to download: the preview image is used and there is no audio.
  const read = await media.readVideoMedia({
    key: { id: 'v1' },
    message: { videoMessage: bigVideo }
  });
  assert.deepStrictEqual(read, { frame: thumb, audio: null });

  let seen;
  vision.VISION_BACKENDS.openai.run = async (base64) => {
    seen = Buffer.from(base64, 'base64');
    return 'a man in uniform talking in front of a flag';
  };
  const desc = await vision.getVideoDescription(null, quoted);
  assert.ok(seen.equals(thumb), 'the preview image went to the vision provider');
  assert.match(desc, /^a video; a frame from it shows: a man in uniform/);
  assert.match(desc, /sound was not transcribed/);

  // Motion: an animated sticker becomes one sheet of several frames, a still stays a still.
  const sharp = require('sharp');
  const size = 32;
  const frameColors = [0, 120, 240];
  const raw = Buffer.concat(frameColors.map((v) => Buffer.alloc(size * size * 3, v)));
  const animated = await sharp(raw, {
    raw: { width: size, height: size * 3, channels: 3, pageHeight: size }
  })
    .webp({ loop: 0, delay: [100, 100, 100] })
    .toBuffer();
  const sheet = await media.stickerToImage(animated);
  assert.strictEqual(media.framesInSheet(sheet), 3);
  assert.strictEqual((await sharp(sheet).metadata()).width, 3 * 320);
  const still = await media.stickerToImage(
    await sharp({ create: { width: 8, height: 8, channels: 3, background: '#fff' } })
      .webp()
      .toBuffer()
  );
  assert.strictEqual(media.framesInSheet(still), 1);

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log('ok - video messages');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
