// Agent 2 (SEO) hard limits. These live in code on purpose: the seed
// (docs/seo-agent-seed.md, seo_seeds) describes the work, but no seed
// version can loosen these. The SQL functions in
// supabase/seo_agent_migration.sql repeat the first three (change both).
// No imports: scripts/seo-check.mjs and agents/seo import this file.

/** Tier 1 proposals applied in any 7 days (seo_apply_change()). */
export const TIER1_PER_WEEK = 5
/** Days before the same page can be changed again (seo_apply_change()). */
export const PAGE_COOLDOWN_DAYS = 28
/** New posts published in any 7 days (seo_publish_post()). */
export const NEW_PAGES_PER_WEEK = 3
/** Anthropic web searches per UTC month, only for competitor URLs the sitemap diff flags. */
export const WEB_SEARCH_PER_MONTH = 20
/** Days after which the active seed counts as stale ("SEO research due"). */
export const SEED_STALE_DAYS = 20
/** This agent's own monthly API budget (it also pauses with the shared $50 cap at 90%). */
export const SEO_BUDGET_USD = 8
/** Real public creator profiles needed before a country x niche page is proposed. */
export const REAL_CREATOR_MIN = 10
/** Briefs and page candidates per Thursday run. */
export const BRIEFS_PER_RUN = 3
export const PAGE_CANDIDATES_PER_RUN = 2
/** Days of measurement on each side of an applied change. */
export const MEASURE_WINDOW_DAYS = 28
/** Search Console data lags about 3 days. */
export const GSC_LAG_DAYS = 3

/** Tier 1 kinds: the only proposals that are ever applied, and only by a person approving them. */
export const TIER1_KINDS = ['title', 'description', 'faq', 'internal_links'] as const
export type Tier1Kind = (typeof TIER1_KINDS)[number]

/** Things the agent may never change on its own, whatever its tier label says. */
export const TIER3_TOPICS = ['robots', 'canonical', 'redirect', 'slug', 'noindex', 'delete', 'pricing'] as const

/** Field lengths for Tier 1 values. Hard limits: a value outside them is refused. */
export const TITLE_MAX = 70
export const DESCRIPTION_MIN = 50
export const DESCRIPTION_MAX = 160
/**
 * What the agent aims for (agents/seo/prompt.md): search results cut a
 * title near 60 characters, the technical scan flags a title over 60
 * (title_truncation), and descriptions show about 155. The hard limits
 * above stay the safety net.
 */
export const TITLE_TARGET_MIN = 50
export const TITLE_TARGET_MAX = 60
export const DESCRIPTION_TARGET_MIN = 120
export const DESCRIPTION_TARGET_MAX = 155
export const FAQ_MAX_ITEMS = 6
export const LINKS_MAX_ITEMS = 6

/** Days between two dates (ISO strings or Dates), rounded down. */
export function daysBetween(from: string | Date, to: string | Date): number {
  const a = new Date(from).getTime()
  const b = new Date(to).getTime()
  return Math.floor((b - a) / 86_400_000)
}

/** True when the active seed is older than SEED_STALE_DAYS (or there is none). */
export function seedIsStale(activatedAt: string | null | undefined, now: Date = new Date()): boolean {
  if (!activatedAt) {return true}
  return daysBetween(activatedAt, now) > SEED_STALE_DAYS
}

/**
 * The weekly report's two 7-day windows. They end on the last day Search
 * Console has data for (gsc_daily's newest date), not on today minus a fixed
 * lag: Search Console runs 2 to 4 days behind, and a window past its last
 * day counts missing days as 0 clicks. With no data yet, today minus
 * GSC_LAG_DAYS.
 */
export function gscWeekWindows(lastDate: string | null, now: Date = new Date()): {
  this_week: { from: string; to: string }
  last_week: { from: string; to: string }
} {
  const day = 86_400_000
  const iso = (t: number) => new Date(t).toISOString().slice(0, 10)
  const end = lastDate && /^\d{4}-\d{2}-\d{2}$/.test(lastDate) ? Date.parse(`${lastDate}T00:00:00Z`) : Date.parse(`${iso(now.getTime() - GSC_LAG_DAYS * day)}T00:00:00Z`)
  return {
    this_week: { from: iso(end - 6 * day), to: iso(end) },
    last_week: { from: iso(end - 13 * day), to: iso(end - 7 * day) },
  }
}
