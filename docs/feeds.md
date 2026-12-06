# Social & news feeds

Lets users follow people and sources (X, LinkedIn, Facebook, blogs, any RSS) and ask the bot
"what's new?" — or get pushed a message when someone posts. Every path has a free option.

## How each platform works

| Platform                                                  | Official read access                                | What wpbot uses (cost)                                       |
| --------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------ |
| LinkedIn                                                  | No API for reading other people's posts or the feed | `email` source: LinkedIn notification emails (free)          |
| Facebook / Instagram                                      | Graph API exposes no News Feed                      | `email` source: notification emails (free)                   |
| X                                                         | X API v2 is paid                                    | `x` source via self-hosted RSSHub (free) or the X API (paid) |
| Blogs, news, YouTube, Bluesky, Mastodon, Substack, RSSHub | RSS/Atom                                            | `rss` source (free)                                          |

Scraping logged-in LinkedIn/Facebook sessions breaks their terms and gets accounts banned, so it is
intentionally not supported. They already email you when people you follow post; the `email` source
reads those emails over IMAP (read-only) and turns them into feed items.

## User setup

### LinkedIn / Facebook / Instagram (free)

1. Turn on email notifications on the platform (`!feed guide linkedin` / `facebook` sends the steps).
   On LinkedIn, the 🔔 bell on a profile makes LinkedIn email you about all of that person's posts.
