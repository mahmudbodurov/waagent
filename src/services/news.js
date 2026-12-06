const http = require('http');
const https = require('https');
const { RSS_FEEDS } = require('../config');
const config = require('../config');
const { serviceBreaker } = require('./breakers'); // keys are read live (the panel can change them)

function parseRSS(xml) {
  const items = [];
  const itemRegex = /<item[\s\S]*?<\/item>/gi;
  const matchAll =
    xml.matchAll ||
    ((re) => {
      const m = [];
      let r;
      while ((r = re.exec(xml)) !== null) m.push(r);
      return m;
    });
  for (const m of matchAll.call(xml, itemRegex)) {
    const block = m[0];
    const title = block.match(
      /<title><!\[CDATA\[([\s\S]*?)\]\]><\/title>|<title>([\s\S]*?)<\/title>/i
    );
    const link = block.match(/<link>([\s\S]*?)<\/link>/i);
    const desc = block.match(
      /<description><!\[CDATA\[([\s\S]*?)\]\]><\/description>|<description>([\s\S]*?)<\/description>/i
    );
    const pubDate = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i);
    if (title) {
      items.push({
        title: (title[1] || title[2] || '').trim(),
        link: (link?.[1] || '').trim(),
        description: (desc?.[1] || desc?.[2] || '').trim().replace(/<[^>]+>/g, ''),
        pubDate: (pubDate?.[1] || '').trim()
      });
    }
  }
  return items;
}

async function fetchRSSFeed(feed) {
  const client = feed.url.startsWith('https') ? https : http;
  let host = 'feed';
  try {
    host = new URL(feed.url).hostname;
  } catch {}
  const breaker = serviceBreaker(`rss:${host}`);
  if (!breaker.allow()) return [];
  try {
    const res = await new Promise((resolve, reject) => {
      client.get(feed.url, { headers: { 'User-Agent': 'wpbot/1.0' } }, resolve).on('error', reject);
    });
    if (res.statusCode !== 200) {
      breaker.failure(res.statusCode);
      res.resume();
      return [];
    }
    breaker.success();
    let data = '';
    for await (const chunk of res) data += chunk;
    const items = parseRSS(data).slice(0, 5);
    return items.map((i) => ({ ...i, source: feed.name, lang: feed.lang }));
  } catch (err) {
    breaker.failure(err);
    return [];
  }
}

async function fetchNewsAPI(options = {}) {
  if (!config.NEWS_API_KEY) return [];
  const params = new URLSearchParams();
  params.set('country', options.country || 'us');
  params.set('pageSize', options.limit || 5);
  if (options.category) params.set('category', options.category);
  if (options.query) params.set('q', options.query);
  const url = `https://newsapi.org/v2/top-headlines?${params.toString()}&apiKey=${config.NEWS_API_KEY}`;
  const breaker = serviceBreaker('newsapi');
  if (!breaker.allow()) return [];
  try {
    const res = await new Promise((resolve, reject) => {
      https.get(url, { headers: { 'User-Agent': 'wpbot/1.0' } }, resolve).on('error', reject);
    });
    if (res.statusCode !== 200) {
      breaker.failure(res.statusCode);
      res.resume();
      return [];
    }
    breaker.success();
    let data = '';
    for await (const chunk of res) data += chunk;
    const json = JSON.parse(data);
    if (!json.articles) return [];
    return json.articles.slice(0, options.limit || 5).map((a) => ({
      title: a.title || '',
      link: a.url || '',
      description: (a.description || '').replace(/<[^>]+>/g, ''),
      pubDate: a.publishedAt || '',
      source: a.source?.name || 'NewsAPI',
      category: options.category || '',
      country: options.country || 'us',
      provider: 'api'
    }));
  } catch (err) {
    breaker.failure(err);
    return [];
  }
}

function filterRssNews(rssFeedResults, options = {}) {
  let rssResults = rssFeedResults.flat().filter(Boolean);

  if (options.category) {
    const cat = options.category.toLowerCase();
    rssResults = rssResults.filter(
      (n) =>
        (n.category && n.category.toLowerCase() === cat) ||
        String(n.title || '')
          .toLowerCase()
          .includes(cat) ||
        String(n.description || '')
          .toLowerCase()
          .includes(cat)
    );
  }

  if (options.country) {
    const c = options.country.toLowerCase();
    rssResults = rssResults.filter(
      (n) => (n.country && n.country.toLowerCase() === c) || n.lang === c
    );
  }

  if (options.query) {
    const q = options.query.toLowerCase();
    rssResults = rssResults.filter(
      (n) =>
        String(n.title || '')
          .toLowerCase()
          .includes(q) ||
        String(n.description || '')
          .toLowerCase()
          .includes(q)
    );
  }

  rssResults.sort((a, b) => new Date(b.pubDate) - new Date(a.pubDate));
  return rssResults;
}

async function fetchAllNews(options = {}) {
  const limit = Math.min(parseInt(options.limit, 10) || 10, 20);
  const rssFeedResults = await Promise.all(RSS_FEEDS.map((f) => fetchRSSFeed(f)));
  const rssResults = filterRssNews(rssFeedResults, options);
  const apiResults = config.NEWS_API_KEY ? await fetchNewsAPI(options) : [];
  return [...apiResults.flat(), ...rssResults].slice(0, limit);
}

module.exports = { fetchAllNews, filterRssNews };
