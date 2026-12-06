// Web chat: talk to the bot from the panel. Replies stream in over server-sent events.
/* global els, api, escapeHtml, setStatus, EventSource */
const chat = {
  loaded: false,
  stream: null,
  cursor: 0,
  seen: new Set(),
  log: document.getElementById('chatLog'),
  form: document.getElementById('chatForm'),
  input: document.getElementById('chatInput'),
  typing: null
};

/** Escaped text with links and WhatsApp-style *bold* made readable. */
function formatChatText(text) {
  return escapeHtml(text)
    .replace(
      /(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g,
      '<a href="$1" rel="noopener" target="_blank">$1</a>'
    )
    .replace(/(^|\s)\*([^*\n]+)\*(?=\s|$|[.,!?])/g, '$1<b>$2</b>');
}

function scrollChatToEnd() {
  chat.log.scrollTop = chat.log.scrollHeight;
}

function addBubble({ from, text, image, messageId }) {
  if (messageId) {
    if (chat.seen.has(messageId)) return;
    chat.seen.add(messageId);
  }
  const bubble = document.createElement('div');
  bubble.className = `bubble ${from === 'owner' ? 'owner' : 'bot'}`;
  if (image && /^(data:image\/|https:\/\/)/.test(image)) {
    const img = document.createElement('img');
    img.src = image;
    img.alt = '';
    bubble.appendChild(img);
  }
  if (text) bubble.insertAdjacentHTML('beforeend', formatChatText(text));
  chat.log.insertBefore(bubble, chat.typing);
  scrollChatToEnd();
}

function setTyping(on) {
  chat.typing.classList.toggle('hidden', !on);
  if (on) scrollChatToEnd();
}

function connectChatStream() {
  if (chat.stream) return;
  chat.stream = new EventSource(`/api/chat/events?since=${chat.cursor}`);
  chat.stream.onmessage = (event) => {
    const data = JSON.parse(event.data);
    if (data.type === 'typing') return setTyping(data.on);
    if (data.type === 'message') {
      if (data.from === 'bot') setTyping(false);
      addBubble(data);
    }
  };
}

async function loadChat() {
  chat.typing = document.createElement('div');
  chat.typing.className = 'typing hidden';
  chat.typing.textContent = 'typing…';
  chat.log.appendChild(chat.typing);
  const history = await api('/api/chat/history');
  for (const message of history.messages) addBubble(message);
  if (!history.messages.length) {
    addBubble({ from: 'bot', text: 'Hi! Ask me anything. Type !help for commands.' });
  }
  chat.cursor = history.cursor;
  chat.loaded = true;
  connectChatStream();
}

// Called by render() in app.js.
// eslint-disable-next-line no-unused-vars
function renderChat() {
  els.viewTitle.textContent = 'Chat';
  els.viewSummary.textContent = 'Talk to the bot right here — no messaging app needed';
  if (!chat.loaded) loadChat().catch((err) => setStatus(err.message, 'error'));
  setTimeout(scrollChatToEnd, 0);
}

async function sendChat() {
  const text = chat.input.value.trim();
  if (!text) return;
  chat.input.value = '';
  autoSize();
  try {
    const result = await api('/api/chat/send', {
      method: 'POST',
      body: JSON.stringify({ text })
    });
    // The stream echoes the message too; dedupe by id.
    addBubble({ from: 'owner', text, messageId: result.id });
  } catch (err) {
    chat.input.value = text;
    setStatus(err.message, 'error');
  }
}

function autoSize() {
  chat.input.style.height = 'auto';
  chat.input.style.height = `${Math.min(chat.input.scrollHeight, 160)}px`;
}

chat.form.addEventListener('submit', (event) => {
  event.preventDefault();
  sendChat();
});

chat.input.addEventListener('input', autoSize);
chat.input.addEventListener('keydown', (event) => {
  const touch = window.matchMedia('(pointer: coarse)').matches;
  if (event.key === 'Enter' && !event.shiftKey && !touch && !event.isComposing) {
    event.preventDefault();
    sendChat();
  }
});
