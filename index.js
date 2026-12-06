require('dotenv').config();

/** Nothing configured yet: no WhatsApp owner, no Telegram token, no explicit channel list. */
function needsFirstRun(env = process.env) {
  return !env.OWNER_NUMBER && !env.TELEGRAM_BOT_TOKEN && !env.BOT_CHANNELS;
}

async function main() {
  if (needsFirstRun()) {
    // Serve a one-time setup page instead of exiting (see src/setup/first-run.js).
    const { runFirstRunSetup } = require('./src/setup/first-run');
    await runFirstRunSetup();
  }

  const { initializeBotStorage, startAllChannels } = require('./src/bot');
  const { startAdminWebUi } = require('./src/admin-ui/server');

  initializeBotStorage();
  startAdminWebUi();
  const channels = await startAllChannels();
  const { adminPanelEnabled, createAdminLoginLink } = require('./src/admin-ui/access');
  if (adminPanelEnabled()) {
    require('./src/admin-ui/control-socket').startControlSocket({
      createLink: createAdminLoginLink
    });
  }

  if (!channels.includes('whatsapp')) {
    // No WhatsApp to ask with !bot panel: print a first login link here.
    const link = await createAdminLoginLink().catch(() => null);
    if (link) {
      console.log('\nWeb panel — one-time login link (works once, 10 min):');
      for (const item of link.links) console.log(`  ${item.via.padEnd(10)} ${item.url}`);
      console.log('Later: npm run panel, or /panel in Telegram.\n');
    }
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
