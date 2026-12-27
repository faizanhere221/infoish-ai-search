// What GET /api/admin/seo/context returns (src/app/api/admin/seo/context/route.ts).

export interface CreatorCounts {
  public: number
  verified: number
  by_country: Record<string, { public: number; verified: number }>
  by_country_niche: { country: string; niche: string; public: number; verified: number }[]
  by_niche: Record<string, { public: number; verified: number }>
}

export interface GscTotals { clicks: number; impressions: number; ctr?: number; position?: number | null }

export interface InventoryContextRow {
  path: string
  source: string
  intent: string
  cluster: string | null
  status: string
  is_primary: boolean
  competing_path: string | null
  indexable: boolean
}

export interface SeoContext {
  /** From schema 4 (seo_shadow_migration.sql); absent before it = live. */
  mode?: 'shadow' | 'live'
  /** Away mode (src/lib/away): while active, live proposals and briefs are saved as shadow items. */
  away?: { status: 'off' | 'scheduled' | 'active' | 'returned'; end_at: string | null } | null
  seed: { id: string; version: number; activated_at: string; stale: boolean } | null
  limits: {
    tier1_per_week: number
    page_cooldown_days: number
    new_pages_per_week: number
    web_search_per_month: number
    budget_usd: number
    real_creator_min: number
    briefs_per_run: number
    page_candidates_per_run: number
  }
  used: {
    tier1_applied_7d: number
    tier1_proposed_7d: number
    pages_proposed_7d: number
    briefs_7d: number
    web_searches_month: number
    seo_spent_usd: number
    shared: { month: string; spent_usd: number; budget_usd: number; pct: number; paused_non_urgent: boolean; runs: number }
    // true once supabase/cost_ledger_migration.sql has run: every paid step reserves first.
    ledger?: boolean
  }
  pages: { path: string; kind: 'post' | 'page' | 'db_post'; title?: string }[]
  overrides: { path: string; title: string | null; description: string | null; faq: unknown; internal_links: unknown; updated_at: string }[]
  cooldown: { path: string; until: string }[]
  pending: { tier: number; kind: string; path: string | null; query: string | null; title: string; dedupe_key: string; created_at: string }[]
  rejected: { tier: number; kind: string; path: string | null; title: string; decided_at: string | null; note: string | null }[]
  keywords: { id: string; keyword: string; cluster: string | null; audience: string | null; country: string | null; priority: number; gsc_position: number | null; gsc_impressions: number | null; gsc_clicks: number | null; gsc_page: string | null }[]
  competitors: { id: string; name: string; domain: string; why: string | null; watch: string | null; sitemap_url: string | null; rss_url: string | null; last_checked_at: string | null; last_error: string | null }[]
  creators: CreatorCounts
  signups: { this_week: Record<string, number>; last_week: Record<string, number>; source: string }
  /** From schema 3: signups by first landing page (users table), and kinds scored down by their results. */
  landing_signups: { this_week: LandingSignupRow[]; last_week: LandingSignupRow[]; source: string } | null
  scored_down: { kind: string; reason: string }[]
  /** From schema 7: the URL inventory (missing rows left out). Absent / null before it. */
  inventory?: InventoryContextRow[] | null
  gsc: {
    last_date: string | null
    this_week: GscTotals | null
    last_week: GscTotals | null
    /** The two 7-day windows, ending on last_date (gscWeekWindows()). Missing before that change. */
    windows?: { this_week: { from: string; to: string }; last_week: { from: string; to: string } }
  }
}

export interface SeedResponse {
  seed: { id: string; version: number; content: string; activated_at: string; age_days: number; stale: boolean; stale_after_days: number }
}

export interface LandingSignupRow { landing_page: string | null; user_type: 'brand' | 'creator'; signups: number; with_profile: number }

/** GET /changes?due=1 from schema 3 (loadDueMeasurements() in src/lib/seo/measure-server.ts). */
export interface DueMeasurement {
  proposal_id: string
  path: string
  applied_at: string
  title: string | null
  kind: string | null
  query: string | null
  round: number
  before: { from: string; to: string }
  after: { from: string; to: string }
  overlaps: string[]
  missing_days: { before: number; after: number }
  signups_before: number | null
  signups_after: number | null
  gsc_last_date: string | null
}

export interface DueChange {
  proposal_id: string | null
  path: string
  applied_at: string
  title: string | null
  kind: string | null
  query: string | null
  fields: { field: string; old_value: unknown; new_value: unknown }[]
}

export interface ProposalInput {
  tier: 0 | 1 | 2 | 3 | 4
  kind: string
  path?: string | null
  query?: string | null
  title: string
  rationale?: string | null
  details?: string | null
  evidence?: Record<string, unknown>
  before?: Record<string, unknown> | null
  after?: Record<string, unknown> | null
  country?: string | null
  niche?: string | null
  run_id?: string | null
  dedupe_key: string
}

export interface BriefInput {
  slug: string
  title: string
  keyword: string
  audience: 'brand' | 'creator'
  country?: string | null
  angle: string
  outline: { heading: string; points: string[] }[]
  sources: { url: string; note?: string }[]
  facts: { fact: string; source: string }[]
  internal_links: { href: string; label: string }[]
  rationale: string
  evidence?: Record<string, unknown>
  run_id?: string | null
  dedupe_key?: string
}

export interface SeoCursor {
  // A Monday Batch API job still running when the run ended; the next run collects it.
  // reservation_id: its cost-ledger reservation, settled when the results are collected.
  pending_batch?: { id: string; created_at: string; requests: Record<string, unknown>[]; reservation_id?: string | null } | null
  ga4_through?: string | null
  learned_at?: string | null
  // Measured changes waiting for the monthly measurement report.
  measured_unreported?: { proposal_id: string; path: string; title: string | null; outcome: string; note: string; data_through?: string | null; round?: number }[]
  measure_report_month?: string | null
}

/** Verified creator profiles for a page candidate's country (ISO) and niche; mirrors verifiedCount() in src/lib/seo/creator-counts.ts. */
export function verifiedFor(c: CreatorCounts, country: string | null, niche: string | null): number {
  if (country && niche) {return c.by_country_niche.find((r) => r.country === country && r.niche === niche)?.verified ?? 0}
  if (country) {return c.by_country[country]?.verified ?? 0}
  if (niche) {return c.by_niche[niche]?.verified ?? 0}
  return c.verified
}
