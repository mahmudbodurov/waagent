const { httpGet } = require('../http');
const { stripHtml, truncate, parseDate, decodeEntities } = require('../text');

const MAX_ITEMS = 30;

function unwrap(value) {
  return String(value || '')
    .replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1')
    .trim();
}

function tagContent(block, names) {
  for (const name of names) {
    const escaped = name.replace(':', '\\:');
    const match = block.match(
      new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)</${escaped}>`, 'i')
    );
    if (match) return unwrap(match[1]);
  }
  return '';
}

function attr(tag, name) {
  const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i'));
  return match ? decodeEntities(match[2] ?? match[3] ?? '') : '';
}

function atomLink(block) {
  const links = block.match(/<link\b[^>]*>/gi) || [];
  const alternate = links.find((tag) => {
    const rel = attr(tag, 'rel');
    return !rel || rel === 'alternate';
  });
  return attr(alternate || links[0] || '', 'href');
}

function blocks(xml, tag) {
  return xml.match(new RegExp(`<${tag}\\b[\\s\\S]*?</${tag}>`, 'gi')) || [];
}

/** Parse RSS 2.0, RSS 1.0 (RDF) or Atom XML into normalized feed items. */
function parseFeed(xml) {
  const text = String(xml || '');
  const isAtom = /<feed\b[^>]*>/i.test(text) && !/<rss\b/i.test(text);
  const feedTitle = stripHtml(tagContent(text.replace(/<(item|entry)\b[\s\S]*$/i, ''), ['title']));
  const entries = isAtom ? blocks(text, 'entry') : blocks(text, 'item');

  const items = entries.slice(0, MAX_ITEMS).map((block) => {
    const title = stripHtml(tagContent(block, ['title']));
    const link = isAtom
      ? atomLink(block)
      : stripHtml(tagContent(block, ['link'])) || atomLink(block);
    const id = stripHtml(tagContent(block, ['guid', 'id'])) || link || title;
    const body = tagContent(block, [
      'content:encoded',
      'description',
      'summary',
      'content',
      'media:description'
    ]);
    const author =
      stripHtml(tagContent(block, ['dc:creator', 'name', 'author'])) || feedTitle || null;
    const published = parseDate(tagContent(block, ['pubDate', 'published', 'updated', 'dc:date']));
    const summary = truncate(stripHtml(body), 600);
    return {
      externalId: id,
      author,
      title: truncate((title || summary).replace(/\s+/g, ' '), 300),
      url: link || null,
      summary: summary && summary !== title ? summary : '',
      publishedAt: published
    };
  });

  return { title: feedTitle, items: items.filter((item) => item.externalId) };
}

async function fetchRssSource(source) {
  const { body } = await httpGet(source.target, {
    headers: {
      Accept:
        'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5'
    }
  });
  if (!/<(rss|feed|rdf:RDF)\b/i.test(body)) {
    throw new Error('URL did not return an RSS or Atom feed');
  }
  const parsed = parseFeed(body);
  return { items: parsed.items, config: { ...source.config, feedTitle: parsed.title || null } };
}

module.exports = { parseFeed, fetchRssSource };
