# Infoishai agents

Runners for the Infoishai Agent System (docs/agent-system-spec.md). Separate from the Next.js app: own package.json, own dependencies, excluded from the app's tsconfig. Agents never touch the database; they call the admin API with an agent key.

## Agent 5: Outreach & CRM (Phase 1, reading only)

Reads replies in the mailboxes switched on for agents (INBOX and Junk/Spam, read-only: EXAMINE + BODY.PEEK, nothing is marked read, moved or deleted), matches each to a lead, brand contact or partner, and puts every intended change in the approval queue at /admin/outreach/approvals: status changes, Creator Database rows, partner links, opt-outs and reply drafts. **It never sends email.** `draft_only: true` in `outreach/config.yaml`; the runner refuses to start without it.

Files: `outreach/prompt.md` (system prompt), `outreach/config.yaml` (models, caps, budget, signatures), `outreach/run.ts` (the run). Every run reads `docs/playbook.md` and `docs/agent-admin-map.md` and writes one `agent_runs` row.

### Setup

1. Run `supabase/outreach_agents_migration.sql` in the Supabase SQL Editor.
2. /admin/outreach/team → Agents (super admin): add the `outreach` agent, then "New key". Copy the key (shown once).
3. /admin/outreach/mailboxes → Agents: switch on the mailboxes the agent reads.
4. `cp .env.example .env.local` and fill it in (key, Anthropic key, one `IMAP_PASSWORD_<ADDRESS>` per mailbox).
5. `npm install`

### Commands

```bash
npm run outreach:dry -- --since 2026-12-09 --until 2026-12-11   # dry run: reads, prints the plan, writes nothing
npm run outreach:dry -- --since 2026-12-09 --until 2026-12-11 --no-llm   # same, no model calls ($0)
npm run outreach                                                 # live run: approvals + agent_runs
npm run outreach:check                                           # pure tests: fee on top, needs-you flags, schema sizes
npm run outreach:schema-check                                    # sends each structured-output schema to the API once (~$0.02): run after changing agents/outreach/schemas.ts
npm run typecheck
```

Model input: the email text, up to `max_images_per_reply` images, up to `max_pdfs_per_reply` attached PDFs, and PDFs linked directly in the email (https, public host, `%PDF` file, at most `max_pdf_bytes`, 20 MB; media in one request stays under 28 MB); anything else unread is listed so the draft asks for the details. `outreach/rules.ts` holds the draft check, signature and merge rules; `outreach/schemas.ts` the model outputs.

Options: `--mailbox <address>` (one mailbox), `--limit <n>` (messages), `--start-from <YYYY-MM-DD>` (live run: a folder with no saved cursor starts at 00:00 PKT that day, and its cursor is saved even when nothing is new), `--list` (dry run: print each message's 8-character key, sender, subject, first lines, attachments and thread match, then stop; no model calls), `--pick <key,key,...>` (dry run: only those messages from the window). Dates are Pakistan time on the server receipt time: `--since 2026-12-09` starts at 00:00 PKT on 9 December, and `--until` is the first day not read. A live run reads new mail after the saved cursor (the first run: the last `first_run_days` days), at most `max_replies_per_run` (50) messages. A message that fails holds its folder's cursor back and is read again next run; every failure is sampled in `counts.error_samples` (10 at most: mailbox, folder, UID, lead, first 200 characters of the error, never the message text) and counted in `counts.error_causes`, which the briefing's Problems line groups. The same lasting error (not network, rate limit, timeout, an API outage, used-up API credit or a refused key) 3 runs in a row makes the message stuck: an urgent `question` goes to Approvals (dedupe `stuck:<uid key>`, with the message and the error) and the cursor moves past it (`nextFailure()` in outreach/rules.ts, failures carried in the run's cursor). The vetting block is read in its own call, only for messages with images or PDFs: inside the extract schema it made the grammar too large for the API (every extract failed from 28 Dec 2026).

### Cost

Classify with Haiku 5.5, extract and draft with Sonnet 5.5 (config.yaml `models`). The system prompt, playbook and admin map are cached. Token use and the estimated cost go in `agent_runs.counts` / `cost_usd`; the Approvals page shows month to date against `budget.monthly_usd` ($50). At 90% the agent skips non-urgent work; reading, brand alerts and opt-outs never pause.

