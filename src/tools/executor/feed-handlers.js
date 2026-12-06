const { logger } = require('../../logger');
const feeds = require('../../feeds');
const { feedGuide } = require('../../feeds/guides');
const { persistToolResult, isOwnerPrivateChat } = require('./shared');

function toolResult(gid, name, content, params) {
  persistToolResult(gid, name, content, params);
  return { role: 'tool', name, content, params };
}

async function addFeedSourceTool(args, { gid, sender }) {
  const params = {
    kind: args.kind,
    target: args.target,
    label: args.label,
    notify: args.notify === true,
    frequency_minutes: args.frequency_minutes
  };
  logger.info(`[LLM] Tool call: add_feed_source(${args.kind}, "${args.target}")`);
  const result = await feeds.addFeedSource({
    chatKey: gid,
    createdBy: sender,
    kind: args.kind,
    target: args.target,
    label: args.label,
    notify: args.notify === true,
    frequencyMinutes: args.frequency_minutes
  });
  let content;
  if (result.duplicate) {
    content = `Already following: ${feeds.formatFeedSources([result.source])}`;
  } else if (!result.source) {
    content = `Feed source was not added: ${result.error}`;
  } else {
    content =
      `Added feed source ${feeds.formatFeedSources([result.source])}. ` +
      `Stored ${result.fetched || 0} existing posts silently.` +
      (result.error ? ` First fetch failed: ${result.error}` : '');
  }
  return toolResult(gid, 'add_feed_source', content, params);
}

async function importXFollowingTool(args, { gid, sender }) {
  const params = { username: args.username, limit: args.limit, notify: args.notify === true };
  logger.info(`[LLM] Tool call: import_x_following("${args.username}")`);
  const result = await feeds.importXFollowing({
    chatKey: gid,
    createdBy: sender,
    username: args.username,
    limit: args.limit,
    notify: args.notify === true
  });
  return toolResult(gid, 'import_x_following', feeds.formatImportResult(result), params);
}

async function readMailTool(args, { gid, sender }) {
  const params = {
    from: args.from,
    subject: args.subject,
    text: args.text,
    days: args.days,
    unread_only: args.unread_only === true,
    limit: args.limit,
    uid: args.uid
  };
  logger.info(`[LLM] Tool call: read_mail(${JSON.stringify(params).slice(0, 200)})`);
  if (!isOwnerPrivateChat(gid, sender)) {
    return toolResult(
      gid,
      'read_mail',
      'Refused: the mailbox is private; only the bot owner can read it, in a private chat.',
      params
    );
  }
  const mailbox = require('../../feeds/mailbox');
  if (!mailbox.isMailboxConfigured()) {
    return toolResult(
      gid,
      'read_mail',
      'No mailbox is connected. Offer the owner a setup link with start_feed_setup (kind email); never ask for the password in chat.',
      params
    );
  }
  try {
    const messages = await mailbox.readMailbox({
      from: args.from,
      subject: args.subject,
      text: args.text,
      days: args.days,
      unreadOnly: args.unread_only === true,
      limit: args.limit,
      uid: args.uid
    });
    return toolResult(
      gid,
      'read_mail',
      mailbox.formatMessages(messages, { single: Boolean(args.uid) }),
      params
    );
  } catch (err) {
    return toolResult(gid, 'read_mail', `Could not read the mailbox: ${err.message}`, params);
  }
}

async function feedSetupGuideTool(args, { gid }) {
  logger.info(`[LLM] Tool call: feed_setup_guide(${args.topic})`);
  const content =
    feedGuide(args.topic) || 'Unknown topic. Use linkedin, facebook, instagram, x or email.';
  return toolResult(gid, 'feed_setup_guide', content, { topic: args.topic });
}

async function listFeedSourcesTool(args, { gid }) {
  logger.info('[LLM] Tool call: list_feed_sources()');
  const content = gid
    ? feeds.formatFeedSources(feeds.listFeedSources(gid))
    : 'Feeds are unavailable because this turn has no chat id.';
  return toolResult(gid, 'list_feed_sources', content, {});
}

async function removeFeedSourceTool(args, { gid }) {
  const id = Number(args.id);
  logger.info(`[LLM] Tool call: remove_feed_source(${id})`);
  const removed = gid && Number.isFinite(id) && feeds.removeFeedSource(gid, id);
  const content = removed
    ? `Stopped following feed source #${id}.`
    : `Feed source #${args.id} was not found in this chat.`;
  return toolResult(gid, 'remove_feed_source', content, { id });
}

