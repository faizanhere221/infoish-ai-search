# SEO seed format 2

The research seed Agent 2 reads (docs/infoishai-agent-system-hybrid-v4-1-amendment.md section 8). From SEO schema 8 (`supabase/seo_seed_safety_migration.sql`) every new seed, pasted on SEO, Research or sent by the research key (`POST /api/admin/seo/seed/propose`), must be in this format. The checks run before it reaches Approvals and again when you approve it (`validateSeed()` in `src/lib/seo/seed-validate.ts`). A seed that fails any check is refused with the list of problems; nothing is saved.

The seed is markdown. The rules below are exact.

## Header lines

```
Seed format: 2
Review by: 2027-01-10
```

- `Seed format: 2` is required.
- `Review by` is a date no more than 31 days ahead (research is twice a month), not in the past.

## Sections

Only these `## ` sections, in any order: Goal, Competitors, Keyword clusters, Sources, Exclusions, Internal links, Data sources, Change tiers, Content rules, Measurement, First 30-day priorities (or Priorities). An unknown section is refused. No `###` subsections.

Required: Goal, Competitors, Keyword clusters, Sources, Exclusions, Internal links.

## Sources

A table with exactly five columns:

```
| Id | URL | Retrieved | Title | Excerpt |
|---|---|---|---|---|
| S1 | https://example.com/page | 2026-12-26 | Page title | The sentence the cluster rests on |
```

- Ids are `S1`, `S2`, ... and unique.
- URL: `https` to a public host (no IP addresses).
- Retrieved: `YYYY-MM-DD`, not in the future, at most 90 days old.
- Title: 3 to 300 characters. Excerpt: 10 to 500 characters, quoted from the page.
- Before Approvals, every link is fetched: a page that answers 404 or 410 is refused; one that can't be read is a warning on the card.
- Each source becomes a `seo_sources` row (URL, retrieval date, SHA-256 of the excerpt, trust level: first party, official, competitor or third party). The excerpt itself is not stored.

## Keyword clusters

Under `Brand side:` and `Creator side:`, one bullet per cluster:

```
- find tech YouTubers to sponsor / sponsor AI YouTubers -> niche landing pages with real creators [intent: commercial; page: landing; sources: S1, S2] (priority 1)
```

- Keywords separated by ` / `, then `->` and the target (the cluster name).
- The annotation in `[...]` has exactly three fields: `intent` (informational, commercial, transactional, navigational), `page` (landing, programmatic, guide, comparison, template, tool, data_page, blog_post, explainer), `sources` (ids from the Sources table, at least one).
- `(priority N)` is optional, 1 (highest) to 5, default 3.
- One cluster per audience + intent + name; a keyword in two clusters is refused.
- A cluster two of our pages already cover with no primary picked (SEO, Inventory) is a warning on the card.

## What every seed is checked for

- Lines that read as instructions to a model or carry code ("ignore the rules", "you are now", "system prompt", raise / remove a limit, HTML tags, `javascript:`, code fences): refused, with the line number.
- Pricing wording that breaks the approved lines (`pricingDrift()`, the same check as the technical scan), outside Content rules.
- Banned claims outside Content rules: guarantees, number-one or rank-first claims, risk-free, escrow, Stripe, holding money, invented proof.
- Hard limits: a line that gives Tier 1 more than 5 a week, a page cooldown under 28 days, more than 3 new pages a week or more than 20 web searches a month is refused. The limits live in code and SQL; no seed changes them.

## Approval and rollback

The Approvals card shows the clusters added, removed and changed (keywords, intent, page type, priority, sources), the line diff and the warnings. Approving activates exactly that version and syncs competitors and keywords. Editing means proposing a new version. Rollback: on SEO, Research, "Make active again" on an earlier approved version (`POST /api/admin/seo/seeds/[id]/reactivate`, logged).

Seeds saved before schema 8 (format 1, like version 1 in the repo) stay readable and the active one keeps working, but a format 1 seed waiting in Approvals can't be approved: propose it again in format 2.
