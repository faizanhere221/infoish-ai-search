# Session report, 2026-12-27

Nothing is pushed. No migration was run and nothing was written to the live database. Every item passed `npx tsc --noEmit` (app and agents), `npm run lint`, test:outreach (136), test:seo (85), seo:check (28), briefing:check (16) and outreach:check (6). HTTP tests that write data were not run.

## Commits (oldest first, all on main, unpushed)

| Item | Commit | What |
|---|---|---|
| 2. Add partner bug | `fe7d72e` | A partner can keep the email of a creator lead it is linked to |
| 1. Step 8, away mode | `15cdb4d` | Dates, paused actions, triage after you return |
| 3. Step 10, brief claims | `cd67ca6` | Claim token, expiry, idempotency key, one draft per brief, publish twice = same URL |
| 4. Step 11, blog migration | `1952da3` | Cutover date, quarantine, salvage (3 a week), `blog_draft` items in Approvals |
| 5. Classifier tag | `bd87d77` | Agencies and creators' managers are never brand replies |
| 6. Quality score | (no code) | Plan below |
| 7. Rate calculator | `e4da369` | `/tools/creator-rate-calculator`, flag off |

## Migrations to run, in this order

1. `supabase/approval_queue_migration.sql` (SEO 10)
2. `supabase/cost_contingency_migration.sql` (no version change; any time after cost_ledger, skip it if you already ran it)
3. `supabase/outreach_partner_shared_email_migration.sql` (outreach 22)
4. `supabase/seo_away_mode_migration.sql` (SEO 11)
5. `supabase/seo_brief_claims_migration.sql` (SEO 12)
6. `supabase/seo_blog_migration_migration.sql` (SEO 13)

Each SEO file stops with an error if the one before it has not run. Until you run them, the routes answer 409 "run the migration" and the old paths keep working.

## Check before pushing

- **Writer prompt.** Once migration 5 has run, the writer must claim a brief before it saves (`POST /briefs/<id>/claim`, then send `claim_token` with the draft). Update the scheduled task's prompt from docs/seo-writer-prompt.md. Until you do, its saves fail with "claim_token required".
- **Blog migration moves drafts.** Migration 6 moves every `pending_review` post with no brief into quarantine. Count them first: `SELECT count(*) FROM blog_posts WHERE status = 'pending_review' AND brief_id IS NULL;`
- **Railway.** Redeploy agent-outreach, agent-briefing and agent-seo after the push. The runner changed (bd87d77), and the image now copies `src/lib/away/rules.ts`.
- **HTTP tests.** After the migrations, run `node scripts/outreach-check.mjs --http --confirm=outreach-check` with fresh tokens. It writes test data, which is why I did not run it.
- **Rate calculator.** To review it, add `RATE_CALCULATOR_PREVIEW=1` to `.env.local` and open `/tools/creator-rate-calculator` (it reads production rates, read-only).

## Item notes

**2. Partner email.** Adding a partner with the email of its "Introduced by" creator, or of the creators on an Approvals `partner_link`, adds and links in one step; the creator keeps the email key. Decisions: only the email is shared (LinkedIn and website stay unique). If the creator later changes or erases that email, the partner's copy no longer blocks duplicates. A member shares only with creators they can reach.

**1. Away mode.** Set on the Approvals page (super admin). While it is on: publishing, Tier 1 apply and new seed activation pause; new live SEO proposals and briefs are saved as shadow items. Rollbacks, inbox reading, opt-outs, alerts and reports continue. For 3 days after the end, the briefing lists what waits. Decisions: you can still approve briefs while away; Tier 2 to 4 tasks are still created; the "first 1 to 3 days" rule is recorded only, since nothing sends email yet; Cuto's briefing has no away lines yet. The setting works before migration 4; the migration adds the database guard.

**3. Brief claims.** Decisions: a claim lasts 2 hours. "Send back" reopens the brief for a new claim. A publish without a version number skips the version check (the Drafts page always sends it). The 2-draft cap counts only new drafts.

