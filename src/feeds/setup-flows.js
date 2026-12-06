const { logger } = require('../logger');
const { guessImapHost } = require('./config');
const { saveEnvValues } = require('./env-file');
const { createSetupLink, describeLinkReach } = require('./setup-server');
const feeds = require('./index');

const APP_PASSWORD_HELP = {
  'imap.gmail.com':
    'Gmail: turn on 2-Step Verification, then create an app password at https://myaccount.google.com/apppasswords',
  'outlook.office365.com':
    'Outlook: create an app password at https://account.microsoft.com/security (Advanced security options)',
  'imap.mail.yahoo.com':
    'Yahoo: Account security → Generate app password (https://login.yahoo.com/account/security)',
  'imap.mail.me.com': 'iCloud: create an app-specific password at https://account.apple.com'
};

function normalizePassword(host, value) {
  const raw = String(value || '');
  // Google shows app passwords as "abcd efgh ijkl mnop"; the spaces are not part of it.
  if (host === 'imap.gmail.com' && /^[a-z]{4}( ?[a-z]{4}){3}$/i.test(raw.trim())) {
    return raw.replace(/\s+/g, '');
  }
  return raw.trim();
}

function friendlyImapError(err) {
  const text = String(err?.responseText || err?.message || err || '');
  if (/auth|credential|invalid|login|password/i.test(text) || err?.authenticationFailed) {
    return 'Login failed. Check the email address and use an app password, not your normal password.';
  }
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|timeout/i.test(text)) {
    return 'Could not reach the mail server. Check the IMAP server name and port.';
  }
  return `Mailbox check failed: ${text.slice(0, 160)}`;
}

function emailFormHtml({ escapeHtml }) {
  const tips = Object.values(APP_PASSWORD_HELP)
    .map((tip) => `<li>${escapeHtml(tip)}</li>`)
    .join('');
  return `<p>The bot reads LinkedIn / Facebook / X notification emails from this mailbox.
It only reads; it never deletes, moves or marks mail.</p>
<label for="email">Email address</label>
<input id="email" name="email" type="email" required autocomplete="off" placeholder="you@gmail.com">
<label for="password">App password</label>
<input id="password" name="password" type="password" required autocomplete="new-password" placeholder="abcd efgh ijkl mnop">
<p class="hint"><small>Use an app password, never your main password. You can revoke it any time.</small></p>
<details><summary>How do I get an app password?</summary><ul>${tips}</ul></details>
<details><summary>Other mail provider</summary>
<label for="host">IMAP server</label>
<input id="host" name="host" placeholder="imap.example.com (auto for Gmail, Outlook, Yahoo, iCloud)">
<label for="port">Port</label>
<input id="port" name="port" inputmode="numeric" placeholder="993">
</details>`;
}

/**
 * Send the owner a one-time link to connect their mailbox. On submit: test login (read-only),
 * save FEED_IMAP_* to .env, auto-follow platforms found in the mailbox, report back in chat.
 */
async function startEmailSetup({ chatKey, createdBy, sendToChat }) {
  if (!feeds.isOwnerDmChat(chatKey)) {
    return { error: 'Email setup reads the owner mailbox, so it only works in the owner DM.' };
  }
  const flow = {
    title: 'Connect your mailbox',
    submitLabel: 'Connect',
    formHtml: emailFormHtml,
    async onSubmit(fields) {
      const email = String(fields.email || '')
        .trim()
        .toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
        throw new Error('Enter a valid email address.');
      const host = String(fields.host || '').trim() || guessImapHost(email);
      if (!host || !/^[a-z0-9.-]+$/i.test(host)) {
        throw new Error(
          'Enter the IMAP server of your mail provider (under "Other mail provider").'
        );
      }
      const port = Number(fields.port) || 993;
      const password = normalizePassword(host, fields.password);
      if (!password) throw new Error('Enter the app password.');
      const imap = { host, port, secure: port !== 143, user: email, password, mailbox: 'INBOX' };

      let counts;
      try {
        ({ counts } = await feeds._hooks.probeMailbox(imap));
      } catch (err) {
        logger.warn(`[FEED_SETUP] Mailbox login test failed for ${host}`);
        throw new Error(friendlyImapError(err), { cause: err });
      }
      saveEnvValues({
        FEED_IMAP_HOST: host,
        FEED_IMAP_PORT: String(port),
        FEED_IMAP_SECURE: port === 143 ? 'false' : 'true',
        FEED_IMAP_USER: email,
        FEED_IMAP_PASSWORD: password
      });
      logger.info('[FEED_SETUP] Mailbox connected and saved to .env');

      const result = await feeds.autoAddEmailSources({ chatKey, createdBy, counts });
      await sendToChat(
        `📬 Mailbox ${email} connected (read-only).\n${feeds.formatAutoAddResult(result)}\n\nAsk me "what's new on LinkedIn?" any time.`
      ).catch(() => {});
      return { message: 'Mailbox connected. Results were sent to WhatsApp.' };
    }
  };
  const link = await createSetupLink(flow);
  return { ...link, reach: describeLinkReach(link.via) };
}

function archiveFormHtml({ nonce }) {
  return `<p>Follow everyone you follow on X, for free, from your own X data export:</p>
<ol>
<li>On X: Settings → Your account → <b>Download an archive of your data</b> (X emails you when it is ready, usually within a day).</li>
<li>Unzip it and open <code>data/following.js</code>.</li>
<li>Choose that file below (or paste its content).</li>
</ol>
<label for="file">following.js</label>
<input id="file" type="file" accept=".js,.json,.txt">
<label for="archive">or paste it</label>
<textarea id="archive" name="archive" required placeholder='window.YTD.following.part0 = [ { "following": { "accountId": "…" } } ]'></textarea>
<label for="limit">Max accounts (optional)</label>
<input id="limit" name="limit" inputmode="numeric" placeholder="all free slots">
<script nonce="${nonce}">
document.getElementById('file').addEventListener('change', function (e) {
  var file = e.target.files && e.target.files[0];
  if (!file) return;
  var reader = new FileReader();
  reader.onload = function () { document.getElementById('archive').value = reader.result; };
  reader.readAsText(file);
});
</script>`;
}

/** One-time link to upload following.js from an X data archive (free following import). */
async function startXArchiveImport({ chatKey, createdBy, sendToChat }) {
  const flow = {
    title: 'Import who you follow on X',
    submitLabel: 'Import',
    formHtml: archiveFormHtml,
    async onSubmit(fields) {
      const result = feeds.importXArchive({
        chatKey,
        createdBy,
        text: fields.archive,
        limit: fields.limit
      });
      if (result.error) throw new Error(result.error);
      const summary = feeds.formatImportResult(result);
      await sendToChat(`🐦 ${summary}`).catch(() => {});
      return { message: summary };
    }
  };
  const link = await createSetupLink(flow);
  return { ...link, reach: describeLinkReach(link.via) };
}

module.exports = { startEmailSetup, startXArchiveImport, normalizePassword, friendlyImapError };
