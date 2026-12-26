# Agent admin map (Phase 1)

Every route, table, field and status Agent 5 (Outreach & CRM), Agent 7 (daily briefing, scope `briefing:read` + `runs:write` only, never writes CRM data or approvals) and Agent 2 (SEO, and the blog writer; see the last section) use. Every agent run reads this file together with docs/playbook.md. When a route or field changes, update this file in the same change (master prompt rule 11).

Phase 1 is reading only. The agent never sends email and never changes CRM data itself: it reads, then puts every intended change in the approval queue. A person approves it, and the change runs as that person through the same SQL functions the team uses.

## How the agent signs in

- One service account per agent: `users.role = 'agent'`, email `<agent>@agents.invalid` (outreach@agents.invalid), user_type `admin`, no profile, a random password nobody knows. It never signs in: `/api/auth/login`, `/admin/login` and forgot-password refuse it.
- It calls the admin API with an agent key: `Authorization: Bearer iak_<8 hex>_<secret>`. Super admins make and revoke keys on the Team page ("Agents"). The key is shown once; only its SHA-256 hash is stored (`agent_keys.key_hash`).
- `src/middleware.ts` checks every request with a key, live: the key exists and is not revoked, the account is active, not deleted and still has role `agent`, and the key's scopes allow this method and path. Otherwise 401 (bad / revoked key, account off) or 403 (scope). Keys work only under `/api/admin/outreach/*` and `/api/admin/seo/*`.
- Base URL: `INFOISHAI_API_URL` (default `http://localhost:3000`); all paths below are under `/api/admin/outreach`.

## Scopes and routes