From supabase/cost_ledger_migration.sql every model call of a live run reserves in the cost ledger first (outreach lane, $12) and settles after with the real usage. A full outreach lane: brand replies use the high-value reserve, reply classification uses the $4 contingency (after supabase/cost_contingency_migration.sql). With both used up, the keyword check still catches "stop" replies and every reply it could not classify goes to Approvals at opt-out priority ("check for an opt-out"). No opt-out is skipped for budget. Agent 7's headline call is on the ledger too; refused, the briefing goes out with plain lines.

### Queue caps

At the start of a run the agent reads `GET /approvals/queue`. With 15 creator replies or 25 approvals waiting it drafts no creator replies (`counts.queue_paused_drafts`), and a 409 `queue_full` from the approvals POST is counted (`counts.approvals_queue_full`), not an error. Status changes, Database updates, opt-outs and brand replies always go in. A creator reply not drafted is saved to the pending drafts list (mailbox, folder, UID, Message-ID; never the text); when the queue has room the next run reads those messages again and drafts them oldest first, before new mail, and one waiting 7+ days is drafted anyway as a late reply. If the save fails (for example before supabase/approval_queue_migration.sql), the cursor is held back so the message is read again. Rules: src/lib/queue/rules.ts (copied into the image).

### Railway

Five services from this repo, all built from `agents/Dockerfile`. **Leave Root Directory empty** (the repo root): the image copies `docs/playbook.md`, `docs/agent-admin-map.md`, `src/lib/outreach/database.ts` and `src/lib/seo/{limits,values,measure,technical}.ts` from outside `agents/`. Each service points at its own config file, because a config file overrides the dashboard's start command and cron:

| Service | Config file | Start command | Cron (UTC) |
|---|---|---|---|
| agent-outreach | `agents/railway.json` | `sh -c "npm run outreach; npm run briefing:alerts"` | `0 1,7,13,19 * * *` (06:00, 12:00, 18:00, 00:00 PKT) |
| agent-briefing | `agents/railway.briefing.json` | `npm run briefing` | `0,15 16 * * *` (21:00 and 21:15 PKT, see Cuto handover below) |
| agent-seo | `agents/railway.seo.json` | `npm run seo` | `0 1 * * 1,4` (Monday and Thursday 06:00 PKT) |
| agent-posting | `agents/railway.posting.json` | `npm run posting` | `0 13 * * 0` (Sunday 18:00 PKT) |
| agent-posting-redo | `agents/railway.posting-redo.json` | `npm run posting:redo` | `0 13 * * 1-6` (18:00 PKT, Monday to Saturday) |

The alerts run straight after each Agent 5 run, in the same job; `;` runs them even when Agent 5 fails. Each script reads only its own key.

Env vars (set in Railway, never in the image; names from `.env.example`):

- agent-outreach: `INFOISHAI_API_URL` (`https://infoishai.com`; the default is localhost), `AGENT_OUTREACH_KEY`, `ANTHROPIC_API_KEY`, `IMAP_HOST`, `IMAP_PORT`, one `IMAP_PASSWORD_<ADDRESS>` per mailbox switched on for agents (Mailboxes tab, "Agents" card); for the alerts step `AGENT_BRIEFING_KEY`, `BRIEFING_RECIPIENT`, `RESEND_API_KEY`.
- agent-briefing: `INFOISHAI_API_URL`, `AGENT_BRIEFING_KEY`, `ANTHROPIC_API_KEY`, `BRIEFING_RECIPIENT`, `RESEND_API_KEY`.
- agent-posting and agent-posting-redo: `INFOISHAI_API_URL`, `AGENT_POSTING_KEY`, `ANTHROPIC_API_KEY`.
- agent-seo: `INFOISHAI_API_URL`, `SEO_AGENT_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_SERVICE_ACCOUNT_JSON` and / or `GOOGLE_OAUTH_CLIENT_ID` + `GOOGLE_OAUTH_CLIENT_SECRET` + `GOOGLE_OAUTH_REFRESH_TOKEN`, `GSC_PROPERTY`, `GA4_PROPERTY_ID` (see Agent 2 below).

