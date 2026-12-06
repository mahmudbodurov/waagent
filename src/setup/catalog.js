// Which env keys each provider needs and which optional keys the web settings page may write.
// scripts/setup.js keeps its own copy because it must run without src/ (see tests/setup-script).

const PROVIDER_KEYS = {
  ollama: ['OLLAMA_API_KEY'],
  gemini: ['GEMINI_API_KEY'],
  gemini_cli: [],
  deepseek: ['DEEPSEEK_API_KEY'],
  codex: [],
  opencode: ['OPENCODE_API_KEY'],
  lmstudio: [],
  openai: ['OPENAI_API_KEY'],
  grok: ['XAI_API_KEY'],
  anthropic: ['ANTHROPIC_API_KEY'],
  openrouter: ['OPENROUTER_API_KEY'],
  commandcode: []
};

const PROVIDER_LABELS = {
  ollama: 'Ollama',
  gemini: 'Google Gemini',
  gemini_cli: 'Gemini CLI (local)',
  deepseek: 'DeepSeek',
  codex: 'Codex CLI (local)',
  opencode: 'OpenCode Zen',
  lmstudio: 'LM Studio (local)',
  openai: 'OpenAI',
  grok: 'xAI Grok',
  anthropic: 'Anthropic Claude',
  openrouter: 'OpenRouter',
  commandcode: 'Command Code CLI (local)'
};

/** Keys the settings page can set. Values are write-only: the page only learns set / not set. */
const SETTABLE_KEYS = {
  OLLAMA_API_KEY: 'Ollama',
  GEMINI_API_KEY: 'Google Gemini',
  DEEPSEEK_API_KEY: 'DeepSeek',
  OPENCODE_API_KEY: 'OpenCode Zen',
  OPENAI_API_KEY: 'OpenAI',
  XAI_API_KEY: 'xAI Grok',
  ANTHROPIC_API_KEY: 'Anthropic Claude',
  OPENROUTER_API_KEY: 'OpenRouter',
  SERPER_API_KEY: 'Web search (Serper)',
  BRAVE_API_KEY: 'Web search (Brave)',
  NEWS_API_KEY: 'News',
  GIPHY_API_KEY: 'GIFs / stickers',
  ACCUWEATHER_API_KEY: 'Weather (AccuWeather)',
  X_BEARER_TOKEN: 'X API (paid)',
  TELEGRAM_BOT_TOKEN: 'Telegram bot (@BotFather)'
};

module.exports = { PROVIDER_KEYS, PROVIDER_LABELS, SETTABLE_KEYS };
