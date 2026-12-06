# wpbot

WhatsApp-native LLM assistant built on Baileys. It started as a sticker bot, but now acts as a group/DM assistant with tool calling, web research, image and voice handling, MCP tools, durable memory, reusable playbooks, scheduled jobs, and provider fallback.

## What It Does

- Talks on WhatsApp (groups and DMs), Telegram (private chats), or just the built-in web chat — pick any mix with `BOT_CHANNELS`; no messaging app is required.
- Uses LLM providers through a shared router: Ollama, Gemini API, Gemini CLI, DeepSeek, Codex CLI, OpenCode, LM Studio, OpenAI, xAI Grok, Anthropic Claude, OpenRouter and Command Code — behind a privacy gate that refuses providers which may train on your chats.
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

Web-only (no WhatsApp, no Telegram):

```bash
npm run setup -- --provider=gemini --set GEMINI_API_KEY=your_key --set BOT_CHANNELS=web
npm start         # prints a one-time login link; later: npm run panel
```

Or skip the setup command: run `npm start` with no `.env`. The bot prints a one-time setup link
(a free Cloudflare HTTPS link when `cloudflared` is installed, else a same-Wi-Fi link) where you
pick channels (WhatsApp, Telegram, web), provider and API key; with WhatsApp it then continues to
the QR code.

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

The entrypoint is `index.js`; it loads `.env` (or runs the one-time setup page when `OWNER_NUMBER` is missing), initializes storage, starts schedulers and starts the WhatsApp bot.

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
!bot provider openai
!bot provider grok
!bot provider anthropic
!bot provider openrouter
!bot provider commandcode
!bot privacy                       show which providers the privacy setting allows
!bot privacy zdr|no_training|off   owner DM: set the level
!bot privacy allow deepseek        owner DM: accept a provider despite its policy
!bot privacy trust openai zdr      owner DM: you have a ZDR / paid agreement
!bot panel                         owner DM: one-time login link to the admin web panel
!bot model
!bot model <provider> <model>
!bot deepseek thinking
!bot deepseek thinking enabled high
!bot deepseek thinking disabled
!bot deepseek thinking default
!bot persona coder
!bot persona interviewer
!bot coder
```

Chat intelligence:

```text
!summary
!tldr
!tasks
!decide <topic>
!ask <question>                Also answers about your feeds: "what's new on X?"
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
!clear                         Start a new checkpoint; old history and chat memory stay stored
!reset / !newsession           Same as !clear
!sessions                      List session checkpoints
!session <id>                  Switch history and chat memory back to a checkpoint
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
- `backend_interview_trainer`

The bot also learns on its own: after a successful task with several tool calls it asks its model whether the steps are a reusable procedure, and saves a new playbook (marked "(learned)") or improves an existing one. Personal data and secrets are refused, it runs at most once every 10 minutes, and `SKILL_LEARNING=off` turns it off. For self-diagnosis the owner can ask why something failed: the owner-only `read_bot_logs` tool reads the bot's recent errors and paused services.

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

## Social And News Feeds

Follow people and sources, then ask "what's new?" or get alerts when they post. See [docs/feeds.md](docs/feeds.md).

Everything works for free; the paid X API is optional.

- **LinkedIn / Facebook / Instagram**: read from their notification emails over IMAP (read-only, owner DM only). There is no official API for reading other people's posts, and scraping is not supported. Send `!feed setup email`: the bot replies with a one-time link where you enter your address and an app password, then it follows every platform it finds in your mailbox.
- **Reading mail**: once the mailbox is connected, ask the bot (owner DM) things like "any unread email?" or "mail from X". It uses the same credentials, read-only: nothing is marked read, moved, deleted or sent.
- **X**: free through a self-hosted [RSSHub](rsshub/docker-compose.yml) (`RSSHUB_URL`), or the paid X API (`X_BEARER_TOKEN`). Follow accounts, X Lists, or import everyone you follow from your X data archive.
- **RSS / Atom**: blogs, news, YouTube channels, Bluesky profiles (`https://bsky.app/profile/<handle>/rss`), Mastodon, Substack.

```text
!feed setup email                      connect your mailbox via a one-time link
!feed guide linkedin|facebook|x|email  step-by-step help
!feed add x @name @name2 @name3
!feed add x https://x.com/i/lists/<id>
!feed import x                         import who you follow from your X archive (free)
!feed add rss <url> [label]
!feed notify <id> on|off
!feed list / !feed remove <id> / !feed check
```

Never paste passwords or API keys into the chat: the bot ignores messages that look like secrets and does not store them or send them to the model.

In chat, just ask: "LinkedIn-də bu gün kim nə paylaşıb?" — the bot calls `get_feed_updates` and summarizes who posted what with links. For a daily digest: "hər səhər 9-da feed xülasəsi göndər".

## iPhone Control

