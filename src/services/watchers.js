const http = require('node:http');
const https = require('node:https');
const {URL} = require('node:url');
const {fetchUrl, webSearch} = require('./search');
const {readWebpage} = require('./browser-reader');
const {logger} = require('../logger');

const PRODUCT_TEXT_LIMIT = 12000;

function clampText(text, max = PRODUCT_TEXT_LIMIT) {
    const value = String(text || '');
    return value.length > max ? value.slice(0, max) : value;
}

function compactText(text) {
    return String(text || '')
        .split('\n')
        .join(' ')
        .split('\t')
        .join(' ')
        .split('  ')
        .join(' ')
        .trim();
}

function normalizeNumberToken(token) {
    const chars = [];
    for (const char of String(token || '')) {
        if ((char >= '0' && char <= '9') || char === '.' || char === ',') {
            chars.push(char);
        }
    }
    const joined = chars.join('');
    if (!joined) return null;
    const withoutThousands = joined.split(' ').join('');
    const decimalNormalized =
        withoutThousands.includes(',') && !withoutThousands.includes('.')
            ? withoutThousands.split(',').join('.')
            : withoutThousands.split(',').join('');
    const parsed = Number(decimalNormalized);
    return Number.isFinite(parsed) ? parsed : null;
}

function tokenPriceCandidates(tokens) {
    const candidates = [];
    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];
        const upper = String(token || '').toUpperCase();
        const hasCurrency =
            token.includes('₼') ||
            upper.includes('AZN') ||
            upper.includes('USD') ||
            upper.includes('EUR') ||
            token.includes('$') ||
            token.includes('€');
        if (!hasCurrency) continue;

        const nearby = [token, tokens[i - 1], tokens[i + 1]].filter(Boolean);
        for (const part of nearby) {
            const value = normalizeNumberToken(part);
            if (value !== null && value > 0) {
                let currency = 'unknown';
                if (token.includes('₼') || upper.includes('AZN')) currency = 'AZN';
                if (token.includes('$') || upper.includes('USD')) currency = 'USD';
                if (token.includes('€') || upper.includes('EUR')) currency = 'EUR';
                candidates.push({amount: value, currency});
            }
        }
    }
    return candidates;
}

function extractProductObservation(text, sourceUrl) {
    const compact = compactText(text);
    const tokens = compact.split(' ').filter(Boolean);
    const prices = tokenPriceCandidates(tokens);
    const preferred = prices.find((item) => item.currency === 'AZN') || prices[0] || null;
    const title = tokens.slice(0, 18).join(' ');
    const value = {
        title: title || null,
        price: preferred?.amount ?? null,
        currency: preferred?.currency || null,
        stockStatus: 'unknown'
    };
    return {
        value,
        evidence: {url: sourceUrl || null, extractedPrices: prices.slice(0, 5)},
        confidence: preferred ? 'medium' : 'low',
        rawSummary: compact.slice(0, 1200)
    };
}

function isLikelyUrl(target) {
    try {
        const url = new URL(String(target || ''));
        return url.protocol === 'http:' || url.protocol === 'https:';
    } catch {
        return false;
    }
}

async function observeProductWatch(watcher) {
    const target = String(watcher.target || '').trim();
    if (!target) throw new Error('Product watch target is empty');

    if (isLikelyUrl(target)) {
        let result = await fetchUrl(target);
        let text = result?.content || result?.text || '';
        if (String(text).trim().length < 200) {
            result = await readWebpage(target);
            text = result?.content || result?.text || '';
        }
        return extractProductObservation(clampText(text), target);
    }

    const searchResult = await webSearch(target);
    const source = searchResult?.results?.[0] || null;
    const content = [
        searchResult?.answer || '',
        ...(searchResult?.results || []).map(
            (item) => `${item.title || ''} ${item.url || ''} ${item.snippet || ''}`
        )
    ].join('\n');
    const observation = extractProductObservation(clampText(content), source?.url || null);
    observation.evidence.searchQuery = target;
    observation.evidence.sources = (searchResult?.results || [])
        .slice(0, 5)
        .map((item) => ({title: item.title, url: item.url, snippet: item.snippet}));
    return observation;
}

function httpGetJson(url) {
    const parsed = new URL(url);
    const client = parsed.protocol === 'http:' ? http : https;
    return new Promise((resolve, reject) => {
        const req = client.get(
            parsed,
            {headers: {'User-Agent': 'wpbot-watchers/1.0', Accept: 'application/json'}},
            (res) => {
                let data = '';
                res.setEncoding('utf8');
                res.on('data', (chunk) => {
                    data += chunk;
                });
                res.on('end', () => {
                    if (res.statusCode < 200 || res.statusCode >= 300) {
                        reject(new Error(`HTTP ${res.statusCode}`));
                        return;
                    }
                    try {
                        resolve(JSON.parse(data));
                    } catch (err) {
                        reject(err);
                    }
                });
            }
        );
        req.setTimeout(15000, () => {
            req.destroy(new Error('Market quote request timed out'));
        });
        req.on('error', reject);
    });
}

