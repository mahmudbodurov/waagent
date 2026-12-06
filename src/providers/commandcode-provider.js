// Command Code CLI (`cmd`) in headless print mode. Auth: `cmd login` or COMMAND_CODE_API_KEY.
const { COMMANDCODE_CLI_COMMAND, COMMANDCODE_MODEL, COMMANDCODE_TIMEOUT_MS } = require('../config');
const { logger } = require('../logger');
const { getMergedTools } = require('../tools/definitions');
const { mcpManager } = require('../mcp/mcp-client');
const { runCliCommand } = require('../services/cli-runner');
const { buildCliProviderPrompt, parseCliProviderResponse } = require('./cli-text-provider');

// Never pass --yolo: the bot runs its own tools, the CLI must not edit files or run commands.
function commandCodeArgs(model = COMMANDCODE_MODEL) {
  const args = [
    '-p',
    'Answer the request from stdin.',
    '--skip-onboarding',
    '--output-format',
    'text'
  ];
  if (model) args.push('-m', model);
  return args;
}

async function callCommandCodeChat(messages, temperature, options = {}) {
  const rawTools = Array.isArray(options.tools)
    ? options.tools
    : getMergedTools(mcpManager.getMcpTools());
  const prompt = buildCliProviderPrompt(messages, rawTools, 'Command Code');
  const model = options.model || COMMANDCODE_MODEL;
  logger.info(
    `[LLM] Command Code request model=${model || 'default'} promptLength=${prompt.length}`
  );
  const { stdout } = await runCliCommand(COMMANDCODE_CLI_COMMAND, commandCodeArgs(model), prompt, {
    timeoutMs: COMMANDCODE_TIMEOUT_MS
  });
  return parseCliProviderResponse(stdout, rawTools, 'commandcode');
}

module.exports = { callCommandCodeChat, commandCodeArgs };