async function getFeedUpdatesTool(args, { gid }) {
  const params = {
    since_hours: args.since_hours,
    kind: args.kind,
    source_id: args.source_id,
    unseen_only: args.unseen_only === true,
    limit: args.limit
  };
  logger.info(`[LLM] Tool call: get_feed_updates(${JSON.stringify(params)})`);
  if (!gid) {
    return toolResult(
      gid,
      'get_feed_updates',
      'Feeds are unavailable because this turn has no chat id.',
      params
    );
  }
  const result = await feeds.getFeedUpdates(gid, {
    sinceHours: args.since_hours,
    kind: args.kind,
    sourceId: args.source_id,
    unseenOnly: args.unseen_only === true,
    limit: args.limit
  });
  return toolResult(gid, 'get_feed_updates', feeds.formatFeedItemsForTool(result), params);
}

/**
 * Starts a one-time setup link (mailbox or X archive) and sends it straight to the chat as two
 * messages, so the user never has to type !feed commands or dig the URL out of a long reply.
 */
async function startFeedSetupTool(args, { gid, sender }) {
  const what = args.what === 'x_archive' ? 'x_archive' : 'email';
  logger.info(`[LLM] Tool call: start_feed_setup(${what})`);
  const params = { what };
  const { getActiveSocket } = require('../../bot/active-socket');
  const { resolveScheduledChatJid } = require('../../scheduled-delivery');
  const { linkMessages, LINK_INTROS } = require('../../feeds/link-message');
  const sock = getActiveSocket();
  const jid = resolveScheduledChatJid(gid);
  if (!sock || !jid) {
    return toolResult(
      gid,
      'start_feed_setup',
      'Could not send a link right now. Ask the user to send: !feed setup email',
      params
    );
  }
  const sendToChat = (text) => sock.sendMessage(jid, { text });
  const flows = require('../../feeds/setup-flows');
  const start = what === 'email' ? flows.startEmailSetup : flows.startXArchiveImport;
  const link = await start({ chatKey: gid, createdBy: sender, sendToChat });
  if (link.error) return toolResult(gid, 'start_feed_setup', `Not started: ${link.error}`, params);
  for (const text of linkMessages(LINK_INTROS[what], link)) await sendToChat(text);
  return toolResult(
    gid,
    'start_feed_setup',
    'The one-time link was already sent to the user as separate messages. Reply in one short sentence telling them to tap the link above; do not repeat or invent the URL.',
    params
  );
}

async function openAdminPanelTool(args, { gid, sender }) {
  logger.info('[LLM] Tool call: open_admin_panel');
  if (!isOwnerPrivateChat(gid, sender)) {
    return toolResult(
      gid,
      'open_admin_panel',
      'Refused: only the bot owner can open the admin panel, and only in a private chat.',
      {}
    );
  }
  const { getActiveSocket } = require('../../bot/active-socket');
  const { resolveScheduledChatJid } = require('../../scheduled-delivery');
  const sock = getActiveSocket();
  const jid = resolveScheduledChatJid(gid);
  if (!sock || !jid) {
    return toolResult(
      gid,
      'open_admin_panel',
      'Could not send a link right now. Ask the owner to send: !bot panel',
      {}
    );
  }
  const { sendAdminPanelLink } = require('../../bot/handlers/admin-panel-command');
  const sent = await sendAdminPanelLink((text) => sock.sendMessage(jid, { text }));
  return toolResult(
    gid,
    'open_admin_panel',
    sent.length
      ? 'The one-time login link was already sent as separate messages. Reply in one short sentence telling the owner to tap the link above; do not repeat or invent the URL.'
      : 'The panel could not be opened; the reason was already sent to the chat.',
    {}
  );
}

module.exports = {
  feedToolHandlers: {
    open_admin_panel: openAdminPanelTool,
    start_feed_setup: startFeedSetupTool,
    add_feed_source: addFeedSourceTool,
    import_x_following: importXFollowingTool,
    feed_setup_guide: feedSetupGuideTool,
    list_feed_sources: listFeedSourcesTool,
    read_mail: readMailTool,
    remove_feed_source: removeFeedSourceTool,
    get_feed_updates: getFeedUpdatesTool
  }
};
