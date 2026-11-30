# CLAUDE.md — Infoishai Project Rules

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

**Infoishai** (infoishai.com) is a free B2B marketplace connecting tech brands with verified tech content creators (YouTube, LinkedIn, Twitter/X, TikTok, Instagram — the only five supported platforms, defined once as `PLATFORMS` in `src/utils/constants.ts`) across 9 countries (USA, UK, Canada, India, Pakistan, Australia, Germany, Netherlands, Singapore). Brands discover and message creators directly, send deal proposals, or post campaigns that creators apply to. Once a creator is attached to a campaign, a per-pairing tracker takes the collaboration through offer → contract → deliverables → payment tracking (see **Campaign Workflow** below). There is also a referral/affiliate ("partner") system and an admin back office.

## Brand Identity

- **Primary Pink:** defined in `tailwind.config.js` as `brand-pink` (#de5688) with `-light`/`-dark` variants
- **Gradient:** `from-brand-pink to-brand-purple` (#b153c8)
- **Dark Background:** #1A1A2E
- **Product Name:** Infoishai (capital I, lowercase everything else)
- Platform-specific colors (LinkedIn blue, subscription-tier badges) are intentionally plain Tailwind colors because they are semantic, not brand accents. Do not "fix" those.

## Commands

```bash
npm run dev      # dev server (localhost:3000)
npm run build    # production build — also runs the TypeScript check (no separate type-check script)
npm run start    # run a production build
npm run lint     # next lint (ESLint)
```

There is no test suite (no Jest/Vitest/Playwright config, no `test` script). Verify changes with `npm run build` and `npm run lint`. For UI changes, also run the app and click through the flow.

Three standalone black-box scripts cover authorization, concurrency, and creator-profile persistence regressions (not a substitute for the above, just areas unit/type checks can't see):
- `npm run test:security` (`scripts/security-check.mjs`) — asserts ownership checks actually hold over real HTTP: Creator B can't reach Creator A's or Brand A's data, 404s land where expected, no forbidden fields leak. Read-only. Reads tokens/ids from `.env.test.local` (gitignored; copy `.env.test.example` and fill in real dev-data ids).
- `node scripts/race-check.mjs` — fires two concurrent requests at mark-paid/split to prove the DB-level locking actually prevents double-processing. **It writes data** — only ever point `RACE_PAYMENT_ID`/`RACE_SPLIT_PAYMENT_ID` at disposable test rows.
- `node scripts/creator-profile-check.mjs --confirm=<username>` — saves every platform and a set of services through the same routes as `/settings`, reads them back via the owner and public APIs, covers input edge cases ("5,076", "5k", scheme-less URLs, `javascript:` URLs, removals), then restores the original data. **It writes data** — `TEST_CREATOR_TOKEN` must belong to a disposable test creator.

`npm run test:outreach` (`scripts/outreach-check.mjs`) covers the outreach rules (normalisation, CSV mapping incl. extra fields, field validation, owner rule, dates, mailbox limits) with no writes; add `--http --confirm=outreach-check` for its data-writing API checks.

Expired test tokens: `npm run test:tokens` (`scripts/refresh-test-tokens.mjs`) signs in at `/api/auth/login` with the `TEST_*_EMAIL` / `TEST_*_PASSWORD` accounts in `.env.test.local` and rewrites `BRAND_A_TOKEN`, `CREATOR_A_TOKEN`, `CREATOR_B_TOKEN`, `TEST_CREATOR_TOKEN` there (only tokens missing or expiring within 24 h; `--force` for all). `npm run test:security:fresh` = refresh, then `test:security`. It never prints a token or password. This is a real login, not a minted token, so the rule below still holds. Admin cookies (`ADMIN_TOKEN`, `SUPER_ADMIN_TOKEN`, outreach tokens) are not refreshed by it.

All three just make HTTP calls against `BASE_URL` (default `http://localhost:3000`) — run them against an already-running dev server, don't start a new one for them.

**Never sign or mint JWTs with `JWT_SECRET`** (no `jwt.sign` in a scratch script, no forged admin/user tokens) to test an authenticated route, even locally. If a token in `.env.test.local` is missing or expired, stop and ask the user for a fresh one.

### Debugging Tip

When something looks impossible from reading the code (stale data, phantom errors, a route that behaves differently than its source), suspect a stale `.next` cache before anything else: `rm -rf .next && npm run build`. If a build fails with `Cannot find module for page: ...`, a leftover `next dev`/`next start` process from an earlier session is holding a lock on `.next`. Find it with `netstat -ano | grep LISTENING` (ports 3000 and other `next start -p <port>` ports) and kill it before rebuilding.

- The user often has `npm run dev` running on port 3000. Never run `npm run build` or start another server while it's up. To verify, use `npx tsc --noEmit` and `npm run lint`, or ask the user to stop their dev server first. If you start a server for testing, kill it before finishing.
- `npm run build` enforces this: its `prebuild` hook (`scripts/check-dev-server.mjs`) exits 1 when anything is listening on port 3000, so the build never touches `.next`. It is skipped on Vercel/CI. `ALLOW_BUILD_WITH_DEV_SERVER=1` overrides it; only use that when the user says so. Always build via `npm run build` (not `npx next build`, which skips the hook).

## Tech Stack (DO NOT change versions without asking)

- **Framework:** Next.js 14.2.35 (App Router), React 18.3.1, TypeScript 5.9.3
- **Database:** Supabase (Postgres) via `@supabase/supabase-js` and `@supabase/ssr`
- **Auth:** Custom JWT. `bcryptjs` for hashing (cost 12), `jsonwebtoken` for signing, `jose` for verification in middleware
- **Styling:** Tailwind CSS 3.4.19 with `@tailwindcss/forms`, `@tailwindcss/typography`, `tailwind-merge`, `class-variance-authority`
- **Forms:** `zod` for validation, `react-hook-form` for form state
- **Icons:** `lucide-react` (import individual icons by name, tree-shakeable)
- **Utilities:** `date-fns`, `clsx`
- **Error Tracking:** Sentry (`@sentry/nextjs`)
- **Analytics:** Google Analytics 4 (measurement ID: G-Y97NRDZSBB), gated behind cookie consent
- **Formatter:** Prettier (no semicolons, single quotes, 100-char width, `prettier-plugin-tailwindcss` sorts Tailwind classes)
- **Linter:** ESLint with `eslint-config-next`, `@typescript-eslint`, `react-hooks`
- **Path alias:** `@/*` resolves to `src/*`

## Architecture

### Auth — CRITICAL

JWT-based, **NOT Supabase Auth**. Never use `supabase.auth.*` methods.

1. `/api/auth/login` and `/api/auth/register` validate credentials against the `users` table, hash with bcrypt (cost 12), and issue JWTs using `jsonwebtoken`
2. `src/middleware.ts` verifies JWTs using `jose` from either the `Authorization: Bearer` header or the `auth_token` cookie, then injects trusted `x-user-id`, `x-user-type`, `x-profile-id`, `x-user-role` headers. It strips any client-supplied versions of these headers first, so routes can trust them unconditionally. **Staff access never depends on the role inside the JWT alone**: the token's role is only a first gate. On every `/api/admin/*` request, every `/admin/*` page and any request whose token claims a staff role, middleware calls `loadLiveAccess()` (`src/lib/staff-access.ts`, edge-safe fetch to `users.role` / `is_active` / `deleted_at`) and puts the LIVE role in `x-user-role` (`'user'` when the account lost it). So every route check on `x-user-role` (`getOutreachCaller()`, `requireSuperAdmin()`, the admin route pattern below) is a live database check, and a removed, demoted or suspended person loses staff access on their next request without signing in again. Staff APIs answer 403 `{code: 'no_staff_access'}` (503 `staff_check_failed` when the lookup fails: never granted on failure); admin pages redirect to `/admin/no-access` ("You no longer have access", link to their own dashboard); `/api/admin/auth/me` and the `/admin` index page do the same check themselves. A token claiming a staff role on a deactivated or deleted account gets 401 on every API. Plain user tokens cost no extra lookup.
3. API routes read identity ONLY from these injected headers, never from request body or query params
4. `/admin/*` page routes and `/api/admin/*` routes additionally require `role === 'admin' | 'super_admin'`, or `'outreach'`, which middleware limits to `/admin/outreach/*` and `/api/admin/outreach/*` (see **Outreach** below). A token carrying `mustChangePassword` reaches only `/admin/change-password` and `POST /api/admin/account/password`. Inside admin, anything that changes who sees a marketplace account or who runs the admin is **super_admin only**, enforced in the route with `requireSuperAdmin()` (`src/lib/admin-auth.ts`, 403): hide/unhide, suspend/activate, delete, role changes, impersonation, settings, admin management, founder emails/profile reminders, the user export and the "Deleted" filter, plus resolving a report as `suspended`. Plain admins keep reads and day-to-day work (reports, notes, contracts, payment disputes, verify/feature badges, deals, partners, contacts, newsletter). New admin write routes default to that split; hide the matching buttons with `useAdminSession().isSuperAdmin`.
   The admin UI's identity (header, sidebar, role-based buttons) comes only from `GET /api/admin/auth/me`, which verifies the `auth_token` cookie itself (`/api/admin/auth/*` is on the public list, so middleware injects nothing there), read through `AdminSessionProvider`/`useAdminSession()` in `src/components/admin/AdminSession.tsx`. Never read `admin_email`/`admin_role` from localStorage for this: they outlive a session and showed one person's email to another. `/admin` itself (`src/app/admin/page.tsx`) is a server redirect to each role's home.
5. Client-side reads `localStorage` directly: `auth_token`, `auth_user`, `auth_profile`. **`src/hooks/useAuth.tsx` (`AuthProvider`/`useAuth`) is fully built but never mounted anywhere. Do not use it or assume it is wired up.**

### Data Layer

`createServerSupabase()` in `src/lib/db.ts` (service-role key, bypasses RLS) is used in all API routes. `src/lib/supabase.ts` is the anon-key client for browser contexts.

No ORM or query builder. Routes call the Supabase JS client directly. Relations are generally fetched as separate queries and joined manually in application code (see `src/app/api/deals/route.ts`) rather than via Supabase's nested `select()` syntax.

**Dead/unused data layers (removed in audit, do not recreate):** Prisma, raw `pg` Pool, `src/lib/auth/config.ts`, `components.json` (shadcn/ui was never set up). The `useCreator`, `useBrand`, `useDeals`, `useMessages` hooks in `src/hooks/` are also unused (only `usePartner` is active).

### Campaign Workflow — the campaign_creators tracker

Once a creator is attached to a campaign (shortlisted by the brand or hired from an application), one row in **`campaign_creators`** becomes the hub for that specific pairing. Everything below hangs off that row's id.

- **Status lifecycle:** `shortlisted → contacted → negotiating → confirmed → drafting → draft_review → scheduled → posted → completed` (or `dropped` at any point). A `creator_deliverables` trigger (`sync_campaign_creator_status()`) auto-advances status from deliverable progress, UNLESS the brand manually overrides it (`status_locked = true`, shown as a "Manual" badge). Offer acceptance is a real workflow event and always wins over a manual lock: `accept_campaign_offer()` sets `status = 'confirmed'`, `status_locked = false` as its *last* write, specifically ordered to run after its own `creator_deliverables` insert so the auto-sync trigger that insert fires doesn't clobber it back to `'drafting'` (see `supabase/workflow_ux_fixes_migration.sql` for the bug this fixed — don't reorder those statements back).
- **Offers** (`campaign_offers`): either party proposes amount/deliverables/dates; the other accepts, counters, or declines (`src/app/api/campaign-creators/[id]/offers/`). Accepting calls the `accept_campaign_offer()` Postgres RPC, which creates the first `creator_deliverables` row, and then `createDraftContract()` (`src/lib/contracts/lifecycle.ts`) auto-creates a draft contract — the brand never has to remember to start one.
- **Contracts** (`campaign_contracts`): one row per version (`version` column), only one non-void version active at a time. `draft → sent → signed_by_creator → fully_signed`. The creator signs first; the brand countersigns. `src/lib/contracts/{lifecycle,render,template}.ts`; routes under `src/app/api/campaign-creators/[id]/contracts/`.
- **Deliverables** (`creator_deliverables`): per-row content tracking — `pending → draft_submitted → changes_requested|approved → posted → completed`. **Not the same table as `campaign_deliverables`**, which is the campaign's required-deliverables brief set at creation time (e.g. "2 tweets, 1 video"); don't confuse the two. Results/screenshots for posted content live in `deliverable_results`.
- **Payments** (`creator_payments`, `payout_methods`): see **Payments** below — this is tracking only, no money actually moves.
- **Events** (`campaign_creator_events`): append-only activity log. Every transition goes through `recordCampaignCreatorAction()` (`src/lib/campaign-creator-events.ts`), which writes the event AND posts the matching chat system message AND creates the notification in one call — `related_type` on both `messages` and `notifications` reuses the exact `eventType` string passed in (e.g. `'offer_accepted'`, `'contract_signed_by_creator'`), so `EVENT_CTA` in `src/lib/campaign-creator-cta.ts` is the single lookup table driving both the chat card's button label and the deep link.
- **Deep links:** a chat message or notification only ever knows the `campaign_creators` row id, never the campaign id or the viewer's role. `/dashboard/go/[campaignCreatorId]` resolves it — it's a **server component**, not client-rendered like most dashboard pages, because it does its own JWT check (`jose`, same pattern as the `/admin/*` middleware check) and must return a real 404 or a real redirect over raw HTTP, not just a 200 shell that only differs after a client fetch.
- **"Whose turn is it":** `getNextStep(row, viewerType)` in `src/lib/campaign-creator-next-step.ts` is the ONE decision tree for this — used by the brand tracker table, the creator's campaign cards, and both dashboards' "Action needed" widgets (`ActionNeededWidget`, fed by `GET /api/dashboard/action-needed`). Don't reimplement this logic somewhere else; add a branch here instead.
- **UI:** brand tracker at `/dashboard/campaigns/[id]/tracker` (table + `CampaignCreatorDrawer`, tabs: Offer/Contract/Deliverables/Payments/Activity — `src/components/campaigns/drawer/`). Creator's view at `/dashboard/my-campaigns/[id]`. Both read `?row=`/`?tab=` query params on load so deep links can open the right tab directly.

### Outreach — manual creator/brand outreach tracking (/admin/outreach)

Tracks outreach the team does by hand from Hostinger mailboxes, personal mailboxes and DMs. **It never sends anything.** **The CRM is the only place leads live**: the old Google Sheet is retired, and nothing is imported into or exported to a sheet. Leads live in their own tables, never in users/creators/brands, and never reach public pages, the sitemap or any email. Migrations: `supabase/outreach_migration.sql`, then `supabase/outreach_extra_migration.sql` (extra fields + logged edits; it also replaces `outreach_import()` and `outreach_erase_lead()`), then `supabase/outreach_delete_migration.sql` (soft delete; it replaces `outreach_erase_lead()`, `outreach_mark_no_reply()`, `outreach_match_keys()` and `outreach_filter_values()` again), then `supabase/outreach_database_migration.sql` (Creator / Client Database; it replaces `outreach_erase_lead()` again), then `supabase/outreach_contacts_lists_migration.sql` (rolling mailbox window, brand contacts, lists, Apollo import; schema version 2; it replaces `outreach_log_action()` (new `p_contact_id` arg, old 6-arg signature dropped), `outreach_undo_action()`, `outreach_mark_no_reply()`, `outreach_brands_before_write()`, `outreach_brands_sync_keys()`, `outreach_erase_lead()` and `outreach_db_item()`, and drops `outreach_db_make_primary()`), then `supabase/outreach_contact_soft_delete_migration.sql` (soft-deleted contacts; schema version 3; it replaces `outreach_brand_mirror_contact()`, `outreach_contacts_after_write()`, `outreach_brand_rollup()`, `outreach_log_action()`, `outreach_mark_no_reply()`, `outreach_contact_save()`, `outreach_contact_delete()`, `outreach_import_contacts()`, `outreach_match_keys()` and `outreach_db_brand_search()` again), then `supabase/outreach_followups_migration.sql` (mailbox `webmail_url`, activity `subject`; schema version 4; it replaces `outreach_log_action()` again, new `p_subject` arg, old 7-arg signature dropped), then `supabase/outreach_assignment_migration.sql` (lead assignment; schema version 5; it replaces `outreach_undo_action()`, adding `owner_changed` to the rows that don't count as the latest action), then `supabase/outreach_claim_migration.sql` (members claim leads; schema version 6), then `supabase/outreach_retention_migration.sql` (data retention; schema version 7), then `supabase/outreach_purge_migration.sql` (permanently delete soft-deleted brands; `outreach_activity.lead_id` becomes nullable; schema version 8), then `supabase/outreach_retention_v2_migration.sql` (tombstones in `outreach_purged_leads` keep stats after a purge, fingerprints in `outreach_key_hashes`; schema version 9; it replaces `outreach_match_keys()`, `outreach_list_stats()`, `outreach_retention()` and `outreach_purge_deleted_brands()`), then `supabase/outreach_fingerprint_migration.sql` (fingerprints only for contacted leads, all expire at 12 months; schema version 10; adds `outreach_fingerprint_keys()`, replaces `outreach_retention()` again), then `supabase/outreach_import_batches_migration.sql` (import batches; schema version 11; brand website / company indexes; replaces `outreach_import_contacts()`, new `p_list` arg, old 4-arg signature dropped), then `supabase/outreach_partners_migration.sql` (Partners; schema version 12; `'partner'` added to the lead_type checks of `outreach_keys`, `outreach_activity`, `outreach_key_hashes` and to the activity actions; replaces `outreach_match_keys()` and `outreach_retention()` again). Routes check `outreach_schema_version()` (`src/lib/outreach/schema.ts`): before that last migration runs they keep the old paths and new features answer 409 "run the migration", never 500. Later changes to any replaced function go in a new migration, copied from its latest version, never into an earlier file.

- **Role:** `role = 'outreach'`, on ANY account type. **Staff access comes from `role` only, never from `user_type`**, and team membership never depends on, creates or changes a brand / creator account or profile. Inside the staff area middleware limits the role to `/admin/outreach/*` + `/api/admin/outreach/*` + the change-password page/route: other admin pages redirect to `/admin/outreach`, other `/api/admin/*` routes return 403. Outside it, a **brand or creator account** with the outreach role (or admin / super_admin) works exactly as before: normal login at `/api/auth/login`, its dashboard, settings, messages, APIs and public profile. An **outreach-only account** (user_type `admin`, no brand / creator account) has no user area: `/api/auth/login` refuses it (sign in at `/admin/login`), user-area pages (`/dashboard`, `/settings`, `/messages`, `/notifications`) redirect to `/admin/outreach`, other APIs return 403, optional-auth API routes treat it as logged out. That `user_type` test (middleware `USER_AREA_TYPES`, login route) only keeps a brand's / creator's own area working; it never grants staff access. Admin sessions are signed in one place, `src/lib/admin-session.ts`, and carry the brand / creator `profileId` (`loadProfileId()`) so the cookie keeps the user's own area working too. Both logins write the same `auth_token` cookie.
- **Permissions inside the section** (`getOutreachCaller()` in `src/lib/outreach/server.ts`): outreach users view, edit and act on **only the leads they own** (`owner_user_id`), add leads (owned by them), import (owned by them), and read and use every active mailbox when logging sends. Admins see every lead and also assign, delete leads, bulk-change owner/status, erase personal data, and manage mailboxes, targets, the DNC list and the default owner rules. Super admins add, remove and change the role of team members (`/admin/outreach/team`).
- **Ownership is enforced in the API**, never only in the UI: every route that takes a lead id calls `leadAccess()` (404 for a member on anyone else's lead or an unassigned one, the same answer as a missing lead) — lead GET/PATCH, actions, brand contacts, Database entry/items/add-existing; every list, count and export (leads and Database) goes through `scopeToCaller()`, which forces the owner filter to the member. `ids=1`, the Deleted filter, bulk and assign routes are admin-only. Undo skips the ownership check on purpose: the SQL already limits it to the caller's own action. New routes that touch a lead must do the same.
- **Team** (`src/lib/outreach/team.ts`, `/api/admin/outreach/team[/lookup|/[userId]]`): **nobody's account or password is ever created here** (the old temporary-password path is gone). People sign up at /signup themselves; a super admin finds the email and promotes it. **Any active account can join, whatever its `user_type` or profile** (the lookup shows the account type as information only, e.g. "brand account, profile complete"): `role = 'user'` becomes `'outreach'`, an admin / super_admin / outreach account keeps its role. Promotion writes only `users.role` and the `outreach_team` row: never `user_type`, never a `creators` / `brands` row. Suspended accounts are refused (reactivate on the Users page first), except one this page deactivated on removal (role `user`, no profile), which is reactivated. Role changes `outreach` ↔ `admin` (PATCH, super admin, never a super_admin, never yourself). Remove (DELETE, super admin) is soft: team row `is_active = false`; an outreach role goes back to `'user'` (an admin / super_admin keeps its role); the account is deactivated **only if it has no brand or creator profile at all**, so a brand / creator stays a fully working brand / creator; their leads become unassigned (`rule: member_removed`), default rules pointing at them switch off. Role changes and removals go to the admin activity log (`logAdminAction`). Role changes, removals and suspensions apply on the person's **next request** (live role check in middleware), not at the next sign-in; the tokens they already hold keep working only for their own brand / creator area.
- **Assignment** (schema v5, `features.assignment`): `owner_user_id` is the assignee (no separate `assigned_to` column); `assigned_at` / `assigned_by` record when and by whom; `last_activity_at` follows the latest activity row (trigger). Every owner change goes through `outreach_assign_leads()` via `assignLeads()` (max 1,000 per call, skips deleted and already-owned leads, one `owner_changed` row each with `changes.owner_user_id = {old, new}` and `changes.rule` when a rule did it): the owner cell (`editLead()`), bulk owner, and `POST /api/admin/outreach/leads/[type]/assign` (`mode: 'ids'` or `mode: 'split'` = auto-split: the unassigned leads matching the table's filters, dealt round-robin with `roundRobin()` in lead id order, `commit: false` previews). **Default owner rules** (`outreach_settings` keys `assign_priority_creator_owner`, `assign_creator_owner`, `assign_brand_owner`, `assign_interested_owner`, Team page, `null` = off; a new key needs no migration, the settings PATCH upserts it): admin imports use the preview's choice per row (sent with `owner_set: true`, so an explicit Unassigned stays unassigned), else `ruleOwner()`: a priority creator (`isPriorityCreator()`: `does_sponsorships` or 100K+ `subscribers`) goes to the Priority person, then the rule for the lead type, else **unassigned** (the pool members claim). Brands never use the Priority rule. The preview pre-fills rows with the same `ruleOwner()`, and the server applies it to rows sent without a choice (`importOwner()`); members always import for themselves; Apollo imports by a member are refused when the file matches a brand someone else owns. **Interested** = creators `replied`, brands `replied` or `call_booked` (no separate status, `INTERESTED_STATUSES`); setting it (action, bulk status, Database "add directly") hands the lead to the Interested owner (`applyInterestedRule()`), and undoing that action hands it back. **Stale** = open status (`STALE_STATUSES`) and `last_activity_at` older than `STALE_AFTER_DAYS` (7): badge in the tables, `stale=1` filter. The tables open on "My leads" sorted `due` (follow-ups due first); admins also get All / Unassigned tabs, an owner filter and Auto-split. Admin dashboard: one card per owner plus Unassigned from `outreach_owner_stats()` (assigned, contacted today / this week, replies this week, interested, stale). Interested and Stale rules are mirrored in that SQL function: change both.
- **Claim leads** (schema v6, `features.claim`): on "My leads" members get "Claim next N" (`ClaimBar`, type + optional list). `POST /api/admin/outreach/claim` (members only; admins get 403 and assign instead) → `outreach_claim_leads()`: the next N (1..25, `CLAIM_MAX_PER_REQUEST`) unassigned, open (`STALE_STATUSES`), non-deleted leads, oldest first, `FOR UPDATE SKIP LOCKED` so two members never get the same lead, `pg_advisory_xact_lock` per member so the daily cap can't be overshot; each lead gets `assigned_by` = the member and an `owner_changed` row with `changes.rule = 'claim'`. Daily cap per member per Karachi day = `outreach_settings.claim_daily_cap` (default 100, 1..1000, admins on the Team page; `outreach_claim_daily_cap()` / `claimDailyCap()`), counted from those `claim` rows (`outreach_claimed_today()`); over it → 409 `outreach_claim_cap`. `GET /api/admin/outreach/claim` returns counts only (available, cap, claimed today): members never see the unassigned pool. Never select the pool with a plain SELECT-then-UPDATE: that reintroduces double claims.
- **Leads:** `outreach_creators` (`C-0001`) and `outreach_brands` (`B-0001`), ids from sequences via `outreach_format_lead_id()` (gaps after failed inserts are normal). Creator statuses `found → contacted → followed_up → replied → signed_up`; brand statuses `found → contacted → followed_up → replied → call_booked → won`; end states for both `not_interested, no_reply, bounced, opted_out`.
- **No duplicates, enforced in the DB:** triggers keep `email_norm`, `profile_url_norm` (creators) and `domain_norm` (brands, from `domain` or `website`) and claim each key in `outreach_keys`, whose primary key makes an email unique across BOTH tables. Normalisation lives in SQL (`outreach_norm_email/url/domain`) and is mirrored in `src/lib/outreach/rules.ts`. Change both together. `GET /api/admin/outreach/export/already-in-sheet` (button on the Today page) downloads every key from both lead tables, contacts and the DNC list as `already_in_sheet.txt`, the skip list the finder reads so it never exports a lead the CRM already has. The file name is historical (the finder still reads that name); there is no sheet behind it.
- **Do-not-contact (`outreach_dnc`):** normalised email/domain/profile_url. A domain entry blocks every email at that domain. Triggers block inserting a lead (or changing a key) onto the list; `outreach_log_action()` blocks sends to a listed lead; imports skip listed rows. Opt-out adds the lead's email + profile URL, a bounce adds the email; undo removes what the action added (`activity_id`). "Delete personal data" (`outreach_erase_lead()`) keeps the DNC entry.
- **Actions go through `outreach_log_action()`**, never a plain UPDATE: it locks the mailbox row `FOR UPDATE`, counts the mailbox's sends (contacted + followed up) in the last N hours (`outreach_mailbox_window_hours()`, setting `outreach_settings.mailbox_window_hours`, default 15, admins set 12–24 on the Mailboxes page via `/api/admin/outreach/settings`; before the migration: since Karachi midnight), blocks at the limit (DETAIL `sent/limit/next_free_at`, shown as "next slot frees at HH:MM (Karachi)"; `outreach_mailbox_usage()` gives the same numbers to the mailbox screens), updates the lead and writes `outreach_activity` with `prev_state` for undo. `outreach_undo_action()`: same user, latest action on the lead, within 10 minutes. Contacted sets `follow_up_date = today + 4` (one follow-up). DMs (linkedin/x/instagram/tiktok) use no mailbox and only get a soft per-person daily warning (`outreach_team.dm_daily_warning`, default 25).
- **Editing leads** (inline cells in the tables + the edit panel): `PATCH /api/admin/outreach/leads/{creators|brands}/[leadId]` → `editLead()` (`src/lib/outreach/edit.ts`). Per-field rules live in `validateLeadField()` in `rules.ts` (email format, `https://` added to URLs, other schemes refused, `@handle` → profile URL, numbers >= 0). A key already held by another lead or on the DNC list comes back as a 409 on that field ("Already used by C-0123, owned by X"), never a 500. Members edit every field except `owner_user_id` (admins only); `status` and `lead_id` are never editable here (status moves through actions). The write is `outreach_edit_lead()`: one transaction, only changed fields, logged as action `edited` with `changes = {field: {old, new}}`. Erasing a lead clears that history too.
- **Soft delete (admins only):** `deleted_at`/`deleted_by` on both lead tables. `outreach_delete_leads()`/`outreach_restore_leads()` (up to 1,000 ids, idempotent, one `deleted`/`restored` activity row per lead) behind `POST /api/admin/outreach/leads/{creators|brands}/delete|restore`; `DELETE .../[leadId]` is a soft delete too. Only two things hard-delete a lead: the retention job (see Data retention) and **"Permanently delete (allow re-import)"** (schema v8, `features.purge`, **super admins only**, Brands tab in the Deleted view, selected rows or all matching): `POST /api/admin/outreach/leads/brands/purge` (`{lead_ids ≤ 500, commit}`; `commit: false` = dry-run counts, the dialog shows them, then needs DELETE typed) → `outreach_purge_deleted_brands()`: soft-deleted brands only (others skipped), with contacts, keys and Client Database entry, so the same domain / emails import again; activity rows stay for the stats with `lead_id`, `contact_id`, `changes`, `prev_state` and `subject` nulled; `outreach_dnc` untouched, so a listed domain stays blocked; logged with `logAdminAction` (`outreach_brands_purged`). Code reading `outreach_activity` must filter by a lead id (unlinked rows have none). A deleted row keeps its `outreach_keys`, so it still blocks duplicates ("Previously deleted: C-0123" via `deleted` from `outreach_match_keys()`) and stays in `already_in_sheet.txt` (the finder's skip list); its activity keeps dashboard stats unchanged. Every lead query hides it: `leadListQuery()` (tables, counts, export; `deleted=1` = the admin "Deleted" filter), Today, the bulk route, the no-reply cron, filter dropdowns. The `outreach_guard_deleted` trigger blocks any UPDATE of a deleted row (actions, edits, undo) with `outreach_deleted` until it is restored; `outreach_erase_lead()` bypasses it for its own transaction (`outreach.allow_deleted_write`), so a removal request still works on a deleted lead. The table selects a page or "all N matching" (`?ids=1`, admins) and sends 200 ids per request.
- **Profile links:** `leadLinks()`/`primaryLink()` in `rules.ts` (creators: profile_url, youtube in extra, linkedin, x, instagram, tiktok, website; brands: website or domain, then linkedin). Built on `withHttps()`, so only http(s) URLs with a real host come out. The Name/Company cell links to the main one and edits through its pencil icon; the Links column shows one icon per link.
- **Extra fields:** `extra` JSONB on both lead tables holds source columns with no column of their own (batch, tags, yc_url, industry, ...). `extra_text` is a generated copy so search covers it; CSV export writes one `extra.<key>` column per key. Import mapping targets are a field, `extra` or ignore (`EXTRA`, `IGNORED_COLUMNS` in `rules.ts`); `status`/`status_outreach` are ignored on purpose. Brand rows get country from the first `locations` entry and an automatic `why_them` ("YC W24, hiring, sponsors creators") when empty. `.xlsx` uploads are refused with a "save as CSV" message (no spreadsheet library).
- **Mailbox limits** (`outreach_mailbox_limit()` / `mailboxDailyLimit()`): warm-up week 1 = 10/day, 2 = 15, 3 = 25, 4+ = 30; a custom limit (max 40) replaces it; personal mailboxes have no warm-up (custom or 30). Warn at 80%, block at 100%. The limit applies to the rolling window above; dashboard and target stats stay per Karachi calendar day.
- **Brand contacts** (`outreach_brand_contacts`, several people per brand, each with its own status `found/contacted/followed_up/replied/bounced/opted_out/not_interested/no_reply`, dates, mailbox/channel): every contact email is claimed in `outreach_keys` (`contact_id` set), so one normalised email exists once across all leads and contacts; DNC applies (`outreach_contacts_before_write`). The brand's `contact_name/role/email/linkedin` are a read-only copy of its primary contact (`outreach_brand_mirror_contact()`); lead edits of those fields go to the primary contact (`editLead()`), and a new brand with contact fields (manual add, CSV import) gets a primary contact row by trigger. Writes: `outreach_contact_save()` / `outreach_contact_delete()` / `outreach_contact_restore()` (logged `contact_added/_edited/_removed/_restored`) behind `/api/admin/outreach/leads/brands/[leadId]/contacts[/contactId[/restore]]` (`src/lib/outreach/contacts.ts`). **Removing a contact is a soft delete** (schema v3, `features.contactRemoval`): `deleted_at`/`deleted_by`, hidden from contact lists, the brand copy, rollup, actions, no-reply and counts; members remove, admins restore (`?removed=1` lists them). Its email key stays in `outreach_keys`, so it still blocks duplicates ("Previously removed contact of B-0012", `contact_removed` from `outreach_match_keys()`, `previouslyLabel()` in `rules.ts`) and stays in `already_in_sheet.txt` (the finder's skip list). Erase still deletes contacts for good. Brand actions take `contact_id` (else the obvious contact: primary for a first send, the one due for a follow-up...; `outreach_contact_required` when none); call_booked / won stay brand level. The brand status follows the furthest-along contact (`outreach_brand_rollup()`, mirrored by `brandStatusFromContacts()`), follow-up / no-reply run per contact, undo restores the contact too. UI: Contacts column + expandable row (`ContactsEditor`), contact picker in `ActionDialog` (`LeadActions.tsx`), the same editor in the Client Database.
- **Lists** (`list` on both lead tables; brands `yc/sponsor/apollo/manual`, creators `creators_new/creators_review/manual`): set on insert from the source file name (`outreach_list_from_source()` / `listFromSource()`), backfilled by the migration, changed by admins only (`outreach_set_list()`, logged as `edited`). Filter `list=` on the tables and export; `outreach_list_stats()` gives the dashboard's results per list and per list per person (distinct leads, Karachi day/week/month).
- **Apollo contacts import**: detected by headers (`isApolloHeaders()` / `apolloMapping()`: Company Name, Website, Employes size, First Name, Last Name, Tittle, Email, Linkedin, case-insensitive, typos tolerated), whatever the file name. `POST /api/admin/outreach/import/apollo` (`commit: false` = preview) → `outreach_import_contacts()`: brand by normalised domain, then website, then exact company name; found → contact added, only EMPTY brand fields filled, list never changed; not found → new brand on the list picked in `ApolloImport` (`list`: `apollo` default, `yc`, `sponsor`, `manual`, `APOLLO_IMPORT_LISTS`; YC preselected for `yc_*` file names; schema v11, `features.importBatches`, before it any list but `apollo` answers 409). Duplicate contacts, fingerprinted emails / new-brand domains ("Previously contacted, removed from the CRM", checked in the preview too from v11), DNC hits and errors are reported per row, not imported; from v11 any other database error on a row skips that row with a plain reason and its SQLSTATE instead of failing the batch. Preview and commit both run in `groupApolloBatches()` batches (`rules.ts`, up to 200 rows): rows sharing an email, domain, website or company, directly or through other rows, always land in the same batch, so the merged batch reports (`mergeApolloReports()`, preview ids made unique by `tagPreviewBrands()`) equal one whole-file call, repeats and brands seen twice included. Never split an Apollo file with plain `chunkRows()`: a company split across two preview batches counts as two new brands. A 1,050-row preview as one call took 5.9 s, too close to the statement timeout.
- **Import** (`/admin/outreach/import`): the finder's `output/new/` files are the CRM import format (creator files carry a raw `subscribers` column, which the Priority creators rule reads). File type from the name (`creators_new_*`, `creators_review_new_*`, `sponsor_brands_new_*`, `yc_brands_new_*`), CSV parsed in the browser with `parseCsv()` (no dependency), editable mapping, preview, per-row owner pre-filled from the Team page rules (see Default owner rules; nothing is hard-coded to a person, and no owner rule lives in the browser). **Commits run in batches of `IMPORT_BATCH_SIZE` (200 rows), each its own request and transaction**, for every import type (creator / sponsor / YC files through `/import/commit` → `outreach_import()`, Apollo through `/import/apollo` → `outreach_import_contacts()`): the page sends them one after the other with `runInBatches()` (`rules.ts`) and shows "Importing 400 of 1,174"; both routes also split a bigger request with `chunkRows()`. One call per file hit Postgres 57014 (statement timeout) at 1,174 rows, so never send a whole file as one call and never raise the statement timeout instead. Each batch skips and reports duplicates/DNC rows. A failed batch stops the run: the batches before it stay imported, and the result lists its rows and the rest as "Not imported: <reason>" (re-importing the same file adds them; saved rows show as duplicates). A timeout answers 503 with a plain message (`mapDbError()`, code `outreach_timeout`). Max 5,000 rows per file.
- **Follow-ups** (schema v4, `features.followUps`): Today's follow-up rows show "Contacted <date> by <person> via <mailbox | DM>" from the latest not-undone `contacted` activity (`loadContactedInfo()` in `server.ts`, so leads contacted earlier need no backfill; falls back to the lead's own date/mailbox/channel), the subject, the email or profile link with a copy button, and a quick-open button (`followUpQuickOpen()` in `rules.ts`: a mailbox `webmail_url` → copy email + open webmail; else a personal or @gmail.com mailbox → Gmail search in that account; else copy; DMs → the lead's profile for that platform). Brands list each contact due with its own "Followed up" button. Tables have a read-only "Contacted via" column and a `mailbox=` filter (the lead's `mailbox_id`, i.e. its latest send; brands: any contact's latest send). "Mark followed up" always opens `ActionDialog`, pre-set to the first contact's mailbox and channel, and warns when another mailbox is picked (`differentMailboxWarning()`). "Mark contacted" takes an optional subject / first line (`cleanSubject()`, 300 chars, stored on the activity row by `outreach_log_action(p_subject)`). Before v4, a subject or webmail URL answers 409 "run the migration".
- **Daily cron:** `outreach_mark_no_reply()` runs inside `/api/cron/daily-summary` (followed up 7+ days ago, no reply → `no_reply`).
- **Data retention** (schema v7, what the Privacy Policy promises; `outreach_retention(p_dry_run)`, run by the same cron via `runOutreachRetention()` in `src/lib/outreach/retention.ts`, never a second Vercel cron). **A dry run unless `OUTREACH_RETENTION_LIVE=1`**: it counts and logs to Sentry (`captureMessage`), writes nothing. `GET /api/admin/outreach/retention` (super admin) returns a dry run on demand. Rules: (a) YouTube API data is cleared 28 days after `yt_fetched_at` (set on insert for the finder lists `creators_new` / `creators_review` / `sponsor` by `outreach_stamp_youtube()`, from the file's `date_found`/`first_seen`/`fetched_at` if earlier; `yt_cleared_at` once done). A value counts as typed by a person, and stays, when an `edited` activity row names that field. A creator never contacted with nothing typed is deleted whole; otherwise name, profile_url, country, stats, sponsor fields, website and social links go, and a contacted lead keeps its email and the DM profile of its channel. Sponsor brands lose `why_them` and the API keys in `extra`; company/website/domain stay. (b) No contact for 12 months (latest of the contact dates and contact activity, else `created_at`): lead deleted with keys, contacts, Database entry and activity, unless creator `signed_up` / brand `won`; brand contacts the same per contact. (c) Soft-deleted leads and removed contacts: deleted 30 days after the delete. `outreach_dnc` is never touched. Nothing refreshes YouTube data in these tables: a new import is the only way to get fresh API data. **The finder never stores or exports contact details from YouTube API data** (privacy policy), so creator imports carry no email: the team adds it from the creator's site. Don't map an email column from a YouTube-derived file.
- **All "today" logic uses Asia/Karachi** (UTC+5, no DST), via `karachiToday()`/`karachiDayStart()` in `rules.ts` and `now() AT TIME ZONE 'Asia/Karachi'` in SQL. Working days per person: `outreach_team.works_saturday` (Mon–Sat vs Mon–Fri).
- **Stats** are aggregated in SQL (`outreach_user_stats`, `outreach_channel_stats`, `outreach_today_usage`, `outreach_match_keys`, `outreach_all_keys`) because PostgREST caps responses at 1,000 rows.
- **Partners** (schema v12, `features.partners`, `/admin/outreach/partners`): agencies, talent managers and individual connectors who get us creators in a country or niche. `outreach_partners` (`P-0001`; name, type `agency/talent_manager/connector`, company, email, phone/WhatsApp, LinkedIn, website, `countries` / `platforms` / `niches` arrays from `COUNTRIES` names / `PLATFORMS` ids / `NICHES`, `other_creators` free text, `source`, `introduced_by` creator lead, status `new/in_contact/active/paused/not_a_fit`, `terms`, `response_time`, owner, `last_contacted_at`, `follow_up_date`, notes, soft delete) and `outreach_partner_creators` (many-to-many with creator leads). **Same key rules as leads**: email (`email`), LinkedIn (`profile_url`) and website claim `outreach_keys` with `lead_type 'partner'`; the website key is the host (`domain`) except on shared link / social hosts (linktr.ee, linkedin.com, ...: the full URL, `profile_url`), `outreach_partner_site_key()` mirrored by `partnerSiteKey()` / `SHARED_LINK_HOSTS` in `rules.ts` (change both). DNC and fingerprints block adds and key changes in `outreach_partners_before_write`. Writes are SQL functions that log `outreach_activity` with `lead_type 'partner'` and their own actions (`partner_added/_edited/_contacted/_note/_status/_linked/_unlinked/_deleted/_restored`), so lead stats never count them: `outreach_partner_save()`, `outreach_partner_log()` (contact / note / status, `prev_state`), `outreach_partner_undo()` (own latest, 10 minutes; the lead undo route refuses partner rows), `outreach_partner_link()`, `outreach_partner_set_deleted()`. **Access** (`partnerAccess()` in `partners-server.ts`, enforced in the API): admins and super admins see and edit every partner; members add partners (always owned by them) and see only their own (404 otherwise, lists forced to their own, owner change 403); delete / restore super admins only. Routes `/api/admin/outreach/partners[/check|/undo|/[partnerId][/actions|/creators|/restore]]`. "Who can get me creators in X" = `?who=1&country=X` (`outreach_partners_for_country()`, most linked creators in X first; members: their own). **"Managed by"** on a creator lead (`ManagedBy` in the lead panel, `GET /api/admin/outreach/leads/creators/[leadId]/managers`): set / removed through `/partners/[id]/creators`, which needs access to both the partner and the creator; a member sees a partner they don't own by name and owner only, with "This creator has a manager. Check with <owner> before contacting." (`managedByNote()`). Today lists the caller's partner follow-ups due. **Retention**: no contact for 12 months → deleted with its keys, links and activity, except `active` and `paused` (`PARTNER_RETENTION_EXEMPT`); soft-deleted 30 days → deleted; contacted partners leave fingerprints like leads.
- **Creator Database / Client Database** (`/admin/outreach/database/creators|brands`): a promoted view of an existing lead, never a copy. `outreach_creator_db` / `outreach_brand_db` (one row per lead, `lead_id` PK) hold only what the lead lacks; name, email, links, subscribers, niche, country and the brand's **primary contact** stay on the lead and are edited through the lead edit, so duplicate/DNC rules are unchanged. Child rows: `outreach_creator_rates`, `outreach_brand_campaigns`. Brand contacts belong to the lead, not the Database (see Brand contacts). Every write is a SQL function that logs `db_added` / `db_removed` / `db_edited` (`changes = {field|rate|contact|campaign: {old, new}}`): `outreach_db_add()` (also restores a removed entry with its data; `p_status` for "add directly", which first creates the lead through `createLead()` in `src/lib/outreach/create.ts`, the same path as POST /leads), `outreach_db_remove()` (admins, soft: `removed_at`), `outreach_db_update()`, `outreach_db_item()`. A trigger blocks Database writes for a deleted lead (`outreach_deleted`). Tables, export and "Find matching creators" go through `outreach_db_creator_search()` / `outreach_db_brand_search()` (filters on rate rows, cheapest/typical = min/median in the filtered or main currency, mirrored by `cheapestAndTypical()`; budget filters compare one currency, default USD; lead niches match client `NICHES` by contains). Pure rules and validators: `src/lib/outreach/database.ts` (no imports, tested by outreach-check); server helpers: `database-server.ts`. **Quality rating is admins only**: the API strips it for members (lists, detail, history, CSV) and refuses it with 403. Removing an entry is admins only; members add and edit everything else. "On Infoishai" = the lead's `email_norm` matches a creator account with a public profile (`isCreatorPublic`), read-only. Rates and budgets are internal: nothing outside `/api/admin/outreach/*` reads these tables. "Add to Database?" is offered after `replied` (creators) / `call_booked`, `won` (brands) via `dbOffer` on the actions response.
- **Tests:** `npm run test:outreach` (pure logic, no writes). `node scripts/outreach-check.mjs --http --confirm=outreach-check` writes test data through the API; with `OUTREACH_TOKEN` and `TEST_OUTREACH_TOKEN_2` (two different outreach members) it also checks member-vs-member lead isolation, the assign routes and claims (concurrent claims don't overlap, cap holds; skipped while real unassigned leads exist); with `SUPER_ADMIN_TOKEN` and `TEST_TEAM_BRAND_EMAIL` / `_PASSWORD` (a disposable brand with a profile) it promotes that brand, checks its brand area, public profile and both logins still work, then removes it and checks it is a normal brand again. With `SUPER_ADMIN_TOKEN` it also sends 1,050 synthetic Apollo rows (YC header shape) and a 1,000-row brand file through the routes in 200-row batches, prints per-batch times and purges the test brands. Partners (after the partners migration): with `SUPER_ADMIN_TOKEN` it checks duplicates across partners and leads, shared link hosts, DNC, the creator link and "Managed by", actions and undo, soft delete; with both member tokens also member-vs-member access and the "check with <owner>" note. Role access: `OUTREACH_TOKEN` checks in `scripts/security-check.mjs`.

### Database Schema

`supabase/schema.sql` is the base schema. Everything added since lives in standalone `supabase/*_migration.sql` files. There is no migration runner. The current schema is `schema.sql` plus every migration file — but a migration file existing doesn't guarantee it was actually run; when in doubt, check the live table with a read-only query rather than trusting the file list. New schema changes should follow the same pattern: write a new `supabase/<feature>_migration.sql` and tell the user to run it in the Supabase SQL Editor. Permission classifiers may block direct DDL from the agent. When that happens, write the migration file and tell the user to run it.

**Always check live column types before writing a foreign key** or any column that must match another table. Ask the user to run (or run read-only) `SELECT table_name, column_name, data_type, character_maximum_length FROM information_schema.columns WHERE table_schema = 'public' AND table_name IN (...)` and copy the type exactly. Ids are `VARCHAR(255)` on the live database (`creators.id`, `users.id`, and the rest), even where `schema.sql` says `UUID`, so a `UUID` foreign key fails. Treat ids as plain strings in code too: no `.uuid()` validation, no UUID casts.

**Every new table migration must include `ALTER TABLE <table> ENABLE ROW LEVEL SECURITY;` and `GRANT SELECT, INSERT, UPDATE, DELETE ON public.<table> TO service_role;`** — Supabase stopped auto-granting Data API access to new tables in `public` as of their Oct 30 change (see `supabase/grants_migration.sql`), so a table without that explicit grant is unreachable by this app's own service-role key. Never grant to `anon` or `authenticated`: this app's RLS policies are decorative (see Known Limitations #1 below), so a grant to either of those roles would be real, unauthenticated, direct table access with nothing in front of it.

**Core:** users, creators, creator_platforms, creator_services, creator_portfolio, brands, deals, deal_messages, conversations, messages, reviews, notifications, saved_creators, payments

**Campaigns (the brief/application layer):** campaigns, campaign_deliverables (the campaign's required-deliverables list, set at creation — not the same table as `creator_deliverables` below), campaign_applications

**Campaign workflow (one creator's engagement on one campaign — see Campaign Workflow above):** campaign_creators, campaign_offers, campaign_contracts, creator_deliverables, deliverable_results, creator_payments, payout_methods, campaign_creator_events, campaign_share_links

**Referral:** referral_partners, referral_signups, referral_commissions, referral_payouts

**Admin/Ops:** contact_messages, newsletter_subscribers

**Outreach (admin-only lead tracking, see Outreach below):** outreach_creators, outreach_brands, outreach_partners, outreach_partner_creators, outreach_keys, outreach_dnc, outreach_activity, outreach_mailboxes, outreach_team, outreach_creator_db, outreach_creator_rates, outreach_brand_db, outreach_brand_contacts, outreach_brand_campaigns

**Infrastructure:** rate_limits

**Key column notes:**
- `users.role`: `'user' | 'admin' | 'super_admin' | 'outreach'`. `users.must_change_password` forces a new password on first admin login (only older team accounts, created with a temporary password before team members had to sign up themselves).
- `deals.deliverables`: JSONB array of `{id, description, is_completed}`
- `creators.niches` and `campaigns.category`: niche names from `NICHES` in `src/utils/constants.ts` (24 entries, the single list). `campaigns.category` held its own slugs (`ai`, `saas`, ...) before `supabase/update_niches_migration.sql`; the app shows any value not in `NICHES` as "Other". Platform ids likewise come only from `PLATFORMS` there; a removed platform on an old row shows as "Other platform" via `platformName()`.
- `creators.profile_views`: INTEGER counter, incremented by public API
- Platform fee: **none on the self-serve platform**. Infoishai is free for brands and creators. `PLATFORM_FEE_PERCENTAGE` in `src/utils/constants.ts` is `0`, so a new deal's `creator_payout` equals its `amount`. Deals created before 2026-10-27 still store a 10% `platform_fee` and a reduced `creator_payout`; don't backfill them, and the UI shows the full `amount` for every deal. The campaign workflow's `creator_payments` never had a platform fee. User-facing copy says: "Infoishai is free for brands and creators. There are no platform fees." **Managed deals are the one exception** (Terms, "Managed Deals"): any paid deal Infoishai brings to a creator or brand runs as a managed deal; the brand pays the creator fee plus a 10% Infoishai fee, Infoishai keeps 10% of the creator fee at payout, Infoishai invoices the brand and pays the creator within 3 business days of each brand payment (bank transfer, Wise or Payoneer), fees confirmed in writing before work starts, no cryptocurrency. Managed deals run outside the app: nothing in `deals` or `creator_payments` charges a fee, and `PLATFORM_FEE_PERCENTAGE` stays `0`.
- Referral commission: `commission_rate` × `PLATFORM_FEE_RATE` (a separate constant, `0.05`, in `src/lib/referral-commissions.ts`) × the deal amount. It does NOT read `PLATFORM_FEE_PERCENTAGE`, so if re-enabled, commissions would be non-zero (1% of the deal at the default 20% rate) even though deals charge no fee. **The program is paused:** `REFERRAL_COMMISSIONS_ENABLED = false` in `src/config/product.ts` stops new commission rows and commission notifications, hides earnings/payout UI on the partner dashboard, and keeps signup tracking (signup status still advances on completed deals). Don't re-enable it without asking.

### API Route Conventions

Every API route lives under `src/app/api/` and exports named functions (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`).

- Request body validation with `zod` (`Schema.safeParse`, 400 + `error.flatten().fieldErrors` on failure)
- Ownership checks compare the authenticated `x-profile-id`/`x-user-type` against the resource. Never trust an id passed in the body for who the caller is.
- Response shape: `{ error: string }` with appropriate status on failure (catch-all to 500 "Internal server error"); `{ <resource>: ... }` on success; `{ message, <resource> }` for creates
- GET list routes take `limit`/`offset` query params, clamped server-side
- Use `captureError()` from `src/lib/error-tracking.ts` in catch blocks for Sentry tracking

**Protected route pattern:**
```typescript
import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'

export async function GET(request: NextRequest) {
  const userId = request.headers.get('x-user-id')
  if (!userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const supabase = createServerSupabase()
  // ... your logic
}
```

**Admin route pattern** (use `requireSuperAdmin(request)` from `src/lib/admin-auth.ts` instead for super-admin-only actions):
```typescript
const userRole = request.headers.get('x-user-role')
if (userRole !== 'admin' && userRole !== 'super_admin') {
  return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
}
```

### Middleware (src/middleware.ts)

Handles three concerns:
1. JWT verification on protected routes
2. Security headers (CSP, HSTS, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy) on ALL responses
3. Admin page redirects for unauthenticated users

**When adding new API routes:** if the route is public (no auth needed), add it to the public routes list in middleware. If the route needs optional auth (works with or without login), add it to the optional-auth list. Everything else requires auth by default.

**When adding new external scripts or domains:** add the domain to the appropriate CSP directive in middleware and document why.

### Rate Limiting

Database-backed (Postgres, `rate_limits` table). Import from `src/lib/rate-limit.ts`. Apply to all sensitive endpoints (auth, contact, public write endpoints). Fails open (allows requests) if the database query fails, so it never blocks legitimate traffic due to a DB hiccup. Never use in-memory Maps/Sets for rate limiting. Vercel serverless functions have no shared memory between invocations.

### Error Handling

- Use `captureError()` and `captureMessage()` from `src/lib/error-tracking.ts` for Sentry tracking
- Every API route should have try/catch around the main logic
- Return proper HTTP status codes (400 bad input, 401 unauthorized, 403 forbidden, 404 not found, 500 server errors)
- Never expose internal error details to the client. Log server-side, return generic message.
- `src/app/error.tsx` and `src/app/global-error.tsx` handle unhandled client errors
- Every new API route exports `export const dynamic = 'force-dynamic'` AND `export const fetchCache = 'force-no-store'`. None of our routes should ever be statically pre-rendered or cached. `force-dynamic` alone does NOT stop Next 14.2 from caching the Supabase client's fetches inside a route handler: a route exporting only GET (or GET + PUT, since Next's `hasNonStaticMethods()` forgets to check PUT) gets "auto cache" with a one-year revalidate, so its reads go stale and a PUT that SELECTs before writing acts on stale rows.
- Every page using `useSearchParams()` wraps the part of the component tree that calls it in `<Suspense>` (rename the body to a `*Content` component, wrap it from the default export) — otherwise `next build` fails. Check this whenever you add or touch a page that reads search params.
- `captureError()` rethrows (doesn't report/swallow) any error carrying Next's internal `digest` (`DYNAMIC_SERVER_USAGE`, `NEXT_REDIRECT`, `NEXT_NOT_FOUND`) — don't wrap calls to `redirect()`/`notFound()` or dynamic-rendering-triggering APIs in a try/catch that reports to captureError without accounting for this.

### Payments

`stripe`/`@stripe/stripe-js` were removed in the audit and are not coming back without explicit instruction. **This is payment TRACKING, not payment processing — no money ever moves through the app, on either the old `deals` flow or the campaign workflow's `creator_payments`.** The brand pays the creator externally (bank transfer, Wise, PayPal, etc.) and marks the record as paid; the creator confirms they received it. In UI copy, describe it as: "Payments are made directly between brand and creator. Infoishai keeps the record." Never claim Infoishai holds or protects funds, and never describe Stripe or automatic payouts as a working feature.

**Scope: this rule is about the self-serve platform** (the marketplace, deals, and the campaign workflow brands run themselves). Self-serve copy stays exactly as above. **The managed service (`/pricing`, "Managed Service" in the nav) and managed deals are different:** there Infoishai acts as the client's agency, invoices the brand (creator fee + 10% Infoishai fee), keeps 10% of the creator fee and pays the creator itself within 3 business days of each brand payment (see Platform fee under Key column notes). Managed-service copy may say so (e.g. "One invoice covers creator fees and our management fee."). Keep the two apart: never put agency/invoicing language on self-serve surfaces, and never say the self-serve platform holds, moves, or protects money.

- `creator_payments`: one row per payment (`type`: full/upfront/final/milestone; `status`: scheduled → due → marked_paid → confirmed, or disputed/cancelled). `src/lib/payments/{engine,provider}.ts`. Milestone payments carry `deliverable_ids` (TEXT[], not uuid[] — ids here are app-generated VARCHAR(255), not real Postgres UUIDs) scoping which deliverables they're due against.
- `payout_methods`: a creator's payout details, encrypted at rest (`src/lib/payments/crypto.ts`, `key_version` column so a future key rotation doesn't break old records). `GET /api/campaign-creators/[id]/payout-details` is the ONLY endpoint that returns the decrypted value, and only once the contract is `fully_signed` — everywhere else shows a masked preview. Don't add another endpoint that reveals raw details without matching that gate.
- **Race safety:** mark-paid/confirm/dispute/cancel are single conditional `UPDATE ... WHERE status IN (...)` statements — Postgres makes a second concurrent call match zero rows instead of double-applying, and the route treats that as an idempotent no-op (not an error) if the end state already matches. Splitting a payment uses the `split_payment()` Postgres function with `SELECT ... FOR UPDATE` row locking, same pattern as `accept_campaign_offer()`. See `scripts/race-check.mjs`. Don't "simplify" these into plain SELECT-then-UPDATE application code — that reintroduces the race.

### Cookie Consent

`src/components/CookieConsent.tsx` gates GA4 scripts behind user consent. If you add any new tracking or third-party scripts, gate them behind the cookie consent check.

## Frontend Structure

### Components

- Use `'use client'` directive ONLY when the component needs browser APIs, event handlers, hooks, or state. Default to server components.
- Import images with `next/image` (`<Image>`), never plain `<img>` tags
- Use Tailwind utility classes. No CSS modules, no styled-components, no inline `style` props unless absolutely necessary.
- Use `cn()` from `src/lib/utils.ts` (wraps `clsx` + `tailwind-merge`) for conditional class merging
- Icons: `import { IconName } from 'lucide-react'` — always import individual icons, never barrel export

### Three Headers, Two Footers

Header implementations (keep them in sync for sitewide changes):
1. `src/components/header.tsx` — THE public header, on every public page (blog, tools, country pages, contact, legal, help, /creators, /creators/[username], /campaigns for logged-out visitors). Handles guest/brand/creator/admin states itself.
2. `src/components/DashboardHeader.tsx` — logged-in dashboard/settings/messages pages, and /creators, /campaigns for logged-in brands/creators
3. `Navigation` inside `src/components/landing/index.tsx` — homepage/about/pricing; just `<Header overlay />` (transparent over the hero), not a separate implementation

The brand mark is rendered only through `src/components/Logo.tsx` (`LOGO_MARK_SRC`).

Two footers:
1. `src/components/footer.tsx` — public pages
2. `Footer` inside `src/components/landing/index.tsx` — homepage/about

### Landing Page

`src/app/page.tsx` is a thin wrapper. The actual homepage sections (~18 named exports: `HeroSection`, `ForBrandsSection`, `FAQSection`, etc.) are all in `src/components/landing/index.tsx`. Check there for "landing page" changes.

### Page Conventions

- Every page should export `metadata` (or `generateMetadata()` for dynamic) with at minimum: `title`, `description`
- Title template from layout: `"Page Name | Infoishai"`
- Public-facing pages must have a single `<h1>` tag
- Dashboard and admin pages should be `noindex` (handled by robots.ts, verify when adding new private routes)
- Blog and country pages use ISR: `export const revalidate = 86400` (24 hours)
- Marketplace/campaign pages use: `export const revalidate = 3600` (1 hour)

## File Organization

```
src/
  app/                  # Next.js App Router pages and API routes
    api/                # API routes (route.ts files), incl.
                        #   api/campaign-creators/[id]/{offers,contracts,deliverables,
                        #   payments,events}/, api/contracts/[id], api/payout-methods/,
                        #   api/dashboard/action-needed
    (auth)/             # Auth pages (login, signup, forgot-password)
    admin/              # Admin dashboard
    dashboard/          # User dashboard, incl. campaigns/[id]/tracker (brand),
                        #   my-campaigns/[id] (creator), go/[campaignCreatorId]
                        #   (server-rendered deep-link resolver, not client-rendered)
    blog/               # Blog
    influencers/        # Country landing pages
    tools/              # Tool pages
    campaigns/          # Campaign pages
    creators/           # Creator marketplace + profiles
  components/           # React components
    admin/              # Admin components
    applications/       # Campaign application components
    campaigns/          # Campaign components, incl. drawer/ (CampaignCreatorDrawer tabs:
                         #   Offer/Contract/Deliverables/Payments/Activity) and
                         #   ActionNeededWidget, PendingOffersWidget, ResultsTodoWidget, etc.
    creator/            # Creator profile components
    dashboard/          # Dashboard components
    deals/              # Deal components (old 1:1 flow, separate from the campaign workflow)
    influencers/        # Country FAQ components
    landing/index.tsx   # ALL homepage sections (18 exports)
    marketplace/        # Creator search/filter components
    messaging/          # Chat/message components (ChatThread renders actionable
                         #   system-message cards via campaign-creator-cta.ts)
    partner/            # Referral partner components
    referral/           # Referral banner
    seo/                # JSON-LD and SEO components
    CookieConsent.tsx   # Cookie consent banner
  config/product.ts     # App configuration
  hooks/                # Custom hooks (only usePartner.ts is active)
  lib/
    rate-limit.ts       # Database-backed rate limiting
    db.ts               # Server-side Supabase client (service-role key)
    supabase.ts         # Client-side Supabase client (anon key)
    analytics.ts        # GA4 event tracking helpers
    error-tracking.ts   # Sentry wrapper (captureError, captureMessage)
    utils.ts            # cn() helper and other utilities
    referral.ts         # Referral tracking
    referral-commissions.ts  # Commission calculations
    notifications.ts    # Notification helpers
    campaign-creator-auth.ts       # loadAuthorizedCampaignCreatorRow() + friends —
                                    #   the ownership check behind every campaign-creator route
    campaign-creator-events.ts     # recordCampaignCreatorAction() — event log + chat
                                    #   message + notification, all in one call
    campaign-creator-next-step.ts  # getNextStep() — the one "whose turn is it" helper
    campaign-creator-cta.ts        # EVENT_CTA lookup — chat card button + deep link per eventType
    contracts/                     # lifecycle.ts, render.ts, template.ts
    payments/                      # engine.ts, provider.ts, crypto.ts
  middleware.ts         # JWT verification + security headers + admin redirects
  types/                # TypeScript type definitions
  utils/                # Utility functions (admin, auth, constants, validation)
supabase/               # SQL schema and migration files
scripts/                # security-check.mjs, race-check.mjs (see Commands above)
```

## Feature Areas

- **Referral/partner system** (`docs/REFERRAL_SYSTEM.md`): partners get a referral link, signups tracked via cookie through profile completion, commissions calculated when a referred creator's deal is approved. Dashboard at `/dashboard/partner`, admin at `/admin/partners`.
- **Campaigns**: brands post campaigns, creators browse/apply (`/campaigns`, `/api/campaigns`, `/api/applications`). Once a creator is attached (shortlisted directly or hired from an application), the **Campaign Workflow** (see Architecture above) takes over for that pairing: offer → contract → deliverables → payment tracking, at `/dashboard/campaigns/[id]/tracker` (brand) and `/dashboard/my-campaigns/[id]` (creator).
- **Admin back office**: `/admin/*` pages + `/api/admin/*` routes for users, creators, brands, deals, partners, newsletter/contact, activity log, analytics.
- **Programmatic SEO**: 9 country landing pages under `src/app/influencers/` and 18+ blog posts under `src/app/blog/`.

## DO NOT

- **Do not install new dependencies** without asking first. Check if existing packages cover the need.
- **Do not modify `src/middleware.ts`** without understanding the full auth flow. A bug here locks everyone out or lets everyone in.
- **Do not use Supabase Auth** methods (`supabase.auth.signIn()`, `supabase.auth.signUp()`, etc.).
- **Do not put secrets in client-side code.** Only `NEXT_PUBLIC_*` env vars are safe for the browser.
- **Do not use `dangerouslySetInnerHTML`** unless rendering JSON-LD scripts with `JSON.stringify()` on server-controlled data.
- **Do not commit `.env` or `.env.local`** files. Update `.env.example` if you add new env vars.
- **Do not add files to `data/` or `public/uploads/`** — these are gitignored after a PII cleanup. Use Supabase Storage for uploads.
- **Do not use in-memory storage** (Maps, Sets, global variables) for anything that needs to persist across requests. Vercel serverless functions have no shared memory.
- **Do not skip TypeScript types.** No `any` unless unavoidable, with a `// TODO: type this properly` comment.
- **Do not use `console.log` for error handling.** Use `captureError()` for Sentry tracking.
- **Do not recreate dead code** that was removed in the audit: Prisma, pg Pool, empty AI/social stubs, unused hooks, shadcn/ui config.
- **Never claim the self-serve platform holds or protects funds**, and never describe Stripe or automatic payouts as a working feature, in any UI copy, email, metadata, or doc. On the self-serve platform, payments are made directly between brand and creator and Infoishai keeps the record. The managed service and managed deals are the one exception: Infoishai invoices the brand and pays creators as their agency, with a 10% + 10% fee (see **Payments**).
- **Legal pages** (`/privacy`, `/terms`): the operator details (Infoishai Ltd, a company registered in England and Wales: name, company number, registered office, the operator line, the footer company line, the "Last updated" date) and the YouTube/Google policy URLs live in `src/config/legal.ts`; change them there, not in the pages or footers. Infoishai Ltd is the data controller in the privacy policy, and the Terms are governed by the laws and courts of England and Wales.

## Known Limitations (work around, do not "fix" the architecture)

1. **The public schema is locked to `service_role` only** (`supabase/lockdown_migration.sql`). RLS is enabled on every table with zero policies, which means deny-all to every role except `service_role` (it has `BYPASSRLS`) — `anon` and `authenticated` have no table/sequence/function grants at all, by default privilege as well as explicitly, so a future table starts locked down too. All real authorization is in the API route layer (`createServerSupabase()`, service-role key, server-side only). **Never add an RLS policy or a grant for `anon`/`authenticated`** — if a table ever needs a real RLS policy (e.g. to eventually support the Supabase client directly), that's a deliberate architecture change to discuss first, not a default to restore. (This replaces the previous note here: earlier, several tables had an actually-permissive `qual = true` "Allow all" policy combined with real grants to `anon`/`authenticated` — not decorative, a live unauthenticated read/write hole — found and closed via this migration.)
2. **No email sending capability.** SMTP env vars exist but no email code is wired up. Ask before implementing.
3. **Google Login button was removed.** No OAuth provider is configured. Do not add OAuth without explicit instruction.
4. **Instagram Profile Analyzer** (`/tools/instagram-profile-analyzer`) calls a dead backend. Non-functional. Do not fix without instruction on what API to use.

## Before Every Change

1. Read the file(s) you are about to modify
2. Understand the existing patterns in that file
3. Follow the same patterns (naming, error handling, response format)
4. Run `npm run build` after changes to catch TypeScript errors
5. Run `npm run lint` to check for lint issues

## After Every Change

1. Verify the build passes: `npm run build`
2. If you modified an API route, test it with curl or describe how to test
3. If you modified a page, describe what changed visually
4. If you added an env var, update `.env.example`
5. If you added a new external domain, update CSP in middleware
6. Commit with conventional commits: `feat:`, `fix:`, `chore:`, `perf:`, `a11y:`, `security:`, `docs:`, `test:`

## Content Writing Rules (for any user-facing text)

- Clear, simple language. Short sentences. Active voice.
- Use "you/your" to address the reader.
- No em dashes (use commas or periods).
- BANNED WORDS: can, may, just, that, very, really, literally, actually, certainly, probably, basically, could, maybe, delve, embark, enlightening, esteemed, shed light, craft/crafting, imagine, realm, game-changer, unlock, discover, skyrocket, abyss, not alone, in a world where, revolutionize, disruptive, utilize, dive deep, tapestry, illuminate, unveil, pivotal, intricate, elucidate, hence, furthermore, however, harness, exciting, groundbreaking, cutting-edge, remarkable, remains to be seen, glimpse into, navigating, landscape, stark, testament, in summary, moreover, boost, skyrocketing, opened up, powerful, inquiries, ever-evolving.