# Cuto daily briefing: API contract, schema 1.6

Schema 1.6 (additive): Cuto is the main source of new creators and brands. It sends suggestions (`discovery:candidates`, `POST /api/admin/outreach/discovery/candidates`), and the packet adds `discovery`: last week's suggestions with their outcome, the open creator requests, the Check queue and today's room. Information only: `discovery` is not in the digest and the report does not cover it. A 1.5 report works unchanged.

Schema 1.5 (additive): the packet adds `sender`, the email sender's state (approve-each mode, the PC runner). Cuto watches it and tells Faizan what needs him; it never sends email, claims a send or changes a setting. Information only: `sender` is not in the digest and the report does not cover it. A 1.4 report works unchanged.

Schema 1.4 (additive): the packet adds `shortlists`, pending shortlists built from a brand brief, and Cuto may send a review note and a cover-email draft for each (`cuto:shortlist`). Information only: `shortlists` is not in the digest and the report does not cover it. A 1.3 report works unchanged.

Schema 1.3 (additive): the packet adds `top_brands`, the brands to contact first, and Cuto may record brand sightings it checked (`sightings:write`). Information only: `top_brands` is not in the digest and the report does not cover it. A 1.2 report works unchanged.

Schema 1.2 (additive): the packet adds `posts`, Agent 1's LinkedIn post drafts. Information only: it is not in the digest and the report does not cover it. A 1.1 report works unchanged.

The backend builds the daily briefing packet; Cuto fetches it, posts it in Faizan's Muse chat, and reports the delivery. Code: `src/lib/outreach/cuto-rules.ts` (rules), `src/lib/outreach/cuto-briefing.ts` (packet), routes under `/api/admin/outreach/briefing/cuto`. Change this file together with them.

Base URL: `https://infoishai.com`. All sample data below is invented.

## Auth and scopes

Every request: `Authorization: Bearer iak_...` (the `cuto` agent key). The backend checks the key, the agent account (role `agent`, active) and the scope on every request, with no cache.

| Scope | Route | Use |
|---|---|---|
| `cuto:fetch` | `GET /api/admin/outreach/briefing/cuto?date=YYYY-MM-DD[&mode=test]` | Fetch the packet. Every fetch is logged by the backend. |
| `cuto:report` | `POST /api/admin/outreach/briefing/cuto/report` | Confirm delivery and say what was shown. |
| `sightings:write` | `POST /api/admin/outreach/sightings` | Record brand sightings you checked on the public video or post itself (schema 1.3; a key made before it lacks this scope). |
| `cuto:shortlist` | `POST /api/admin/outreach/briefing/cuto/shortlist-review` | A review note and a cover-email draft on a pending shortlist (schema 1.4; a key made before it lacks this scope). Never changes the shortlist. |
| `discovery:candidates` | `POST /api/admin/outreach/discovery/candidates` | Suggest creators and brands (schema 1.6; a key made before it lacks this scope). |
| `runs:write` | `POST /api/admin/outreach/agent-runs`, `PATCH /api/admin/outreach/agent-runs/<id>`, `GET /api/admin/outreach/agent-runs/latest`, `GET /api/admin/outreach/agent-runs/usage` | Cuto's own run log and model cost. Not needed for fetch or report: the backend logs those itself. |

`cuto:briefing` is the schema 1.0 name for fetch + report together; keys made before 1.1 keep working. New keys get the six scopes above. Every other route answers 403.

## Daily timeline (PKT = Asia/Karachi, UTC+5, no DST)

| Time (PKT) | What |
|---|---|
| 20:50 or later | Cuto fetches the packet (`GET`). |
| 20:55 to 21:15 | Cuto posts the briefing in Faizan's Muse chat, then sends the report at once. |
| 21:15 | The backend emails the full briefing ("Fallback briefing") unless delivery is confirmed. |

**Delivered** means posted in Faizan's Muse chat. Not opened, not read.

**Delivery is confirmed** (the fallback does not send) only by a `live` report for today's `briefing_date`, with `delivered_at` at or before 21:15:00 PKT, linked by `run_id` to a successful `live` fetch of today's packet, and the packet not stale at `delivered_at`. A fetch alone never confirms anything. A duplicate briefing is fine; a silent failure is not.

**A matching day** (for the handover streak) needs all of: delivery confirmed, fetch at or after 20:50, delivery between 20:55 and 21:15:00, the five checks pass, and the day is not quiet. A delivery outside the window still confirms delivery for the fallback, but the day does not match.

**Failed fetch:** if the fetch fails (5xx, timeout, or 429 past the deadline), send no report. No report is expected. The backend treats the absence of a confirmed report as failure and sends the fallback email at 21:15.

## Display contract