2. Create an app password for your mailbox (Gmail: 2-Step Verification, then
   https://myaccount.google.com/apppasswords).
3. In the owner DM send `!feed setup email`. The bot replies with a **one-time link**. Open it, enter
   your address and the app password.
4. The bot logs in read-only, saves `FEED_IMAP_*` to `.env`, follows every platform whose emails it
   finds in the last 30 days, and reports back in WhatsApp. `!feed detect` repeats the detection later.

### X (free)

1. Start RSSHub: `cp rsshub/.env.example rsshub/.env && docker compose -f rsshub/docker-compose.yml up -d`.
2. Set `RSSHUB_URL=http://127.0.0.1:1200` in `.env` (`npm run setup -- --set RSSHUB_URL=http://127.0.0.1:1200`) and restart.
3. Follow accounts: `!feed add x @name` or several at once: `!feed add x @a @b @c`.
4. Import everyone you follow: request your archive on X (Settings → Your account → Download an
   archive of your data), then send `!feed import x` and upload `data/following.js` on the one-time
   link. The archive only has numeric ids; each source gets its @name on its first check.
5. Optional: X Lists (`!feed add x https://x.com/i/lists/<id>`) need `TWITTER_AUTH_TOKEN` in
   `rsshub/.env` — the `auth_token` cookie of a **spare** X account (against X's terms; the account can be suspended).

User timelines work without any token: RSSHub reads what x.com shows logged-out visitors (latest
original posts). With `X_BEARER_TOKEN` set and no `RSSHUB_URL`, the paid X API is used instead, and
`!feed import x <username>` reads a following list live.

## One-time setup links

Secrets never go through WhatsApp, chat history or the LLM. `!feed setup email` and `!feed import x`
start a small HTTP server only while a link is active:

- 192-bit random token in the path, valid 10 minutes, consumed on successful submit, max 5 attempts.
- Strict headers: `no-store`, CSP without external sources, `no-referrer`, no framing.
- The server stops when the last link is used or expires.

Where the link points:

| Setting                           | Link                                        | Notes                                               |
| --------------------------------- | ------------------------------------------- | --------------------------------------------------- |
| default                           | `http://<LAN IP>:3311/s/<token>`            | Phone must be on the same Wi-Fi. Avoid public Wi-Fi |
| `FEED_SETUP_TUNNEL=cloudflared`   | `https://<random>.trycloudflare.com/...`    | Free HTTPS quick tunnel; needs `cloudflared`        |
| `FEED_SETUP_PUBLIC_URL=https://…` | your own reverse proxy to `FEED_SETUP_PORT` | Server binds to 127.0.0.1                           |
| no network interface              | `http://127.0.0.1:3311/...`                 | Open it on the bot's computer                       |

## Secret guard

Incoming WhatsApp messages that look like secrets (Google/Apple app passwords, `sk-…` API keys,
GitHub/Slack/AWS tokens, X bearer tokens, private keys, `password: …`) are dropped before they are
stored, logged or sent to the LLM (`src/security/secret-guard.js`). The bot replies with a warning
and points to `!feed setup email`; in groups where it is admin it also deletes the message.

## Data model (SQLite)

- `feed_sources` — one row per followed source per chat: kind, target, label, `notify` flag,
  frequency, schedule (`nextCheckAt`), `configJson` (cursor state such as X `sinceId` or IMAP `lastUid`), `lastError`.
- `feed_items` — normalized posts: author, title, url, summary, `publishedAt`, `fetchedAt`,
  `notifiedAt` (pushed to chat), `seenAt` (returned to the LLM). Unique on `(sourceId, externalId)`, so polling is idempotent.

`x` targets: `<username>`, `+<numeric id>` (from an archive import) or `list:<id>`.

## Flow

1. **Polling** — the scheduler checks due sources every minute (`src/bot/schedulers.js`), fetches new
   items and stores them. The first fetch of any source is stored silently so the chat is not flooded with backlog.
2. **Push** — sources with `notify` on send new items to the chat right away (max 5 per message).
3. **Pull** — the `get_feed_updates` tool refreshes up to 10 stale sources and returns recent items; the LLM summarizes
   "who posted what" with links. Daily digests reuse recurring tasks: "every day at 9 send me my feed digest".

## Interfaces

LLM tools (group `feeds`): `add_feed_source`, `import_x_following`, `feed_setup_guide`,
`list_feed_sources`, `read_mail` (read-only: list, search or open messages in the connected mailbox; owner DM only), `remove_feed_source`, `get_feed_updates`.

Commands:

```text
!feed list
!feed add rss <url> [label]
!feed add x @name [@name2 …]
!feed add x https://x.com/i/lists/<id>
!feed add email <linkedin|facebook|instagram|x|domain>
!feed setup email          one-time link to connect the mailbox (owner DM)
!feed detect               follow platforms found in the mailbox (owner DM)
!feed import x             one-time link to upload following.js from your X archive
!feed import x <username>  live following import (paid X API)
!feed guide <linkedin|facebook|instagram|x|email>
!feed remove <id>
!feed notify <id> on|off
!feed check                refresh now and show the last 24h
```

In groups only group admins can add/remove/import sources.

## Configuration

```env
RSSHUB_URL=                # free X: self-hosted RSSHub, e.g. http://127.0.0.1:1200
RSSHUB_ACCESS_KEY=         # if RSSHub has ACCESS_KEY set
X_BEARER_TOKEN=            # paid X API v2 (used when RSSHUB_URL is empty)
FEED_IMAP_HOST=imap.gmail.com   # written by "!feed setup email"
FEED_IMAP_PORT=993
FEED_IMAP_USER=you@gmail.com
FEED_IMAP_PASSWORD=        # app password, never your main password
FEED_IMAP_MAILBOX=INBOX
FEED_SETUP_PORT=3311
FEED_SETUP_LAN_HOST=sslip     # LAN links as <ip>.sslip.io so WhatsApp makes them tappable; ip | <hostname>
FEED_SETUP_TUNNEL=         # cloudflared for a free HTTPS link
FEED_SETUP_PUBLIC_URL=     # your own HTTPS proxy
```

## Limits & safety

- Min polling interval: 10 min (`rss`, `email`), 30 min (`x`). Imported X accounts poll every 180 min. Max 50 sources per chat.
- RSS fetch: http(s) only, private/loopback hosts rejected, 2 MB body cap, 15 s timeout.
  `RSSHUB_URL` and `X_API_URL` are trusted configuration and may be local.
- IMAP is opened read-only; mail is never marked, moved or deleted. Credentials stay in `.env` (mode 0600).
- `email` sources and mailbox setup only work in the owner's DM, because they read the owner's mailbox.
