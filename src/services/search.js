const http = require('http');
const https = require('https');
const sharp = require('sharp');
const { logger } = require('../logger');
const { SEARXNG_URL } = require('../config');
const config = require('../config');
const { serviceBreaker } = require('./breakers'); // keys are read live (the panel can change them)
const { downloadFile } = require('../media');
const { MAX_CONTENT_CHARS } = require('./research-constants');

const DUCKDUCKGO_REGION = process.env.DDG_REGION || process.env.DUCKDUCKGO_REGION || 'wt-wt';
const DUCKDUCKGO_SAFE_SEARCH = String(
  process.env.DDG_SAFE_SEARCH || process.env.DUCKDUCKGO_SAFE_SEARCH || 'MODERATE'
).toUpperCase();
const DUCKDUCKGO_SEARCH_RATE_LIMIT_PER_MIN = Math.min(
  Math.max(Number.parseInt(process.env.DDG_SEARCH_RATE_LIMIT_PER_MIN, 10) || 30, 1),
  120
);
const DUCKDUCKGO_SEARCH_MIN_INTERVAL_MS = Math.ceil(60000 / DUCKDUCKGO_SEARCH_RATE_LIMIT_PER_MIN);

let duckDuckGoSearchQueue = Promise.resolve();
let lastDuckDuckGoSearchAt = 0;

function truncateForLog(text, max = 500) {
  const value = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  return value.length > max ? `${value.slice(0, max)}...` : value;
}

async function readResponseBody(res) {
  let data = '';
  for await (const chunk of res) data += chunk;
  return data;
}

