const fs = require('fs');
const { SESSION_DIR } = require('../config');
const { loadPersistent } = require('../persistent-state');
const { listDmConfigs } = require('../dm-config');
const { initHistoryDb, pruneOldMessages } = require('../history');
const { toolHooks, HOOK_POINTS } = require('../tools/hooks');
const { logger } = require('../logger');
const { loadMcpRegistry } = require('../mcp/mcp-registry');
const { mcpManager } = require('../mcp/mcp-client');
const { registerSkillLearning } = require('../skill-learning');

/** Starts every MCP server marked enabled in mcp-registry.json (fs, playwright, …). */
async function startEnabledMcpServers() {
  const servers = loadMcpRegistry().filter((server) => server.enabled !== false);
  await Promise.all(
    servers.map(async (server) => {
      if (mcpManager.hasServer(server.name)) return;
      try {
        await mcpManager.addServer(server.name, {
          command: server.command,
          args: server.args || [],
          url: server.url,
          env: server.env ? { ...process.env, ...server.env } : undefined,
          experts: server.experts || []
        });
      } catch (err) {
        logger.error(`[MCP] Failed to start ${server.name}: ${err.message}`);
      }
    })
  );
}

function initializeBotStorage() {
  if (!fs.existsSync(SESSION_DIR)) fs.mkdirSync(SESSION_DIR, { recursive: true });
  loadPersistent();
  listDmConfigs(); // ensure migration
  initHistoryDb();
  pruneOldMessages();
  startEnabledMcpServers().catch((err) => logger.error(`[MCP] Startup failed: ${err.message}`));
  setInterval(pruneOldMessages, 60 * 60 * 1000);

  registerSkillLearning(toolHooks, HOOK_POINTS);

  toolHooks.register(HOOK_POINTS.PRE_TOOL_EXECUTE, (name, args, ctx) => {
    logger.info(
      `[HOOK] preToolExecute: ${name} gid=${ctx.gid ? ctx.gid.substring(0, 20) : 'null'}`
    );
  });

  toolHooks.register(HOOK_POINTS.POST_TOOL_EXECUTE, (name, result, ctx) => {
    if (result.error) {
      logger.warn(`[HOOK] postToolExecute: ${name} ERROR`);
    }
  });

  toolHooks.register(HOOK_POINTS.ON_LOOP_START, (ctx) => {
    logger.info(`[HOOK] Tool loop started gid=${ctx.gid ? ctx.gid.substring(0, 20) : 'null'}`);
  });

  toolHooks.register(HOOK_POINTS.ON_LOOP_END, (result, ctx) => {
    logger.info(
      `[HOOK] Tool loop ended gid=${ctx.gid ? ctx.gid.substring(0, 20) : 'null'} hasText=${!!result.text}`
    );
  });
}

module.exports = { initializeBotStorage, startEnabledMcpServers };
