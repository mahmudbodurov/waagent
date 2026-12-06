const assert = require('node:assert');
const { discoverToolsForRequest, formatDiscoveryResult } = require('../src/tools/discovery');
const {
  getToolDiscoveryTools,
  getToolName,
  LLM_TOOLS,
  TOOL_DISCOVERY_NAME
} = require('../src/tools/definitions');

(async () => {
  const discoveryTools = getToolDiscoveryTools();
  assert.strictEqual(discoveryTools.length, 1);
  assert.strictEqual(getToolName(discoveryTools[0]), TOOL_DISCOVERY_NAME);
  assert.ok(discoveryTools[0].function.parameters.properties.query);
  assert.ok(!discoveryTools[0].function.parameters.properties.action);
  assert.ok(!discoveryTools[0].function.parameters.properties.tool_name);

  // Budget covers the category/vocabulary enumeration in the description; anything
  // beyond it means schema bloat on every LLM call.
  const discoverySchemaLength = JSON.stringify(discoveryTools).length;
  assert.ok(
    discoverySchemaLength < 1800,
    `discovery schema should stay compact, got ${discoverySchemaLength} chars`
  );

  const description = discoveryTools[0].function.description;
  for (const categoryId of [
    'current_info',
    'chat_memory',
    'media',
    'playbooks',
    'automation',
    'diagnostics',
    'mcp'
  ]) {
    assert.ok(description.includes(categoryId), `description should enumerate ${categoryId}`);
  }
  assert.ok(
    discoveryTools[0].function.parameters.properties.query.description.includes('weather'),
    'query description should list routing vocabulary'
  );

  const weather = discoverToolsForRequest(
    { query: 'current weather in Baku', limit: 4 },
    { allTools: LLM_TOOLS }
  );
  assert.ok(
    weather.tools.some((tool) => getToolName(tool) === 'get_weather'),
    'weather intent should discover get_weather'
  );
  assert.ok(weather.tools.length <= 4, 'discovery should respect the requested limit');

  const exact = discoverToolsForRequest(
    { tool_names: ['deep_research', 'search_web'], limit: 6 },
    { allTools: LLM_TOOLS }
  );
  assert.deepStrictEqual(exact.tools.map(getToolName).slice(0, 2), ['deep_research', 'search_web']);

  const media = discoverToolsForRequest(
    { categories: ['media'], query: 'make an image', limit: 8 },
    { allTools: LLM_TOOLS }
  );
  assert.ok(media.tools.some((tool) => getToolName(tool) === 'generate_image'));

  const fakeMcp = ['fs_create_directory', 'playwright_browser_find', 'sys_info', 'x1', 'x2'].map(
    (name) => ({ type: 'function', function: { name, description: 'mcp tool', parameters: {} } })
  );
  const poll = discoverToolsForRequest(
    {
      query: 'Create a poll in this chat with options tea and coffee',
      categories: ['mcp'],
      limit: 5
    },
    { allTools: [...LLM_TOOLS, ...fakeMcp] }
  );
  assert.ok(
    poll.tools.some((tool) => getToolName(tool) === 'ask_choice'),
    'an intent hint wins over a wrong category'
  );

  const fsTools = ['read_text_file', 'read_multiple_files', 'list_directory', 'search_files'].map(
    (name) => ({
      type: 'function',
      function: {
        name: `fs_${name}`,
        description: `Filesystem ${name.replace(/_/g, ' ')}`,
        parameters: { type: 'object', properties: { path: {} } }
      }
    })
  );
  const readFile = discoverToolsForRequest(
    {
      query: 'Read file contents from allowed filesystem directory, specifically /repo/index.js',
      categories: ['other'],
      limit: 5
    },
    { allTools: [...LLM_TOOLS, ...fsTools] }
  );
  assert.ok(
    readFile.tools.some((tool) => getToolName(tool) === 'fs_read_text_file'),
    'a wrong category must not hide the file-reading tool'
  );

  const content = formatDiscoveryResult(weather);
  assert.match(content, /Discovered tools now available/);
  assert.doesNotMatch(content, /parameters/i, 'discovery result should not paste full schemas');

  console.log('tool discovery tests passed');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
