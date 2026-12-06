const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const { URL } = require('node:url');

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 15000;
const MAX_REDIRECTS = 3;

function isPrivateIPv4(host) {
  const [a, b] = host.split('.').map(Number);
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return a === 100 && b >= 64 && b <= 127;
}

function isPrivateHost(hostname) {
  const host = String(hostname || '')
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    return true;
  }
  if (net.isIPv4(host)) return isPrivateIPv4(host);
  if (net.isIPv6(host)) {
    return host === '::1' || host === '::' || /^(fc|fd|fe80)/.test(host);
  }
  return false;
}

function assertPublicHttpUrl(value) {
  let url;
  try {
    url = new URL(String(value || '').trim());
  } catch {
    throw new Error('Invalid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Only http(s) URLs are allowed');
  }
  if (isPrivateHost(url.hostname)) throw new Error('Private or local addresses are not allowed');
  return url;
}

/**
 * GET a URL and resolve { status, headers, body }. Rejects non-2xx unless `allowStatus` says otherwise.
 * `allowPrivate` is only for trusted, configured endpoints (never user-supplied URLs).
 */
function httpGet(
  target,
  { headers = {}, redirects = MAX_REDIRECTS, allowPrivate = false, allowStatus = null } = {}
) {
  const url = allowPrivate ? new URL(target) : assertPublicHttpUrl(target);
  const client = url.protocol === 'http:' ? http : https;
  return new Promise((resolve, reject) => {
    const req = client.get(
      url,
      { headers: { 'User-Agent': 'wpbot-feeds/1.0', ...headers } },
      (res) => {
        const { statusCode = 0 } = res;
        if (statusCode >= 300 && statusCode < 400 && res.headers.location && redirects > 0) {
          res.resume();
          const next = new URL(res.headers.location, url).toString();
          resolve(httpGet(next, { headers, redirects: redirects - 1, allowPrivate, allowStatus }));
          return;
        }
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > MAX_BODY_BYTES) {
            req.destroy(new Error('Response too large'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          const ok = statusCode >= 200 && statusCode < 300;
          if (!ok && !(allowStatus && allowStatus(statusCode))) {
            const err = new Error(`HTTP ${statusCode}`);
            err.status = statusCode;
            err.body = body.slice(0, 500);
            reject(err);
            return;
          }
          resolve({ status: statusCode, headers: res.headers, body });
        });
        res.on('error', reject);
      }
    );
    req.setTimeout(TIMEOUT_MS, () => req.destroy(new Error('Request timed out')));
    req.on('error', reject);
  });
}

module.exports = { httpGet, assertPublicHttpUrl, isPrivateHost };
