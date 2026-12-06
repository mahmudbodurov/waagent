/**
 * Setup links go out as two messages: the explanation, then the bare URL on its own so it is
 * one tap to open (and easy to forward or long-press copy).
 */
function linkMessages(intro, link) {
  const minutes = Math.round((link.expiresAt - Date.now()) / 60000);
  const info = [
    intro,
    `Works once, expires in ${minutes} min. ${link.reach || ''}`.trim(),
    'Type secrets only on that page, never in this chat.',
    link.ipUrl ? `If the link does not open, try: ${link.ipUrl}` : ''
  ]
    .filter(Boolean)
    .join('\n');
  return [info, link.url];
}

const LINK_INTROS = {
  email: '📬 Connect your mailbox with the link below 👇',
  x_archive: '🐦 Upload following.js from your X archive with the link below 👇'
};

module.exports = { linkMessages, LINK_INTROS };
