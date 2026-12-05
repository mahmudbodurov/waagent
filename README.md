# wpbot

WhatsApp-native LLM assistant built on Baileys. It started as a sticker bot, but now acts as a group/DM assistant with tool calling, web research, image and voice handling, MCP tools, durable memory, reusable playbooks, scheduled jobs, and provider fallback.

## What It Does

- Replies in WhatsApp groups and owner DMs.
- Uses LLM providers through a shared router: Ollama, Gemini API, Gemini CLI, DeepSeek, Codex CLI, OpenCode/OpenRouter-compatible APIs, and LM Studio.
- Calls tools for weather, currency, news, web search, deep research, URL reading, rendered webpage reading, image search/send, chat-history lookup, memory, playbooks, scheduled jobs, and token usage.
- Supports MCP servers so external tools can be added at runtime.
- Stores chat history, image descriptions, sent image sources, durable memories, playbooks, scheduled jobs, and token usage in SQLite.
- Handles images and voice notes: image description/cache, voice transcription, and image follow-up context.
- Tracks exact WhatsApp reply/message provenance so quoted replies keep their original target context.

> **Setting up with an AI coding agent?** Point it at [AGENTS.md](AGENTS.md) — setup is fully non-interactive (`npm run setup`, `npm run doctor -- --json`).