Email goes through the Resend HTTPS API, never SMTP: Railway Hobby blocks outbound SMTP (ports 25, 465, 587). Each send times out after 15 s (`email.send_timeout_ms`), so a stuck send fails the run instead of hanging the job.

Agent 5 stays draft-only: `draft_only: true` lives in `outreach/config.yaml` inside the image, no env var changes it, and its key has no send or lead-write scope. A mailbox switched on later needs its password added to agent-outreach, else it is skipped with "no password" in the run's counts.

## Agent 7: Daily briefing and alerts

Read-only: its key has `briefing:read` and `runs:write` only. It reads one summary route (`/api/admin/outreach/briefing`) and never writes CRM data or approvals. It emails Faizan only: `BRIEFING_RECIPIENT`, from alerts@getinfoishai.com (`briefing/config.yaml` `email`, sent through Resend with `RESEND_API_KEY`; getinfoishai.com must be verified in Resend), through `lib/mailer.ts`, which takes no recipient argument and refuses to start without exactly one valid personal address.

```bash
npm run briefing:dry                       # print today's briefing (PKT), send nothing, record nothing
npm run briefing:dry -- --date 2026-12-11  # another day
npm run briefing:dry -- --no-llm           # no model call ($0)
npm run briefing:dry -- --retention        # also print the retention job dry run (never emailed)
npm run briefing                           # send it (Railway cron 0,15 16 * * * UTC = 21:00 and 21:15 PKT)
npm run briefing -- --slot fallback        # the 21:15 check instead of the clock (main = 21:00)
npm run briefing:alerts                    # email new brand replies / opt-outs since the last alerts run
npm run briefing:check                     # pure tests: recipient lock, section order, alert subjects
```

Dry runs that call the model are recorded in agent_runs (`counts.dry_run`), so month-to-date cost includes them; they never save a cursor.

Sections (spec order): Needs you now, Deals, Today's numbers, Notable replies (max 5), Problems, Tomorrow, then month-to-date API cost against the budget. Code writes every number, list and link; Haiku writes only the headline and the notable-reply lines.

Cuto handover: Cuto (agent `cuto`, its own key) fetches its briefing from `/api/admin/outreach/briefing/cuto`, and every fetch is logged. A super admin hands the briefing over on `/admin/outreach/cuto` after 5 matching days in a row (contract: docs/cuto-schema.md, schema 1.1); it is never automatic. Before the handover the 21:00 run sends the briefing and the 21:15 run sends it only when 21:00 did not. After it the 21:00 run sends nothing, and the 21:15 run sends the full briefing as a "Fallback briefing" unless Cuto confirmed delivery: its live report for today, linked to a good fetch of today's packet, not stale at delivery, delivered by 21:15. A fetch alone never counts. That fallback stays for good, and alerts never move (`briefing/slot.ts`, tested by `briefing:check`).

Alerts: run straight after each Agent 5 run (`npm run outreach; npm run briefing:alerts`). The first run only saves a starting point. One email per sender: `[Infoishai] Brand replied: <name>` or `[Infoishai] Opt-out: <name>`; more than `max_alerts_per_run` senders, or the daily limit near, become one summary email. The sender's own limit is `email.max_emails_per_day` (one slot always kept for the 21:00 briefing). Agent 5 never reads this mailbox (`reserved_mailboxes`). Contract, payment and account-warning alerts wait until the CRM records those events.

## Agent 2: SEO

Reads Search Console, GA4 and competitors' public sitemaps / RSS (robots.txt obeyed, user agent `InfoishaiSEOBot`), and adds items to Approvals: a weekly report, Tier 1 proposals (title, description, FAQ block, internal links block), refresh and page ideas, blog briefs, tasks for you, and a monthly before / after measurement. **It never changes the site:** Tier 1 goes live only when an admin approves it, a brief only becomes a post through the writing task, and only a super admin publishes (SEO, Drafts). Its key has no write scope outside `/api/admin/seo` proposals and ingest. Hard limits live in `src/lib/seo/limits.ts` and the API; `seo/config.yaml` can only be stricter.