function errorMessage(err) {
  if (!err) return 'unknown error';
  if (err.message) return err.message;
  return truncateForLog(JSON.stringify(err));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withDuckDuckGoSearchRateLimit(fn) {
  const run = duckDuckGoSearchQueue
    .catch(() => undefined)
    .then(async () => {
      const elapsed = Date.now() - lastDuckDuckGoSearchAt;
      const waitMs = Math.max(DUCKDUCKGO_SEARCH_MIN_INTERVAL_MS - elapsed, 0);
      if (waitMs > 0) await sleep(waitMs);
      lastDuckDuckGoSearchAt = Date.now();
      return fn();
    });
  duckDuckGoSearchQueue = run.catch(() => undefined);
  return run;
}

function decodeHtmlEntities(text) {
  return String(text || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([a-f0-9]+);/gi, (_, code) => String.fromCharCode(parseInt(code, 16)));
}

function stripHtml(text) {
  return decodeHtmlEntities(String(text || '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeDuckDuckGoUrl(url) {
  const value = decodeHtmlEntities(url || '').trim();
  if (!value) return '';
  try {
    const parsed = new URL(value, 'https://duckduckgo.com');
    const uddg = parsed.searchParams.get('uddg');
    if (uddg) return decodeURIComponent(uddg);
    return parsed.href;
  } catch {
    return value;
  }
}

function duckDuckGoSafeSearchParam() {
  if (DUCKDUCKGO_SAFE_SEARCH === 'STRICT') return '1';
  if (DUCKDUCKGO_SAFE_SEARCH === 'OFF') return '-2';
  return '-1';
}

function parseDuckDuckGoHtml(html, count) {
  const results = [];
  const blocks =
    String(html || '').match(
      /<div[^>]+class="[^"]*\bresult\b[^"]*"[^>]*>[\s\S]*?<\/div>\s*<\/div>/gi
    ) || [];

  for (const block of blocks) {
    const linkMatch =
      block.match(
        /<a[^>]+class="[^"]*\bresult__a\b[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i
      ) || block.match(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch) continue;
    const snippetMatch =
      block.match(/<a[^>]+class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/a>/i) ||
      block.match(/<div[^>]+class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    const result = {
      title: stripHtml(linkMatch[2]),
      url: normalizeDuckDuckGoUrl(linkMatch[1]),
      snippet: snippetMatch ? stripHtml(snippetMatch[1]) : ''
    };
    if (result.title || result.url) results.push(result);
    if (results.length >= count) break;
  }

  return results;
}

async function duckDuckGoSearch(query, count) {
  const ddg = serviceBreaker('duckduckgo');
  if (!ddg.allow()) return null;
  try {
    const parsedUrl = new URL('https://html.duckduckgo.com/html/');
    parsedUrl.searchParams.set('q', query);
    parsedUrl.searchParams.set('kp', duckDuckGoSafeSearchParam());
    if (DUCKDUCKGO_REGION) parsedUrl.searchParams.set('kl', DUCKDUCKGO_REGION);
    const res = await withDuckDuckGoSearchRateLimit(
      () =>
        new Promise((resolve, reject) => {
          https
            .get(
              parsedUrl,
              {
                headers: {
                  'User-Agent':
                    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36',
                  Accept: 'text/html',
                  'Accept-Language': 'en-US,en;q=0.9',
                  'Accept-Encoding': 'identity'
                }
              },
              resolve
            )
            .on('error', reject);
        })
    );
    const data = await readResponseBody(res);
    if (res.statusCode === 200) {
      ddg.success();
      const results = parseDuckDuckGoHtml(data, count);
      if (results.length > 0) return { answer: '', results };
      logger.warn(`[SEARCH] DuckDuckGo returned no usable results for "${query}"`);
    } else {
      ddg.failure(res.statusCode);
      logger.warn(
        `[SEARCH] DuckDuckGo status ${res.statusCode} for "${query}": ${truncateForLog(data)}`
      );
    }
  } catch (err) {
    ddg.failure(err);
    logger.error(`[SEARCH] DuckDuckGo error for "${query}": ${errorMessage(err)}`);
  }
  return null;
}

async function webSearch(query, options = {}) {
  const count = Math.min(parseInt(options.count || options.num, 10) || 5, 10);
  const useLocale = options.localeMode !== 'global';
  const gl = useLocale ? options.gl || 'az' : undefined;
  const hl = useLocale ? options.hl || 'az' : undefined;

  const serper = serviceBreaker('serper');
  if (config.SERPER_API_KEY && serper.allow()) {
    try {
      const bodyParams = { q: query, num: count };
      if (gl !== undefined) bodyParams.gl = gl;
      if (hl !== undefined) bodyParams.hl = hl;
      const body = JSON.stringify(bodyParams);
      const res = await new Promise((resolve, reject) => {
        const req = https.request(
          'https://google.serper.dev/search',
          {
            method: 'POST',
            headers: {
              'X-API-KEY': config.SERPER_API_KEY,
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(body)
            }
          },
          resolve
        );
        req.on('error', reject);
        req.write(body);
        req.end();
      });
      const data = await readResponseBody(res);
      if (res.statusCode === 200) {
        serper.success();
        const json = JSON.parse(data);
        const results = (json.organic || []).slice(0, count).map((r) => ({
          title: r.title || '',
          url: r.link || '',
          snippet: r.snippet || ''
        }));
        const answer = json.answerBox?.snippet || json.knowledgeGraph?.description || '';
        if (results.length > 0 || answer) return { answer, results };
        logger.warn(`[SEARCH] Serper returned no usable results for "${query}"`);
      } else {
        serper.failure(res.statusCode);
        logger.warn(
          `[SEARCH] Serper status ${res.statusCode} for "${query}": ${truncateForLog(data)}`
        );
      }
    } catch (err) {
      serper.failure(err);
      logger.error(`[SEARCH] Serper error for "${query}": ${errorMessage(err)}`);
    }
  }

  const duckDuckGoResult = await duckDuckGoSearch(query, count);
  if (duckDuckGoResult) return duckDuckGoResult;

  // Serper is intentionally the first provider. SearXNG is only a fallback
  // when Serper and DuckDuckGo are not configured, fail, or return no usable results.
  const searxng = serviceBreaker('searxng');
  if (SEARXNG_URL && searxng.allow()) {
    try {
      const url = `${SEARXNG_URL}/search?q=${encodeURIComponent(query)}&format=json&categories=general&language=az`;
      const client = url.startsWith('https://') ? https : http;
      const res = await new Promise((resolve, reject) => {
        client.get(url, { headers: { 'User-Agent': 'wpbot/1.0' } }, resolve).on('error', reject);
      });
      const data = await readResponseBody(res);
      if (res.statusCode === 200) {
        searxng.success();
        const json = JSON.parse(data);
        const results = (json.results || []).slice(0, count).map((r) => ({
          title: r.title || '',
          url: r.url || r.link || '',
          snippet: r.content || ''
        }));
        const answer = json.answers?.[0] || '';
        if (results.length > 0 || answer) return { answer, results };
        logger.warn(`[SEARCH] SearXNG returned no usable results for "${query}"`);
      } else {
        searxng.failure(res.statusCode);
        logger.warn(
          `[SEARCH] SearXNG status ${res.statusCode} for "${query}": ${truncateForLog(data)}`
        );
      }
    } catch (err) {
      searxng.failure(err);
      logger.error(`[SEARCH] SearXNG error for "${query}": ${errorMessage(err)}`);
    }
  }

  const brave = serviceBreaker('brave');
  if (config.BRAVE_API_KEY && brave.allow()) {
    try {
      const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${count}`;
      const res = await new Promise((resolve, reject) => {
        https
          .get(
            url,
            {
              headers: {
                'X-Subscription-Token': config.BRAVE_API_KEY,
                Accept: 'application/json'
              }
            },
            resolve
          )
          .on('error', reject);
      });
      if (res.statusCode !== 200) brave.failure(res.statusCode);
      if (res.statusCode === 200) {
        brave.success();
        let data = '';
        for await (const chunk of res) data += chunk;
        const json = JSON.parse(data);
        const results = (json.web?.results || []).slice(0, count).map((r) => ({
          title: r.title || '',
          url: r.url || '',
          snippet: r.description || ''
        }));
        if (results.length > 0) return { answer: '', results };
      }
    } catch (err) {
      brave.failure(err);
      logger.error(`[SEARCH] Brave error: ${err.message}`);
    }
  }

  const bing = serviceBreaker('bing');
  if (!bing.allow()) return null;
  try {
    const url = `https://www.bing.com/search?q=${encodeURIComponent(query)}&count=${count}`;
    const res = await new Promise((resolve, reject) => {
      https
        .get(
          url,
          {
            headers: {
              'User-Agent':
                'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36',
              Accept: 'text/html',
              'Accept-Language': 'en-US,en;q=0.9',
              'Accept-Encoding': 'identity'
            }
          },
          resolve
        )
        .on('error', reject);
    });
    if (res.statusCode !== 200) bing.failure(res.statusCode);
    if (res.statusCode === 200) {
      bing.success();
      let data = '';
      for await (const chunk of res) data += chunk;
      const blocks = data.match(/<li class="b_algo"[^>]*>([\s\S]*?)<\/li>/gi) || [];
      const results = [];
      for (let i = 0; i < Math.min(count, blocks.length); i++) {
        const block = blocks[i];
        const urlM = block.match(/href="(https?:[^"]+)"/i);
        const h2M = block.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i);
        const snipM = block.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
        if (h2M || urlM) {
          results.push({
            title: h2M ? h2M[1].replace(/<[^>]+>/g, '').trim() : '',
            url: urlM ? urlM[1].split('&')[0].split('?')[0] : '',
            snippet: snipM
              ? snipM[1]
                  .replace(/<[^>]+>/g, '')
                  .trim()
                  .substring(0, 200)
              : ''
          });
        }
      }
      if (results.length > 0) return { answer: '', results };
    }
  } catch (err) {
    bing.failure(err);
    logger.error(`[SEARCH] Bing error: ${err.message}`);
  }

  return null;
}

async function searchImages(query) {
  const imageUrls = [];
  const serper = serviceBreaker('serper');
  const searxng = serviceBreaker('searxng');
  const brave = serviceBreaker('brave');

  if (config.SERPER_API_KEY && serper.allow()) {
    try {
      const body = JSON.stringify({ q: query, num: 5 });
      const res = await new Promise((resolve, reject) => {
        const req = https.request(
          'https://google.serper.dev/images',
          {
            method: 'POST',
            headers: {
              'X-API-KEY': config.SERPER_API_KEY,
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(body)
            }
          },
          resolve
        );
        req.on('error', reject);
        req.write(body);
        req.end();
      });
      if (res.statusCode !== 200) serper.failure(res.statusCode);
      if (res.statusCode === 200) {
        serper.success();
        let data = '';
        for await (const chunk of res) data += chunk;
        const json = JSON.parse(data);
        const images = json.images || [];
        for (const img of images.slice(0, 5)) {
          if (img.imageUrl) imageUrls.push(img.imageUrl);
        }
      }
    } catch (err) {
      serper.failure(err);
      logger.error(`[IMG-SEARCH] Serper error: ${err.message}`);
    }
  }

  if (imageUrls.length === 0 && SEARXNG_URL && searxng.allow()) {
    try {
      const url = `${SEARXNG_URL}/search?q=${encodeURIComponent(query)}&format=json&categories=images&language=az`;
      const client = url.startsWith('https://') ? https : http;
      const res = await new Promise((resolve, reject) => {
        client.get(url, { headers: { 'User-Agent': 'wpbot/1.0' } }, resolve).on('error', reject);
      });
      const data = await readResponseBody(res);
      if (res.statusCode === 200) {
        searxng.success();
        const json = JSON.parse(data);
        const results = json.results || [];
        for (const r of results.slice(0, 5)) {
          if (r.img_src) imageUrls.push(r.img_src);
          else if (r.thumbnail) imageUrls.push(r.thumbnail);
        }
      } else {
        searxng.failure(res.statusCode);
        logger.warn(
          `[IMG-SEARCH] SearXNG status ${res.statusCode} for "${query}": ${truncateForLog(data)}`
        );
      }
    } catch (err) {
      searxng.failure(err);
      logger.error(`[IMG-SEARCH] SearXNG error for "${query}": ${errorMessage(err)}`);
    }
  }

  if (imageUrls.length === 0 && config.BRAVE_API_KEY && brave.allow()) {
    try {
      const url = `https://api.search.brave.com/res/v1/images/search?q=${encodeURIComponent(query)}&count=5`;
      const res = await new Promise((resolve, reject) => {
        https
          .get(
            url,
            {
              headers: {
                'X-Subscription-Token': config.BRAVE_API_KEY,
                Accept: 'application/json'
              }
            },
            resolve
          )
          .on('error', reject);
      });
      if (res.statusCode !== 200) brave.failure(res.statusCode);
      if (res.statusCode === 200) {
        brave.success();
        let data = '';
        for await (const chunk of res) data += chunk;
        const json = JSON.parse(data);
        const results = json.results || [];
        for (const r of results.slice(0, 5)) {
          if (r.url) imageUrls.push(r.url);
          else if (r.thumbnail?.src) imageUrls.push(r.thumbnail.src);
        }
      }
    } catch (err) {
      brave.failure(err);
      logger.error(`[IMG-SEARCH] Brave error: ${err.message}`);
    }
  }

  return imageUrls;
}

async function downloadAndSendImage(query, excludeUrls = []) {
  const urls = await searchImages(query);
  logger.info(`[IMG-SEARCH] Found ${urls.length} image URLs for "${query}"`);
  const excluded = new Set(excludeUrls);

  for (const imgUrl of urls) {
    try {
      const finalUrl = imgUrl.startsWith('//') ? 'https:' + imgUrl : imgUrl;
      if (excluded.has(finalUrl)) continue;
      const imageBuffer = await downloadFile(finalUrl);
      if (imageBuffer && imageBuffer.length > 1000) {
        const metadata = await sharp(imageBuffer).metadata();
        if (!metadata.format) {
          logger.error(`[IMG-SEARCH] Skipping non-image response from ${finalUrl}`);
          continue;
        }
        logger.info(
          `[IMG-SEARCH] Downloaded ${metadata.format} image from ${finalUrl.substring(0, 80)} (${imageBuffer.length} bytes)`
        );
        return { buffer: imageBuffer, source: finalUrl };
      }
    } catch (err) {
      logger.error(`[IMG-SEARCH] Failed to download ${imgUrl.substring(0, 80)}: ${err.message}`);
    }
  }

  return null;
}

async function fetchUrl(url) {
  if (!url || !url.startsWith('http')) {
    return { error: 'Invalid URL' };
  }
  try {
    const client = url.startsWith('https://') ? https : http;
    const res = await new Promise((resolve, reject) => {
      client
        .get(
          url,
          {
            headers: {
              'User-Agent':
                'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36',
              Accept: 'text/html,application/xhtml+xml',
              'Accept-Language': 'en-US,en;q=0.9'
            },
            timeout: 15000,
            maxRedirects: 5
          },
          resolve
        )
        .on('error', reject);
    });
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      const redirectTarget = res.headers.location;
      const rejectUnsafeRedirect = function (targetUrl) {
        try {
          const baseUrl = new URL(targetUrl);
          if (baseUrl.protocol !== 'http:' && baseUrl.protocol !== 'https:') {
            return true;
          }
          const host = (baseUrl.hostname || '').toLowerCase();
          const cleanHost = host.replace(/\.$/, '');
          if (cleanHost === 'localhost' || cleanHost === 'localhost.localdomain') return true;
          const ipv4 = cleanHost.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
          if (ipv4) {
            const f = parseInt(ipv4[1], 10);
            const s = parseInt(ipv4[2], 10);
            if (
              f === 127 ||
              f === 0 ||
              f === 10 ||
              (f === 192 && s === 168) ||
              (f === 169 && s === 254) ||
              (f === 172 && s >= 16 && s <= 31)
            )
              return true;
          }
          if (
            cleanHost === '::1' ||
            cleanHost.startsWith('fc') ||
            cleanHost.startsWith('fd') ||
            (cleanHost.startsWith('fe') && /^[89ab]/.test(cleanHost[2]))
          )
            return true;
        } catch {
          return true;
        }
        return false;
      };
      if (rejectUnsafeRedirect(redirectTarget)) {
        logger.warn(`[FETCH] Blocked unsafe redirect from ${url} to ${redirectTarget}`);
        return { error: `Unsafe redirect: ${redirectTarget}` };
      }
      return fetchUrl(redirectTarget);
    }
    if (res.statusCode !== 200) {
      return { error: `HTTP ${res.statusCode}` };
    }
    let data = '';
    for await (const chunk of res) data += chunk;
    const textContent = data
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .substring(0, MAX_CONTENT_CHARS);
    if (!textContent || textContent.length < 50) {
      return { error: 'No meaningful content found' };
    }
    logger.info(`[FETCH] Fetched ${url.substring(0, 80)} (${textContent.length} chars)`);
    return { url, title: extractTitle(data), content: textContent };
  } catch (err) {
    logger.error(`[FETCH] Error fetching ${url}: ${err.message}`);
    return { error: err.message };
  }
}

function extractTitle(html) {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return match ? match[1].replace(/<[^>]+>/g, '').trim() : '';
}

module.exports = {
  webSearch,
  searchImages,
  downloadAndSendImage,
  fetchUrl,
  parseDuckDuckGoHtml
};
