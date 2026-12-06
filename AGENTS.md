# AGENTS.md

Instructions for AI coding agents (Claude Code, Codex, Cursor, Copilot, etc.) working on wpbot — a WhatsApp LLM assistant built on Baileys.

## Setting up for a user

Everything is non-interactive. Ask the user only for what you cannot infer: their WhatsApp number and which LLM provider/key to use.

```bash
npm install
npm run setup -- --owner=<phone with country code> --provider=<provider> --set <PROVIDER>_API_KEY=<key>
npm run doctor            # exit 0 = ready, 1 = something required is missing
npm run doctor -- --json  # machine-readable report
npm start                 # the user must scan the QR code in the terminal
```

- Providers: `ollama`, `gemini`, `gemini_cli`, `deepseek`, `codex`, `opencode`, `lmstudio`, `openai`, `grok`, `anthropic`, `openrouter`, `commandcode`. `gemini_cli`, `codex`, `commandcode` and `lmstudio` need no API key but need the local CLI/app.
- `LLM_PRIVACY` (default `no_training`) blocks providers that may train on chat data (DeepSeek, free Gemini, OpenCode free models, Codex/Gemini CLI). Do not weaken it on the user's behalf; tell them about `!bot privacy` / `LLM_PRIVACY_ALLOW`.
- Optional keys (`SERPER_API_KEY`, `BRAVE_API_KEY`, `NEWS_API_KEY`, `GIPHY_API_KEY`, `ACCUWEATHER_API_KEY`, `RSSHUB_URL`, `X_BEARER_TOKEN`, `FEED_IMAP_*`, …) can be added later with `--set KEY=VALUE`; features without keys are simply disabled.
- Optional self-hosted search: see "Quick Start" in `README.md` (SearXNG via Docker).
- Pairing the WhatsApp account (QR scan) must be done by the human. Never try to automate it.
- Channels: `BOT_CHANNELS` (`whatsapp`, `telegram`, `web`; web always on). A web-only bot needs no `OWNER_NUMBER`: `npm run setup -- --provider=… --set BOT_CHANNELS=web`. Web and Telegram sockets mimic the Baileys `sendMessage` shape; route by JID through `routerSock`, never call a channel directly.
- Telegram: the user creates the bot with @BotFather and pairs it with the one-time link (`!bot telegram` / Settings). Never set `TELEGRAM_OWNER_ID` by guessing.
- The admin panel has no static token: the owner gets a one-time login link with `!bot panel`. Do not add password or token logins back. `npm run panel` prints a link on the bot's computer. Tailscale (private) or a Cloudflare quick tunnel (public; runs in Docker if `cloudflared` is not installed) makes it reachable from a phone — suggest them, never download binaries on the user's behalf.
- Mailbox credentials for feeds are best entered by the user through `!feed setup email` (one-time link); never ask users to paste secrets into chat.

## Rules

- Never print, log or commit secrets. `.env`, `geekbot_sessions/` (WhatsApp session keys), `history.db*`, `groups/`, `logs/` and `mcp-registry.json` are local state and are gitignored — keep it that way.
- Do not hardcode phone numbers, JIDs or local paths. Use env vars (`OWNER_NUMBER`, …) and placeholders like `994501234567` / `100000000000001@lid` in tests.
- Prefer small, focused changes; do not reformat unrelated files.

## Commands

```bash
npm run dev          # watch mode
npm test             # all tests (plain Node, no framework)
node tests/<name>.test.js   # single test
npm run checkstyle   # eslint + prettier check (also run by the pre-commit hook)
npm run lint:fix && npm run format
```

Tests must not depend on the network, a running WhatsApp session or the user's `.env`. Set any env they need at the top of the test file before requiring `src/`.

## Code map

```text
index.js                  entrypoint: loads .env, checks OWNER_NUMBER, starts storage, schedulers, admin UI, bot
src/config.js             env-driven configuration and personas
src/bot.js, src/bot/*     WhatsApp connection, command handlers
src/tools/definitions.js  LLM tool schemas  → add new tools here
src/tools/executor*       tool implementations (built-in + MCP)
src/tools/calling.js      multi-step tool-calling loop
src/providers/*           LLM provider adapters and router (fallback, retries)
src/providers/privacy.js  privacy gate (LLM_PRIVACY): which providers may receive chat data
src/services/*            search, news, weather, browser reading, deep research
src/history.js            SQLite storage (history, memory, playbooks, jobs, usage)
src/mcp/*                 MCP server registry/client
src/channels/*            channels: router.js (JID suffix → socket), web.js (panel chat), telegram.js (Bot API polling)
src/admin-ui/*            panel + web chat: auth.js (one-time links, sessions, rate limit), access.js (tailscale/cloudflare/LAN),
                          tailscale.js, control-socket.js (`npm run panel`), settings.js
src/setup/*               first-run setup page (when OWNER_NUMBER is missing), provider key catalog
src/feeds/*               X / email (LinkedIn, Facebook) / RSS feeds, one-time setup links — see docs/feeds.md
src/security/secret-guard.js  drops chat messages that contain secrets before history/LLM
scripts/setup.js          setup / doctor
tests/*                   one file per area; add new files to the "test" script in package.json
```

## Adding a tool

1. Add the schema in `src/tools/definitions.js`.
2. Implement it in `src/tools/executor*` (or as an MCP server listed in `mcp-registry.example.json`).
3. Add a test in `tests/` and register it in `package.json` → `scripts.test`.
4. Document any new env var in `.env.example`, `README.md` and `scripts/setup.js` (`OPTIONAL_KEYS`).