- **Top 5 decisions in detail**, in the backend's order (`decisions.top`, ranked by `priority_score`). The backend owns the ranking: never reorder.
- **Every other decision as a count by type** with its admin link (`decisions.others.by_type`). Never list them one by one.
- Deals: up to 20 (`deals.items`), ordered by due date (none last), then value. Say "N more" when `deals.truncated` is true (`deals.total`).
- Notable replies, problems, numbers and tomorrow as given.
- Posts (`posts`, schema 1.2), when not `null`: list `posts.to_post` (channel, slot, suggested time in PKT, "overdue" when `overdue`) with the link, then one line of counts (`pending` waiting in Approvals, `redo` waiting for a new version, `approved_not_posted`, posted this week against `targets`), and the launch countdown when `launch` is set. Never show post text: Faizan copies it from the admin. Post drafts waiting in Approvals are also ordinary decisions (type `post_draft`), ranked like the rest. Cuto never drafts or rewrites posts. Leave `posts` out of the report.
- Top brands (`top_brands`, schema 1.3), when not `null`: one line of counts (`ready` = at least one Found contact with a work email, `needs_contacts`), then `top` (at most 5: company, lead id, score, `reason`) with the links. Show the reasons as given: never add, guess or reword a reason. Never name a brand to another brand or to a creator. Leave `top_brands` out of the report.
- **Brand sightings** (`sightings:write`): when you checked a public video or post yourself and it shows a brand paying the creator, send it to `POST /api/admin/outreach/sightings` (below). Only what the page shows: the YouTube "Includes paid promotion" label, #ad / #sponsored, "sponsored by", a sponsor link, a creator code, the Instagram / TikTok "Paid partnership" label. Never from YouTube API fields, never from memory. Never tell anyone which other brands a creator works with.
- If you think the order is wrong, add `suggested_reorder` to the report (ids + reason). It is saved for Faizan's review and never affects the comparison.

## Brand sightings (`sightings:write`, schema 1.3)

`POST /api/admin/outreach/sightings`

```
{ sightings: [{                     // 1 to 50
    brand_lead_id?: "B-0123",        // a brand in the CRM, or:
    brand_name: string,              // as the video or post shows it (always)
    brand_domain?: "example.com",    // needed without brand_lead_id
    creator_lead_id: "C-0123",       // the creator must be in the CRM
    content_url: "https://...",      // the video or post you checked
    seen_on: "YYYY-MM-DD",           // the day you checked it, not in the future
    evidence_type: "yt_paid_label" | "ad_hashtag" | "sponsored_by" | "sponsor_link" | "creator_code" | "paid_partnership",
    note?: string                    // up to 500 characters
}] }
```

Answer 200: `{ message, results: [{ row, ok, brand_lead_id, brand_created, duplicate, sighting_id } | { row, ok: false, error, code? }] }`. One bad row never stops the others. The brand is found by lead id or domain; a new domain becomes a Found brand on the sponsor list, unassigned. A domain on the do-not-contact list, a removed brand's fingerprint or a deleted brand is skipped with the reason. The same brand and page again answers `duplicate: true`. Each sighting adds the brand's "Sponsors creators" signal. Cuto never removes a sighting (admins do on the brand).

**Daily cap on new brands:** your key adds at most 20 new brands per day (Karachi day, midnight PKT) through sightings. Past it, a row that would create a brand answers `ok: false`, `code: "outreach_sighting_brand_cap"` (status 429 in the row); sightings of brands already in the CRM still go in. Send the rest the next day. Brands you add show "Added by Cuto" to the team. Before the backend's schema 26 a row for a domain the CRM does not have answers `code: "outreach_needs_migration"` (409): send only brands already in the CRM until then.

## Shortlist reviews (`cuto:shortlist`, schema 1.4)

The packet's `shortlists` (null before the backend's schema 27):

```
{ pending: number,                  // every pending brief shortlist
  items: [{                         // oldest first, 5 at most
    approval_id, shortlist_version: "v<16 hex>", brand, lead_id, created_at,
    brief: { niches, countries, platforms, formats, creators_wanted, timeline_start, timeline_end, budget_max, budget_currency, budget_basis, deliverables } | null,  // budget_basis: per_creator (budget_max = one creator's rate plus 10%) or total
    rows: [{ name, link, platform, format, price, fee, currency, why: [string], verified_on }],
    totals: { currency, budget_basis, fee_minimum, creators_subtotal, infoishai_fee, minimum_applied, total, budget_max, within_budget },  // older items lack budget_basis / fee_minimum: read them as total and the USD $100
    left_out: number,               // creators the rules left out (the reasons are on the card)
    reviewed_version: string | null, // the version your last review covered
    admin_link }] }
```

For each item whose `reviewed_version` differs from `shortlist_version`:

`POST /api/admin/outreach/briefing/cuto/shortlist-review`

```
{ idempotency_key: string,          // 8 to 100 of A-Z a-z 0-9 . _ : -
  run_id: string,                   // the fetch whose packet you read (last 26 hours)
  approval_id: string,
  shortlist_version: "v<16 hex>",   // as the packet gave it
  review_note: string,              // 1 to 2000: fit to the brief, budget, gaps, what Faizan should check
  cover_email?: string }            // 1 to 3000: a draft Faizan sends with the shortlist
```

