# EranTerm users chat — plan and estimate

Date: 2026-12-29. Status: proposal, nothing built.

## 1. Decision to make first

On 2026-11-24 EranTerm was set to have **no central backend**. Chat between users needs one: someone must find the other user, hold the invite, and keep messages while the receiver is offline.

| Option | Running cost | Extra tokens | Verdict |
|---|---|---|---|
| **Supabase** (Postgres + row-level security + Realtime) | $0, then $25/month | baseline | **Recommended**: auth, access rules and push come ready |
| Cloudflare Workers + Durable Objects | about $5/month | about 20% more | Cheaper, but auth, invites and delivery are ours to write |
| Google Drive files only, no server | $0 | 25% more or higher | Not recommended: polling, broader Drive permission, clumsy invites |

To keep the current privacy promise ("we do not receive, store or see your servers"), **all content is end-to-end encrypted**. The server sees who talks to whom, when, and message sizes. It cannot read content.

## 2. Scope

In:
- Registered users = signed in with Google (already built) and chat switched on.
- Invite by email; the receiver accepts or declines; block and remove.
- 1:1 chat with history, offline delivery, unread count, desktop notification.
- Send EranTerm items only (no arbitrary files).
- Configuration sharing: a one-time copy.
- Shared environments: a live, multi-user environment with roles.

Out (add when asked for): group chat, voice or video, arbitrary file transfer, mobile or web client, sharing passwords or SSH keys.

**Assumption to confirm:** "application (only) files" means files EranTerm itself produces (server export, scripts, deployments, application definitions), not installers or any other file.

## 3. Design

**Sign-in.** Reuse `cloud.js`: the Google ID token it already receives is exchanged for a Supabase session. Off by default; nothing is sent until the user turns chat on.

**Tables.** `profiles` (user, email, public key) · `contacts` (from, to, pending / accepted / blocked) · `messages` (from, to, type, ciphertext, time) · `shared_envs` · `env_members` (role: owner / editor / viewer, wrapped key) · `env_items` (kind, ciphertext, version).

Row-level security is the authorization: a message can be inserted only between accepted contacts; environment rows are visible only to members.

**Invites.** The sender always sees "invite sent", registered or not, so emails cannot be probed. Rate-limited. An unregistered person sees the invite after they sign up (no email is sent by us).

**Encryption.** Node `crypto` only: X25519 key pair per user, AES-256-GCM per message, one key per shared environment (re-keyed when a member is removed). The private key is stored with `safeStorage` and backed up to the user's own Drive app folder, so a second computer works. Each contact shows a key fingerprint, and a changed key raises a warning.

**Files and configuration sharing** are one mechanism: a typed, encrypted attachment (JSON, 1 MB cap) in a chat message. No file storage service is needed. Existing exporters are reused (`serverexport.js` already strips all logins).

**Receiving is a security boundary.** Scripts, deployments and application checks contain commands that run on your servers. So an import:
- validates the content against the allowed fields,
- shows every command before import,
- never runs anything, and imported application checks stay **disabled** until reviewed.

**Shared environments.** The read side of the parked team feature (`mergeTeam`, `splitServer`, the built-in Team environment) is reused and widened from one team to many environments. Each person keeps their own login, star and alerts. Conflicts: the item version must match, otherwise reload and retry. This **replaces the planned Drive-based team (phase 2)**; do not build both.

## 4. Effort (Claude usage)

Built with Claude Code. The unit is tokens and their cost, calibrated on this repo's own history.

**Baseline** (local Claude Code transcripts, 2026-11-12 to 2026-12-29: 86 sessions, about 28,600 lines added):

| Per 1,000 lines added | |
|---|---|
| Output tokens | about 126,000 |
| Cache read tokens | about 31.5 million |
| Cache write tokens | about 620,000 |
| Cost at list price | about $11 |

Chat is new backend and security code that needs testing with two accounts, so the estimate uses **1.5 times** the baseline. The 1.5 and the line counts are my judgement, not measurements.

| # | Phase | Lines | Total tokens | Output tokens | Cost |
|---|---|---|---|---|---|
| 0 | Backend: schema, access rules, tests, sign-in bridge | 600 | 29M | 115K | $10 |
| 1 | Contacts: invite, accept, decline, block | 600 | 29M | 115K | $10 |
| 2 | Encryption: keys, backup, fingerprints | 500 | 24M | 95K | $8 |
| 3 | Chat: realtime, history, offline, notifications | 1,400 | 68M | 265K | $23 |
| 4 | Items: send, preview, safe import | 700 | 34M | 130K | $12 |
| 5 | Shared environments | 1,800 | 87M | 340K | $30 |
| 6 | Release: hardening, account deletion, privacy, manual | 600 | 29M | 115K | $10 |
| | **Total** | **6,200** | **about 300M** | **about 1.2M** | **about $100** |

About 97% of the tokens are cache reads, which are the cheapest kind.

## 5. Cost

### Claude usage (one time)

| Release | Phases | Tokens | Expected | Range |
|---|---|---|---|---|
| R1 chat | 0 to 3, part of 6 | 164M | $56 | $40 to $110 |
| R2 items | 4, part of 6 | 39M | $13 | $9 to $26 |
| R3 shared environments | 5, rest of 6 | 97M | $33 | $23 to $65 |
| **Total** | | **300M** | **$102** | **$70 to $200** |

The same tokens by model: Sonnet 5.6 only about $65, Opus 5.6 only about $130. The expected column keeps your past mix (mostly Opus).

### Against your plan

Enterprise plan with a **$300 monthly usage-credit limit**. On 2026-12-29, $258.11 was used (86%), leaving **$41.89**.

- R1 does not fit in what is left of this month. Start it after the limit resets.
- The whole feature (about $100) is about a third of one month's limit, if your other work leaves that much free. December so far used $258.

Cross-check: the transcripts give $212 for December across all projects, against $258 billed by the app, so real bills may run about 20% above this table.

### Running (monthly, not Claude)

| Active users | Supabase plan | Per month | Per year |
|---|---|---|---|
| up to about 150 online at once | Free | $0 | $0 |
| up to 500 online at once | Pro | $25 | $300 |
| about 1,000 online at once | Pro + 1 connection package | $35 | $420 |

Assumes about 50 messages per user per day, text and small JSON only, and 90-day message retention. Free includes 200 peak connections and 2 million realtime messages a month; Pro includes 500 and 5 million, then $10 per 1,000 connections and $2.50 per million messages. Free projects can be paused when idle, so use Pro once real users depend on it.

Sources: [Claude pricing](https://platform.claude.com/docs/en/about-claude/pricing), [Supabase pricing](https://supabase.com/pricing), [Realtime pricing](https://supabase.com/docs/guides/realtime/pricing).

## 6. Risks

| Risk | Handling |
|---|---|
| Shared commands used to attack a colleague | Contacts only, preview, never auto-run, checks disabled |
| Server swaps a public key | Fingerprints and key-change warning |
| Lost private key | Drive backup; otherwise old history is unreadable, new messages work |
| A removed member keeps what they already received | Cannot be undone; re-key stops future access only |
| Corporate networks block the service | Test from the work network during phase 0 |
| Company policy on moving server details through a third party | Check before release, even with encryption |
| New data held about people (emails, contact graph) | Account deletion, retention limit, updated privacy policy |

## 7. Open questions

1. Is a hosted backend acceptable (reverses the 2026-11-24 decision)?
2. Is the "application files" assumption in section 2 right?
3. Should shared environments replace the Drive-based team, as proposed?
