const { logger } = require('../logger');

const MAX_CONTENT_CHARS = 180000;
const NAVIGATION_TIMEOUT_MS = 20000;

function cleanHostname(hostname) {
  return String(hostname || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
}

function parseIpv4(hostname) {
  const parts = cleanHostname(hostname).split('.');
  if (parts.length !== 4) return null;
  const bytes = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (!Number.isInteger(value) || value < 0 || value > 255) return null;
    bytes.push(value);
  }
  return bytes;
}

function parseIpv4MappedIpv6(hostname) {
  const clean = cleanHostname(hostname);
  if (!clean.startsWith('::ffff:')) return null;
  const suffix = clean.slice('::ffff:'.length);
  const dotted = parseIpv4(suffix);
  if (dotted) return dotted;
  const parts = suffix.split(':');
  if (parts.length !== 2 || !parts.every((part) => /^[0-9a-f]{1,4}$/.test(part))) {
    return null;
  }
  const high = Number.parseInt(parts[0], 16);
  const low = Number.parseInt(parts[1], 16);
  return [(high >> 8) & 255, high & 255, (low >> 8) & 255, low & 255];
}

function ipv4UnsafeReason(bytes, mapped = false) {
  if (!bytes) return null;
  const [a, b] = bytes;
  if (a === 127) return mapped ? 'IPv4-mapped IPv6 loopback' : 'loopback';
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) {
    return 'private network';
  }
  if (a === 169 && b === 254) return 'link-local';
  return null;
}

function unsafeHostnameReason(hostname) {
  const clean = cleanHostname(hostname);
  if (!clean) return null;
  if (clean === 'localhost' || clean === 'localhost.localdomain') return 'loopback';
  if (clean === '::1') return 'IPv6 loopback';
  const mapped = parseIpv4MappedIpv6(clean);
  if (mapped) return ipv4UnsafeReason(mapped, true);
  return ipv4UnsafeReason(parseIpv4(clean), false);
}

function isUnsafeHostname(hostname) {
  return !!unsafeHostnameReason(hostname);
}

function normalizeUrl(url) {
  if (!url) return '';
  return url.startsWith('http') ? url : `https://${url}`;
}

function cleanText(text) {
  return (text || '').replace(/\s+/g, ' ').trim().substring(0, MAX_CONTENT_CHARS);
}

function formatBrowserError(err) {
  const message = err?.message || String(err);
  if (/Executable doesn't exist/i.test(message)) {
    return 'Playwright browser is not installed. Run: npx playwright install chromium';
  }
  if (
    /MachPortRendezvousServer|Permission denied|Target page, context or browser has been closed/i.test(
      message
    )
  ) {
    return 'Playwright browser could not launch in this runtime environment';
  }
  return message.split('\n')[0].substring(0, 500);
}

async function readWebpage(url) {
  const normalizedUrl = normalizeUrl(url);
  if (!normalizedUrl.startsWith('http')) {
    return { error: 'Invalid URL' };
  }

  let browser;
  try {
    const { chromium } = require('playwright');
    browser = await chromium.launch({
      headless: true,
      args: ['--no-sandbox']
    });
    const context = await browser.newContext({
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36',
      viewport: { width: 1280, height: 900 }
    });
    const page = await context.newPage();
    page.setDefaultTimeout(NAVIGATION_TIMEOUT_MS);

    await page.goto(normalizedUrl, {
      waitUntil: 'domcontentloaded',
      timeout: NAVIGATION_TIMEOUT_MS
    });
    try {
      await page.waitForLoadState('networkidle', { timeout: 5000 });
    } catch {}

    const [title, bodyText] = await Promise.all([
      page.title().catch(() => ''),
      page
        .locator('body')
        .innerText({ timeout: 5000 })
        .catch(() => '')
    ]);
    const content = cleanText(bodyText);
    if (!content || content.length < 50) {
      return { error: 'No meaningful content found' };
    }

    logger.info(`[BROWSER] Read ${normalizedUrl.substring(0, 80)} (${content.length} chars)`);
    return { url: normalizedUrl, title, content };
  } catch (err) {
    const error = formatBrowserError(err);
    logger.error(`[BROWSER] Error reading ${normalizedUrl}: ${error}`);
    return { error };
  } finally {
    if (browser) {
      try {
        await browser.close();
      } catch {}
    }
  }
}

module.exports = { isUnsafeHostname, readWebpage, unsafeHostnameReason };
