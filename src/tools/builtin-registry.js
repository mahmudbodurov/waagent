const fs = require('fs');
const path = require('path');
const { BUILTIN_TOOLS_CONFIG_PATH } = require('../config');
const { logger } = require('../logger');

let registry = { tools: {} };
let loaded = false;
const DEFAULT_DISABLED_BUILTIN_TOOLS = new Set(['execute_command']);
const BUILTIN_TOOL_GROUPS = [
  {
    id: 'current_info',
    label: 'Current Info',
    description: 'Weather, currency, news, web search, URL reading, and deep research.',
    tools: [
      'get_weather',
      'get_currency',
      'convert_currency',
      'get_news',
      'search_web',
      'deep_research',
      'fetch_url',
      'read_webpage',
      'ask_opinion',
      'ask_codex',
      'ask_gemini'
    ]
  },
  {
    id: 'chat_memory',
    label: 'Chat And Memory',
    description: 'Chat history recovery and durable memory CRUD.',
    tools: [
      'get_chat_history',
      'save_memory',
      'search_memory',
      'get_memory',
      'update_memory',
      'delete_memory',
      'save_fact_direction',
      'list_fact_directions',
      'get_fact_direction',
      'update_fact_direction',
      'set_fact_direction_active',
      'delete_fact_direction',
      'set_sulk_state'
    ]
  },
  {
    id: 'media',
    label: 'Media',
    description: 'Image search, generation, and sending.',
    tools: ['send_image', 'generate_image', 'send_file', 'send_voice']
  },
  {
    id: 'playbooks',
    label: 'Playbooks',
    description: 'Reusable agent playbook listing, reading, saving, and toggling.',
    tools: ['list_playbooks', 'get_playbook', 'save_playbook', 'set_playbook_enabled']
  },
  {
    id: 'automation',
    label: 'Automation',
    description: 'Waits, reminders, scheduled messages, and product/market watches.',
    tools: [
      'wait',
      'ask_choice',
      'create_scheduled_message',
      'create_scheduled_task',
      'create_recurring_task',
      'list_scheduled_jobs',
      'reschedule_scheduled_job',
      'create_product_watch',
      'create_market_watch',
      'list_watches',
      'delete_watch',
      'check_watch_now',
      'get_watch_history',
      'predict_watch'
    ]
  },
  {
    id: 'feeds',
    label: 'Feeds',
    description:
      'Follow X accounts, LinkedIn/Facebook notification emails and RSS feeds; report new posts.',
    tools: [
      'add_feed_source',
      'import_x_following',
      'feed_setup_guide',
      'start_feed_setup',
      'list_feed_sources',
      'read_mail',
      'remove_feed_source',
      'get_feed_updates'
    ]
  },
  {
    id: 'iphone',
    label: 'iPhone',
    description: 'Owner iPhone control.',
    tools: [
      'ios_status',
      'ios_screen',
      'ios_screenshot',
      'ios_tap',
      'ios_swipe',
      'ios_type',
      'ios_press_button',
      'ios_open_app',
      'ios_lock'
    ]
  },
  {
    id: 'diagnostics',
    label: 'Diagnostics',
    description: 'Usage, logs, restart, admin panel link, shell.',
    tools: [
      'get_token_usage',
      'read_bot_logs',
      'restart_bot',
      'execute_command',
      'open_admin_panel'
    ]
  },
  {
    id: 'other',
    label: 'Other',
    description: 'Built-in tools that are not assigned to a specific group.',
    tools: []
  }
];
const BUILTIN_TOOL_GROUP_BY_NAME = new Map(
  BUILTIN_TOOL_GROUPS.flatMap((group) => group.tools.map((toolName) => [toolName, group]))
);

function registryPath() {
  return path.resolve(BUILTIN_TOOLS_CONFIG_PATH || './builtin-tools.json');
}

function normalizeToolName(name) {
  return String(name || '').trim();
}

function normalizeRegistry(raw) {
  const tools = {};
  const source =
    raw && typeof raw === 'object' && raw.tools && typeof raw.tools === 'object' ? raw.tools : {};
  for (const [name, value] of Object.entries(source)) {
    const toolName = normalizeToolName(name);
    if (!toolName) continue;
    tools[toolName] = { enabled: value?.enabled !== false };
  }
  return { tools };
}

