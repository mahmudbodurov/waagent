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

- Providers: `ollama`, `gemini`, `gemini_cli`, `deepseek`, `codex`, `opencode`, `lmstudio`. `gemini_cli`, `codex` and `lmstudio` need no API key but need the local CLI/app.
- Optional keys (`SERPER_API_KEY`, `BRAVE_API_KEY`, `NEWS_API_KEY`, `GIPHY_API_KEY`, `ACCUWEATHER_API_KEY`, …) can be added later with `--set KEY=VALUE`; features without keys are simply disabled.
- Optional self-hosted search: see "Quick Start" in `README.md` (SearXNG via Docker).
- Pairing the WhatsApp account (QR scan) must be done by the human. Never try to automate it.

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
src/services/*            search, news, weather, browser reading, deep research
src/history.js            SQLite storage (history, memory, playbooks, jobs, usage)
src/mcp/*                 MCP server registry/client
scripts/setup.js          setup / doctor
tests/*                   one file per area; add new files to the "test" script in package.json
```

## Adding a tool

1. Add the schema in `src/tools/definitions.js`.
2. Implement it in `src/tools/executor*` (or as an MCP server listed in `mcp-registry.example.json`).
3. Add a test in `tests/` and register it in `package.json` → `scripts.test`.
4. Document any new env var in `.env.example`, `README.md` and `scripts/setup.js` (`OPTIONAL_KEYS`).