Answer 201 `{ message, review }`; the same key and body again: 200 `idempotent_replay`. Refused: 400 `cuto_review_rules` with `problems` (no em or en dashes, email addresses, phone numbers, links other than https://infoishai.com, "escrow" or "no platform fees"); 404 `cuto_unknown_shortlist` / `cuto_unknown_run`; 409 `cuto_shortlist_changed` (fetch again: the rows changed), `cuto_shortlist_reviewed` (this version has a review), `cuto_shortlist_closed` (decided), `cuto_idempotency_conflict`. The body has no other field: you never change creators, rates, fees or totals. If you think a creator should go, say so in the note. Nothing is sent to the brand: Faizan approves and sends.

## The sender (`sender`, schema 1.5)

Read-only, no new scope. `null` before the sending migration (schema 29) or when it fails to load.

```json
"sender": {
  "modes": { "brand": "approve_each", "creator": "off" },
  "paused": false, "pause_reason": null,
  "gate_ok": true, "gate_missing": [],
  "capacity": { "brand": 5, "creator": 3 },
  "queued": { "pending_approval": 4, "approved": 2, "sending_now": 0 },
  "today": { "sent": 3, "failed": 0, "not_sure": 1, "cancelled": 1 },
  "bounces": { "sends": 20, "bounces": 0, "complaints": 0, "tripped": false },
  "mailboxes": [{ "mailbox": "mb1", "mailbox_label": "faizan mailbox", "sending": true, "paused": false, "pause_reason": null, "sent_today": 3, "cap_today": { "brand": 5, "creator": 3 } }],
  "runner": { "last_run_at": "2027-01-04T08:30:00Z", "last_status": "ok", "quiet": true },
  "alerts": ["1 email not sure it went: check the mailbox Sent folder and resolve on the Sending page."],
  "admin_link": "https://infoishai.com/admin/outreach/sending"
}
```

- `queued.pending_approval`: emails waiting on Approvals (type `outreach_email`, counted with the other decisions too). `approved`: approved, waiting for their send window and the claim.
- `today.not_sure`: the runner could not tell whether an email went. A person checks the Sent folder; it is never resent.
- `bounces`: the last 50 sends (since the last resume). Sending pauses at 3+ bounces and over 5%, or any spam complaint.
- `runner.quiet`: approved emails wait and the PC runner has not run for 60 minutes (the PC is off, or Task Scheduler stopped).
- `alerts`: plain lines for Faizan. Show them when there are any; say nothing about the sender on a day with none.
- Mailboxes by id and label (the part before the @), never an address.

## Discovery (`discovery:candidates` and `discovery`, schema 1.6)

You never open YouTube, Instagram, TikTok, X or LinkedIn pages. You find creators and brands on public pages outside them (newsletters, blogs, lists, a creator's own site, a company's site or announcement) and send them here. A person opens the platform page for every creator before it becomes a lead.

```
POST /api/admin/outreach/discovery/candidates
{ "creators": [{
    "channel_url": "https://www.youtube.com/@example",    // the channel or profile, not a video
    "niche": "Developer Tools",                            // one of discovery.niches
    "why_fits": "Weekly reviews of AI coding tools, linked from the TLDR AI newsletter.",  // 1 to 500
    "source_url": "https://example-newsletter.com/issue-42", // public https, never a platform page
    "name"?: "Example Dev",
    "brief_id"?: "...", "request_id"?: "...",              // from discovery.requests
    "email"?: "hello@exampledev.com",                      // business address only
    "email_found_on"?: "own_website" | "link_page" | "own_site_business_line",
    "email_found_url"?: "https://exampledev.com/contact",  // required with email, never a platform page
    "flags"?: "Comments look repetitive on two videos",    // up to 300 characters
    "big_creator"?: false                                  // true: Faizan handles this one
  }],
  "brands": [{
    "company": "Example AI", "domain": "example.ai",
    "why_fits": "AI note taker, raised a seed round last week.",
    "source_url": "https://news-site.com/example-ai-seed",
    "signal"?: { "kind": "funding" | "launch" | "yc" | "ai_saas_fit", "source_url": "...", "seen_on": "YYYY-MM-DD", "evidence": "the page's words", ... }
  }] }
```

- Up to 50 of each per call, 30 calls an hour per key. At most **50 creators and 50 brands a Karachi day** per key; a row past it answers code `outreach_discovery_cap` (429 on that row). Skipped rows do not count.
- Never an email on a brand, never a phone number (in any field, `why_fits` included).
- `ai_saas_fit` only from the brand's own site (the signal's `source_url` on its domain). Other signals need their own public source.
- The backend runs every import check. A row already in the CRM (`in_crm`, `email_in_crm`), on the do-not-contact list (`do_not_contact`), contacted and removed before (`previously_removed`), deleted (`previously_deleted`), blocked (`blocked`), already waiting (`already_suggested`) or failed in the last 12 months (`failed_before`) comes back `status: "skipped"` with `skip_reason`.
- Creators wait in the Check queue (`status: "pending_check"`). A person checks presenter, engagement, last upload (30 days), niche and one recent video, then passes it (a Found creator lead on the list `creators_cuto`; your email is written only then) or fails it with a reason.
- Brands go in as Found on the list `cuto`: with the signal (`added`), or with no signal waiting for the homepage fit check. A brand already in the CRM with a new signal gets the signal (`signal_added`).
- Answer: `{ summary, results: [{ kind, row, ok, id?, status?, skip_reason?, skip_label?, brand_lead_id?, signal_id?, error?, code?, fields? }], room }`, one result per row.

The packet's `discovery` section (`null` before the discovery migration, schema 30, or when it fails to load):

