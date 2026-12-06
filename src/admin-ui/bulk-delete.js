// Bulk delete for the admin panel: facts/directions, scheduled jobs, groups, DMs and tools.
const { isOwnerNumber } = require('../config');
const {
  purgeAgentFactDirections,
  purgeScheduledJobs,
  removeAllowedDmUser,
  normalizeDmUserId
} = require('../history');
const { deleteGroupConfig } = require('../group-config');
const { deleteDmConfig } = require('../dm-config');
const { removeServerFromRegistry, getServerConfig } = require('../mcp/mcp-registry');
const { mcpManager } = require('../mcp/mcp-client');
const { setBuiltinToolEnabled } = require('../tools/builtin-registry');
const { LLM_TOOLS, getToolName } = require('../tools/definitions');

const MAX_ITEMS = 500;

async function deleteMcpServer(name) {
  if (!getServerConfig(name)) return false;
  await mcpManager.removeServer(name);
  removeServerFromRegistry(name);
  return true;
}

function deleteDm(id) {
  const userId = normalizeDmUserId(id);
  if (!userId || isOwnerNumber(userId)) return false;
  const removedConfig = deleteDmConfig(id) || deleteDmConfig(userId);
  const removedAccess = removeAllowedDmUser(userId);
  return removedConfig || removedAccess;
}

/** Built-in tools are part of the code: "deleting" one turns it off. */
function disableBuiltinTool(name) {
  const known = new Set(LLM_TOOLS.map(getToolName).filter(Boolean));
  if (!known.has(name)) return false;
  setBuiltinToolEnabled(name, false);
  return true;
}

const PER_ITEM = {
  groups: (id) => deleteGroupConfig(id),
  dms: deleteDm,
  mcp: deleteMcpServer,
  builtinTools: disableBuiltinTool
};

/**
 * Deletes the selected items of one kind. Returns how many were removed and which ids were not
 * (unknown, already gone, or protected like the owner's DM).
 */
async function bulkDelete(kind, ids) {
  if (!Array.isArray(ids) || ids.length === 0) throw new Error('Nothing selected');
  if (ids.length > MAX_ITEMS) throw new Error(`At most ${MAX_ITEMS} items at once`);
  const clean = [...new Set(ids.map((id) => String(id).trim()).filter(Boolean))];

  if (kind === 'facts') return { kind, deleted: purgeAgentFactDirections(clean), skipped: [] };
  if (kind === 'jobs') return { kind, deleted: purgeScheduledJobs(clean), skipped: [] };

  const handler = PER_ITEM[kind];
  if (!handler) throw new Error(`Unknown kind: ${kind}`);
  let deleted = 0;
  const skipped = [];
  for (const id of clean) {
    if (await handler(id)) deleted += 1;
    else skipped.push(id);
  }
  return { kind, deleted, skipped };
}

module.exports = { bulkDelete };