function loadBuiltinToolRegistry() {
  if (loaded) return registry;
  loaded = true;
  try {
    const filePath = registryPath();
    if (!fs.existsSync(filePath)) {
      registry = { tools: {} };
      return registry;
    }
    registry = normalizeRegistry(JSON.parse(fs.readFileSync(filePath, 'utf8')));
  } catch (err) {
    logger.warn(`[TOOLS] Failed to load built-in tool registry: ${err.message}`);
    registry = { tools: {} };
  }
  return registry;
}

function saveBuiltinToolRegistry() {
  const filePath = registryPath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(registry, null, 2));
}

function getBuiltinToolName(tool) {
  return tool?.function?.name || null;
}

function isBuiltinToolEnabled(name) {
  const toolName = normalizeToolName(name);
  if (!toolName) return false;
  if (toolName.startsWith('ios_') && !String(process.env.IOS_WDA_URL || '').trim()) return false;
  const config = loadBuiltinToolRegistry().tools[toolName];
  if (!config && DEFAULT_DISABLED_BUILTIN_TOOLS.has(toolName)) return false;
  return config?.enabled !== false;
}

function setBuiltinToolEnabled(name, enabled) {
  const toolName = normalizeToolName(name);
  if (!toolName) throw new Error('Missing built-in tool name');
  loadBuiltinToolRegistry();
  registry.tools[toolName] = { enabled: Boolean(enabled) };
  saveBuiltinToolRegistry();
  return { name: toolName, enabled: Boolean(enabled) };
}

function getBuiltinToolGroup(name) {
  return (
    BUILTIN_TOOL_GROUP_BY_NAME.get(normalizeToolName(name)) ||
    BUILTIN_TOOL_GROUPS.find((group) => group.id === 'other')
  );
}

function setBuiltinToolGroupEnabled(groupId, enabled, tools) {
  const group = BUILTIN_TOOL_GROUPS.find((entry) => entry.id === groupId);
  if (!group) throw new Error('Built-in tool group not found');
  const available = new Set((tools || []).map(getBuiltinToolName).filter(Boolean));
  const toolNames =
    group.id === 'other'
      ? (tools || [])
          .map(getBuiltinToolName)
          .filter((name) => name && getBuiltinToolGroup(name).id === 'other')
      : group.tools.filter((name) => available.has(name));
  loadBuiltinToolRegistry();
  for (const toolName of toolNames) {
    registry.tools[toolName] = { enabled: Boolean(enabled) };
  }
  saveBuiltinToolRegistry();
  return { groupId: group.id, enabled: Boolean(enabled), toolNames };
}

function getEnabledBuiltinTools(tools) {
  return (tools || []).filter((tool) => isBuiltinToolEnabled(getBuiltinToolName(tool)));
}

function serializeBuiltinTools(tools) {
  return (tools || []).map((tool) => {
    const fn = tool.function || {};
    return {
      name: fn.name || '',
      description: fn.description || '',
      enabled: isBuiltinToolEnabled(fn.name),
      group: getBuiltinToolGroup(fn.name).id,
      groupLabel: getBuiltinToolGroup(fn.name).label,
      fields: Object.keys(fn.parameters?.properties || {})
    };
  });
}

function serializeBuiltinToolGroups(tools) {
  const serializedTools = serializeBuiltinTools(tools);
  const byGroup = new Map(BUILTIN_TOOL_GROUPS.map((group) => [group.id, []]));
  for (const tool of serializedTools) {
    const group = getBuiltinToolGroup(tool.name);
    if (!byGroup.has(group.id)) byGroup.set(group.id, []);
    byGroup.get(group.id).push(tool);
  }
  return BUILTIN_TOOL_GROUPS.map((group) => {
    const groupTools = byGroup.get(group.id) || [];
    const enabledCount = groupTools.filter((tool) => tool.enabled).length;
    return {
      id: group.id,
      label: group.label,
      description: group.description,
      tools: groupTools,
      toolCount: groupTools.length,
      enabledCount,
      allEnabled: groupTools.length > 0 && enabledCount === groupTools.length,
      noneEnabled: enabledCount === 0
    };
  }).filter((group) => group.toolCount > 0 || group.id !== 'other');
}

function resetBuiltinToolRegistryForTests(nextRegistry = { tools: {} }) {
  loaded = true;
  registry = normalizeRegistry(nextRegistry);
}

module.exports = {
  BUILTIN_TOOL_GROUPS,
  getBuiltinToolGroup,
  getEnabledBuiltinTools,
  isBuiltinToolEnabled,
  loadBuiltinToolRegistry,
  resetBuiltinToolRegistryForTests,
  serializeBuiltinToolGroups,
  serializeBuiltinTools,
  setBuiltinToolGroupEnabled,
  setBuiltinToolEnabled
};