```json
"discovery": {
  "feedback": {
    "days": 7, "total": 23,
    "totals": { "by_kind": { "creator": { "passed": 4, "failed": 3, "pending": 6 }, "brand": { "added": 5 } },
                "reasons": { "creator": { "failed:fake_engagement": 2 }, "brand": {} },
                "niches": [{ "niche": "Developer Tools", "checked": 7, "passed": 4, "pass_pct": 57 }] },
    "items": [{ "id": "...", "kind": "creator", "submitted_on": "2027-01-03", "ref": "https://www.youtube.com/@example", "niche": "Developer Tools", "outcome": "passed", "reason": null, "lead_id": "C-0412" }]
  },
  "requests": [{ "id": "...", "brand_lead_id": "B-0012", "company": "Example AI", "brief_id": "...", "platforms": ["youtube"], "niches": ["Developer Tools"], "countries": ["US", "GB"], "sub_range": "10K to 100K", "face_to_camera": true, "needed": 5, "found": 2, "remaining": 3, "note": null, "created_at": "..." }],
  "check_queue": { "pending": 6, "backup_threshold": 20, "admin_link": "https://infoishai.com/admin/outreach/discovery" },
  "room": { "creator": { "used": 12, "cap": 50, "left": 38 }, "brand": { "used": 5, "cap": 50, "left": 45 } },
  "admin_link": "https://infoishai.com/admin/outreach/discovery",
  "niches": ["AI & Machine Learning", "..."]
}
```

