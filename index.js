require('dotenv').config();

if (!process.env.OWNER_NUMBER) {
  console.error('OWNER_NUMBER is not set. Copy .env.example to .env and set your WhatsApp ID.');
  process.exit(1);
}

const { initializeBotStorage, startBot } = require('./src/bot');
const { startAdminWebUi } = require('./src/admin-ui/server');

initializeBotStorage();
startAdminWebUi();
startBot();
