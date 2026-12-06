const https = require('https');
const { logger } = require('../logger');
const { serviceBreaker } = require('./breakers');

const CURRENCY_CALLBACKS = [];
let currencyCache = null;
let currencyCacheTs = 0;
const CURRENCY_CACHE_MS = 10 * 60 * 1000;

async function getCurrency() {
  const now = Date.now();
  if (currencyCache && now - currencyCacheTs < CURRENCY_CACHE_MS) return currencyCache;
  const today = new Date();
  const dateStr = `${String(today.getDate()).padStart(2, '0')}.${String(today.getMonth() + 1).padStart(2, '0')}.${today.getFullYear()}`;
  const url = `https://cbar.az/currencies/${dateStr}.xml`;
  const breaker = serviceBreaker('cbar');
  if (!breaker.allow()) return currencyCache;
  try {
    const res = await new Promise((resolve, reject) => {
      https.get(url, { headers: { 'User-Agent': 'wpbot/1.0' } }, resolve).on('error', reject);
    });
    if (res.statusCode !== 200) {
      breaker.failure(res.statusCode);
      res.resume();
      return currencyCache;
    }
    breaker.success();
    let data = '';
    for await (const chunk of res) data += chunk;
    const rates = [];
    const blocks = data.split('</Valute>');
    for (const block of blocks) {
      const codeMatch = block.match(/<Valute\s+Code="([^"]+)">/);
      if (!codeMatch) continue;
      const code = codeMatch[1];
      const nominalMatch = block.match(/<Nominal>(\d+)<\/Nominal>/);
      const valueMatch = block.match(/<Value>([^<]+)<\/Value>/);
      if (!nominalMatch || !valueMatch) continue;
      const nominal = parseInt(nominalMatch[1]);
      const value = parseFloat(valueMatch[1].replace(',', '.'));
      const rate = nominal === 1 ? value : value / nominal;
      rates.push({ code, nominal, value: rate });
    }
    rates.sort((a, b) => a.code.localeCompare(b.code));
    currencyCache = rates;
    currencyCacheTs = now;
    for (const cb of CURRENCY_CALLBACKS) cb(rates);
    return rates;
  } catch (err) {
    breaker.failure(err);
    logger.error(`[CURRENCY] Error: ${err.message}`);
    return currencyCache;
  }
}

function convertCurrency(rates, amount, fromCode, toCode) {
  const aznRate = fromCode === 'AZN' ? 1 : rates.find((r) => r.code === fromCode)?.value;
  const toRate = toCode === 'AZN' ? 1 : rates.find((r) => r.code === toCode)?.value;
  if (!aznRate || !toRate) return null;
  return (amount * aznRate) / toRate;
}

module.exports = { getCurrency, convertCurrency };