The owner can ask the bot to operate their iPhone (open apps, read the screen, tap, type, swipe, screenshot) through [WebDriverAgent](https://github.com/appium/WebDriverAgent). No jailbreak is needed, and a free Apple ID is enough. Set `IOS_WDA_URL` after the one-time setup in [docs/ios.md](docs/ios.md). The `ios_*` tools are owner-DM only and stay hidden until the URL is set.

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

| Variable                         | Purpose                                                                                                                                                                           |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OWNER_NUMBER`                   | **Required.** Your WhatsApp ID (`994501234567@s.whatsapp.net` or `<id>@lid`). The bot refuses to start without it.                                                                |
| `LLM_PROVIDER`                   | Default provider: `ollama`, `gemini`, `gemini_cli`, `deepseek`, `codex`, `opencode`, `lmstudio`, `openai`, `grok`, `anthropic`, `openrouter`, `commandcode`.                      |
| `LLM_PRIVACY`                    | `no_training` (default), `zdr` or `off`. See "Data privacy" below.                                                                                                                |
| `*_API_KEY`                      | Keys for LLM providers (Ollama, Gemini, DeepSeek, OpenCode) and tools (Serper, Brave, News API, GIPHY, AccuWeather).                                                              |
| `SEARXNG_URL`                    | Optional self-hosted SearXNG used as a search fallback (see Quick Start).                                                                                                         |
| `VISION_PROVIDERS`               | Order of image-understanding providers (default `ollama,openai,anthropic,grok,openrouter`); each needs its key and passes `LLM_PRIVACY`.                                          |
| `STT_API_URL` / `TTS_API_URL`    | Speech server for voice notes (default `http://localhost:8880`).                                                                                                                  |
| `SKILL_LEARNING`                 | `on` (default) or `off`. After a successful multi-step task the bot saves or improves a playbook itself.                                                                          |
| `ADMIN_UI_*`                     | Web panel + web chat, opened with a one-time link. `ADMIN_UI_ACCESS`: list of `auto`, `tailscale`, `funnel`, `cloudflare`, `lan`, `local`. See "Admin web panel".                 |
| `BOT_CHANNELS`                   | `whatsapp`, `telegram`, `web` (comma list; web is always on). See "Channels".                                                                                                     |
| `TELEGRAM_BOT_TOKEN`             | Telegram bot from @BotFather; pair your account with `!bot telegram`. Saves `TELEGRAM_OWNER_ID`.                                                                                  |
| `WA_MARK_ONLINE`, `DM_AUTO_READ` | Default `false`. `true` shows your account as online / marks every DM read, which silences your phone's notifications. `DM_AUTO_READ=owner` marks only the owner's messages read. |
| `IOS_WDA_URL`                    | iPhone control through WebDriverAgent, e.g. `http://127.0.0.1:8100` via `iproxy`. See [docs/ios.md](docs/ios.md).                                                                 |
| `REASONIX_*`                     | Optional coding-agent integration.                                                                                                                                                |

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

### Data privacy

Every request passes a privacy gate before it leaves the machine, including automatic fallbacks. `LLM_PRIVACY` sets the bar:

| Level                   | Allowed                                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------ |
| `no_training` (default) | Ollama Cloud, LM Studio (local), OpenAI, Anthropic, Grok, OpenRouter, Command Code, paid OpenCode Zen models |
| `zdr`                   | Ollama Cloud, local LM Studio, OpenRouter (`provider.zdr=true`), paid OpenCode Zen models                    |
| `off`                   | everything                                                                                                   |

Blocked at `no_training`: DeepSeek (no no-training promise, data stored in China), the free Gemini API (Google trains on it; set `GEMINI_PAID_TIER=true` with billing on), OpenCode free/stealth models (e.g. `big-pickle`, `*-free`), and Codex / Gemini CLI (depends on your login's data settings). A blocked provider is skipped; if nothing is left, the bot replies with the reason instead of answering. `!bot provider deepseek` is refused with the reason.

Overrides (or `!bot privacy …` in the owner DM): `LLM_PRIVACY_ALLOW=deepseek` accepts a provider anyway; `LLM_PRIVACY_TRUST=openai:zdr` declares an agreement you have (OpenAI/Anthropic ZDR, xAI ZDR team setting). OpenRouter requests always carry `provider.data_collection=deny` (plus `zdr=true` at `zdr`). Anthropic requests enable server-side refusal fallbacks. The policy table in `src/providers/privacy.js` summarises each provider's published terms as of December 2026; check them yourself before relying on it.

OpenRouter has its own adapter (`OPENROUTER_API_KEY`), or it can be used through the OpenCode-compatible adapter:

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
# default: Claude Code (claude -p) when installed, otherwise Codex
SELF_DEV_EDIT_COMMAND=
SELF_DEV_RESTART_COMMAND=
SELF_DEV_AUTO_PROMOTE=true
SELF_DEV_WATCH_INTERVAL_MS=60000
```

## Channels

The same bot (tools, memory, history, schedules) can talk on several channels at once:

| Channel    | How                                                                                                |
| ---------- | -------------------------------------------------------------------------------------------------- |
| `web`      | Chat inside the web panel. Always on; the panel login is the identity, so only the owner uses it.  |
| `whatsapp` | Baileys; needs `OWNER_NUMBER` and a QR scan.                                                       |
| `telegram` | Bot API long polling (no webhook, no open port). Set `TELEGRAM_BOT_TOKEN`, then pair your account. |

`BOT_CHANNELS` picks them (default: `whatsapp` if `OWNER_NUMBER` is set, `telegram` if
`TELEGRAM_BOT_TOKEN` is set, plus `web`). Settings → Channels changes it from the panel.

Telegram pairing: create a bot with @BotFather, set the token (Settings → Keys, or
`npm run setup -- --set TELEGRAM_BOT_TOKEN=…`), restart, then press **Pair my Telegram account** in
Settings → Channels (or send `!bot telegram`). It gives a one-time `t.me/<bot>?start=…` link (10
minutes); whoever opens it becomes the owner and `TELEGRAM_OWNER_ID` is saved. Telegram supports
private chats and text for now; other people go through the DM allowlist, like WhatsApp DMs. `/panel`
and `/help` work as shortcuts.

## Admin web panel

There is no admin password to guess. Ask for a one-time login link:

- WhatsApp: `!bot panel` in your private chat with the bot (or just ask "open the admin panel");
- Telegram: `/panel`;
- on the bot's computer: `npm run panel` (talks to the running bot over a local socket,
  `.wpbot-admin.sock`, mode 0600; not reachable through tunnels).

- The link works once and expires after 10 minutes. Opening it sets an HttpOnly, SameSite=Strict
  session cookie (12 hours, kept in memory; `Secure` on HTTPS) and removes the token from the address bar.
- Failed logins are rate limited (10 per IP and 50 in total per 15 minutes).
- Writes need a JSON body from the same origin; pages are served with a strict CSP.

The panel is mobile-first: on a phone it is a chat app with a bottom tab bar (Chat, DMs, Usage,
Settings, More); from 900 px wide it switches to a sidebar layout.

How the link is reached (`ADMIN_UI_ACCESS`, a comma list — each route gets its own link):

| Mode             | Link                                                                                              |
| ---------------- | ------------------------------------------------------------------------------------------------- |
| `auto` (default) | `tailscale` if Tailscale is running, else `cloudflare` if possible, else `local`.                 |
| `tailscale`      | `https://<machine>.<tailnet>.ts.net:8443`, only for your devices signed in to Tailscale. Private. |
| `funnel`         | Tailscale Funnel: the same URL, public. Needs Funnel enabled for the tailnet.                     |
| `cloudflare`     | Cloudflare quick tunnel (`https://….trycloudflare.com`): free, no account, no open ports, public. |
| `lan`            | Same Wi-Fi only, plain HTTP via `<ip>.sslip.io`.                                                  |
| `local`          | `http://127.0.0.1:8787`, only on the computer that runs the bot. Always included.                 |

Use both with `ADMIN_UI_ACCESS=tailscale,cloudflare`. Tailscale runs `tailscale serve` (or `funnel`)
in the foreground, so the mapping disappears when the bot stops; `ADMIN_UI_TAILSCALE_PORT` changes
the HTTPS port (Funnel allows 443, 8443, 10000).

cloudflared does not have to be installed: with `CLOUDFLARED_RUNNER=auto` (default) the bot uses
the `cloudflared` binary if present, otherwise runs it in a throwaway Docker container
(`--rm --cap-drop ALL --security-opt no-new-privileges`), so nothing is installed system-wide.
`CLOUDFLARED_RUNNER=docker` forces the container. `ADMIN_UI_ENABLED=false` turns the panel off.

The panel shows group settings, DM access, DM provider/model overrides, DeepSeek thinking/effort
overrides, token usage, built-in tool toggles, MCP servers, scheduled jobs, health, logs and facts.
**Chat** talks to the bot directly (replies stream in). **Settings** changes the channels, the
default AI provider, the privacy level and allow/trust lists, the panel access modes, and API keys. Keys are write-only: the panel only shows whether a key is set. Everything
is saved to `.env`; API keys and privacy apply at once, while the provider, channels, access and the
Telegram token need a restart.

**Health** shows the circuit breakers. An external service (search, news, weather, GIFs, currency,
RSS hosts) or AI provider that keeps failing is paused and skipped instead of being waited on: 3
failures in a row pause it for 1 minute (doubling on each new trip, up to 15 minutes); a rejected
key or no credits (401/402/403) pauses it for 10 minutes. **Reset all** clears them.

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

**From chat (owner only):** point out a bug or ask the bot to improve itself. The `improve_own_code` tool rebuilds the dev worktree from the live checkout, lets the coding agent edit it, runs the same checks, then sends a summary and an _Apply and restart / Discard_ poll (Telegram: buttons). Nothing goes live until you pick Apply; then the live checkout is fast-forwarded and the bot restarts. The owner can also say "restart yourself" (`restart_bot`) or "sleep for 10 hours" (`sleep_bot`, or `!bot sleep 10h`; wake early with `!bot wake`). The bot can ask you to pick between options with `ask_choice` (WhatsApp poll, Telegram buttons, numbered list in web chat).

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
src/admin-ui/*              admin web panel (one-time WhatsApp login links, tunnel)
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
