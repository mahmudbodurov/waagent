// The connected WhatsApp socket, for code (like LLM tools) that must message a chat directly.
let activeSock = null;

function setActiveSocket(sock) {
  if (sock) activeSock = sock;
}

function getActiveSocket() {
  return activeSock;
}

module.exports = { setActiveSocket, getActiveSocket };
