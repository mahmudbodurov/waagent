// Owner-only commands that hand out one-time links:
//   !bot panel     web panel login link (also !panel, bare !bot admin, /panel in Telegram)
//   !bot telegram  link that pairs your Telegram account as the bot owner
const { logger } = require('../../logger');

const PANEL_COMMAND = /^!(bot\s+panel|panel|bot\s+admin\s*$)/;
const TELEGRAM_COMMAND = /^!bot\s+telegram\s*$/;

const REACH = {
  tailscale: 'Opens on your devices signed in to Tailscale (private to your tailnet).',
  funnel: 'Opens on any device (Tailscale Funnel, HTTPS).',
  cloudflare: 'Opens on any device (Cloudflare HTTPS tunnel).',
  lan: 'Opens on a phone or computer on the same Wi-Fi as the bot.',
  local:
    'Opens only on the computer that runs the bot. For your phone: sign in to Tailscale, or start Docker / install cloudflared.'
};

function isPanelCommand(cmd) {
  const value = String(cmd || '').trim();
  return PANEL_COMMAND.test(value) || TELEGRAM_COMMAND.test(value);
}

/** Text messages for a login link: the explanation, then each URL on its own (one tap). */
function panelLinkMessages(link) {
  const minutes = Math.max(1, Math.round((link.expiresAt - Date.now()) / 60000));
  const remote = link.links.filter((l) => l.via !== 'local');
  const shown = remote.length ? remote : link.links;
  const info = [
    '🛠️ Web panel: sign in with the link below 👇',
    `Works once, expires in ${minutes} min.`,
    ...shown.map((l) => REACH[l.via]).filter(Boolean),
    link.ipUrl ? `If the link does not open, try: ${link.ipUrl}` : ''
  ]
    .filter(Boolean)
    .join('\n');
  return [info, ...shown.map((l) => l.url)];
}

/** Creates the link and sends it with sendText(text). Returns the messages sent. */
async function sendAdminPanelLink(sendText) {
  const { createAdminLoginLink } = require('../../admin-ui/access');
  let link;
  try {
    link = await createAdminLoginLink();
  } catch (err) {
    logger.warn(`[ADMIN_UI] Could not create a login link: ${err.message}`);
    await sendText(`⚠️ Could not open the web panel: ${err.message}`);
    return [];
  }
  const messages = panelLinkMessages(link);
  for (const text of messages) await sendText(text);
  return messages;
}

async function sendTelegramPairing(sendText) {
  try {
    const pairing = require('../../channels/telegram').createTelegramPairing();
    await sendText(
      `✈️ Open this link in Telegram to make your account the owner of @${pairing.bot}. Works once, 10 min.`
    );
    await sendText(pairing.url);
  } catch (err) {
    await sendText(`⚠️ ${err.message}`);
  }
}

async function maybeHandleAdminPanelCommand(sock, from, msg, cmd, isOwner) {
  if (!isPanelCommand(cmd)) return false;
  const reply = (text) => sock.sendMessage(from, { text }, { quoted: msg });
  if (!isOwner) {
    await reply('⛔ Only the bot owner can do that.');
    return true;
  }
  if (TELEGRAM_COMMAND.test(String(cmd).trim())) await sendTelegramPairing(reply);
  else await sendAdminPanelLink(reply);
  return true;
}

module.exports = {
  isPanelCommand,
  panelLinkMessages,
  sendAdminPanelLink,
  maybeHandleAdminPanelCommand
};
