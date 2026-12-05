const assert = require('node:assert');
const {
  filterToolsBySelection,
  parseToolSelectionResponse,
  resetToolSelectorState,
  resolveSelectorOptions,
  selectToolsForRequest
} = require('../src/tools/semantic-selection');
const { LLM_TOOLS } = require('../src/tools/definitions');

(async () => {
  try {
    resetToolSelectorState();
    assert.deepStrictEqual(
      parseToolSelectionResponse('{"tool_names":["deep_research","create_product_watch"]}'),
      ['deep_research', 'create_product_watch']
    );
    assert.deepStrictEqual(
      parseToolSelectionResponse('Selection:\n{"tools":["search_web"]}\nDone'),
      ['search_web']
    );
    assert.strictEqual(parseToolSelectionResponse('not json'), null);

    const selected = filterToolsBySelection(LLM_TOOLS, [
      'create_market_watch',
      'missing_tool',
      'create_market_watch'
    ]);
    const names = selected.map((tool) => tool.function.name);
    assert.deepStrictEqual(names, ['get_chat_history', 'create_market_watch']);

    assert.strictEqual(resolveSelectorOptions({}).provider, 'lmstudio');
    assert.ok(
      LLM_TOOLS.some((tool) => tool.function?.name === 'wait'),
      'wait tool should be exposed in the built-in LLM tool list'
    );

    const llmSelected = await selectToolsForRequest(
      [{ role: 'user', content: 'Track this GPU price' }],
      'chat-1',
      {
        allTools: LLM_TOOLS,
        cacheTtlMs: 0,
        timeoutMs: 1000,
        selector: async () => ({
          message: { content: '{"tool_names":["create_product_watch"]}' }
        })
      }
    );
    assert.deepStrictEqual(
      llmSelected.map((tool) => tool.function.name),
      ['get_chat_history', 'create_product_watch']
    );

    const fallback = await selectToolsForRequest(
      [{ role: 'user', content: 'anything' }],
      'chat-1',
      {
        allTools: LLM_TOOLS,
        cacheTtlMs: 0,
        failureCooldownMs: 1000,
        selector: async () => {
          throw new Error('selector down');
        }
      }
    );
    assert.strictEqual(fallback.length, LLM_TOOLS.length);

    console.log('semantic tool selection tests passed');
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();
