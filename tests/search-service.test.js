const assert = require('assert');

process.env.DDG_REGION = 'us-en';

const { parseDuckDuckGoHtml } = require('../src/services/search');

async function testDuckDuckGoHtmlParser() {
  const parsed = parseDuckDuckGoHtml(
    [
      '<div class="result results_links results_links_deep web-result">',
      '<h2 class="result__title">',
      '<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fresult&amp;rut=abc">Example &amp; result</a>',
      '</h2>',
      '<a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fresult">Useful <b>DuckDuckGo</b> search snippet.</a>',
      '</div></div>',
      '<div class="result results_links results_links_deep web-result">',
      '<a class="result__a" href="https://example.org/next">Another result</a>',
      '<div class="result__snippet">Another useful snippet.</div>',
      '</div></div>'
    ].join('\n'),
    5
  );

  assert.deepStrictEqual(parsed, [
    {
      title: 'Example & result',
      url: 'https://example.com/result',
      snippet: 'Useful DuckDuckGo search snippet.'
    },
    {
      title: 'Another result',
      url: 'https://example.org/next',
      snippet: 'Another useful snippet.'
    }
  ]);
}

Promise.resolve()
  .then(testDuckDuckGoHtmlParser)
  .then(() => {
    console.log('search service tests passed');
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