**4. Blog migration.** Drafts page: a "Blog migration" card (cutover date, counts, "Import an old draft"), a Quarantined view and a "Salvage for review" button (super admin). Decisions: salvage needs the cutover date passed, the inventory row set to `salvage` with no competing page, and a slug not already a page in code. Imports go straight to quarantine. An old draft has no writer, so "Send back" is refused for it and Approvals "Redo" only saves your note. Approving a `blog_draft` item publishes nothing. The go-live gate adds a check: cutover passed and every old blog page and draft classified. `blog_draft` items count toward the 25 approvals cap (the 2-draft cap keeps that small).

**5. Reply tags.** The card was already lead-type-first since 3ca651b. Two gaps remained. First, the instant alerts sent "Brand replied" for any urgent item with no lead. They now use the same rule (`isBrandItem()`). Second, Agent 5 matched some agencies to a brand by email domain alone. A domain-only brand match from an agency, manager, assistant or creator is now handled as an unmatched sender, with the brand named in the note. The classifier also has a clear `sender_kind` definition. Decision: a domain-only match with no clear role stays a brand, so a real brand is never missed. Open question: I did not query the four items (C-2231, C-2266, C-2272, C-2280), so I don't know which path they took. If any still shows a brand tag after the redeploy, send me its approval id.

**7. Rate calculator.** What you see: a form on the left (platform; format, limited to the ones the platform offers; followers, where "25k" and "1.2m" work; niche; main audience region). On the right: a big "$X to $Y" range, the typical rate, which group it used ("Your exact match", or a wider group such as "Same platform and format, all audience sizes"), "Based on N real quotes creators sent Infoishai, updated <date>", the fee line "Managed campaigns: brands pay a 10% fee ($100 minimum)", and two buttons ("Find creators in this range" opens /creators with the platform and niche; "Creator? Get listed free" opens /signup/creator). Below that: 6 FAQs with FAQ schema and links to the 4 rate guides. Title is 59 characters, description 144. In a preview render today, 10 groups had enough data, and the default (YouTube integration) showed a range.
Decisions:
- A range needs 5 different creators. Each creator counts once, prices are rounded, and the range is the middle half.
- Only USD quotes from the last 2 years are counted (there is no exchange-rate table).
- Audience size comes only from the followers typed into the Creator Database. Lead subscribers can come from the YouTube API, so they are not used. For the same reason, there is no "median views" input.
- I changed your wording "from creators on Infoishai" to "creators sent Infoishai", because most quotes come from outreach, not from marketplace members.
- CLAUDE.md now records this page as the one reader of the rate tables outside the admin API.

To turn it on: set `RATE_CALCULATOR_ENABLED = true`, add the path to `STATIC_PAGES` and add a card to /tools.

## 6. Plan: creator quality score (no code)

The score is for vetting in the Creator Database. Admins only. It is never public, never stored and never sent to clients.

| Signal | Data | Allowed source | Notes |
|---|---|---|---|
| Likes vs views | likeCount / viewCount, last 15 uploads | YouTube API (already in `outreach_yt_state.raw`) | Calculated when read, like `ytMetrics()` |
| Views vs channel median | each upload's views vs the median of the last 15 | YouTube API, same raw data | Flags one-off spikes and dead uploads |
| Sponsor load per month | sponsored uploads in the last 30 / 90 days | YouTube API (paid-promotion flag, descriptions via `hasSponsorSignal()`) | Too many sponsors = audience fatigue |
| Comment burst on day one | share of comments in the first 24 h | YouTube API `commentThreads.list` | New calls: about 15 to 30 quota units per creator, run on request only. Comment data is not stored |
| Subscriber jumps | subscriber count over time | Creator-provided analytics (screenshots and PDFs Agent 5 already reads); API snapshots only inside the 30-day window | YouTube rounds subscriber counts, so API jumps are coarse. No Social Blade or scraping |

Rules: show each signal with a plain threshold ("likes 0.4% of views, low"), not one opaque number. Keep it separate from the manual `quality_rating`. API data follows the current retention rules (30-day clear, nothing stored as a score). Open question: check the current YouTube API Services Developer Policies on derived metrics before building. The CRM already calculates metrics at read time, but a "quality score" is a stronger claim. Build order: (1) pure `creatorQuality()` next to `ytMetrics()`, from data we already have, at no quota cost; (2) comment burst as an on-request button; (3) the creator-provided subscriber history.