Files: `seo/prompt.md`, `seo/config.yaml` (models, budget, detection), `seo/run.ts`, `seo/rules.ts` (pure rules), `seo/google.ts` (Search Console + GA4), `seo/fetchers.ts` (sitemaps, RSS, trends, robots.txt), `seo/model.ts` (Messages, Batch API, web search). Every run reads the active research seed from the API and `docs/agent-admin-map.md`.

```bash
npm run seo:dry -- --measure   # Monday run now: reads Google and the API, prints findings; no writes, no model calls, no run row
npm run seo:dry -- --plan      # Thursday run now, same
npm run seo                    # by the Karachi weekday (Monday measure, Thursday plan, else nothing)
npm run seo -- --measure       # a live Monday run today
npm run seo -- --technical     # technical checks only, after a deploy ($0, no Google); seo:dry -- --technical prints them
npm run seo:check              # pure tests: detection, robots.txt, sitemaps, measurement, budget
```

- **Monday (measure):** Search Console one day per request (query x page x country; 90 days on the first run, the last 2 days pulled again), GA4 per day (landing page x source x medium, `signup_complete` by `user_type`), the 28-day before / after check of changes 31+ days old (a monthly measurement item), findings in code (positions 5 to 20, low CTR for the position, queries split across our pages, pages losing clicks), Haiku triage, Sonnet proposals through the Batch API (half price; it waits up to 45 minutes, the next run posts the rest, or `npm run seo:collect` now: posts the pending batch only, waits up to `--wait=<minutes>` (default 10), recorded with `counts.mode = collect`, never a gate run; while a batch is pending a Monday run makes no new one), then the weekly report.
- **Refusals:** every item refused or dropped is in `counts.refusals` (stage: `api` with the API's error code, `tier1_values` = `checkTier1Values()`, `batch_result`, `brief_check`, `scored_down`; kind, path, reason) and on /admin/seo/shadow "Refused or dropped" for the last 10 runs, next to any batch waiting to be collected. The weekly report's Notes list them too.
- **Thursday (plan):** each competitor's sitemap / RSS (the first check is the baseline), Haiku picks relevant new pages, web search on at most 5 of them a run and 20 a month (limited to that competitor's domain), Google Trending Now RSS for US, GB, IN, PK filtered to AI / tech, then Sonnet writes up to 3 briefs, up to 2 page candidates (under 10 verified creators becomes a "recruit creators" task), tasks and Tier 3 notes.
- **Cost:** an estimate of $1 to $3 a month at today's traffic (Batch API and caching keep it low). Its own cap is $8 a month and it stops calling models at 90% of the shared $50 (data is still pulled and the report still goes out). `counts.budget_usd` stays the shared budget; its own cap is `counts.seo_budget_usd`. From supabase/cost_ledger_migration.sql every paid step (triage, the Batch job, a Tier 1 fix, relevance, each web search, the plan) reserves its worst case in the cost ledger's SEO lane first and settles after with the real usage; a step the ledger refuses waits (`counts.deferred`). Prices come from src/lib/costs/prices.ts, never from config.

### Agent 2: Google setup (one service account, read-only)

1. Google Cloud console: pick or create a project. APIs and Services, Library: enable **Google Search Console API** and **Google Analytics Data API**.
2. IAM and Admin, Service accounts, Create: name it `infoishai-seo-agent`. Grant it no project roles.
3. Open the account, Keys, Add key, JSON. The downloaded file is `GOOGLE_SERVICE_ACCOUNT_JSON` (paste the whole file). If key creation is blocked, your organisation policy `iam.disableServiceAccountKeyCreation` is on for the project: allow it for this project only.
4. Search Console, Settings, Users and permissions, Add user: the service account's email (`...@<project>.iam.gserviceaccount.com`), permission **Restricted**. `GSC_PROPERTY` is the property exactly as listed: `sc-domain:infoishai.com` for a Domain property, `https://infoishai.com/` for a URL-prefix one.
5. GA4, Admin, Property access management, add the same email with the **Viewer** role. `GA4_PROPERTY_ID` is the number under Admin, Property details (not `G-Y97NRDZSBB`).
6. GA4, Admin, Custom definitions, Create custom dimension: name `User type`, scope Event, event parameter `user_type`. Until it exists (and for 24 to 48 hours after), signups count as "other" and the report says so.
7. /admin/outreach/team, Agents (super admin): add `seo` and make a key (`SEO_AGENT_KEY`); add `writer` and make a key for the scheduled writing task (`WRITER_AGENT_KEY`, docs/seo-writer-prompt.md). Never an admin token.
8. Railway: a third service from this repo, Root Directory empty, config file `agents/railway.seo.json`, env vars `INFOISHAI_API_URL`, `SEO_AGENT_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_SERVICE_ACCOUNT_JSON`, `GSC_PROPERTY`, `GA4_PROPERTY_ID`.
9. First, locally with `agents/.env.local`: `npm run seo:dry -- --measure` (checks Google access, costs nothing). Then the cron takes over.

