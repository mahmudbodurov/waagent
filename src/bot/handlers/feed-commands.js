const { isGroupAdmin } = require('../../group-config');
const feeds = require('../../feeds');
const { feedGuide, GUIDE_TOPICS } = require('../../feeds/guides');

const USAGE = [
  '*Feeds* — follow people and sources, then ask "what\'s new?"',
  '!feed list',
  '!feed add rss <url> [label]',
  '!feed add x @name [@name2 @name3 …]',
  '!feed add x https://x.com/i/lists/<id>',
  '!feed add email <linkedin|facebook|x|domain>   (owner DM)',
  '!feed setup email      connect your mailbox via a one-time link (owner DM)',
  '!feed detect           follow every platform found in your mailbox (owner DM)',
  '!feed import x         import who you follow on X from your X archive (free)',
  '!feed import x <you>   same, live via the paid X API',
  `!feed guide <${GUIDE_TOPICS.join('|')}>`,
  '!feed remove <id>',
  '!feed notify <id> on|off',
  '!feed check            refresh now, show the last 24h'
].join('\n');

// Actions that only read; everything else changes sources.
const READ_ONLY_ACTIONS = new Set(['help', 'list', 'check', 'guide']);

function isFeedCommand(cmd) {
  return cmd === '!feed' || cmd === '!feeds' || cmd.startsWith('!feed ');
}

function isXKind(kind) {
  return ['x', 'twitter'].includes(String(kind || '').toLowerCase());
}

const { linkMessages, LINK_INTROS } = require('../../feeds/link-message');

async function sendLinkMessages(reply, intro, link) {
  for (const text of linkMessages(intro, link)) await reply(text);
}

async function handleCheck({ reply, chatKey }) {
  const result = await feeds.getFeedUpdates(chatKey, { sinceHours: 24, limit: 20 });
  if (!result.sources.length) return reply(`No feed sources yet.\n\n${USAGE}`);
  const lines = result.items.map(feeds.formatItemLine);
  const errors = result.errors.map(
    ({ source, error }) => `⚠️ #${source.id} ${source.label}: ${error}`
  );
  return reply(
    [
      `📰 *Feed — last 24h (${result.items.length})*`,
      ...(lines.length ? lines : ['No new posts.']),
      ...errors
    ].join('\n')
  );
}

function formatAddResult(result) {
  if (result.duplicate) return `Already following:\n${feeds.formatFeedSources([result.source])}`;
  if (!result.source) return `❌ ${result.error}`;
  const warn = result.error ? `\n⚠️ First fetch failed: ${result.error}` : '';
  return (
    `✅ Following #${result.source.id} ${result.source.label} (${result.fetched || 0} recent posts stored).\n` +
    `Turn on instant alerts with: !feed notify ${result.source.id} on${warn}`
  );
}

function formatBulkLine(handle, result) {
  if (!result.source) return `❌ ${handle}: ${result.error}`;
  const mark = result.duplicate ? '•' : '✅';
  const warn = result.error ? ` ⚠️ ${result.error}` : '';
  return `${mark} #${result.source.id} ${result.source.label}${warn}`;
}

async function handleAdd({ reply, args, chatKey, sender }) {
  const [kind, target, ...rest] = args.slice(1);
  if (!kind || !target) return reply(USAGE);
  const handles = [target, ...rest];
  // Several X accounts at once: "!feed add x @a @b @c" (every handle starts with @).
  if (isXKind(kind) && handles.length > 1 && handles.every((h) => /^@\w{1,15}$/.test(h))) {
    const lines = [];
    for (const handle of handles.slice(0, 20)) {
      const result = await feeds.addFeedSource({
        chatKey,
        createdBy: sender,
        kind,
        target: handle
      });
      lines.push(formatBulkLine(handle, result));
    }
    return reply(lines.join('\n'));
  }
  const result = await feeds.addFeedSource({
    chatKey,
    createdBy: sender,
    kind,
    target,
    label: rest.join(' ')
  });
  return reply(formatAddResult(result));
}

