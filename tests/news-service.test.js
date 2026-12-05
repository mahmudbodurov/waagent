const assert = require('assert');

const { filterRssNews } = require('../src/services/news');

function testCategoryFilterFlattensRssResults() {
  const items = filterRssNews(
    [
      [
        {
          title: 'Technology launch in Baku',
          link: 'https://example.com/tech',
          description: 'New device announced',
          pubDate: 'Fri, 15 May 2026 07:00:00 GMT',
          source: 'Local RSS',
          lang: 'az'
        }
      ],
      [
        {
          title: 'Sports result',
          link: 'https://example.com/sports',
          description: 'Football update',
          pubDate: 'Fri, 15 May 2026 06:00:00 GMT',
          source: 'Local RSS',
          lang: 'az'
        }
      ]
    ],
    { category: 'technology', limit: 10 }
  );

  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].title, 'Technology launch in Baku');
  assert.strictEqual(items[0].source, 'Local RSS');
}

function testMissingTitleDoesNotCrashFilter() {
  const items = filterRssNews(
    [
      [
        {
          description: 'Technology details without a title',
          pubDate: 'Fri, 15 May 2026 07:00:00 GMT',
          source: 'Local RSS',
          lang: 'az'
        }
      ]
    ],
    { category: 'technology' }
  );

  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].description, 'Technology details without a title');
}

Promise.resolve()
  .then(testCategoryFilterFlattensRssResults)
  .then(testMissingTitleDoesNotCrashFilter)
  .then(() => {
    console.log('news service tests passed');
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
