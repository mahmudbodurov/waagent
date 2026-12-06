const { getBuiltinToolGroup } = require('./builtin-registry');
const { getMergedTools, getToolName, LLM_TOOLS, TOOL_DISCOVERY_NAME } = require('./definitions');
const { INTENT_HINTS } = require('./intent-hints');
const { mcpManager } = require('../mcp/mcp-client');

const DEFAULT_DISCOVERY_LIMIT = 6;
const MAX_DISCOVERY_LIMIT = 12;

const BUILTIN_TOOL_NAMES = new Set(LLM_TOOLS.map(getToolName).filter(Boolean));

function normalizeText(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[Əə]/g, 'e')
    .replace(/[Ğğ]/g, 'g')
    .replace(/[Üü]/g, 'u')
    .replace(/[Öö]/g, 'o')
    .replace(/[Şş]/g, 's')
    .replace(/[Çç]/g, 'c')
    .replace(/[Iı]/g, 'i')
    .toLowerCase();
}

function tokenize(value) {
  return [...new Set(normalizeText(value).match(/[a-z0-9_]+/g) || [])];
}

function clampLimit(value) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_DISCOVERY_LIMIT;
  return Math.min(parsed, MAX_DISCOVERY_LIMIT);
}

function requestedToolNames(args = {}) {
  const names = Array.isArray(args.tool_names)
    ? args.tool_names
    : Array.isArray(args.toolNames)
      ? args.toolNames
      : [];
  return names.map((name) => String(name || '').trim()).filter(Boolean);
}

function requestedCategories(args = {}) {
  const categories = Array.isArray(args.categories) ? args.categories : [];
  return new Set(categories.map((name) => normalizeText(name).trim()).filter(Boolean));
}

function toolCategory(tool) {
  const name = getToolName(tool);
  if (!name) return 'other';
  if (!BUILTIN_TOOL_NAMES.has(name)) return 'mcp';
  return getBuiltinToolGroup(name).id || 'other';
}

function toolSearchText(tool) {
  const fn = tool?.function || {};
  const params = fn.parameters || {};
  return [fn.name, fn.description, toolCategory(tool), ...Object.keys(params.properties || {})]
    .filter(Boolean)
    .join(' ');
}

function hintedToolNames(query) {
  const text = normalizeText(query);
  const names = new Set();
  for (const hint of INTENT_HINTS) {
    if (hint.terms.some((term) => text.includes(normalizeText(term)))) {
      for (const name of hint.names) names.add(name);
    }
  }
  return names;
}

function scoreTool(tool, args) {
  const name = getToolName(tool);
  if (!name || name === TOOL_DISCOVERY_NAME) return Number.NEGATIVE_INFINITY;

  const exactNames = requestedToolNames(args);
  const exactIndex = exactNames.indexOf(name);
  if (exactIndex >= 0) return 10000 - exactIndex;

  const categories = requestedCategories(args);
  let score = 0;
  // Only a tie-breaker: models often pass a wrong category, so word matches must outweigh it.
  if (categories.size > 0 && categories.has(toolCategory(tool))) score += 30;

  // An intent hint from the query outranks the category filter: models sometimes pass the wrong
  // category (e.g. "mcp" for a poll), and the matching built-in tool must still be offered.
  const hintedNames = hintedToolNames(args.query || args.need || args.goal || '');
  if (hintedNames.has(name)) score += 1000;

  const terms = tokenize(args.query || args.need || args.goal || '');
  if (terms.length === 0) return score;

  const search = normalizeText(toolSearchText(tool));
  for (const term of terms) {
    if (normalizeText(name).includes(term)) score += 40;
    if (search.includes(term)) score += 12;
  }
  return score;
}

function summarizeTool(tool) {
  const fn = tool.function || {};
  const fields = Object.keys(fn.parameters?.properties || {});
  return {
    name: fn.name || '',
    category: toolCategory(tool),
    description: String(fn.description || '').slice(0, 180),
    fields
  };
}

function discoverToolsForRequest(args = {}, options = {}) {
  const allTools = options.allTools || getMergedTools(mcpManager.getMcpTools());
  const limit = clampLimit(args.limit);
  const scored = (allTools || [])
    .map((tool, index) => ({ tool, index, score: scoreTool(tool, args) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index);

  const selected = scored.slice(0, limit).map((entry) => entry.tool);
  return {
    tools: selected,
    summaries: selected.map(summarizeTool),
    query: String(args.query || args.need || args.goal || '').trim(),
    requestedNames: requestedToolNames(args),
    categories: [...requestedCategories(args)]
  };
}

function formatDiscoveryResult(discovery) {
  if (!discovery.tools.length) {
    return (
      'No matching tools were discovered. Answer directly if no tool is needed, or call ' +
      `${TOOL_DISCOVERY_NAME} again with a narrower query or exact tool_names.`
    );
  }
  const names = discovery.summaries.map((tool) => tool.name).join(', ');
  const lines = discovery.summaries.map((tool) => {
    const fields = tool.fields.length > 0 ? ` fields=${tool.fields.join(',')}` : '';
    return `- ${tool.name} (${tool.category})${fields}`;
  });
  return `Discovered tools now available: ${names}\n${lines.join('\n')}`;
}

module.exports = {
  discoverToolsForRequest,
  formatDiscoveryResult,
  normalizeText,
  tokenize
};
