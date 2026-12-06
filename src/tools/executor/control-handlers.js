// Owner controls from chat: sleep for N hours, ask a choice (poll / buttons), and improve the
// bot's own code with the owner's approval before anything goes live.
const { logger } = require('../../logger');
const { isOwnerPrivateChat } = require('./shared');

const RESTART_DELAY_MS = 4000;
let selfDevRunning = false;

function toolResult(name, content, params) {
  return { role: 'tool', name, content, params };
}

function chatTarget(gid) {
  const { routerSock } = require('../../channels/router');
  const { resolveScheduledChatJid } = require('../../scheduled-delivery');
  return { sock: routerSock, jid: resolveScheduledChatJid(gid) };
}

async function sleepBotTool(args = {}, { gid, sender } = {}) {
  const params = { hours: args.hours, reason: args.reason };
  logger.info(`[LLM] Tool call: sleep_bot(${JSON.stringify(params)})`);
  if (!isOwnerPrivateChat(gid, sender)) {
    return toolResult(
      'sleep_bot',
      'Refused: only the bot owner can switch the bot off, in a private chat.',
      params
    );
  }
  const { startSleep, formatUntil } = require('../../bot/sleep-mode');
  try {
    const state = startSleep(args.hours ?? 1, args.reason);
    return toolResult(
      'sleep_bot',
      `Sleeping until ${formatUntil(state.until)}: from now on every message is ignored. Tell the owner they can wake you earlier with "!bot wake".`,
      params
    );
  } catch (err) {
    return toolResult('sleep_bot', `Not started: ${err.message}`, params);
  }
}

async function askChoiceTool(args = {}, { gid } = {}) {
  const options = Array.isArray(args.options) ? args.options : [];
  const params = { question: args.question, options };
  logger.info(`[LLM] Tool call: ask_choice(${JSON.stringify(params).slice(0, 200)})`);
  const { sock, jid } = chatTarget(gid);
  if (!jid) return toolResult('ask_choice', 'Could not find this chat to send the choice.', params);
  try {
    await require('../../choices').askChoice(sock, jid, {
      question: args.question,
      options,
      kind: 'chat'
    });
    return toolResult(
      'ask_choice',
      'The choice was sent (a poll / buttons). Do not repeat the options in your reply; the answer comes back as a new message.',
      params
    );
  } catch (err) {
    return toolResult('ask_choice', `Not sent: ${err.message}`, params);
  }
}

function selfDevManager() {
  return require('../../bot/handlers/kernel-command').selfDevManager;
}

async function runSelfDev(goal, gid, sock, jid) {
  const send = (text) => sock.sendMessage(jid, { text }).catch(() => {});
  try {
    const result = await selfDevManager().proposeChange(goal);
    if (!result.changed) {
      await send(`🧬 No code was changed.${result.summary ? `\n\n${result.summary}` : ''}`);
      return;
    }
    if (!result.valid) {
      await send(
        `🧬 The change failed the checks, so it was not offered:\n${result.error}\n\n${result.diffStat}`
      );
      return;
    }
    await send(
      `🧬 Change ready and tested (${result.devCommit.slice(0, 7)}):\n${result.diffStat}${result.summary ? `\n\n${result.summary}` : ''}`
    );
    await require('../../choices').askChoice(sock, jid, {
      question: 'Apply this change to the bot?',
      options: ['Apply and restart', 'Discard'],
      kind: 'self_dev_apply',
      payload: { devCommit: result.devCommit, goal },
      ownerOnly: true
    });
  } catch (err) {
    logger.error(`[SELF-DEV] ${err.message}`);
    await send(`🧬 Self-development failed: ${err.message.slice(0, 800)}`);
  } finally {
    selfDevRunning = false;
  }
}

async function improveOwnCodeTool(args = {}, { gid, sender } = {}) {
  const goal = String(args.goal || '').trim();
  const params = { goal };
  logger.info(`[LLM] Tool call: improve_own_code(${JSON.stringify(goal.slice(0, 120))})`);
  if (!isOwnerPrivateChat(gid, sender)) {
    return toolResult(
      'improve_own_code',
      'Refused: only the bot owner can change the bot code, in a private chat.',
      params
    );
  }
  if (!goal) return toolResult('improve_own_code', 'Say what to change (goal).', params);
  if (selfDevRunning) {
    return toolResult(
      'improve_own_code',
      'A self-development run is already in progress; wait for its result.',
      params
    );
  }
  const { sock, jid } = chatTarget(gid);
  if (!jid) return toolResult('improve_own_code', 'Could not find this chat.', params);
  selfDevRunning = true;
  runSelfDev(goal, gid, sock, jid);
  return toolResult(
    'improve_own_code',
    'Started. A coding agent is editing a separate copy of the code and the tests will run (this can take 5-30 minutes). When it is ready, the owner gets a summary and an Apply / Discard choice; nothing goes live before they approve. Tell the owner this briefly.',
    params
  );
}

/** Choice handler: the owner approved or discarded a self-development change. */
async function applySelfDevChoice({ record, index, sock }, exit = process.exit) {
  const send = (text) => sock.sendMessage(record.jid, { text }).catch(() => {});
  if (index !== 0) {
    await send('🧬 Discarded. Nothing changed.');
    return;
  }
  try {
    await selfDevManager().applyChange(record.payload.devCommit);
  } catch (err) {
    await send(`🧬 Could not apply: ${err.message}`);
    return;
  }
  await send('🧬 Applied. Restarting, back in under a minute.');
  logger.warn(`[SELF-DEV] Applied ${record.payload.devCommit}; restarting`);
  setTimeout(() => exit(0), RESTART_DELAY_MS).unref?.();
}

/** Choice handler: an answer to ask_choice goes back into the chat as the user's message. */
function chatChoiceHandler(dispatch) {
  return async ({ record, option, voterJid, sock }) => {
    const { incomingTextMessage } = require('../../channels/messages');
    const msg = incomingTextMessage({
      jid: record.jid,
      text: `[Poll vote] I chose "${option}" in the poll "${record.question}". React to this one choice, speaking to me directly; nobody else voted for it.`
    });
    if (record.jid.endsWith('@g.us') && voterJid) msg.key.participant = voterJid;
    await dispatch(sock, { messages: [msg], type: 'notify' });
  };
}

module.exports = {
  controlToolHandlers: {
    sleep_bot: sleepBotTool,
    ask_choice: askChoiceTool,
    improve_own_code: improveOwnCodeTool
  },
  applySelfDevChoice,
  chatChoiceHandler
};
