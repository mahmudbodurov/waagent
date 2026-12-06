#!/usr/bin/env node
// Prints a one-time web panel login link from the running bot (npm run panel).
const { requestLinkFromBot } = require('../src/admin-ui/control-socket');

requestLinkFromBot()
  .then((link) => {
    console.log('\nOne-time login link (works once, 10 min):\n');
    for (const item of link.links) console.log(`  ${item.via.padEnd(10)} ${item.url}`);
    console.log('');
  })
  .catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