> **Disclaimer:** wpbot connects to WhatsApp through [Baileys](https://github.com/WhiskeySockets/Baileys), an unofficial client. This is not affiliated with or endorsed by WhatsApp/Meta, and automated use may violate WhatsApp's Terms of Service and get the account banned. Use a dedicated number and run it at your own risk.

## Quick Start

```bash
npm install
npm run setup -- --owner=994501234567 --provider=gemini --set GEMINI_API_KEY=your_key
npm run doctor    # verifies everything required is configured
npm start
```

Optional local web search (SearXNG):

```bash
cp searxng/.env.example searxng/.env   # set SEARXNG_SECRET (openssl rand -hex 32)
docker compose -f searxng/docker-compose.yml up -d
```

For development, use watch mode so code edits restart the bot automatically:

```bash
npm run dev
```

Scan the WhatsApp QR code when the process starts.

The entrypoint is `index.js`; it loads `.env`, initializes storage, starts schedulers, starts the admin UI when enabled, and starts the WhatsApp bot.

## Core Commands

General group controls:

```text
!bot on
!bot off
!bot status
!bot groups
!bot users
!bot dm allow <phone|jid> [name]
!bot dm deny <phone|jid>
!bot dm list
```

LLM/provider controls:

```text
!bot provider
!bot provider ollama
!bot provider gemini
!bot provider gemini_cli
!bot provider deepseek
!bot provider codex
!bot provider opencode
!bot provider lmstudio
!bot model
!bot model <provider> <model>
!bot deepseek thinking
!bot deepseek thinking enabled high
!bot deepseek thinking disabled
!bot deepseek thinking default
!bot persona coder
!bot coder
```

Chat intelligence:

```text
!summary
!tldr
!tasks
!decide <topic>
!ask <question>
!followups
!translate <lang>
!mood
!vibecheck
!fact
!8ball <question>
!debate <topic>
!redefine <word>
!pin
```

Media:

```text
!describe [prompt]
!transcribe
!surprise
!bot sticker
!bot sticker <url>
```

Scheduling and durable agent state:

```text
!remind <5m/1h/1d> <text>
!schedule <5m/1h/1d> <message>
!schedule list
!reminders

!memory remember <text>
!memory search <query>
!fact add <text>
!instruction add <text>
!facts / !instructions
!fact off <id> / !instruction delete <id>
!clear                         Start a new session checkpoint; old history remains stored
!reset / !newsession           Same as !clear
!sessions                      List session checkpoints
!session <id>                  Switch history back to a checkpoint
!session all                   Disable checkpoint and use normal recent history

!skills
!playbooks
!skill show <name>
!skill add <name> | <description> | <instructions> | <tool hints>
!skill enable <name>
!skill disable <name>

!usage
!usage all
!usage <provider>
!usage 24h
```

MCP management:

```text
!mcp list
!mcp tools
!mcp add <name> <command> [args...]
!mcp remove <name>
!mcp enable <name>
!mcp disable <name>
```

Example:

```text
!mcp add sequential-thinking npx -y @modelcontextprotocol/server-sequential-thinking
```

## LLM Tools

Built-in tools are defined in `src/tools/definitions.js` and executed in `src/tools/executor.js`.

Current built-in tool families:

- `get_weather`
- `get_currency`
- `convert_currency`
- `get_news`
- `search_web`
- `deep_research`
- `wait`
- `execute_command` (default disabled; enable from Admin Tools only when needed)
- `send_image`
- `get_chat_history`
- `fetch_url`
- `read_webpage`
- `ask_opinion`
- `ask_codex`
- `ask_gemini`
- `save_memory`
- `search_memory`
- `get_memory`
- `update_memory`
- `delete_memory`
- `list_playbooks`
- `get_playbook`
- `save_playbook`
- `set_playbook_enabled`
- `create_scheduled_message`
- `create_scheduled_task`
- `create_recurring_task`
- `list_scheduled_jobs`
- `reschedule_scheduled_job`
- `create_product_watch`
- `create_market_watch`
- `list_watches`
- `delete_watch`
- `check_watch_now`
- `get_watch_history`
- `predict_watch`
- `get_token_usage`

MCP tools are merged into the available tool list at runtime.

`search_web` uses Serper first, then DuckDuckGo, SearXNG, Brave, and Bing as
fallback search engines. DuckDuckGo search calls are queued with a built-in
rate limit to avoid hammering the provider.

Tool schemas are selected semantically before the main answer call: the bot asks
a configured selector model to choose the relevant tool names from compact tool
cards, then sends only those schemas to the real tool loop. Set
`TOOL_SELECTOR_ENABLED=false` or `SEMANTIC_TOOL_SELECTION=0` to fall back to
exposing the full merged tool list.

## Playbooks And Memory

Playbooks are stored in the `agent_skills` SQLite table. They are reusable instructions that get injected into the LLM prompt when relevant.

Default playbooks include:

- `deep_research_brief`
- `read_js_webpage`
- `recover_chat_context`
- `remember_user_preference`
- `schedule_followup`
- `frontend_lsp_coder_mode`
- `implementation_planner`
- `tdd_workflow`
- `code_review_checklist`
- `build_error_resolver`
- `documentation_sync`
- `security_review`

The bot can also create playbooks itself. Send a repo or docs URL and ask it to add it as a skill; it should read the source with web tools, distill the workflow, and save it with `save_playbook`.

Example:

```text
Read this repo and add the useful workflow as a skill:
https://github.com/Doorman11991/smallcode
```

Memories are stored in `agent_memories`. They are scoped to the current DM/group unless explicitly saved globally. The bot is instructed not to store secrets, API keys, passwords, tokens, or one-off temporary facts.

## Scheduling

Durable reminders, scheduled messages, one-shot bot tasks, and recurring bot tasks are stored in `scheduled_jobs`. The scheduler polls due jobs and claims each row before sending or executing it. One-shot jobs are marked delivered or failed; recurring jobs move back to pending with the next `fireAt` after each successful run.

One-shot examples:

```text
!remind 30m check deployment
!schedule 2h Meeting starts in 10 minutes
```

Recurring tasks are created through the LLM tool loop when the user asks the bot to repeatedly do future work, such as daily checks, weekly research, or hourly summaries.

Group auto-schedules:

```text
!bot digest HH:MM
!bot digest off
!bot news HH:MM
!bot news off
```

## Product And Market Watches

Product and market watches are stored in SQLite tables `watchers`, `watch_observations`, and `watch_alerts`. A watch records the target, condition, check frequency, every observed value, and alert history.
Market watches without a target price or explicit movement threshold default to an alert on an absolute 5% daily move, so plain “watch AAPL” style requests still have a real alert condition.

Examples:

```text
Bot bu məhsulu izlə, 500 AZN-dən aşağı düşsə yaz
Bot RTX 3060 12GB qiymətini hər saat yoxla
Bot AAPL 180-dən aşağı düşsə xəbər ver
Bot BTC-USD 5% hərəkət edəndə yaz
```

Facts and predictions are separate: `check_watch_now` stores current evidence, while `predict_watch` only summarizes trends from stored observations.

Times are handled in the bot's local runtime context; UI messages currently label scheduled command output as Asia/Baku.

## Token Usage Metrics

Token usage is normalized and stored in `llm_token_usage` for provider calls that return usage metadata.

Tracked fields:

- input tokens
- output tokens
- total tokens
- cache-hit tokens
- cache-miss tokens
- provider
- model
- chat scope

Usage sources:

- OpenAI-compatible APIs: `usage.prompt_tokens`, `usage.completion_tokens`, `usage.prompt_tokens_details.cached_tokens`
- Gemini: `usageMetadata.promptTokenCount`, `usageMetadata.candidatesTokenCount`, `usageMetadata.cachedContentTokenCount`
- Ollama: `prompt_eval_count`, `eval_count`

Query from WhatsApp:

```text
!usage
!usage all
!usage opencode
!usage 24h
```

## Configuration

Create `.env` from `.env.example` and configure the providers you use. Only `OWNER_NUMBER` is required; every API key is optional and the matching feature is simply disabled when its key is empty.

| Variable       | Purpose                                                                                                              |
| -------------- | -------------------------------------------------------------------------------------------------------------------- |
| `OWNER_NUMBER` | **Required.** Your WhatsApp ID (`994501234567@s.whatsapp.net` or `<id>@lid`). The bot refuses to start without it.   |
| `LLM_PROVIDER` | Default provider: `ollama`, `gemini`, `gemini_cli`, `deepseek`, `codex`, `opencode`, `lmstudio`.                     |
| `*_API_KEY`    | Keys for LLM providers (Ollama, Gemini, DeepSeek, OpenCode) and tools (Serper, Brave, News API, GIPHY, AccuWeather). |
| `SEARXNG_URL`  | Optional self-hosted SearXNG used as a search fallback (see Quick Start).                                            |
| `ADMIN_UI_*`   | Optional local admin web UI. Keep it on `127.0.0.1` and set a strong `ADMIN_UI_TOKEN`.                               |
| `REASONIX_*`   | Optional coding-agent integration.                                                                                   |

Built-in Ollama endpoints and personas live in `src/config.js`. The owner can always use DM mode; extra DM users are stored in SQLite and can be activated from WhatsApp with `!bot dm allow <phone|jid> [name]` or from the admin UI.

Common provider variables:

```env
LLM_PROVIDER=ollama

OLLAMA_API_KEY=your_key
OLLAMA_MODEL=gemma4:31b-cloud
OLLAMA_MODEL_OPTIONS=gemma4:31b-cloud,nemotron-3-nano:30b-cloud

GEMINI_API_KEY=your_key
GEMINI_MODEL=gemini-3-flash-preview
GEMINI_API_URL=https://generativelanguage.googleapis.com/v1beta
GEMINI_CLI_COMMAND=gemini
GEMINI_CLI_MODEL=gemini-3-flash-preview
GEMINI_CLI_MODEL_OPTIONS=gemini-3-flash-preview,gemini-2.5-pro
GEMINI_CLI_TIMEOUT_MS=180000

DEEPSEEK_API_URL=https://api.deepseek.com
DEEPSEEK_API_KEY=your_key
DEEPSEEK_MODEL=deepseek-v4-flash
DEEPSEEK_MODEL_OPTIONS=deepseek-v4-flash,deepseek-v4-pro
DEEPSEEK_THINKING=disabled
DEEPSEEK_REASONING_EFFORT=high

CODEX_CLI_COMMAND=codex
CODEX_CLI_MODEL=
CODEX_MODEL=codex-cli
CODEX_CLI_TIMEOUT_MS=180000

OPENCODE_API_URL=https://opencode.ai/zen/v1
OPENCODE_API_KEY=your_key
OPENCODE_MODEL=big-pickle
OPENCODE_AUTH_HEADER=Authorization

LMSTUDIO_API_URL=http://localhost:1234/v1
LMSTUDIO_MODEL=qwen3.5-35b-a3b
LMSTUDIO_CONTEXT_LIMIT=131072
```

OpenRouter can be used through the OpenCode-compatible adapter:

```env
OPENCODE_API_URL=https://openrouter.ai/api/v1
OPENCODE_MODEL=provider/model-id
OPENCODE_API_KEY=your_openrouter_key
OPENCODE_AUTH_HEADER=Authorization
```

Other useful variables:

```env
OPENWEATHER_API_KEY=your_openweathermap_key
OPENWEATHER_EXCLUDE=minutely,alerts
OPENWEATHER_DAILY_LIMIT=950
WEATHERAPI_API_KEY=your_weatherapi_key
ACCUWEATHER_API_KEY=your_accuweather_key
HISTORY_DB_PATH=./history.db
SESSION_DIR=./geekbot_sessions
GROUPS_DIR=./groups
CONTEXT_MESSAGE_LIMIT=30
CONTEXT_RECENT_MINUTES=60
HISTORY_HOURS=168
AGENT_CONTEXT_LIMIT=6
MCP_REGISTRY_PATH=./mcp-registry.json
BUILTIN_TOOLS_CONFIG_PATH=./builtin-tools.json
DDG_REGION=wt-wt
DDG_SAFE_SEARCH=MODERATE
DDG_SEARCH_RATE_LIMIT_PER_MIN=30
WAIT_TOOL_MAX_MS=30000
SHELL_CMD=sh -c
SHELL_WORKING_DIR=.
SHELL_TIMEOUT=30
SHELL_TIMEOUT_DISABLED=false
SHELL_OUTPUT_CHAR_LIMIT=12000
SHELL_ALLOW_UNSAFE=false
SHELL_SANDBOX_ENABLED=true
SHELL_SANDBOX_DIR=./shell-sandbox
PLAYBOOK_ROUTER_ENABLED=true
PLAYBOOK_ROUTER_PROVIDER=lmstudio
PLAYBOOK_ROUTER_MODEL=qwen3.5-4b
PLAYBOOK_ROUTER_TIMEOUT_MS=2000
PLAYBOOK_ROUTER_FAILURE_COOLDOWN_MS=60000
PLAYBOOK_ROUTER_MAX_CANDIDATES=8
PLAYBOOK_ROUTER_MAX_SELECTED=3
PLAYBOOK_ROUTER_MIN_CONFIDENCE=0.6
TOOL_SELECTOR_ENABLED=true
TOOL_SELECTOR_PROVIDER=lmstudio
TOOL_SELECTOR_MODEL=qwen3.5-4b
TOOL_SELECTOR_TIMEOUT_MS=1500
TOOL_SELECTOR_FAILURE_COOLDOWN_MS=60000
TOOL_SELECTOR_CACHE_TTL_MS=60000
SELF_DEV_WORKTREE_PATH=./.kernels/dev-wpbot
SELF_DEV_BRANCH=self-dev/kernel
SELF_DEV_RELEASE_PATH=./.kernel-release.json
SELF_DEV_EDIT_COMMAND=codex exec --sandbox workspace-write --full-auto --skip-git-repo-check -
SELF_DEV_RESTART_COMMAND=
SELF_DEV_AUTO_PROMOTE=true
SELF_DEV_WATCH_INTERVAL_MS=60000
```

Admin web UI:

```env
ADMIN_UI_ENABLED=true
ADMIN_UI_HOST=127.0.0.1
ADMIN_UI_PORT=8787
ADMIN_UI_TOKEN=change_this_long_random_token
```

When enabled, the bot process serves an authenticated admin UI at `http://127.0.0.1:8787`. Keep it bound to localhost and point `cloudflared` at that local address:

```yaml
ingress:
  - hostname: wpbot-admin.example.com
    service: http://127.0.0.1:8787
  - service: http_status:404
```

The admin UI exposes group settings, DM access activation, DM provider/model overrides, DeepSeek thinking/effort overrides, token usage totals, built-in tool toggles, and MCP server status.

## Self-Developing Kernel

The stable WhatsApp process can supervise a separate dev worktree so bad generated code does not replace the live bot until it passes validation.

Owner-only DM commands:

```text
!bot kernel status
!bot kernel develop <goal>
!bot kernel promote
!bot kernel rollback
!bot kernel reset-dev
```

`!bot kernel develop <goal>` creates or reuses `SELF_DEV_WORKTREE_PATH`, runs `SELF_DEV_EDIT_COMMAND` in that worktree, commits changes there, then validates with `npm test`, `npm run lint`, and `node scripts/kernel-smoke.js`. Promotion writes `SELF_DEV_RELEASE_PATH`; configure `SELF_DEV_RESTART_COMMAND` if your process manager should restart production after a promoted or rolled-back release pointer.

## Code Layout

```text
index.js                    process entrypoint
src/bot.js                  WhatsApp connection, command routing, schedulers
src/llm.js                  prompt helpers and direct Ollama generation helpers
src/tools/definitions.js    built-in LLM tool schemas and tool policy
src/tools/executor.js       built-in and MCP tool execution
src/tools/calling.js        multi-step tool loop
src/playbook-router.js      semantic reusable-playbook selection with lexical fallback
src/providers/router.js     provider selection, fallback, resilience, usage persistence
src/providers/*             provider adapters
src/history.js              SQLite storage for history, memory, skills, jobs, usage
src/services/*              weather, news, search, browser reading, deep research
src/media.js                media download/conversion helpers
src/stickers.js             sticker cache and sticker search helpers
src/group-config.js         per-group settings
src/dm-config.js            per-DM provider/model settings
src/admin-ui/*              authenticated local admin web UI
src/mcp/*                   MCP registry/client
tests/*                     plain Node tests
```

## Persistence

Local state files and directories include:

```text
history.db                  SQLite history/state database
groups/                     group configs and sticker files
geekbot_sessions/           WhatsApp auth/session data
mcp-registry.json           configured MCP servers
builtin-tools.json          admin-managed built-in tool toggles
dm-config.json              DM provider/model preferences
todos.json, watch.json      legacy local state
logs/                       runtime logs
```

Do not commit `.env`, session directories, local databases, logs, or generated local state.

## Testing

Most tests are plain Node scripts:

```bash
npm run checkstyle
npm run lint
npm run format:check
npm test
node tests/agent-features.test.js
node tests/token-usage.test.js
node tests/history-tool-context.test.js
node tests/history-message-key-format.test.js
node tests/deep-research.test.js
node tests/provider-router.test.js
node tests/opencode-provider.test.js
node tests/llm-final-answer-guard.test.js
```

Model benchmarking:

```bash
npm run test:model-arena
```

## Current Strengths

- WhatsApp-specific behavior is first-class: groups, DMs, quoted replies, media, voice, stickers, read receipts, typing indicators.
- Tool calling is multi-step and bounded, with fallback handling for providers that emit text-form tool calls.
- Search and research paths are separated: quick web search, simple URL fetch, rendered webpage reading, and deeper multi-query research.
- History retrieval is on demand instead of always stuffing the full chat into the prompt.
- Durable memory, playbooks, scheduled jobs, and token metrics live in SQLite.
- MCP support makes the bot extensible without hardcoding every external tool.
- Provider router supports fallback ordering, circuit breakers, retries, and per-chat provider/model selection.

## Current Weaknesses

- README/package metadata can drift because the bot evolves faster than docs.
- `src/bot.js` is still large and mixes command routing, WhatsApp event handling, media flow, and schedulers.
- Playbook routing still falls back to keyword scoring when the local semantic router is unavailable.
- Some legacy JSON state remains beside SQLite.
- Token usage depends on provider metadata; if a provider does not return usage, the bot cannot infer exact counts.
- Time parsing for reminders/schedules is basic relative duration parsing, not full natural-language calendar parsing.
- There is no admin approval workflow for risky future tools beyond current executor guards.

## Contributing

Issues and pull requests are welcome. Before opening a PR, run:

```bash
npm run checkstyle
npm test
```

Never commit `.env`, `geekbot_sessions/`, `history.db*`, `groups/` or other runtime state — they contain WhatsApp session keys and private chat data.

## License

[Apache License 2.0](LICENSE)
