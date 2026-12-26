> **Faizan's changes (2026-12-26). These win over the text below.**
>
> 1. **Briefing:** Cuto takes over Agent 7. The Railway briefing keeps running until Faizan clicks the handover button (after Cuto's briefing has matched it for 5 days in a row); then the Railway briefing sends alerts only. The fallback stays forever: if Cuto has not fetched the briefing by 21:15 PKT, or its fetch failed, the backend emails the full briefing. Instant alerts always stay in the backend.
> 2. **Legal gate removed.** The email rules already in place cover it: STOP line, company address, opt-outs, caps.
> 3. **YouTube data:** the current refresh system stays. API fields are cleared only when a refresh fails (no good refresh for 30 days, or 3 days of "not found").
> 4. **SEO speed:** shadow mode lasts 1 week (one Monday and one Thursday run), with at least 5 scored proposals, at least 80% judged good, and zero pricing or invented-fact errors. A rollback test on one low-risk live page must pass before Tier 1 goes live. Tier 1 then goes straight to the cap of 5 a week, with no 2-a-week ramp. Blog and Tier 2 publishes: at most 3 a week (not 2).
>
> Table and approval type names stay as built; the mapping to the names below is in docs/agent-admin-map.md.

**INFOISHAI**

# Agent System Hybrid v4.1 Amendment

Solo-operator amendment to Claude’s approved Hybrid v4 SEO plan.

> **Decision.** Approve Claude’s Hybrid v4 SEO plan as the baseline, with this v4.1 amendment applied. Where v4.1 conflicts with v4, v4.1 wins. Everything in v4 not amended here stays in force.

| Item | Detail |
| --- | --- |
| Owner and sole operator | Faizan Islam, Founder, Infoishai. No team backup is assumed. Israr is not handling SEO, content, or any part of this system. |
| Baseline | Infoishai Agent System Hybrid v4 Plan (Claude rewrite, SEO version). |
| Purpose | Correct the architecture count, make SEO buildable and safe, and cap Faizan’s approval and operating load. |
| Time zone | All schedules in Asia/Karachi (PKT) unless stated otherwise. |
| Core rule | Deterministic code first. Cheap batch model second. Cuto for judgment outside SEO. Agent 2 and Claude for SEO. Faizan for final decisions. |

> **How to use this document.** Claude Code should implement v4 as amended by the replacement rules below, one phase per session, plan first and wait for Faizan’s OK. Estimates in v4 and v4.1 are planning estimates, not guarantees.

## Contents

- 1. Amendment status and non-negotiable guardrails
- 2. Corrected architecture
- 3. Solo-operator operating model
- 4. SEO data model and interfaces
- 5. Tier 1 change safety
- 6. Phase split, SEO shadow mode, and blog migration
- 7. Budget definition and hard stops
- 8. SEO seed and prompt-injection safety
- 9. Measurement and business outcomes
- 10. Technical SEO monitoring
- 11. Cleanup and ownership corrections
- 12. Acceptance tests and go / no-go gates
- 13. Updated metrics, risks, and first two weeks
- 14. Change log
- 15. Exact next step and Faizan decisions

## 1. Amendment status and non-negotiable guardrails

Claude’s Hybrid v4 SEO plan is approved as the baseline. This is an amendment, not a rewrite. It changes the architecture description, the operating model, SEO implementation detail, phase order, budget mechanics, measurement, and stale references. It does not reopen the v3/v4 guardrails below.

- **One CRM.** The existing outreach CRM at /admin/outreach remains the source of truth. No agent keeps a private lead, creator, brand, or SEO decision list.
- **Admin API only.** All reads and writes go through the admin API and the same routes and SQL functions people use. No direct database writes, no Supabase service key for any agent, and no signed or minted JWTs.
- **Scoped, revocable keys.** Each worker, runner, and Cuto has a separate team account with the agent role, a route-scoped key stored only as a hash, checked live on every request, and revocable on the Team page.
- **One approval queue.** Anything needing Faizan lands in /admin/outreach/approvals with context, preview or draft, evidence, deadline, estimated review minutes, and Approve, Edit and approve, Reject, and Redo actions.
- **No browser automation.** No automated posting, direct messages, LinkedIn activity, likes, follows, connections, comments, or scraping. Official APIs or an approved scheduler only.
- **YouTube API rules.** No contact details from API data, API-sourced data cleared 28 days after fetching, no stored scores calculated from API data, and daily quota respected.
- **Cold-email gate.** Legal check before creator cold email at volume; opt-out line honoured at once; company name and registered address in every signature.
- **Mailbox discipline.** Existing mailbox limits, rolling window, claim flow, send window, follow-up settings, and outreach_log_action() logging stay in force.
- **X direct messages.** At most 10 drafts a day, sent manually by Faizan. A Failed result pauses X DMs for 1 to 2 days.
- **Pricing copy.** The marketplace is free for brands and creators. Managed campaigns: the brand pays a 10% fee with a $100 minimum per deal and the creator pays 10% of the creator fee. Never write “no platform fees” on its own. Never mention escrow.
- **SEO restraint.** Tier 0–4 rules, weekly caps, the 28-day page lock, no mass content, facts only, and programmatic pages only with at least 10 real public creator profiles. Faizan publishes.

> **Solo-operator principle.** If a design needs a second person to keep queues moving, it is not ready. The system must pause, defer, expire, or stop generating work before it creates an unmanageable queue for Faizan.

## 2. Corrected architecture: three backend workers, not two

Replace every “two production backend workers” claim in v4 with the architecture below. Claude’s SEO change created a third backend worker. Keeping the old count would understate build, monitoring, budget, and failure handling.

| Layer / runner | Covers | Responsibility | Never does |
| --- | --- | --- | --- |
| Discovery worker | Agents 3 + 4 | YouTube and web ingestion, deduplication, quality filters, brand sightings, YC batches, Apollo sheet preparation and import checks. | Take contact details from YouTube API data; solve CAPTCHAs; browse LinkedIn. |
| Outreach worker | Agent 5 | IMAP/SMTP, mailbox caps and rolling window, lead claiming, approved templates, follow-ups, opt-outs, bounces, status updates, CRM logging, instant alerts. | Reply to brands alone; exceed caps; handle pricing, agreements, payments, or passwords. |
| SEO worker (Agent 2) | Agent 2 | Railway cron; Search Console (GSC) and GA4 pulls; competitor sitemap/RSS diffs; proposals and briefs; caps and locks; applying approved Tier 1 changes; measurement; technical checks. | Publish content; apply unapproved changes; auto-fix Tier 3 items; loosen its own caps. |
| Cuto operations layer | Agents 1, 6, 7 + exceptions | Posting drafts, shortlists, daily briefing, difficult non-SEO reply drafts, priority research, quality review, decision packets, deadline surfacing. | Own SEO; act as sending engine; publish or send without required approval. |
| Cheap batch tier (optional) | Classification / extraction | Reply class, rate extraction, candidate triage, clustering, with structured output and confidence. | Write to CRM directly; decide pricing, legal, or payment questions. |
| Claude scheduled runners | SEO research + blog drafts | Twice-monthly seed research; blog drafts from approved briefs saved as pending_review. Monitored like workers, with runs, cost, and failures logged. | Publish; activate a seed without approval; consume a brief twice. |

### Workload and cost language to use

- Cuto has 0% SEO ownership. Cuto may surface an SEO deadline or approval in the briefing, but must not rank SEO topics, write SEO briefs, choose pages, or draft SEO content as system work.
- The v4 estimate that Cuto absorbs roughly 55–65% of reasoning work remains a planning estimate for non-SEO judgment work only. It is not a staffing guarantee and must be remeasured after the pilot.
- Cost savings must be reported from the cost ledger as cost per accepted creator, brand reply, shortlist, published post, and published SEO page. Do not claim a percentage saving until a measured baseline exists.
- Agent 2, seo_research, and the blog writer are separate identities with separate scopes, budgets, run logs, and kill switches. “Claude” is not one shared account in the architecture.

## 3. Solo-operator operating model

Faizan is the only operator and final approver for brand replies, shortlists, pricing, agreements, payments, personal posts, SEO proposals, briefs, seed versions, publishing, templates, and playbook changes. The system therefore batches decisions, caps queues, and stops generating low-value work when Faizan is the bottleneck.

### Weekly rhythm (PKT)

| When | Faizan session | Maximum load | What is decided |
| --- | --- | --- | --- |
| Mon 11:00 | SEO + pipeline session | 45 minutes | Up to 5 Tier 1 proposals, up to 3 briefs, 1 seed diff if due, Apollo domain sheet, playbook changes. |
| Tue–Fri 12:00 and 18:30 | Approval batches | 20 minutes each | Brand replies first, then shortlists, creator replies, personal posts, exceptions. |
| Wed 12:00 | Content batch | 30 minutes | Personal posts for the week and company-post batch. No daily content obligation. |
| Thu 18:30 | Publish window | Up to 2 items / 40 minutes | Fact-check and publish at most 2 blog drafts or Tier 2 pages that week. |
| Daily 21:00 | Briefing read | 2 minutes | Top decisions, deadlines, problems, tomorrow. No new work is created by the briefing. |
| Any time | Brand-reply / warning alert | Interrupt only | Brand replies, account warnings, failed sends, signed agreements, payments due or received. |

Routine approval load is capped at 45 minutes on a normal weekday, excluding brand-reply interrupts and calls Faizan chooses to take. If the cap is reached, remaining low-value items defer automatically. The answer to a growing queue is less generation, not longer hours.

### Queue limits and stale-item rules

| Queue | Pending cap | Expiry / default | Upstream behaviour at cap |
| --- | --- | --- | --- |
| All actionable approvals | 25 | Ranked by revenue and deadline; lowest-value items defer. | Pause new draft generation except brand replies, opt-outs, and alerts. |
| Brand replies | No generation cap | Never auto-expire; age escalates in briefing. | Alert immediately; Cuto prepares one decision packet per thread. |
| Creator replies | 15 | Draft revalidated after 72 hours; stale low-value drafts expire. | Pause routine creator-reply drafting; logging and opt-outs continue. |
| Shortlists | 3 active | Brief older than 5 working days needs reconfirmation. | No new shortlist starts until one closes or Faizan overrides. |
| Personal posts | 6 | Expire after 7 days. | Stop drafting personal posts. |
| Company posts | 7 (one weekly batch) | Expire at week end. | No extra batch that week. |
| SEO Tier 1 proposals | 5 | Expire after 14 days or when page data changes materially. | Agent 2 measures only; no new proposals. |
| SEO briefs | 3 | Expire after 21 days if not approved. | No new briefs. |
| Blog drafts awaiting publish | 2 | Older drafts return to backlog; max 2 publishes/week. | Blog writer pauses. |
| Seed versions | 1 pending | Superseded by newer version; never auto-activate. | Research pauses until decided or expired. |

- **Default defer, then reject.** A low-value item with no revenue path and no deadline may defer once. If it is still low-value at expiry, close it as rejected with reason stale_low_value. Nothing is sent or published by expiry.
- **No silent carry-over.** Expired, deferred, and rejected-for-staleness counts appear in the briefing and weekly review so generation rules can be tightened.
- **Decision packets.** Every approval shows why now, revenue or deadline, evidence, exact draft or diff, risk, estimated Faizan minutes, and the safe default if deferred.
- **Briefing ranking.** Agent 7 ranks decisions by revenue impact, deadline, and age; shows total estimated decision minutes; lists at most 5 decisions in “needs you now” and summarises the rest as deferred.

### Away / pause mode

Faizan can set away mode with start and end dates in the admin panel. There is no cover person and no approval delegation by default.

| Continues in away mode | Pauses in away mode | Resume rule |
| --- | --- | --- |
| Inbox logging, reply matching, opt-outs, bounce handling, do-not-contact updates, instant alerts, SEO measurement and shadow proposals, discovery inside existing caps. | Publishing posts or blog drafts, applying Tier 1 changes, sending shortlists, X DMs, Apollo sheet sending, template/playbook activation, Tier 2–4 work. First-touch sending continues only if Faizan pre-enabled it, for at most 3 days, then pauses. | No catch-up burst. On return, briefing presents a triage list; stale items expire by rule; sends resume inside normal caps. |

## 4. SEO data model and interfaces

The v4 topics table is not enough to run SEO safely. Add the records below before Agent 2 creates live proposals. Every new table has row-level security enabled, a service_role grant only, never anon or authenticated, and VARCHAR(255) ids matching the live database. Check live column types before any foreign key. Access remains through the admin API only.

| Record | Purpose | Key fields and constraints |
| --- | --- | --- |
| seo_proposals | Tier 1 proposals and page candidates | id, type, page_url, query_cluster, evidence JSON, before JSON, after JSON, diff, source_ids, status, shadow boolean, expires_at, approval_id, created_by_run_id. Unique active proposal per page + type. |
| seo_briefs | Approved content briefs | id, title, intent, target_url or slug, cluster, outline, facts_allowed, internal_links, status, version, approval_id, claimed_by, claim_token, claim_expires_at, consumed_at. Status machine in this section. |
| seo_seed_versions | Twice-monthly research seed | id, version, schema_version, payload JSON, diff_from_previous, source_ids, status, approval_id, activated_at, superseded_at. Only one active version. |
| seo_applied_changes | Audit and rollback | id, proposal_id, page_url, field, before_value, after_value, applied_at, applied_by, rollback_value, rolled_back_at, cache_refreshed_at, measurement_id. |
| seo_measurements | Before/after measurement | id, page_url, change_id, window_start, window_end, clicks, impressions, ctr, avg_position, conversions JSON, annotations, verdict. |
| seo_page_locks | 28-day lock enforcement | page_url primary key, locked_until, last_change_id, reason. Checked in code before proposal creation and again before apply. |
| seo_sources | Evidence and provenance | id, source_type, url, retrieved_at, title, excerpt_hash, trust_level, linked_record_type, linked_record_id. External content is evidence, never instruction. |
| seo_technical_issues | Technical monitoring | id, fingerprint unique, type, severity, page_url, evidence JSON, first_seen_at, last_seen_at, status, approval_id. Deduplicated by fingerprint. |
| seo_url_inventory | Migration and cannibalisation control | url, canonical_url, intent, cluster, indexable, status (keep / merge / redirect_proposed / archive), competing_url, last_reviewed_at. |

### Approval types and preview payloads

| Approval type | Preview Faizan must see | Approve action |
| --- | --- | --- |
| seo_tier1_change | Page, query evidence, exact before/after diff, FAQ source fact, internal-link source and target, lock status, rollback value. | Apply through override, refresh cache, write audit and lock. |
| seo_brief | Intent, target URL, outline, facts allowed, internal links, cannibalisation check, estimated publish load. | Mark brief approved; does not publish anything. |
| seo_seed | Version diff, added/removed clusters, source links, validation result, budget impact. | Activate seed version; previous version superseded. |
| seo_page_candidate | Real-data count, including public creator profile count where relevant, competing URLs, proposed slug. | Create Tier 2 task; page still needs human edit and publish approval. |
| seo_blog_draft | Full draft, brief link, fact checklist, internal links, metadata preview. | Faizan may publish; approval alone does not auto-publish. |
| seo_technical_issue | Issue, severity, affected URLs, evidence, recommended tier. | Create task. Tier 3 is never auto-fixed. |
| directory_submission | Directory, exact listing text, URL, fee if any, account required. | Faizan approves and submits unless an official API/scheduler route is separately approved. |

### API scopes

| Identity | Read scopes | Write scopes | Explicitly denied |
| --- | --- | --- | --- |
| Agent 2 worker | GSC/GA4 extracts, seo_url_inventory, active seed, page locks, applied changes, measurements. | Create shadow/live proposals, briefs, technical issues, measurements; apply approved Tier 1 changes; write audit/locks. | Publish blog posts; activate seed; edit pricing; Tier 3 fixes; CRM status changes. |
| seo_research | Active seed, url inventory, prior seed diffs, approved source list. | Create one pending seed version with sources and diff. | Activate seed; create briefs; apply changes; publish. |
| Blog writer | Approved briefs only, facts_allowed, internal-link targets, metadata rules. | Claim one brief; save one pending_review draft linked to that brief. | Publish; edit brief; create briefs; apply Tier 1 changes. |
| Cuto | Approvals summary, deadlines, agent_runs, briefing data. | Create briefing and non-SEO decision packets. | SEO proposals, briefs, seed edits, SEO ranking, publishing. |

### Brief idempotency: a brief cannot be consumed or published twice

- Brief status moves only forward: draft → pending_approval → approved → claimed → draft_saved → pending_review → published, with rejected, expired, and archived as terminal side states.
- Claiming requires status = approved, a unique idempotency key, and an optimistic version check. The claim writes claimed_by, claim_token, and claim_expires_at in one transaction.
- The draft table has a unique constraint on brief_id. A retry with the same idempotency key returns the existing draft; a different claim on a consumed brief fails closed.
- Publishing checks brief status, draft version, and approval state in one transaction. A second publish request returns the existing published URL and changes nothing.
- If a claim expires before a draft is saved, the brief returns to approved and the expired claim is logged. If a draft exists, the brief never returns to approved automatically.

## 5. Tier 1 change safety

Tier 1 remains one-click approve, at most 5 changes a week, with no page changed again within 28 days. V4.1 adds the controls that make one click safe for a solo operator. In shadow mode, Tier 1 proposals are created and scored but never applied.

### Required checks before a Tier 1 proposal reaches Faizan

- **Exact preview and diff.** Show current and proposed title, meta description, FAQ, or internal link in context. No proposal may say only “improve metadata”.
- **FAQ source citation.** Every FAQ fact cites an existing page, database record, or approved source in seo_sources. If the fact is not already supported, it is Tier 2, not Tier 1.
- **Internal-link graph check.** Source and target pages exist, are indexable, are not duplicates, do not already link with the same anchor intent, and are topically related. No orphan-creation, redirect-chain, or noindex targets.
- **Metadata and social preview validation.** Title and description length, uniqueness, canonical consistency, Open Graph title/description/image presence, and no pricing or fee claim unless it matches approved copy exactly.
- **Duplicate and cannibalisation check.** Check seo_url_inventory and GSC query/page data for competing URLs. If two pages compete, propose a Tier 2 consolidation task instead of two Tier 1 edits.
- **Page lock and cap check.** Code verifies the 28-day lock, weekly cap of 5, queue cap, away mode, and shadow mode at proposal time and again at apply time.
- **Rollback readiness.** Before value, rollback value, override location, and cache-refresh step are stored before approval is requested.

### Apply, audit, and rollback

- Apply only through database overrides and generateMetadata, live without a deploy, as v4 specified. Write seo_applied_changes, set seo_page_locks, refresh cache, and verify the live page metadata or link after apply.
- One-click rollback restores the exact before value, refreshes cache, verifies the live page, marks the change rolled_back, and keeps the page locked for the remainder of the 28 days unless Faizan records an exception.
- Rollback is tested in staging and on one low-risk live page before Tier 1 is enabled. A failed apply or failed verification auto-rolls back where possible and raises a technical issue.
- No Tier 1 apply in away mode, in shadow mode, when the budget hard stop is active, or when the proposal has expired.

## 6. Phase split, SEO shadow mode, and blog migration

Replace v4 Phase 2 with Phase 2A and Phase 2B. Posting and SEO must not launch together; Faizan should not debug voice, graphics, metadata overrides, and blog publishing in the same week.

| Phase | Scope | Gate before next step |
| --- | --- | --- |
| Phase 0 | Read-only data contract, approvals, runs, tasks, cost ledger, playbook. SEO measurement tables may be created read-only. | Cuto counts match admin panel; revoked key fails; dry run writes nothing. |
| Phase 1 | Agent 7 briefing + Agent 6 shortlists pilot. Agent 2 runs measurement and shadow proposals in parallel. | Briefing accuracy and shortlist quality gates in v4; SEO shadow scored separately. |
| Phase 2A | Agent 1 posting: calendar, templates, weekly batches, approved publishing. | One clean week; voice and graphics approved; no invented facts. |
| Phase 2B | Agent 2 SEO live: Tier 1 applies, briefs, blog drafts, seed activation, technical monitoring. | SEO shadow quality gate, rollback test, budget hard-stop test, migration inventory complete. |
| Phase 3 | Outreach worker shadow, then gated sending per mailbox. | Legal, template, privacy, and draft-quality gates from v4. |
| Phase 4 | Discovery pipeline at volume with Cuto quality review. | Quality, quota, duplicate, and do-not-contact tests from v4. |
| Phase 5 | Learning loop and scale only where quality and cost per outcome hold. | Two consecutive weeks inside time, quality, and budget caps. |

### SEO shadow mode during Phase 0/1

- Agent 2 may pull GSC and GA4, diff competitor sitemaps/RSS, detect technical issues, and create shadow proposals and draft briefs. It may not apply Tier 1 changes, activate a seed, or publish blog drafts.
- Faizan reviews a sample of at most 5 shadow items in the Monday session. Shadow review must not become a second approval queue.
- Shadow quality gate: at least 4 weeks or 20 scored proposals, whichever is later; at least 80% judged accurate and useful; 100% with evidence; zero pricing or invented-fact errors; duplicate/cannibalisation misses under 10%.
- After the gate, enable Tier 1 at at most 2 applies a week for 2 weeks. Move to the v4 cap of 5 only if applies, cache refresh, verification, and rollback all behave.

### Migration from the daily blog task and 60-post plan

- **Freeze and inventory.** On the cutover date Faizan sets, pause the existing daily blog task. Inventory every existing URL, draft, planned slug, target intent, cluster, canonical, indexable state, and competing page into seo_url_inventory.
- **Classify, do not bulk-publish.** Each item is keep, refresh (Tier 2), merge, redirect_proposed (Tier 3, Faizan decides), archive, or salvage as a brief. No old draft publishes merely because it exists.
- **Duplicate control.** One primary URL per intent/cluster. Competing pages get a consolidation task; Agent 2 must not propose a new brief for an intent already covered until Faizan decides the primary URL.
- **Old drafts quarantine.** Unpublished drafts move to a backlog with source and date. At most 2 salvaged drafts a week may enter fact-check/publish, inside the normal publish cap.
- **60-post plan becomes input, not obligation.** Useful topics enter the seed/brief backlog only if they pass intent, evidence, cannibalisation, and real-data rules. There is no daily posting target.

## 7. Budget definition and hard stops

The shared cap is $50 a month and SEO is capped at $8 a month inside it. V4.1 defines what counts so the cap cannot be met on paper while spend leaks elsewhere. No vendor prices are assumed here; prices come from the provider invoice or price table Faizan approves and versions in config.

### What the $50 includes and excludes

- **Included:** paid model inference for discovery classification, outreach batch classification/extraction, Agent 2, seo_research, Anthropic web search, Batch API jobs, embeddings if added, and any API-based blog writing.
- **Tracked separately, not in the $50:** Railway or worker compute, scheduler fees, YouTube quota, Apollo exchange costs, Muse subscription/Cuto allowance, and human time. These still appear in the weekly cost review so total operating cost is visible.
- **If blog writing moves from subscription to API,** its cost counts against the SEO $8 subcap unless Faizan records a different rule before it runs.

| Subcap | Monthly limit | Notes |
| --- | --- | --- |
| SEO total (Agent 2 + research + web search + API blog writing) | $8 | Agent 2 planning split: $5 analysis/briefs, $2 research, $1 web search. Hard stop at $8. |
| Outreach batch tier | $12 | Reply classification and rate extraction. Brand-reply drafting reserve is separate below. |
| Discovery classification | $8 | Candidate triage and clustering only; deterministic discovery continues without model calls. |
| High-value reserve | $18 | Brand replies, shortlist support, urgent exception extraction. Released only for revenue-linked work. |
| Contingency | $4 | Faizan-approved overruns inside the shared cap only. |
| Shared total | $50 | Sum of subcaps. No subcap may borrow from the high-value reserve without Faizan approval. |

### Reservation, ledger, alerts, and pause order

- **Pre-run estimate and reservation.** Before a paid run, estimate maximum tokens or searches, price them from the versioned price table, and reserve that amount in cost_ledger. If price is unknown or reservation would breach a subcap, the run defers.
- **Reconcile actuals.** After the run, replace the reservation with actual tokens, searches, Batch API job ids, provider request ids, model, tier, outcome type, and outcome id. Failed paid calls still count if billed.
- **Alerts.** Notify Faizan at 70% and 90% of any subcap and of the shared cap. At 100%, hard stop that subcap. Provider spending alerts are backup only, not the control.
- **Pause first:** discovery classification, topic clustering, non-urgent research, new SEO brief generation, and routine personalisation. Pause next: shadow proposals beyond measurement. Never pause opt-outs, bounce handling, alerts, deterministic logging, or brand-reply notification for budget reasons.
- **Reserve protection.** When the shared cap reaches 90%, non-urgent work stops and the remaining reserve is held for brand replies and shortlists. SEO also stops non-urgent work at 90% of the shared cap, as v4 required.

## 8. SEO seed and prompt-injection safety

Competitor pages, trends, research results, sitemaps, RSS, and web-search extracts are untrusted input. They may supply evidence and topic ideas; they may never instruct the system.

- **Fixed schema.** The seed has a versioned schema: clusters, intents, target page types, evidence links, exclusions, internal-link rules, and review date. Unknown fields, free-form instructions, scripts, and embedded commands are rejected by validation.
- **Provenance.** Every cluster and gap idea links to seo_sources with URL, retrieval date, and excerpt hash. A seed item without provenance cannot be approved.
- **Code-enforced caps win.** Weekly caps, 28-day lock, publish cap, queue caps, budget subcaps, pricing copy, and Tier 3 prohibitions live in code/config. No seed, prompt, model output, or external page can loosen them.
- **Validation before approval.** Schema validation, duplicate-intent check, cannibalisation check, pricing-copy scan, banned-claim scan, and source-link check run before the seed reaches Faizan.
- **Diff and approval.** Faizan sees added, removed, and changed clusters with reasons and sources. Approval activates exactly that version; edits create a new version. Rollback reactivates the prior approved version.
- **Prompt hygiene.** External text is quoted as data with delimiters, stripped of instructions where practical, and never copied into system instructions. Model output is schema-validated; invalid output is rejected, not repaired by guessing.

## 9. Measurement and business outcomes

Rankings alone do not prove SEO is working. Agent 2 measures search performance and business outcomes together, and states the limits of the data instead of over-claiming.

- **Data lag and gaps.** GSC and GA4 data arrive with lag and may be revised. Reports label the data-through date. Anonymised and low-volume queries may be missing from GSC query rows, so page-level totals and query-level rows will not always reconcile.
- **Attribution limits.** Landing-page conversion is directional, not proof that a page caused a signup. Reports separate brand signups, creator signups, shortlist requests, and campaigns by landing page and user_type where available, and flag small samples.
- **Business outcomes.** Weekly SEO report includes qualified brand signups, creator signups, shortlist requests, and campaigns by landing page, beside clicks, impressions, CTR, and average position. Traffic growth with no qualified outcome is not treated as a win.
- **28-day before/after.** Compare equal windows before and after each applied change, excluding the apply day. Annotate site releases, outages, campaigns, seasonality, algorithm-update chatter only if evidenced, and other changes to the same page or cluster.
- **Confounders.** If another change, redirect, outage, or campaign overlaps the window, verdict is inconclusive unless the effect is large and consistent across clicks, CTR, and position.

| Verdict | Rule | Action |
| --- | --- | --- |
| Keep | Clicks or qualified outcomes improve, or CTR improves at stable position, with no technical harm. | Keep change; proposal type scored up modestly. |
| Watch | Mixed or small-sample result; no harm. | Keep, remeasure after another 28 days; do not stack another change on the page. |
| Rollback | Sustained clicks/CTR fall, wrong-intent traffic rises, or metadata becomes inaccurate. | Faizan approves rollback; proposal type scored down. |
| Score down | Same proposal type loses or is rejected for the same reason repeatedly. | Reduce frequency, tighten evidence rule, or disable type until reviewed. |
| Inconclusive | Overlap, outage, tracking break, or insufficient impressions. | Record reason; do not claim success or failure. |

## 10. Technical SEO monitoring

Agent 2 detects technical problems and creates tasks. Detection is Tier 0. Fixes follow the tier rules; Tier 3 is never auto-fixed.

| Check | Frequency | Tier / action |
| --- | --- | --- |
| Indexing coverage, excluded pages, canonical mismatch, accidental noindex | Weekly + after deploys | Detect only. Canonical/noindex/robots/slug/redirect fixes are Tier 3 for Faizan with Claude Code. |
| Sitemap errors, missing or stale sitemap URLs | Weekly | Report with affected URLs. Sitemap generation fix is Tier 2 unless it changes canonical/noindex behaviour, then Tier 3. |
| Broken internal links and redirect chains | Weekly | Broken-link fix is Tier 2. Internal-link addition may be Tier 1 only if all Section 5 checks pass. |
| Schema / structured-data errors | Weekly | Report invalid types and pages. Schema changes are Tier 2. |
| Core Web Vitals regressions | Weekly trend; alert on sharp regression | Report template/page pattern and likely cause if evidenced. Performance fix is Tier 2 or Tier 4 task. |
| Metadata duplication, missing Open Graph, title truncation risk | Weekly | Tier 1 proposal only with exact diff and validation; otherwise Tier 2. |
| Pricing or fee claim drift | Weekly scan | Immediate alert. Correction needs Faizan approval; never auto-edit pricing copy. |

- Technical issues are deduplicated by fingerprint, grouped by template or cause, and capped in the briefing to the top 5 by severity and affected qualified pages.
- A critical indexing, canonical, noindex, robots, or pricing-copy issue alerts Faizan immediately. Routine issues wait for the Monday SEO session.
- No technical fix is applied in away mode except restoring a prior approved state through tested rollback with Faizan approval.

## 11. Cleanup and ownership corrections

- **Remove Cuto SEO ownership.** Delete or replace v4 references to Cuto making “SEO choices”, ranking SEO topics, or drafting SEO pages. Cuto’s SEO role is limited to surfacing approvals and deadlines in the briefing.
- **Remove seo_topic_rank.** Delete seo_topic_rank from task types, routing examples, dashboards, and prompts. SEO topic work belongs to Agent 2 and seo_research.
- **Directory submissions.** Agent 2 drafts the listing and evidence; Faizan approves and submits unless an official API or scheduler route is separately approved, scoped, and logged. No browser automation.
- **Team language.** Replace “team”, “cover”, and handoff assumptions with Faizan or the named worker. The Apollo contact remains an external supplier of contacts, not system cover.
- **Schedules.** Monday 06:00 PKT Agent 2 measure and Thursday 06:00 PKT Agent 2 plan remain. Faizan’s decision session is Monday 11:00 PKT. Blog publishing is capped at 2 items a week, not daily.
- **Appendices.** Update task-packet examples, routing tree, and v3→v4 mapping to three backend workers, Cuto outside SEO, monitored Claude runners, and the approval types in Section 4.

| Workstream | Owner | Faizan decision |
| --- | --- | --- |
| Agent 1 Posting | Cuto drafts; backend/scheduler publishes approved posts | Personal posts individually; company batch weekly; manual platforms himself. |
| Agent 2 SEO | SEO worker + seo_research + blog writer | Proposals, briefs, seed, publishing, Tier 2–4, directory submissions. |
| Agents 3 + 4 Discovery | Discovery worker; Cuto reviews flagged/priority non-SEO candidates | Priority briefs, CAPTCHA email reveal, Apollo sheet send. |
| Agent 5 Outreach | Outreach worker; batch tier; Cuto exceptions | Brand and creator replies, X DMs, templates, pricing and payments. |
| Agent 6 Shortlists | Cuto | Every shortlist before it goes to a brand. |
| Agent 7 Briefing | Cuto from worker data | Read, decide, clear ranked queue. |

## 12. Acceptance tests and go / no-go gates

A phase or amendment is not done because code exists. It is done when the test below passes on recent real data or a safe staging copy, with the result logged in agent_runs.

| Area | Acceptance test | Go / no-go gate |
| --- | --- | --- |
| Architecture and scopes | Each identity attempts one allowed and one denied route; revoked key fails at once; Cuto cannot create SEO proposal/brief/seed. | No live writes until denied routes fail closed. |
| Solo queue caps | Seed queues above caps; verify generation pauses, stale low-value items expire, brand replies still alert, briefing estimates minutes. | No phase that can create more than 25 actionable approvals. |
| Away mode | Enable away mode; verify publishing, Tier 1 apply, shortlist send, X DM draft-to-send, and Apollo send pause; opt-outs and alerts continue. | Away mode tested before first planned absence. |
| SEO shadow quality | Score at least 20 shadow proposals or 4 weeks; check evidence, duplicates, pricing, invented facts. | ≥80% accurate/useful, 100% evidence, zero pricing/invented-fact errors before live Tier 1. |
| Tier 1 apply and rollback | Apply title/meta, FAQ, and internal-link changes in staging; verify live output, cache refresh, audit, lock; rollback each and verify exact restore. Repeat one low-risk live change. | No live Tier 1 scale-up until rollback passes. |
| Brief idempotency | Claim same brief twice, retry same idempotency key, expire a claim, save draft, attempt second draft and second publish. | Exactly one draft and one publish; retries return existing records. |
| Budget hard stop | Set tiny test subcaps; attempt runs that would exceed SEO $8 logic and shared $50 logic; verify reservation, defer, alerts, ledger reconciliation, pause order. | No paid model run without reservation and hard stop. |
| Seed validation | Submit seed with unknown field, missing source, duplicate intent, pricing claim, and embedded instruction in external text. | All invalid seeds rejected before approval; caps cannot be loosened. |
| Measurement | Reconcile one GSC/GA4 week to source exports; check data-through date, anonymised-query note, landing-page outcomes, annotations. | No SEO verdicts until measurement reconciles. |
| Technical monitoring | Inject or simulate broken link, schema error, canonical mismatch, noindex detection, sitemap error. | Detection and dedupe pass; Tier 3 creates task only, never auto-fix. |
| Blog migration | Inventory sample URLs/drafts; verify duplicate intent detection, quarantine, salvage cap, no auto-publish. | Phase 2B blocked until inventory and cutover date are recorded. |
| Solo time budget | Run two pilot weeks; measure Faizan approval minutes, publish count, queue age, expiry count. | Routine approvals ≤45 min/weekday and publishes ≤2/week, or generation is reduced. |

> **Gate discipline.** If a gate fails, fix or pause that workstream. Do not carry a failed gate into production because another workstream is ready.

## 13. Updated metrics, risks, and first two weeks

### Metrics to add or change

| Metric | Target / rule | Where seen |
| --- | --- | --- |
| Faizan routine approval minutes | ≤45 minutes per weekday, excluding brand interrupts and chosen calls | Briefing + weekly review |
| Actionable approval queue | ≤25 pending; oldest and highest-value items named | Briefing |
| Stale expiries by type | Recorded; rising expiries trigger lower generation | Weekly review |
| Blog/Tier 2 publishes | ≤2 per week | Approvals + seo_applied_changes |
| SEO shadow precision | ≥80% accurate/useful before live Tier 1 | Shadow score log |
| Tier 1 rollback success | 100% in tests; any live failure pauses Tier 1 | seo_applied_changes |
| Budget use by subcap | SEO ≤$8; shared ≤$50; alerts at 70% and 90% | cost_ledger + briefing |
| Qualified outcomes by landing page | Brand signups, creator signups, shortlist requests, campaigns recorded weekly | SEO weekly report |
| Technical issues by severity | Critical alerted immediately; routine grouped for Monday | seo_technical_issues + briefing |
| Cost per outcome | Recorded by outcome; flat or falling as volume grows, with quality held | cost_ledger + weekly review |

V4 targets for replies logged, opt-outs, reply rates, bounce rate, shortlist turnaround, draft approval rate, run completion, and 60-day discovery volume remain in force unless a later amendment changes them.

### Risks updated for solo operation

| Risk | Mitigation in v4.1 |
| --- | --- |
| Faizan becomes the bottleneck | Queue caps, batching windows, expiry, publish cap, generation pauses, away mode, briefing ranked by revenue/deadline with minute estimates. |
| SEO creates review debt | Shadow mode first, sample review cap, brief cap of 3, draft cap of 2, Monday decision session, no daily content obligation. |
| Bad Tier 1 change goes live | Exact diff, evidence, graph and metadata checks, lock, audit, cache verification, tested rollback, slow enablement. |
| Seed or external content injects instructions | Fixed schema, provenance, validation, untrusted-content handling, code-enforced caps. |
| Model spend leaks across runners | Subcaps, pre-run reservation, ledger reconciliation, web-search and Batch API inclusion, hard stops. |
| Old blog plan creates duplicate pages | Freeze, URL inventory, intent classification, quarantine, salvage cap, one primary URL per intent. |
| Measurement over-claims causality | Data-lag labels, attribution limits, annotations, inconclusive verdicts, business outcomes beside rankings. |

### First two weeks checklist (replaces v4 checklist)

| When | Task | Done when |
| --- | --- | --- |
| Days 1–2 | Faizan approves v4 + v4.1, budget subcaps, approval windows, away-mode defaults, alert channel. | Decisions recorded in playbook changelog. |
| Days 1–3 | Phase 0 build: agent role, scoped keys, approvals, agent_runs, agent_tasks, cost_ledger, learnings, Approvals page, queue caps and expiry. | Dry run passes; revoked key fails; denied scopes fail closed. |
| Days 3–5 | Read-only routes/exports; playbook.md and agent-admin-map.md; SEO tables created; GSC/GA4 read access; URL inventory started. | Cuto counts match admin panel; Agent 2 measurement reconciles to source. |
| Week 2 | Phase 1 pilot: 21:00 briefing and shortlists, drafts only. Agent 2 shadow proposals sampled Monday. | 5 briefings spot-checked; shortlist formulas verified; shadow scoring started. |
| Week 2 | Prepare Phase 2A inputs only: voice guide, Canva templates, photos, scheduler/API access. Blog cutover date proposed. | Posting inputs ready without launching SEO live changes. |
| End week 2 | Go / no-go review: briefing accuracy, shortlist edits, Faizan minutes, queue size, shadow quality, budget ledger. | Written decision: proceed to Phase 2A, keep SEO shadow, or fix first. |

Prerequisites remain as v4 listed, with secrets set in the secret store by Faizan and never pasted into chat or documents. Do not start Phase 2B until the SEO shadow, rollback, budget, seed-validation, idempotency, and migration gates pass.

## 14. Change log

| v4 clause / section | v4.1 change | Reason | Build impact |
| --- | --- | --- | --- |
| Title, §1, §10, App. C: two workers | Three backend workers + Cuto + optional batch tier + monitored Claude runners | Claude SEO design added Agent 2 | Separate worker, scopes, budget, monitoring, kill switch |
| §2 Agent 2 and §7 operations | Solo-operator model; no Israr/team backup; queue and publish caps | Faizan is sole operator | Approval caps, expiry, batching, away mode, briefing ranking |
| §6 data model: topics only | SEO proposals, briefs, seeds, applied changes, measurements, locks, sources, technical issues, URL inventory | Topics table cannot audit SEO safely | New tables, approval payloads, scopes, idempotency |
| §2 Tier 1 | Preview/diff, FAQ citation, link-graph, metadata, cannibalisation, cache, audit, rollback, shadow ban on applies | One-click approval must be safe | Validators, override apply/verify/rollback flow |
| §8 Phase 2 | Split Phase 2A posting and Phase 2B SEO; SEO shadow during Phase 0/1 | Avoid launching content systems together | Separate gates; shadow scoring; slow Tier 1 enablement |
| Blog task / 60-post plan | Freeze, inventory, classify, quarantine, salvage cap | Prevent duplicates and daily-content debt | seo_url_inventory and cutover workflow |
| §2/§5 budget: $8 inside $50 | Defined inclusions/exclusions, subcaps, reserve, reservation, ledger, alerts, pause order | Cap must be enforceable | cost_ledger rules and pre-run budget checks |
| Seed handoff | Fixed schema, provenance, validation, injection handling, code caps win | External content is untrusted | Seed validator and version diff/rollback |
| SEO measurement | Data lag, anonymised queries, attribution limits, business outcomes, confounders, verdict rules | Avoid false SEO claims | Measurement fields, annotations, weekly report changes |
| Technical SEO | Indexing, sitemap, links, schema, Core Web Vitals, canonical/noindex detection only | Catch harm without risky auto-fixes | seo_technical_issues and scheduled checks |
| §5/App. A: Cuto SEO choices, seo_topic_rank | Removed; Cuto surfaces deadlines only | Cuto has 0% SEO ownership | Prompt, task-type, routing, dashboard cleanup |
| Directory submissions | Agent 2 drafts; Faizan approves/submits unless official API approved | No browser automation; solo accountability | Approval type and submission log |
| §9 metrics, §10 risks/decisions, checklist | Solo time, queue, shadow, rollback, budget, outcome metrics; revised first two weeks | Measure Faizan load, not only output | Briefing and weekly-review fields |

## 15. Exact next step and decisions Faizan must make

> **Exact next step.** Faizan approves Claude Hybrid v4 as amended by v4.1 and records Decisions 1–3 below. Claude Code then starts Phase 0 only, with Agent 2 limited to read-only measurement and shadow proposals. No production sending, no Tier 1 applies, and no blog publishing in that first build.

### Decisions required now

1. Approve the baseline and amendment: Claude Hybrid v4 SEO plan plus v4.1, with v4.1 winning on conflict.
2. Approve solo-operator caps: 25 actionable approvals, Monday 45-minute SEO session, routine approvals capped at 45 minutes per weekday, at most 2 blog/Tier 2 publishes a week, and away-mode defaults.
3. Approve budget mechanics: $50 shared paid-model cap, $8 SEO subcap, subcaps and high-value reserve in Section 7, pre-run reservation, and hard stops.

### Decisions required before the relevant phase

1. Choose LinkedIn/X scheduler or confirm official API access before Phase 2A.
2. Set the blog cutover date and confirm the daily blog task and 60-post plan move into inventory/quarantine before Phase 2B.
3. Confirm enabled mailboxes, limits, follow-up settings, templates, legal check, and privacy wording before Phase 3 sending.
4. Confirm Apollo sheet exchange and alert channel; briefing remains 21:00 PKT unless Faizan changes it.
5. Provide voice guide, Canva templates, and photos before Phase 2A; provide GSC/GA4 service-account access before SEO shadow measurement.

No decision above delegates approval to another person. If Faizan is away, away mode applies and work waits, expires, or pauses by rule.

*End of amendment.*