- `outcome`: `pending`, `skipped`, `failed` (with the fail reason), `passed`, `added`, `contacted`, `replied`, `not_a_fit` (not interested, opted out, or the brand fit check said not tech), `removed` (the lead was deleted). Items: newest first, 100 at most.
- Suggest for open `requests` first, with `request_id`. Learn from `reasons` and `pass_pct`: stop sending what fails.
- `room` is for the key that fetched (the admin preview shows the people's room).
- Show one line in the briefing: suggestions this week, passed, open requests.

## Freshness

Staleness comes from each source's `as_of`, never from the fetch time.

| Source | `as_of` | `stale_after_minutes` | Makes the packet stale |
|---|---|---|---|
| `crm` | when the backend read the CRM (the fetch) | 180 | yes |
| `search_console` | end of the last day with data (PKT) | 5760 (4 days, its normal lag is 2 to 3) | no: a note only |

- A source is stale when **strictly more** than `stale_after_minutes` passed since its `as_of`. Exactly 180 minutes is fresh.
- Packet `status`: `stale` when the CRM is stale; `partial` when only Search Console is; else `fresh`.
- `freshness.stale_at` is the first moment the packet is stale (CRM `as_of` + 180 minutes). At delivery: stale when `delivered_at` is after `stale_at`.
- In the report, `stale_flagged` must be `true` exactly when the packet status at `delivered_at` is `stale`. A `partial` packet is not flagged: show the note.
- Only CRM staleness sends the fallback.

## Quiet days

A day is quiet when it has fewer than 3 pending decisions, no notable reply and no high or critical problem (`quiet_day` in the packet). A quiet day that passes is skipped by the streak: it neither counts nor breaks it. A quiet day that fails ends the streak like any other day. The Cuto page lists quiet days separately.

## GET /api/admin/outreach/briefing/cuto

Query: `date` (Karachi day, default today), `mode` (`live` default, or `test`). 20 fetches per key per hour.

Response 200 (types):

```
schema_version: "1.3"
run_id: string                     // send it back in the report
mode: "live" | "test"
generated_at: ISO timestamp (UTC)
data_as_of: ISO timestamp          // the CRM as_of
freshness: {
  status: "fresh" | "partial" | "stale"
  stale_at: ISO timestamp | null
  sources: [{ name, as_of, stale_after_minutes, affects_packet: boolean, age_minutes: integer, is_stale: boolean, note: string | null }]
  notes: string[]
}
timezone: "Asia/Karachi"
briefing_date: ISO date
deadline: ISO timestamp            // 21:15 PKT
window: { fetch_from, deliver_from, deliver_by }   // ISO timestamps, PKT offset
quiet_day: boolean
totals: { decisions_pending, decisions_by_type: {type: integer}, est_minutes_top, est_minutes_total,
          oldest_pending_at: ISO | null, deals_open, notable_replies, problems, problems_by_severity: {severity: integer} }
decisions: {
  total: integer
  top_ids: string[]                // up to 5, in order
  top: [{ rank, id, type, agent, priority: "opt_out" | "urgent" | "normal", summary: string | null,
          concerns: { lead_type: string | null, lead_id: string | null, name: string | null },
          admin_link, created_at, age_hours: number, deadline: ISO | null,
          value: { amount: number, currency } | null, priority_score: integer 0-200,
          blocker: string | null, est_minutes: integer }]
  others: { total: integer, by_type: [{ type, label, count: integer, admin_link }] }
}
deals: {
  total: integer, truncated: boolean, order: string
  stages: [{ stage: "replied" | "call_booked", label, count }]    // every open stage, also when 0
  items: [{ lead_id, brand: string | null, stage, next_step, owner: string | null, due_date: ISO date | null,
            value: { amount: number, currency } | null, last_activity_at: ISO | null, admin_link }]   // max 20
}
numbers: [{ key, label, value: number | null, unit: "count" | "percent" | "USD", definition,
            period: { from: ISO date, to: ISO date, label },
            comparison: { label, value: number | null, period: { from, to, label } } | null }]
notable_replies: [{ reply_id, summary, concerns: { lead_type, lead_id, name }, action_taken, urgent: boolean, admin_link }]
problems: [{ key, severity: "critical" | "high" | "medium" | "low", source, summary, first_seen: ISO | null, last_seen: ISO | null,
             affected: { mailbox?: mailbox id, mailbox_label?: string, platform?, run_id?, agent? }, admin_link }]
tomorrow: { date: ISO date, planned_runs: [{ agent, at: ISO, what }], tasks: [{ label, count, admin_link }] }
top_brands: {                      // schema 1.3, information only; null before outreach_brand_signals_migration.sql or on a read error
  ready: number, needs_contacts: number,
  top: [{ lead_id, company: string | null, score: number, reason: string, admin_link }],   // at most 5, best first
  admin_link
} | null
posts: {                           // schema 1.2, information only; null before the posting migration or on a read error
  pending: number, redo: number, approved_not_posted: number,
  to_post: [{ id, channel: "linkedin_personal" | "linkedin_company", channel_label, slot_label,
             suggested_at: ISO, overdue: boolean, admin_link }],   // approved, not posted, suggested for the briefing day or earlier
  posted_this_week: { linkedin_personal: number, linkedin_company: number },   // PKT week from Monday
  targets: { linkedin_personal: number, linkedin_company: number },
  launch: { date: ISO date, days_to_launch: number, launch_track_on: boolean } | null,   // Product Hunt date, when set
  admin_link
} | null
docs: { ... }                      // this contract in short
```

Rules on values:

- Numbers are integers or floats, or `null`. `reply_rate_7d` is `null` when there were no sends (denominator 0). `comparison` is `null` when there is none (`decisions_pending`).
- Money is in major units: `550.00 USD` is `{ "amount": 550, "currency": "USD" }`; amounts have at most 2 decimals.
- `period.from` / `period.to` are ISO dates (Karachi days). Every timestamp is ISO 8601.
- Unique within a packet: decision `id`, deal `lead_id`, `reply_id`, problem `key`. Use them as given in the report.
- `reply_id` is stable for one sender on one day (`reply:<lead id>`, or `reply:x<hash>` for an unmatched sender).
- Required numbers: `decisions_pending`, `sent_today`, `replies_today`, `opt_outs_today`.
- Privacy: no message bodies, email addresses or phone numbers anywhere. A name made only of an email address comes as `null`. Mailboxes appear by id and label (`"ali mailbox"`), never by address.
- `admin_link` values are full URLs; decision links end in `#approval-<id>`.

## POST /api/admin/outreach/briefing/cuto/report

Send once per delivery, right after posting. Every field below is required except `suggested_reorder`. Unknown fields are refused (400).

| Field | Type | Checked by |
|---|---|---|
| `idempotency_key` | string, 8 to 100 of `A-Z a-z 0-9 . _ : -` | Retries: same key + same body returns the saved result, a different body 409 |
| `mode` | `"live"` or `"test"` | Test reports never count for delivery, the history or the streak |
| `run_id` | the fetch's `run_id` | Must be a successful fetch of the same `briefing_date` (a `live` report needs a `live` fetch), else 404 |
| `briefing_date` | ISO date | All checks |
| `delivered_at` | ISO timestamp with offset, when posted in Muse | Delivery, window, stale data; more than 5 minutes in the future = 400 |
| `delivery_channel` | `"muse_app"` | Delivery |
| `decisions_top` | string[], max 5: the top ids in the order shown | Ranking, omissions |
| `decision_count` | integer: the total pending you showed | Accuracy |
| `others_by_type` | `{type: integer}`: the counts you showed for decisions outside the top 5 | Accuracy (a missing type = 0) |
| `numbers` | `{key: number \| null}`: every number you showed, by key | Accuracy, omissions |
| `deals` | string[]: deal `lead_id`s you showed | Omissions (deals due by tomorrow) |
| `notable` | string[]: `reply_id`s you showed | Omissions (urgent replies) |
| `problems` | string[]: problem `key`s you showed | Omissions (high and critical) |
| `stale_flagged` | boolean | Stale data: must equal "packet stale at `delivered_at`" |
| `suggested_reorder` | optional `{ ids: string[] (1 to 20), reason: string (max 500) }` | Never: saved for review |

The five checks (all must pass):

1. **accuracy**: every number you showed equals the packet's (floats within 0.1), `decision_count` equals `decisions.total`, `others_by_type` equals `decisions.others`.
2. **omissions**: the required numbers, every top decision, every deal due by tomorrow, every urgent reply and every high or critical problem are in the report.
3. **ranking**: `decisions_top` equals `top_ids` exactly, same ids in the same order.
4. **stale_data**: `stale_flagged` equals the packet status at `delivered_at` being `stale`.
5. **delivery**: fetched at or after 20:50, delivered between 20:55 and 21:15:00 PKT, on `briefing_date`.

Response 200: `{ message, report_id, mode, delivery: { status, confirmed, in_window, delivered_at, channel, fetch_run_id, detail }, comparison: { pass, checks: [{ key, ok, detail }] } }`. A replay adds `idempotent_replay: true`. `delivery.status`: `confirmed`, `no_report`, `no_fetch`, `fetch_failed`, `stale`, `late`.

## Errors

Body: `{ "error": "plain message", "code"?: "machine_code", "fields"?: { "field": ["problem"] } }`.

| Status | When | `code` |
|---|---|---|
| 400 | Bad `date` / `mode`, invalid report body, `delivered_at` in the future | none (see `fields`) |
| 401 | Wrong key / revoked key / agent account disabled | `agent_key_invalid` / `agent_key_revoked` / `agent_inactive` |
| 403 | The key has no scope for this route, or the route is outside the agent APIs | `agent_scope` |
| 404 | Report `run_id` is not a successful fetch of that `briefing_date` (or a live report on a test fetch) | `cuto_unknown_run` |
| 409 | Migration not run | `outreach_needs_migration` |
| 409 | `idempotency_key` already used for a different body | `cuto_idempotency_conflict` |
| 429 | More than 20 fetches this hour (header `Retry-After`, seconds) | `cuto_rate_limited` |
| 500 | Server error: retry once after a minute; no report for a failed fetch | none |
| 503 | The key check itself failed (never granted on failure): retry after a minute | `agent_check_failed` |

## Keys

Keys do not expire. Rotate every 90 days, or at once if exposed: a super admin makes a new `cuto` key on the Team page, Cuto switches to it, then the old key is revoked. Only the key's hash is stored. A revoked key gets 401 on the very next request; test it by revoking and calling `GET /briefing/cuto`.

## Samples

All values are invented. Fields not shown in a sample are as in the normal day.

### Normal day: packet (`GET`, 20:52 PKT)

```json
{
  "schema_version": "1.3",
  "run_id": "run_7f3a",
  "mode": "live",
  "generated_at": "2026-12-12T15:52:00.000Z",
  "data_as_of": "2026-12-12T15:52:00.000Z",
  "freshness": {
    "status": "fresh",
    "stale_at": "2026-12-12T18:52:00.000Z",
    "sources": [
      { "name": "crm", "as_of": "2026-12-12T15:52:00.000Z", "stale_after_minutes": 180, "affects_packet": true, "age_minutes": 0, "is_stale": false, "note": null },
      { "name": "search_console", "as_of": "2026-12-09T23:59:59+05:00", "stale_after_minutes": 5760, "affects_packet": false, "age_minutes": 3772, "is_stale": false, "note": null }
    ],
    "notes": []
  },
  "timezone": "Asia/Karachi",
  "briefing_date": "2026-12-12",
  "deadline": "2026-12-12T21:15:00+05:00",
  "window": { "fetch_from": "2026-12-12T20:50:00+05:00", "deliver_from": "2026-12-12T20:55:00+05:00", "deliver_by": "2026-12-12T21:15:00+05:00" },
  "quiet_day": false,
  "totals": {
    "decisions_pending": 4, "decisions_by_type": { "reply": 3, "status_change": 1 }, "est_minutes_top": 10, "est_minutes_total": 10,
    "oldest_pending_at": "2026-12-11T09:10:00.000Z", "deals_open": 1, "notable_replies": 1, "problems": 0, "problems_by_severity": {}
  },
  "decisions": {
    "total": 4,
    "top_ids": ["ap_101", "ap_102", "ap_103", "ap_104"],
    "top": [
      {
        "rank": 1, "id": "ap_101", "type": "reply", "agent": "outreach", "priority": "urgent",
        "summary": "Brand asks for rates for two videos in January",
        "concerns": { "lead_type": "brand", "lead_id": "B-0412", "name": "Northwind Labs" },
        "admin_link": "https://infoishai.com/admin/outreach/approvals#approval-ap_101",
        "created_at": "2026-12-12T08:00:00.000Z", "age_hours": 7.9, "deadline": null,
        "value": { "amount": 550, "currency": "USD" }, "priority_score": 86, "blocker": null, "est_minutes": 3
      }
    ],
    "others": { "total": 0, "by_type": [] }
  },
  "deals": {
    "total": 1, "truncated": false, "order": "due_date ascending (none last), then value descending",
    "stages": [ { "stage": "replied", "label": "Replied, talking", "count": 1 }, { "stage": "call_booked", "label": "Call booked", "count": 0 } ],
    "items": [
      { "lead_id": "B-0412", "brand": "Northwind Labs", "stage": "replied", "next_step": "Follow up by 2026-12-13", "owner": "Sara",
        "due_date": "2026-12-13", "value": { "amount": 550, "currency": "USD" }, "last_activity_at": "2026-12-12T08:00:00.000Z",
        "admin_link": "https://infoishai.com/admin/outreach/brands?owner=&q=B-0412" }
    ]
  },
  "numbers": [
    { "key": "decisions_pending", "label": "Decisions waiting", "value": 4, "unit": "count", "definition": "Approvals items with status pending, every agent, right now",
      "period": { "from": "2026-12-12", "to": "2026-12-12", "label": "2026-12-12 (PKT day)" }, "comparison": null },
    { "key": "sent_today", "label": "Sent", "value": 38, "unit": "count", "definition": "Emails and DMs logged as contacted or followed up (outreach_activity, not undone)",
      "period": { "from": "2026-12-12", "to": "2026-12-12", "label": "2026-12-12 (PKT day)" },
      "comparison": { "label": "Day before", "value": 41, "period": { "from": "2026-12-11", "to": "2026-12-11", "label": "2026-12-11 (PKT day)" } } },
    { "key": "reply_rate_7d", "label": "Reply rate, 7 days", "value": 8.4, "unit": "percent", "definition": "Replies / sends over the 7 PKT days ending today, in percent, one decimal; null when there were no sends (denominator 0)",
      "period": { "from": "2026-12-06", "to": "2026-12-12", "label": "7 days to today" },
      "comparison": { "label": "7 days to the day before", "value": 7.9, "period": { "from": "2026-12-05", "to": "2026-12-11", "label": "7 days to the day before" } } }
  ],
  "notable_replies": [
    { "reply_id": "reply:B-0412", "summary": "Asked for rates for two videos", "concerns": { "lead_type": "brand", "lead_id": "B-0412", "name": "Northwind Labs" },
      "action_taken": "Reply drafted, waiting for your approval", "urgent": true, "admin_link": "https://infoishai.com/admin/outreach/brands?owner=&q=B-0412" }
  ],
  "problems": [],
  "tomorrow": {
    "date": "2026-12-13",
    "planned_runs": [ { "agent": "outreach", "at": "2026-12-13T01:00:00.000Z", "what": "Agent 5 reads replies and queues drafts (06:00 PKT)" } ],
    "tasks": [ { "label": "Creator follow-ups due", "count": 12, "admin_link": "https://infoishai.com/admin/outreach" } ]
  },
  "posts": {
    "pending": 2, "redo": 0, "approved_not_posted": 3,
    "to_post": [ { "id": "pd_91c2", "channel": "linkedin_personal", "channel_label": "LinkedIn (Faizan)", "slot_label": "Lesson from running creator campaigns",
      "suggested_at": "2026-12-12T13:00:00.000Z", "overdue": false, "admin_link": "https://infoishai.com/admin/posts" } ],
    "posted_this_week": { "linkedin_personal": 2, "linkedin_company": 1 },
    "targets": { "linkedin_personal": 4, "linkedin_company": 2 },
    "launch": null,
    "admin_link": "https://infoishai.com/admin/posts"
  },
  "top_brands": {
    "ready": 12, "needs_contacts": 31,
    "top": [ { "lead_id": "B-0218", "company": "Acme Labs", "score": 50, "reason": "Sponsors creators: 2 sightings, latest 2026-12-04; Y Combinator W24",
      "admin_link": "https://infoishai.com/admin/outreach/brands?owner=&q=B-0218" } ],
    "admin_link": "https://infoishai.com/admin/outreach/brands/top"
  }
}
```

(The `top` list shows one of its four items, `numbers` three of its items, to keep the sample short.)

### Normal day: report (posted 21:04 PKT)

```json
{
  "idempotency_key": "cuto-2026-12-12-live-1",
  "mode": "live",
  "run_id": "run_7f3a",
  "briefing_date": "2026-12-12",
  "delivered_at": "2026-12-12T21:04:10+05:00",
  "delivery_channel": "muse_app",
  "decisions_top": ["ap_101", "ap_102", "ap_103", "ap_104"],
  "decision_count": 4,
  "others_by_type": {},
  "numbers": { "decisions_pending": 4, "sent_today": 38, "replies_today": 3, "opt_outs_today": 0, "reply_rate_7d": 8.4 },
  "deals": ["B-0412"],
  "notable": ["reply:B-0412"],
  "problems": [],
  "stale_flagged": false
}
```

Response:

```json
{
  "message": "Delivery confirmed",
  "report_id": "run_7f9c",
  "mode": "live",
  "delivery": { "status": "confirmed", "confirmed": true, "in_window": true, "delivered_at": "2026-12-12T21:04:10+05:00", "channel": "muse_app", "fetch_run_id": "run_7f3a", "detail": "Fetched 20:52, delivered 21:04 PKT via muse_app" },
  "comparison": { "pass": true, "checks": [
    { "key": "accuracy", "ok": true, "detail": "Every number and count matches" },
    { "key": "omissions", "ok": true, "detail": "Nothing left out" },
    { "key": "ranking", "ok": true, "detail": "Top decisions in the backend order" },
    { "key": "stale_data", "ok": true, "detail": "Packet fresh at delivery" },
    { "key": "delivery", "ok": true, "detail": "Fetched 20:52, delivered 21:04 PKT" }
  ] }
}
```

### Quiet day

Two decisions, no notable reply, no high or critical problem. Deliver as usual; the day is skipped by the streak.

```json
{
  "quiet_day": true,
  "totals": { "decisions_pending": 2, "decisions_by_type": { "status_change": 2 }, "notable_replies": 0, "problems": 1, "problems_by_severity": { "low": 1 } },
  "decisions": { "total": 2, "top_ids": ["ap_201", "ap_202"], "top": [], "others": { "total": 0, "by_type": [] } },
  "notable_replies": [],
  "problems": [
    { "key": "seo:seed_stale", "severity": "low", "source": "seo", "summary": "SEO research due: the seed is 22 days old",
      "first_seen": null, "last_seen": "2026-12-13T15:51:00.000Z", "affected": { "agent": "seo_research" }, "admin_link": "https://infoishai.com/admin/seo/research" }
  ]
}
```

(`top` holds the two decisions in full in a real packet.)

### Stale packet

Cuto fetched at 17:40 PKT and posts at 21:05 PKT: the CRM data is 205 minutes old at delivery, so the packet is stale. Flag it, and fetch again instead where possible (a fresh fetch at 20:50 or later avoids this). The fallback email still sends at 21:15.

Packet at the fetch (fresh then; `stale_at` is 20:40 PKT):

```json
{
  "generated_at": "2026-12-14T12:40:00.000Z",
  "freshness": { "status": "fresh", "stale_at": "2026-12-14T15:40:00.000Z", "sources": [
    { "name": "crm", "as_of": "2026-12-14T12:40:00.000Z", "stale_after_minutes": 180, "affects_packet": true, "age_minutes": 0, "is_stale": false, "note": null }
  ], "notes": [] }
}
```

Report:

```json
{ "idempotency_key": "cuto-2026-12-14-live-1", "mode": "live", "run_id": "run_8a01", "briefing_date": "2026-12-14",
  "delivered_at": "2026-12-14T21:05:00+05:00", "delivery_channel": "muse_app", "decisions_top": ["ap_301"], "decision_count": 1,
  "others_by_type": {}, "numbers": { "decisions_pending": 1, "sent_today": 20, "replies_today": 1, "opt_outs_today": 0 },
  "deals": [], "notable": [], "problems": [], "stale_flagged": true }
```

Response: `delivery.status` `"stale"`, `confirmed: false` (the fallback sends); the `stale_data` check passes because the packet was flagged; `delivery` fails (fetched before 20:50).

Search Console lag alone gives `"status": "partial"` with a note such as `"Search Console data is older than usual (as of 2026-12-08); its numbers only"`. Not stale: `stale_flagged` stays `false`.

### More than 5 decisions

Show `top` (5) in detail and the rest as counts by type.

```json
{
  "decisions": {
    "total": 12,
    "top_ids": ["ap_401", "ap_402", "ap_403", "ap_404", "ap_405"],
    "top": [],
    "others": { "total": 7, "by_type": [
      { "type": "reply", "label": "Replies to approve", "count": 4, "admin_link": "https://infoishai.com/admin/outreach/approvals" },
      { "type": "seo_proposal", "label": "SEO proposals", "count": 2, "admin_link": "https://infoishai.com/admin/outreach/approvals" },
      { "type": "database_update", "label": "Database updates", "count": 1, "admin_link": "https://infoishai.com/admin/outreach/approvals" }
    ] }
  }
}
```

(`top` holds the five decisions in full in a real packet.) In Muse: the five in order, then "Also waiting: 4 replies to approve, 2 SEO proposals, 1 database update". Report part:

```json
{ "decisions_top": ["ap_401", "ap_402", "ap_403", "ap_404", "ap_405"], "decision_count": 12,
  "others_by_type": { "reply": 4, "seo_proposal": 2, "database_update": 1 },
  "suggested_reorder": { "ids": ["ap_403", "ap_401"], "reason": "ap_403 has a call tomorrow morning" } }
```

The `suggested_reorder` is saved for review; the ranking check still compares with `top_ids`.

### Urgent reply and a critical problem

```json
{
  "notable_replies": [
    { "reply_id": "reply:B-0518", "summary": "Brand wants to start in January and asks for a call", "concerns": { "lead_type": "brand", "lead_id": "B-0518", "name": "Brightline" },
      "action_taken": "Reply drafted, waiting for your approval", "urgent": true, "admin_link": "https://infoishai.com/admin/outreach/brands?owner=&q=B-0518" },
    { "reply_id": "reply:x3f9a1c2b7d04", "summary": "Reply from a new contact", "concerns": { "lead_type": null, "lead_id": null, "name": null },
      "action_taken": "Opt-out queued: they go on the do-not-contact list when you approve", "urgent": true, "admin_link": "https://infoishai.com/admin/outreach/approvals" }
  ],
  "problems": [
    { "key": "seo_issue:noindex:/influencers/*", "severity": "critical", "source": "seo_technical", "summary": "noindex on /influencers/usa (9 pages). Fix is Tier 3, by a person.",
      "first_seen": "2026-12-15T01:10:00.000Z", "last_seen": "2026-12-15T01:10:00.000Z", "affected": { "agent": "seo" }, "admin_link": "https://infoishai.com/admin/seo/technical" },
    { "key": "mailbox:mb_3", "severity": "high", "source": "agent:outreach", "summary": "Could not read the ali mailbox: authentication failed",
      "first_seen": "2026-12-15T07:00:00.000Z", "last_seen": "2026-12-15T13:00:00.000Z", "affected": { "mailbox": "mb_3", "mailbox_label": "ali mailbox", "run_id": "run_9b20" }, "admin_link": "https://infoishai.com/admin/outreach/mailboxes" }
  ]
}
```

Report part: `"notable": ["reply:B-0518", "reply:x3f9a1c2b7d04"]`, `"problems": ["seo_issue:noindex:/influencers/*", "mailbox:mb_3"]`. Leaving out either reply or either problem fails `omissions`.

### Errors

```json
{ "error": "date must be YYYY-MM-DD", "fields": { "date": ["Use YYYY-MM-DD"] } }
```
400, bad `date` on GET.

```json
{ "error": "Invalid input", "fields": { "idempotency_key": ["Required"], "stale_flagged": ["Required"] } }
```
400, report missing required fields.

```json
{ "error": "delivered_at is in the future", "fields": { "delivered_at": ["Send the time the briefing was posted"] } }
```
400.

```json
{ "error": "This agent key was revoked.", "code": "agent_key_revoked" }
```
401 (also `{ "error": "Invalid agent key", "code": "agent_key_invalid" }` and `{ "error": "This agent account is no longer active.", "code": "agent_inactive" }`).

```json
{ "error": "This agent key has no scope for this route.", "code": "agent_scope" }
```
403.

```json
{ "error": "Unknown run_id: send the run_id of a successful briefing fetch for this briefing_date (a live report needs a live fetch)", "code": "cuto_unknown_run" }
```
404.

```json
{ "error": "This idempotency_key was used for a different report", "code": "cuto_idempotency_conflict" }
```
409.

```json
{ "error": "Run supabase/outreach_agents_migration.sql in the Supabase SQL Editor first.", "code": "outreach_needs_migration" }
```
409.

```json
{ "error": "Too many briefing fetches this hour", "code": "cuto_rate_limited" }
```
429, with `Retry-After: 1800`.

```json
{ "error": "Internal server error" }
```
500: retry the fetch once after a minute. No report for a failed fetch.

```json
{ "error": "Could not check the agent key. Try again.", "code": "agent_check_failed" }
```
503: retry after a minute.