async function handleSetup({ reply, args, chatKey, sender, sendToChat }) {
  const what = String(args[1] || 'email').toLowerCase();
  if (!['email', 'mail', 'gmail', 'linkedin', 'facebook'].includes(what)) {
    return reply('Usage: !feed setup email');
  }
  const { startEmailSetup } = require('../../feeds/setup-flows');
  const link = await startEmailSetup({ chatKey, createdBy: sender, sendToChat });
  if (link.error) return reply(`❌ ${link.error}`);
  return sendLinkMessages(reply, LINK_INTROS.email, link);
}

async function handleImport({ reply, args, chatKey, sender, sendToChat }) {
  const [kind, username, max] = args.slice(1);
  if (!isXKind(kind)) return reply('Usage: !feed import x [your username] [max]');
  if (!username) {
    const { startXArchiveImport } = require('../../feeds/setup-flows');
    const link = await startXArchiveImport({ chatKey, createdBy: sender, sendToChat });
    return sendLinkMessages(reply, LINK_INTROS.x_archive, link);
  }
  await reply(`⏳ Reading who @${username.replace(/^@/, '')} follows on X…`);
  const result = await feeds.importXFollowing({ chatKey, createdBy: sender, username, limit: max });
  return reply(result.error ? `❌ ${result.error}` : `✅ ${feeds.formatImportResult(result)}`);
}

async function handleDetect({ reply, chatKey, sender }) {
  const result = await feeds.autoAddEmailSources({ chatKey, createdBy: sender });
  return reply(feeds.formatAutoAddResult(result));
}

function handleRemove({ reply, args, chatKey }) {
  const id = Number(args[1]);
  const ok = Number.isFinite(id) && feeds.removeFeedSource(chatKey, id);
  return reply(ok ? `🗑 Stopped following #${id}.` : `Feed source #${args[1] || '?'} not found.`);
}

function handleNotify({ reply, args, chatKey }) {
  const id = Number(args[1]);
  const value = String(args[2] || '').toLowerCase();
  if (!Number.isFinite(id) || !['on', 'off'].includes(value)) {
    return reply('Usage: !feed notify <id> on|off');
  }
  const ok = feeds.setFeedSourceNotify(id, chatKey, value === 'on');
  return reply(ok ? `🔔 Alerts for #${id} turned ${value}.` : `Feed source #${id} not found.`);
}

const ACTIONS = {
  help: ({ reply }) => reply(USAGE),
  list: ({ reply, chatKey }) => reply(feeds.formatFeedSources(feeds.listFeedSources(chatKey))),
  check: handleCheck,
  guide: ({ reply, args }) =>
    reply(feedGuide(args[1]) || `Usage: !feed guide <${GUIDE_TOPICS.join('|')}>`),
  add: handleAdd,
  setup: handleSetup,
  import: handleImport,
  detect: handleDetect,
  remove: handleRemove,
  delete: handleRemove,
  notify: handleNotify
};

/**
 * Handle !feed commands. `chatKey` is the group JID or the DM history key.
 * Returns true when the message was a feed command.
 */
// eslint-disable-next-line max-params -- same signature as the other command routers
async function maybeHandleFeedCommand(sock, from, msg, text, cmd, sender, chatKey) {
  if (!isFeedCommand(cmd)) return false;
  const reply = (body) => sock.sendMessage(from, { text: body }, { quoted: msg });
  const sendToChat = (body) => sock.sendMessage(from, { text: body });
  const args = String(text || '')
    .trim()
    .split(/\s+/)
    .slice(1);
  const action = (args[0] || 'help').toLowerCase();
  const handler = ACTIONS[action];
  if (!handler) {
    await reply(USAGE);
    return true;
  }
  const isGroup = from.endsWith('@g.us');
  if (!READ_ONLY_ACTIONS.has(action) && isGroup && !isGroupAdmin(from, sender)) {
    await reply('⛔ Only group admins can change feed sources.');
    return true;
  }
  await handler({ reply, sendToChat, args, chatKey, sender });
  return true;
}

module.exports = { maybeHandleFeedCommand, isFeedCommand };