| Scope | Method and path | Used for |
|---|---|---|
| `mailboxes:read` | GET `/mailboxes` | Which mailboxes to read (`is_active` and `agent_enabled`), our own addresses |
| `match:read` | GET `/check-duplicate?type=creator&email=` | Match a sender email to a creator, brand contact or partner |
| `match:read` | GET `/check-duplicate?type=brand&domain=` | Match a sender's company domain to a brand |
| `leads:read` | GET `/leads/creators/C-0123`, GET `/leads/brands/B-0123` | The lead, its DNC flag and last 50 activity rows (subjects of our sends); creators also `on_infoishai` (their infoishai.com/creators username when the lead's email or an alternate email has a public profile, else null), which picks the marketplace fee line |
| `leads:read` | GET `/leads/brands/B-0123/contacts` | The brand's contacts and their statuses |
| `leads:read` | GET `/leads/creators/C-0123/managers` | Who manages a creator ("Managed by") |
| `leads:read` | GET `/leads/creators`, GET `/leads/brands` | Lead lists (filters as in the tables) |
| `partners:read` | GET `/partners?q=`, GET `/partners/check`, GET `/partners/P-0001` | Find an existing partner before proposing a new one |
| `database:read` | GET `/database/creators/C-0123` | A creator's Database entry and rates |
| `approvals:write` | POST `/approvals` | Add an item to the queue |
| `approvals:read` | GET `/approvals?status=edited\|rejected\|redo&since=` | The agent's own decided items (feedback, redo) |
| `runs:write` | POST `/agent-runs`, PATCH `/agent-runs/<id>`, GET `/agent-runs/latest`, GET `/agent-runs/usage` | Every agent (writer, seo_research and cuto too, for keys made from v4.1 on). Start / finish a run, the saved cursor, month-to-date cost. A dry run that called the model is recorded too (POST with `dry_run: true`, kept as `counts.dry_run`): its cost counts toward the month, but it never saves a cursor, `/agent-runs/latest` skips it, and the briefing does not count it as the agent running |
| `briefing:read` | GET `/briefing?date=YYYY-MM-DD` | Agent 7 only. The day's facts (Karachi day): pending approvals by type and priority (top 25 items), open questions, new learnings, YouTube API rows not cleared, split into past 28 days (`overdue_*`) and reaching 28 days within 2 days (`yt_due=1` filter on the creator / brand tables covers both), live brand conversations (`replied`, `call_booked`) with owner and follow-up date, the day's counts (leads added, sends, replies, opt-outs, bounces, not interested, Creator Database adds with rates), 7-day reply rate, Agent 5's items per sender (notable replies), agent runs of the last 24 h with errors and mailbox errors, each agent's latest run, follow-ups due tomorrow, month-to-date cost, `briefing_emails_today`. From schema 17 also `retention`: mode (`counting only` / `live` / `live after the first manual run`), the last cron or manual run (paused + reasons, refreshed, cleared, soft-deleted, hard-deleted, quota), from schema 20 `carry_over` and `deleted_backlog` (`waiting` = rows soft-deleted 30+ days ago left after the latest run, `removed_today` = deleted for good by live runs this Karachi day; hard deletes go 100 a run and never pause, a pause holds back only the 12-month soft deletes), YouTube refresh failing (no good refresh in 25+ days, `failing_creators` / `failing_brands`, `yt_failing=1` filter; brands with no example video to look up are left out and counted under unresolvable; their YouTube API fields clear at 30 days), not-found streaks, failing / unresolvable refreshes, and leads reaching 12 months without contact within 30 days (`retention_due=1` filter), with `due_soon.partners` for partners not `active` / `paused` (`retention_due=1` on the Partners page). `&retention=1` adds a DRY RUN of the retention job (trigger `dry`, never live): its counts, YouTube refresh plan, hard-delete backlog, mode, the YouTube clear backlog (`backlog.clears`: by reason, leads per field, stale raw videos) and the fields a clear can empty; `&youtube=1` also asks the YouTube API (quota only, nothing written; it counts toward the 2,000 units a day all runs share, `youtube.skipped: 'daily_cap'` past it; `youtube.paid_promotion` gives the paid-promotion flag and sponsor-wording counts) |
| `cuto:briefing` | GET `/briefing/cuto?date=YYYY-MM-DD` | Cuto only. Its daily briefing, schema 1.0; every fetch is logged (see Cuto below) |
| `cuto:briefing` | POST `/briefing/cuto/report` | Cuto only. What it delivered, compared with the facts saved at its fetch |
| `briefing:read` | GET `/briefing/alerts?since=<ISO>` | Agent 7 only. Agent 5's new `urgent` brand items (lead type brand, or no lead) and `opt_out` items after `since`, oldest first, plus `briefing_emails_today` |
| `learnings:write` | POST `/learnings` | Save a lesson from an edited, rejected or redone item |

An agent reads every lead and partner (no owner filter), never writes a lead, and gets 403 on every other admin route.

## Matching a reply

`check-duplicate` returns `{duplicates: [...], dnc: [...]}`. Each duplicate: `key_type`, `key_value`, `lead_type` (`creator`, `brand`, `partner`), `lead_id`, `owner_name`, `status`, `deleted`, `contact_id` (a brand contact's email), `contact_removed`, `removed`. Skip deleted leads, removed contacts and `removed` (purged) keys.

Order: the Reply-To and From address as an email key (one email exists once across creators, brands, brand contacts and partners), then the thread (below), then the sender's domain as a brand domain, never for free-mail domains (`generic_email_domains` in config.yaml). A bounce matches on the failed recipient in the bounce text.

Thread match (the sender's address is not in the CRM): the CRM does not store the Message-IDs we send, so the runner looks in the same mailbox's Sent folder (read-only) for the message this one answers: by In-Reply-To and References (newest first), else by the same subject without Re:/Fwd: (8+ characters, sent before the reply arrived). The To and Cc of that sent message are matched as email keys. `context.match_via` records how (`email <x>`, `thread (in_reply_to) <x>`, `thread (subject) <x>`, `domain <x>`); the card shows "Matched by thread" or "Matched by company domain".

## Statuses

- Creator leads: `found → contacted → followed_up → replied → signed_up`; end states `not_interested`, `no_reply`, `bounced`, `opted_out`.
- Brand leads: `found → contacted → followed_up → replied → call_booked → won`; same end states.
- Brand contacts: `found`, `contacted`, `followed_up`, `replied`, `bounced`, `opted_out`, `not_interested`, `no_reply`. The brand's status follows its furthest-along contact.
- Brand contact role tag (`role_tag`, after outreach_contact_role_tag_migration.sql): `decision_maker`, `marketing`, `partnerships`, `unknown` (default). Phase 2 emails the decision maker, then marketing, then partnerships, a day apart. Agent 5 never guesses it: a contact it proposes is `unknown`, and the reviewer sets it.
- Partners: `new`, `in_contact`, `active`, `paused`, `not_a_fit`. Types: `agency`, `talent_manager`, `connector`.
- Status actions an agent may propose: `replied`, `not_interested`, `bounced`, `opted_out`. They run through `outreach_log_action()` when approved, so undo, logging, the DNC list and the Interested owner rule work as for a person. `opted_out` adds the email and profile URL to the do-not-contact list; `bounced` adds the email.

## The approval queue (table `approvals`)

POST `/approvals` body:

| Field | Notes |
|---|---|
| `type` | `reply`, `question`, `status_change`, `database_update`, `partner_link`, `opt_out` in Phase 1 (also `post`, `dm`, `shortlist`, `report`, `rule_change` for later agents) |
| `priority` | `opt_out` (top), `urgent` (any brand reply, sensitive messages), `normal` |
| `lead_type`, `lead_id` | `creator` + `C-0123`, `brand` + `B-0123`, `partner` + `P-0001`, or null when not in the CRM |
| `contact_id` | The brand contact who wrote |
| `partner_id` | For partner items |
| `mailbox_id` | The mailbox the reply came to (the reply goes out from it) |
| `thread_ref` | The Message-ID being answered |
| `subject`, `draft` | The reply draft (`reply`, or `question` when it needs your answer first). The subject is always the thread's ("Re: ..."), set by the runner |
| `note` | One or two lines for the reviewer |
| `context` | `from`, `to`, `mailbox`, `folder`, `received_at`, `message_id`, `category`, `confidence`, `flags`, `thread` [{from, date, text}], `extracted`, `lead_name`, `attachments` [{filename, content_type, size}], `redo_of`, `match_via`. No other keys. |
| `payload` | Per type, below |
| `run_id` | The current `agent_runs.id` |
| `dedupe_key` | A second POST with the same key answers `duplicate: true` (with the existing item's `status`) and adds nothing. `status_change`, `opt_out` and `question` use one key per thread, `outreach:thread:<thread hash>:<type>` (thread = References[0], else In-Reply-To, else mailbox + subject + sender); when that item is already decided, the runner retries with the per-message key, so a new message in a closed thread still gets an item. `reply`, `database_update` and `partner_link` use `outreach:<message hash>:<type>` (for a creator, the hash of their last message in the run). |

Payload per type (checked when added and again when an admin edits it):

- `status_change`: `{action: 'replied'|'not_interested'|'bounced'|'opted_out', contact_id}` (contact for brands).
- `opt_out`: matched lead `{contact_id}`; no lead `{dnc: {key_type: 'email', value: '<sender>'}}`.
- Creator matched by thread (the reply came from an address the creator does not have), for `status_change` and `opt_out`: add `add_email: '<sender>'`. Approving saves it first: as the main email when the creator has none, else in `extra.alt_emails` (the main email is never overwritten); a 409 when another lead holds it. Then the status applies; `replied` never moves a lead back from `replied`, `signed_up`, `call_booked` or `won`. An opt-out also puts the added address on the do-not-contact list. Creators only (brands get `new_contact`).
- Brand matched by its domain or by thread (the sender is not a contact yet), for `status_change` and `opt_out`: `{action, contact_id: null, new_contact: {first_name, last_name, title, email, role_tag, source, notes}}`. `email` is required; name and title come from the signature when present; `role_tag` is always `unknown` (the reviewer picks the role on the card; before the role tag migration it is dropped). Approving adds the sender as a contact of that brand (same duplicate and DNC rules as adding one by hand; a contact with that email added since is reused), then applies the status for that contact. Brand replies stay urgent.
- `database_update` (creators only): `{fields: {...}, rates: [...], quality_flags?: ['persona']}`. One per creator per run, merged from all their messages, with only what the Database entry (GET `/database/creators/C-0123`) lacks; none when nothing is new.
  - Fields: `availability` (`available`, `limited`, `booked`), `next_available_date` (YYYY-MM-DD), `min_lead_days`, `payment_methods` (`wise`, `payoneer`, `bank`, `paypal`, `crypto`), `upfront_pct` (0-100), `audience_countries`, `audience_languages`, `past_collabs`, `followers`, `tags`, `notes` (appended with a date). Never `quality_rating`. `audience_countries`: entries with a percentage are specific; on approval vaguer entries never replace them (`mergeAudienceCountries()`), and specific ones replace a list that had none.
  - Rates (up to 30): `platform` (`youtube`, `linkedin`, `twitter`, `tiktok`, `instagram`), `format` (`dedicated_video`, `integration`, `short`, `post`, `thread`, `quote`, `repost`, `story`, `live`, `newsletter`, `other`), `price`, `currency` (`USD`, `EUR`, `GBP`, `CAD`, `AUD`, `SGD`, `INR`, `PKR`), `usage_rights`, `usage_note`, `quoted_at`. A rate already saved is skipped. `quote` / `repost` need outreach_rate_formats_migration.sql (schema 15); before it they are saved as `other` with the label in the note.
  - The agent extracts only this fixed list and maps it (`AGENT_RATE_FORMATS` in src/lib/outreach/database.ts): `x_post` twitter/post, `x_quote` twitter/quote, `x_thread` twitter/thread, `x_repost` twitter/repost, `ig_reel` instagram/short (every Reel), `ig_post` instagram/post, `ig_story` instagram/story, `tiktok_video` tiktok/short, `yt_dedicated` youtube/dedicated_video, `yt_integration` youtube/integration, `yt_short` youtube/short, `li_post` linkedin/post. Prices for anything else go into `notes` ("Other rates: ...").
  - `quality_flags: ['persona']`: one person offering several accounts, or a celebrity / fictional name. The card shows a warning; approving adds the tag `persona`.
- `partner_link`: `{partner_id: 'P-0001', lead_ids: ['C-0123']}` or `{partner: {name, type, company, email, linkedin, website, countries (country names), platforms (ids), niches, other_creators, source, introduced_by, terms, response_time, notes}, lead_ids}`. A new partner is owned by the approving admin.
- `reply`, `question`: `{}`. A creator gets one reply per run covering every message they sent. A draft that needs something only Faizan can answer (pricing or rates to offer, launch or campaign dates, brand details, deliverable scope a brand must decide, legal, payment, exclusivity terms they ask us to agree to (an exclusivity fee on a rate card is a rate, not an open point), usage rights) comes as a `question` with the rest drafted and the open point in the note; anything else is a `reply`. Payment terms the sender quoted ("100% upfront") never stop a draft: the note lists them ("Payment terms they quoted: ...") and the draft does not accept them. Only bank / payout details, legal terms or a suspicious message make a no-draft `question`. A creator asking for our 10% on top (`fee_on_top` in the extract): the runner adds one line with their creator rate (net / 0.9, rounded up to the next $5) in place of the fee line, the note shows the sum and what the brand pays (that rate + 10%, minimum $100), and the `database_update` stores the creator rate with the net rate in the rate note. The runner adds the signature for the mailbox and the fee line when due (playbook, "Writing replies"), checks banned words, dashes, promises (bookings, dates, prices, payments, product changes, brand names), market claims the playbook doesn't back, "campaign", fee / payment / budget mentions, redrafts once, and names any check still failing in the note.

Item statuses: `pending → approved | edited | rejected | redo`. `decided_by`, `decided_at`, `decision_note` are set by the decision; `applied_at`, `apply_result`, `apply_error` by the apply step. Approving `status_change`, `database_update`, `partner_link` or `opt_out` applies it as the approving admin; a failed apply puts the item back to pending with `apply_error`. Approving a `reply` only marks it approved in Phase 1: nothing is sent. Reject and Redo need a note; Redo asks the agent for a new draft on its next run (dedupe `outreach:redo:<id>`, `context.redo_of`).

## Cuto: the daily briefing (`/api/admin/outreach/briefing/cuto`)

Cuto takes over Agent 7's daily briefing. Its key (agent `cuto`) has `cuto:briefing` and `runs:write` only: it never reads the Agent 7 routes, the status page, the handover switch, leads or approvals. Instant alerts always stay with Agent 7.

- **GET `/briefing/cuto?date=`** (Karachi day, default today; 20 an hour per key, 429 with `Retry-After` past it): `schema_version`, `generated_at`, `data_as_of` (freshness per source), `timezone` (Asia/Karachi), `briefing_date`, `deadline` (21:15 PKT), `totals`, `decisions` (every pending approval, ranked by `priority_score`, `top_ids` = the first 5, `truncated` past 100; each with id, type, summary, admin link `/admin/outreach/approvals#approval-<id>`, created_at, age, deadline, value + currency or priority score, blocker, est_minutes), `deals` (brand, stage, next step, owner, due date, value), `numbers` (each with its definition and comparison period), `notable` (backend summary, who it concerns, action already taken, admin link; no message bodies, email addresses or phone numbers), `problems` (severity, source, first / last seen, affected mailbox / platform / run, admin link), `tomorrow` (planned runs and tasks), `docs` (error format, status codes, rate limit, key expiry and rotation, how revocation is tested), `run_id`.
- **Every fetch is an `agent_runs` row** (agent `cuto`, `counts.kind = briefing_fetch`, `counts.briefing_date`, `counts.digest` = what the report is checked against), status `ok`, or `error` when building it failed.
- **POST `/briefing/cuto/report` is the delivery confirmation**, sent once the briefing reached Faizan: `{run_id, briefing_date, delivered_at, delivery_channel: "muse_app", decisions_top, decision_count, numbers, deals, notable, problems, stale_flagged}` (ids and number keys exactly as the briefing gave them; `problems` = their `key`). `run_id` must be a good fetch of the same day (404 otherwise). Five checks (`compareCutoBriefing()`, src/lib/outreach/cuto-rules.ts): accuracy (every number and the decision count), omissions (the required numbers, top decisions, deals due, urgent replies, high problems), ranking (the same top 5, the same first), stale data (flagged exactly when the fetch is 180+ minutes old at delivery or for another day), delivery (that day by 21:15 PKT). `delivered_at` more than 5 minutes in the future is 400. Saved as `counts.kind = briefing_report` with `delivered_at`, `delivery_channel`, `delivery_status` and the comparison. **Delivery is confirmed** (`cutoDelivery()`) only by a report of that briefing_date linked to a successful fetch of that day's packet, at most 180 minutes old at delivery, delivered by 21:15 PKT; otherwise the status is `no_report`, `no_fetch`, `fetch_failed`, `stale` or `late`.
- **Streak and handover** (`/admin/outreach/cuto`, `GET /briefing/cuto/status`, admins): per day the fetch, the delivery status and the latest report's checks; a day matches only when the checks pass AND delivery was confirmed by 21:15; 5 matching days in a row unlock the button. `POST /briefing/handover {on, reason}` (super admin, logged) sets `outreach_settings.briefing_handover`; never automatic. After it Agent 7 sends alerts only, plus the fallback for good: at 21:15 PKT (Railway cron `0,15 16 * * *`, `agents/briefing/slot.ts`) the full briefing goes by email, subject "Fallback briefing", unless Cuto confirmed delivery; a fetch alone never counts, and an unreadable state sends too (a duplicate is fine, a silent failure is not). Before the handover the 21:15 run sends only when the 21:00 one did not.
- `/briefing` facts carry `cuto`: `{handover_on, fetch_today: {at, ok} | null, delivery: {status, confirmed, delivered_at, channel, fetch_run_id, detail}, briefing_sent_today}`; Cuto's own rows are left out of `runs` and `last_run`.

## Runs (table `agent_runs`)

- POST `/agent-runs` `{draft_only: true, counts: {budget_usd}}` → `{run: {id}}`, status `running`.
- PATCH `/agent-runs/<id>` `{status: 'ok'|'partial'|'error', counts, cursor, cost_usd, error}`. `finished_at` is set when the status is not `running`.
- `counts`: `read`, `matched`, `unmatched`, `skipped_own`, `by_category`, `approvals_added`, `approvals_duplicate`, `approvals_refused`, `learnings`, `redrafts`, `errors`, `paused_non_urgent`, `mailboxes`, `tokens` per model `{input, output, cache_write, cache_read, calls}`, `budget_usd`.
- `cursor`: `{mailboxes: {<mailbox id>: {<folder>: {uidvalidity, last_uid}}}, feedback_since}`. GET `/agent-runs/latest` returns the latest `ok` or `partial` run's cursor; an `error` run keeps the old one.
- GET `/agent-runs/usage` → `{cost: {month, spent_usd, budget_usd, pct, paused_non_urgent, runs}}` (UTC month). At `pause_at_pct` (90%) the agent skips non-urgent work. Reading replies, brand alerts and opt-outs never pause.

## Lessons (table `learnings`)

POST `/learnings` `{what_happened, lesson, proposed_rule, approval_id, run_id}`. One per decided item (`approval_id` is unique). Status `new → proposed → approved | rejected | retired`; a person decides.

## Mailboxes (table `outreach_mailboxes`, Mailboxes tab, "Agents" card)

`agent_enabled` (default off), `followups_per_day` (null = the mailbox limit decides, 0-40), `followup_after_days` (default 4, 1-30), `max_followups` (follow-ups per lead, default 1, 0-5). Phase 1 reads only `agent_enabled`; the rest is stored for Phase 2 sending. IMAP passwords never live in the database: `IMAP_PASSWORD_<ADDRESS>` env vars on the agent's machine.

## Agent 2: SEO, and the blog writer (`/api/admin/seo`)

Agent 2 (`seo`, runner `agents/seo/`) reads Search Console, GA4 and competitors' public sitemaps / RSS, and adds items to Approvals. It never changes the site: Tier 1 values go live only when an admin approves them, and only Faizan publishes a blog post. The writer (`writer`) is the scheduled blog-writing task (prompt in docs/seo-writer-prompt.md). The research key (`seo_research`) is the twice-monthly research handoff: it reads the active seed and proposes a new one. Paths in this table are under `/api/admin/seo` unless they start with `/api/admin/outreach`.

| Scope | Agent | Method and path | Used for |
|---|---|---|---|
| `seo:read` | seo | GET `/seed` | The active research seed: `content`, `version`, `age_days`, `stale` (older than 20 days) |
| `seo:read` | seo | GET `/context` | Before proposing (from schema 3 also `landing_signups` this / last week by first landing page and user type, and `scored_down`: kinds with 2+ rollback verdicts over keeps, or 3+ rejections over approvals, in 90 days; the runner proposes none of them): `limits`, `used` (Tier 1 proposed / applied in 7 days, pages and briefs in 7 days, web searches and SEO spend this month, `shared` = all agents vs the $50), `pages` (static + published database posts), `overrides`, `cooldown` (path, until), `pending` and `rejected` (with the admin's note) proposals, `keywords` (with GSC position), `competitors`, `creators` (public / verified by country, niche, country x niche), `signups` (users table, this and last week), `gsc` totals |
| `seo:read` | seo | GET `/changes?due=1` | From schema 3: `measurements`, changes ready to measure: round 1 (31+ days after going live), round 2 (a `watch` verdict, 59+ days). Each: `proposal_id`, `path`, `kind`, `round`, `before` / `after` windows, `overlaps` (other changes or rollbacks on the page, site notes), `missing_days` (Search Console days missing per window), `signups_before` / `signups_after` (users whose first landing page is the page; null before landing pages were recorded), `gsc_last_date`. Before schema 3: `changes`, and nothing is measured |
| `seo:ingest` | seo | POST `/issues` | Technical check results (schema 5, 409 before `seo_technical_migration.sql`): `{run_id, checked_types: [type], pages_checked, issues ≤ 500: {type, url, key?, summary, affected_urls ≤ 50, evidence}}` → `{result: {new, seen, reopened, resolved, tasks, alerts, shadow}}`. Types: `noindex`, `robots_blocked`, `canonical_mismatch`, `pricing_drift` (Tier 3, critical, alerted at once), `sitemap_error` (high), `sitemap_bad_url`, `broken_link`, `schema_error` (medium), `redirect_chain`, `metadata_duplicate`, `og_missing`, `title_truncation` (low). The server sets tier and severity from the type and the fingerprint from type + path + `key`; open issues of a checked type not reported are resolved, so leave a type out of `checked_types` when its check could not run. Live mode: new / reopened critical and high issues become one `task` per group in Approvals |
| `seo:ingest` | seo | POST `/ingest/gsc` | `{date, rows ≤ 5,000: page, query, country (ISO alpha-3 lower case, zzz unknown), clicks, impressions, ctr, position; refresh_keywords}`. One day per request; re-sending a day overwrites it |
| `seo:ingest` | seo | POST `/ingest/ga4` | `{date, rows: landing_page, source, medium, sessions, engaged_sessions, signups_brand, signups_creator, signups_other}` (signup_complete split by its `user_type` parameter) |
| `seo:ingest` | seo | POST `/ingest/competitors` | `{competitor_id, pages ≤ 5,000: url, source sitemap / rss, title, lastmod; error; flag: [url]; checks: [{url, summary}]}` → `{new, seen, removed}`. Only the competitor's own domain is kept; a page unseen for 10 days is marked removed |
| `seo:ingest` | seo | POST `/changes/<proposal_id>/measure` | `{round 1-2, before, after: {from, to, clicks, impressions, ctr, position}, verdict: keep / watch / rollback / inconclusive, note, data_through, annotations, signups_before, signups_after}` (`measureVerdict()` in src/lib/seo/measure.ts). Round 1 written once; round 2 only after a round 1 `watch` (round 1 kept in `measure.history`). 409 before `seo_measurement_migration.sql` |
| `seo:propose` | seo | POST `/proposals` | `{tier 0-4, kind, path, query, title, rationale, details, evidence {summary, window, rows}, before, after, country, niche, run_id, dedupe_key}`. Kinds: 0 `report` / `measurement`, 1 `title` / `description` / `faq` / `internal_links`, 2 `page` / `refresh` / `schema` / `broken_link`, 3 `tier3`, 4 `task`. Refused: 400 content rules (lengths, banned words, dashes, pricing wording in Tier 1), FAQ / links off `/blog/*`, unknown path; 409 `seo_page_cooldown`, `seo_page_pending`, `seo_week_limit` (5 Tier 1 in 7 days), `seo_page_limit` (3 pages in 7 days), `seo_not_enough_creators` (under 10 verified: propose a Tier 4 recruit task). Same `dedupe_key` again = `duplicate: true` |
| `seo:propose` | seo | POST `/briefs` | `{slug, title, keyword, audience brand / creator, country, angle, outline (3-12 sections), sources (https), facts (first-party, Faizan confirms them by approving), internal_links (our paths), rationale, evidence}`. 409 `seo_brief_limit` (3 in 7 days) or a slug in use |
| `approvals:read` | seo | GET `/api/admin/outreach/approvals?status=edited\|rejected\|redo&since=` | Its own decided items, turned into lessons |
| `runs:write` | seo | `/api/admin/outreach/agent-runs[...]` | `counts`: `mode` (measure / plan), `budget_usd` (the shared $50, never its own cap), `seo_budget_usd`, `web_searches`, `tokens`, ingest and proposal counts. `cursor`: `pending_batch` (a Batch API job the next run collects), `ga4_through`, `learned_at`, `measured_unreported`, `measure_report_month`. A failed run finishes `partial` so the cursor is kept |
| `learnings:write` | seo | POST `/api/admin/outreach/learnings` | A lesson per rejected, redone or edited item |
| `briefs:read` | writer | GET `/briefs` | Approved briefs not drafted yet (`?all=1` adds drafted ones) |
| `briefs:read` | writer | GET `/briefs/<id>` | `{brief, draft (earlier draft + review_note), pages}`; 404 unless approved / drafting / drafted |
| `briefs:draft` | writer | POST `/briefs/<id>/draft` | `{title, meta_title, description, excerpt, category, body: blocks}` → blog_posts `pending_review`, brief `drafted`. 400 with `problems` on banned words, dashes or links that are not our paths / https; never touches a published post |
| `seo:seed:read` | seo_research | GET `/seed/active` | The active seed: `id`, `version`, `content` (markdown), `activated_at`, `age_days`, `stale`. 404 when there is none |
| `seo:seed:propose` | seo_research | POST `/seed/propose` | `{content: the whole seed markdown, ≤ 100 KB, changes_summary: 10-500 chars}` → `{seed: {id, version}, approval_id, replaces_version, warnings}` (201). Saves the seed as `proposed` (`source: agent`) and adds a `rule_change` item with the diff; never activates it. 400 not a seed file (no competitors or keywords) or the same as the active seed; 409 run `seo_research_agent_migration.sql`; 429 `seo_seed_rate_limited` (3 a day) |

**Shadow mode** (schema 4, `seo_shadow_migration.sql`; `mode` on GET `/context`): while `outreach_settings.seo_mode` is `shadow` (the default), POST `/proposals` (tier 1-4) and POST `/briefs` save the row with `shadow: true`, add no Approvals item and answer `{shadow: true}` (201); the limits count shadow rows and live rows apart. Tier 0 reports still go to Approvals. Shadow rows are scored by an admin on `/admin/seo/shadow` and are never applied (refused by the approval code and by `seo_apply_change()`). A Tier 1 proposal carries `expires_at` (14 days), a brief 21 days; `source_ids` (optional, up to 50) links its evidence.

No agent key reaches `/seeds` (the admin paste page, kept as the manual fallback), `/changes` without `due=1`, `/changes/rollback`, `/site-notes`, `/shadow`, `/mode`, `/drafts`, `/drafts/<id>` or `/drafts/<id>/publish` (super admin only). Agents can't POST `seo_proposal`, `brief`, `task` or `report` items to `/api/admin/outreach/approvals`: they go through `/proposals` and `/briefs`, which check the limits first.

Approvals: approving a Tier 1 `seo_proposal` applies it (`seo_apply_change()`, then the page refreshes); an admin may edit only `after` first. Approving a `brief` makes it readable by the writer. A `rule_change` with `payload.seed_id` activates that research seed, pasted or proposed by key (`payload.source` paste / agent). Every other SEO item is a note for a person: approving it changes nothing on the site.

Statuses: `seo_proposals` pending / approved / rejected / applied / rolled_back / done; `seo_briefs` proposed → approved → drafting (sent back) → drafted → published, or rejected; `blog_posts` pending_review → published, or archived.

### v4.1 names (docs/infoishai-agent-system-hybrid-v4-1-amendment.md)

The amendment names records and approval types that already exist under other names. The names below are the ones in the database and the API; nothing is duplicated.

| v4.1 name | Built as |
|---|---|
| `seo_proposals` (page_url, query_cluster, created_by_run_id) | `seo_proposals` (`path`, `query`, `run_id`) |
| `seo_briefs` statuses draft / pending_approval / approved / claimed / draft_saved / pending_review / published | `seo_briefs` `proposed` (= pending_approval) / `approved` / `drafting` (= claimed, or sent back) / `drafted` (= draft_saved and pending_review) / `published` / `rejected` |
| `seo_seed_versions` | `seo_seeds` (markdown `content`, one `active`) |
| `seo_applied_changes` (before_value, after_value, rollback_value) | `seo_changes_log` (`old_value` = before and rollback value, `new_value`, `code_value`) |
| `seo_measurements` | `seo_changes_log.measure` and `outcome` |
| `seo_page_locks` | No table: the lock is the latest `seo_changes_log.applied_at` for the path + 28 days, checked by the proposals route and again by `seo_apply_change()`; a rollback keeps it |
| Approval `seo_tier1_change` | `seo_proposal` with tier 1 (`kind` title / description / faq / internal_links) |
| Approval `seo_page_candidate` | `seo_proposal` with `kind: page` |
| Approval `seo_technical_issue` | `seo_proposal` with tier 2 / 3 (`schema`, `broken_link`, `tier3`) or `task` |
| Approval `seo_brief` | `brief` |
| Approval `seo_seed` | `rule_change` with `payload.seed_id` |
| Approval `seo_blog_draft` | No approval item: drafts wait on `/admin/seo/drafts` (publish super admin only) |
| `directory_submission` | `task` (Tier 4) |