### Agent 2: Google OAuth fallback

Google sometimes refuses to add a new service account to Search Console or GA4 ("email not found"). Then the runner uses an OAuth refresh token for a person who already has access. Order: the service account when `GOOGLE_SERVICE_ACCOUNT_JSON` is set; OAuth when it is empty, its token request fails, or Google answers 401 / 403 for it (the switch is logged and holds for the rest of the run; `counts.google_auth` says which one the run ended on). Scopes `webmasters.readonly` and `analytics.readonly` only: the runner checks the token's scopes once per run and stops on anything more.

1. Google Cloud console, the project with the two APIs enabled (step 1 above). APIs and Services, **OAuth consent screen** (Google Auth Platform): User type **External**, app name `Infoishai SEO agent`, your support and developer email. Data access: add `.../auth/webmasters.readonly` and `.../auth/analytics.readonly` only. Audience: **Publish app** (Production). An app left in Testing expires refresh tokens after 7 days. The app stays unverified, which is fine for your own account (up to 100 users): the consent screen shows "Google hasn't verified this app", click Advanced, then continue.
2. **Clients**, Create client, Application type **Desktop app**, name `seo-agent-local`. Copy the client ID and secret into `agents/.env.local` as `GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET` (a Desktop client needs no redirect URI: the script listens on 127.0.0.1).
3. `cd agents && node scripts/google-oauth.mjs`. Sign in with the Google account that is an owner / user on the Search Console property and has at least Viewer on the GA4 property, tick both boxes. The terminal prints the refresh token once; nothing is written to a file. Put it in `GOOGLE_OAUTH_REFRESH_TOKEN` (Railway, and `agents/.env.local` if you run locally).
4. Railway agent-seo: add `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REFRESH_TOKEN`; keep or empty `GOOGLE_SERVICE_ACCOUNT_JSON`. Then `npm run seo:dry -- --measure`.
5. A token stops working when you remove the app at myaccount.google.com/permissions, when it goes unused for 6 months, or when the app is back in Testing (7 days). The run then fails with "Google OAuth refresh failed": run step 3 again and replace the Railway value.

## Agent 1: Posting (drafts only)

Drafts LinkedIn posts for Faizan's profile (4 a week) and the Infoishai company page (2 a week) into Approvals as `post_draft` items, each with the channel, a suggested day and time (PKT), the text and the facts it used. **It never posts.** Faizan approves (or edits, sends back, rejects), copies the text, posts it on LinkedIn and marks it posted with the URL on /admin/posts. `draft_only: true` in `posting/config.yaml` (the config refuses anything else); the key has no other write scope.

Files: `posting/prompt.md`, `posting/config.yaml`, `posting/run.ts`, `posting/rules.ts` (prompts, skips), `posting/schemas.ts`, `posting/check.ts`. Every run reads `docs/posting-voice.md` (the voice, Faizan edits it), `docs/playbook.md` and `docs/agent-admin-map.md`. The writing checks live in `src/lib/posts/rules.ts`, shared with the app (the image copies it).

### Setup

1. Run `supabase/posting_agent_migration.sql` in the Supabase SQL Editor (after the SEO blog migration and the cost contingency migration).
2. /admin/outreach/team → Agents (super admin): add the `posting` agent, then "New key" (scopes `posts:draft`, `approvals:write`, `runs:write`). Copy the key (shown once) to `AGENT_POSTING_KEY`.
3. /admin/posts/inputs: weekly notes, shipped features ticked public with their public wording. /admin/posts/names (super admin): names approved to use. /admin/posts: the Product Hunt launch date when it is fixed.
4. Optional, on Vercel: `POSTING_GITHUB_TOKEN` (fine-grained, read-only, contents:read, this repo only) and `POSTING_GITHUB_REPO`, for "Read from GitHub" on the inputs page. Nothing from GitHub reaches the model until a person ticks it public and rewords it.