function normalizeMarketSymbol(symbol) {
    return String(symbol || '')
        .trim()
        .toUpperCase();
}

async function fetchMarketQuote(symbol) {
    const normalized = normalizeMarketSymbol(symbol);
    if (!normalized) throw new Error('Market symbol is empty');
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(normalized)}?range=1d&interval=1m`;
    const json = await httpGetJson(url);
    const result = json?.chart?.result?.[0];
    const meta = result?.meta || {};
    const price = Number(meta.regularMarketPrice ?? meta.previousClose);
    const previousClose = Number(meta.chartPreviousClose ?? meta.previousClose);
    const changePercent =
        Number.isFinite(price) && Number.isFinite(previousClose) && previousClose !== 0
            ? ((price - previousClose) / previousClose) * 100
            : null;
    return {
        value: {
            symbol: normalized,
            price: Number.isFinite(price) ? price : null,
            currency: meta.currency || null,
            changePercent,
            exchangeName: meta.exchangeName || null,
            marketState: meta.marketState || null
        },
        evidence: {url, provider: 'Yahoo Finance chart API'},
        confidence: Number.isFinite(price) ? 'medium' : 'low',
        rawSummary:
            `${normalized} ${Number.isFinite(price) ? price : 'unknown'} ${meta.currency || ''}`.trim()
    };
}

function conditionNumber(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
}

function evaluateWatchCondition(watcher, observation) {
    const condition = watcher.condition || {};
    const value = observation.value || {};
    const reasons = [];
    const price = conditionNumber(value.price);
    const targetPrice = conditionNumber(condition.targetPrice);
    if (price !== null && targetPrice !== null) {
        const direction = condition.priceDirection || 'below';
        if (direction === 'above' && price >= targetPrice) {
            reasons.push(`price ${price} reached target >= ${targetPrice}`);
        }
        if (direction !== 'above' && price <= targetPrice) {
            reasons.push(`price ${price} reached target <= ${targetPrice}`);
        }
    }

    const changePercent = conditionNumber(value.changePercent);
    const targetChangePercent = conditionNumber(condition.changePercentAbs);
    if (changePercent !== null && targetChangePercent !== null) {
        if (Math.abs(changePercent) >= targetChangePercent) {
            reasons.push(`change ${changePercent.toFixed(2)}% reached ${targetChangePercent}%`);
        }
    }

    if (condition.stockStatus && value.stockStatus === condition.stockStatus) {
        reasons.push(`stock status is ${value.stockStatus}`);
    }

    return {matched: reasons.length > 0, reason: reasons.join('; ')};
}

function summarizeObservation(watcher, observation) {
    const value = observation.value || {};
    if (watcher.type === 'market') {
        const change =
            typeof value.changePercent === 'number' ? ` (${value.changePercent.toFixed(2)}%)` : '';
        return `${watcher.label}: ${value.symbol || watcher.target} ${value.price ?? 'unknown'} ${value.currency || ''}${change}`;
    }
    const price =
        value.price !== null && value.price !== undefined
            ? `${value.price} ${value.currency || ''}`.trim()
            : 'price unknown';
    return `${watcher.label}: ${price}; stock ${value.stockStatus || 'unknown'}`;
}

async function observeWatcher(watcher) {
    try {
        return watcher.type === 'market'
            ? await fetchMarketQuote(watcher.target)
            : await observeProductWatch(watcher);
    } catch (err) {
        logger.warn(`[WATCHER] Observation failed for #${watcher.id}: ${err.message}`);
        return {
            value: {error: err.message},
            evidence: {},
            confidence: 'low',
            rawSummary: `Watch check failed: ${err.message}`
        };
    }
}

function predictFromObservations(watcher, observations) {
    const priced = observations
        .map((item) => ({
            checkedAt: item.checkedAt,
            price: Number(item.value?.price),
            currency: item.value?.currency
        }))
        .filter((item) => Number.isFinite(item.price))
        .sort((a, b) => a.checkedAt - b.checkedAt);
    if (priced.length < 2) {
        return 'Prediction unavailable: not enough numeric observations yet.';
    }
    const first = priced[0];
    const last = priced[priced.length - 1];
    const delta = last.price - first.price;
    const direction = delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat';
    const confidence = priced.length >= 5 ? 'moderate' : 'low';
    return `Trend is ${direction} over ${priced.length} observations (${first.price} -> ${last.price} ${last.currency || ''}). Prediction confidence: ${confidence}. This is not a guarantee; it is only based on stored watch observations.`;
}

module.exports = {
    evaluateWatchCondition,
    fetchMarketQuote,
    observeWatcher,
    predictFromObservations,
    summarizeObservation
};