### Commands

```bash
npm run posting:dry                     # the weekly run, prints drafts, saves nothing (model calls are recorded as a dry run)
npm run posting:dry -- --week 2027-01-04
npm run posting                         # weekly: pending redos first, then next week's drafts
npm run posting:redo                    # redos only; none waiting = no model call, the run is logged with skipped: no_redos
npm run posting:check                   # pure tests (no network)
```

### Rules

- Facts only from `GET /api/admin/posts/context`: live counts, shipped features ticked public, SEO posts published in the last 14 days, the weekly notes, the two approved pricing lines, the launch date and the approved names. Every draft cites the fact ids it used; the API refuses an id it did not give.
- Each draft passes the code checks (banned words from the playbook, no dashes, pricing, links, hashtags, emoji, length), then a Haiku fact check (claims no fact supports). One rewrite with every problem; still refused = no draft and one `question` in Approvals for that slot. The API runs the code checks again and adds the "approved to name" check (name lists stay on the server); approving re-checks both.
- Queue: at 6 pending post drafts the API answers `queue_full` and the run stops (`skipped: queue_full`). Post drafts never count toward the shared 25.
- Cost: Sonnet 5.5 drafts, Haiku 5.5 checks. Every call reserves in the cost ledger's `posting` lane ($2 a month) first; a refusal stops the run (`counts.deferred`), the rest waits for the next run. The system prompt (prompt, voice, playbook, admin map, about 16,000 tokens) is cached within a run. A weekly run of 6 drafts costs roughly $0.15 to $0.30, a redo day about $0.05 to $0.10, so a month stays well under $2.

## The sender (PC, not Railway)

Sends outreach email in approve-each mode through each mailbox's Hostinger SMTP (port 587, STARTTLS). It runs on Faizan's Windows PC from Task Scheduler every 10 minutes (`sender/run-sender.cmd`), because Railway Hobby blocks SMTP. The setup, step by step: docs/sending-domains.md.

Files: `sender/run.ts`, `sender/rules.ts` (pure), `sender/check.ts`, `sender/config.yaml`, `sender/prompt.md` (the fit check's category prompt). nodemailer is pinned at 10.6.11.

One pass:

1. Reports what a crashed pass left in `sender/.journal.json` (SMTP accepted = sent; no SMTP answer = "not sure it went", never resent).
2. `POST /sending/plan`: the app drafts the next emails into Approvals (fixed templates, the first line from a stored signal; no model).
3. `POST /sending/claim`: the approved emails due now (every rule is checked there: mode, pause, bounce gate, DNC, fingerprints, window, one company contact at a time, caps, spacing, away mode). Each is sent, copied to the mailbox's Sent folder (IMAP APPEND, so Agent 5 threads the reply) and reported (`POST /sending/sends/<id>/result`): sent / retry (4xx, nothing went) / failed / rejected (5xx at RCPT TO: a bounce, the email goes on the DNC list) / unknown.
4. The homepage fit check (with `FIT_AGENT_KEY`, when the switch on the Sending page is on): `GET /sending/fit/next`, robots.txt obeyed, one page every 5 seconds, 4 a pass, 40 a day (the app counts). Haiku picks the category; the product line is the page's own meta description, og:description, h1 or title. `POST /sending/fit/results`. Model calls reserve in the `discovery` lane.

```bash
npm run sender:dry     # status and the fit list only: sends nothing, writes nothing
npm run sender         # one pass
npm run sender:fit     # the fit check only
npm run sender:check   # pure tests (no network)
```

Env vars (`agents/.env.local` on the PC): `INFOISHAI_API_URL`, `SENDER_AGENT_KEY`, one `SMTP_PASSWORD_<ADDRESS>` (or `IMAP_PASSWORD_<ADDRESS>`) per sending mailbox; for the fit check `FIT_AGENT_KEY` and `ANTHROPIC_API_KEY`.
