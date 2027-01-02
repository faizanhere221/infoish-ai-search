// Agent 2 shadow mode and the gate before Tier 1 goes live (v4.1 section 6,
// with Faizan's changes: 1 week with one Monday and one Thursday run, at
// least 5 scored proposals, at least 80% judged good, zero pricing or
// invented-fact errors, and a passed rollback test on one low-risk live
// page; then Tier 1 goes straight to the cap of 5 a week).
// Pure, no imports: scripts/seo-check.mjs tests it.

export type SeoMode = 'shadow' | 'live'

export const SHADOW_FLAGS = ['no_evidence', 'pricing_error', 'invented_fact', 'duplicate_missed', 'wrong_page', 'weak_value'] as const
export type ShadowFlag = (typeof SHADOW_FLAGS)[number]

export const SHADOW_FLAG_LABELS: Record<ShadowFlag, string> = {
  no_evidence: 'No evidence',
  pricing_error: 'Pricing or fee error',
  invented_fact: 'Invented fact',
  duplicate_missed: 'Missed a duplicate or competing page',
  wrong_page: 'Wrong page or query',
  weak_value: 'Weak or generic value',
}

/** Flags that fail the gate on their own, whatever the share of good items. */
export const SHADOW_BLOCKING_FLAGS: readonly ShadowFlag[] = ['pricing_error', 'invented_fact']

export const SHADOW_MIN_DAYS = 7
export const SHADOW_MIN_SCORED = 5
export const SHADOW_MIN_GOOD_SHARE = 0.8
/** Shown on the shadow page at a time (v4.1: a sample of at most 5 a session). */
export const SHADOW_SAMPLE_SIZE = 5

/** outreach_settings keys. */
export const SEO_MODE_KEY = 'seo_mode'
export const SEO_SHADOW_STARTED_KEY = 'seo_shadow_started_at'
export const SEO_ROLLBACK_TEST_KEY = 'seo_rollback_test'

export interface ShadowRun {
  mode: string | null
  status: string
  started_at: string
}

export interface ShadowScore {
  verdict: 'good' | 'bad'
  flags: readonly string[]
}

export interface GateCheck {
  key: 'week' | 'monday' | 'thursday' | 'scored' | 'good_share' | 'blocking' | 'rollback_test' | 'inventory' | 'blog_migration'
  ok: boolean
  label: string
}

export interface GateResult {
  ok: boolean
  checks: GateCheck[]
  good: number
  scored: number
}

const DAY = 86_400_000

/**
 * The go-live gate. `runs`: Agent 2's finished runs since shadow started
 * (dry runs left out by the caller); `scores`: the scored shadow proposals.
 */
export function shadowGate(input: {
  startedAt: string | null
  now: Date
  runs: ShadowRun[]
  scores: ShadowScore[]
  rollbackTestPassedAt: string | null
  /** URL inventory (schema 7): rows, competing groups with no primary, merge / redirect rows without a decision. Absent before the migration. */
  inventory?: { total: number; competing: number; undecided: number } | null
  /** Blog migration (schema 13): the cutover date passed and every old blog post and draft classified. Absent before it. */
  blogMigration?: { passed: boolean; unclassified: number } | null
}): GateResult {
  const started = input.startedAt ? Date.parse(input.startedAt) : NaN
  const days = Number.isFinite(started) ? Math.floor((input.now.getTime() - started) / DAY) : 0
  const finished = input.runs.filter((r) => (r.status === 'ok' || r.status === 'partial') && (!input.startedAt || r.started_at >= input.startedAt))
  const monday = finished.some((r) => r.mode === 'measure')
  const thursday = finished.some((r) => r.mode === 'plan')
  const scored = input.scores.length
  const good = input.scores.filter((s) => s.verdict === 'good').length
  const share = scored ? good / scored : 0
  const blocking = input.scores.filter((s) => s.flags.some((f) => (SHADOW_BLOCKING_FLAGS as readonly string[]).includes(f))).length
  const checks: GateCheck[] = [
    { key: 'week', ok: days >= SHADOW_MIN_DAYS, label: `Shadow mode for ${SHADOW_MIN_DAYS} days (${Math.max(0, days)} so far)` },
    { key: 'monday', ok: monday, label: 'A Monday measure run finished' },
    { key: 'thursday', ok: thursday, label: 'A Thursday plan run finished' },
    { key: 'scored', ok: scored >= SHADOW_MIN_SCORED, label: `At least ${SHADOW_MIN_SCORED} proposals scored (${scored})` },
    { key: 'good_share', ok: scored > 0 && share >= SHADOW_MIN_GOOD_SHARE, label: `At least ${Math.round(SHADOW_MIN_GOOD_SHARE * 100)}% judged good (${scored ? Math.round(share * 100) : 0}%)` },
    { key: 'blocking', ok: blocking === 0, label: `No pricing or invented-fact errors (${blocking})` },
    { key: 'rollback_test', ok: !!input.rollbackTestPassedAt, label: input.rollbackTestPassedAt ? `Rollback test passed ${input.rollbackTestPassedAt.slice(0, 10)}` : 'Rollback test on one low-risk live page passed' },
  ]
  if (input.inventory) {
    const inv = input.inventory
    checks.push({
      key: 'inventory',
      ok: inv.total > 0 && inv.competing === 0 && inv.undecided === 0,
      label: inv.total === 0
        ? 'URL inventory synced (SEO, Inventory)'
        : inv.competing === 0 && inv.undecided === 0
          ? 'URL inventory: no competing pages, every merge and redirect decided'
          : `URL inventory: ${inv.competing} clusters with competing pages and no primary, ${inv.undecided} merges or redirects not decided`,
    })
  }
  if (input.blogMigration) {
    const b = input.blogMigration
    checks.push({
      key: 'blog_migration',
      ok: b.passed && b.unclassified === 0,
      label: !b.passed
        ? 'Blog cutover date set and passed (SEO, Drafts)'
        : b.unclassified === 0
          ? 'Blog migration: every old post and draft classified'
          : `Blog migration: ${b.unclassified} old posts or drafts not classified (SEO, Inventory)`,
    })
  }
  return { ok: checks.every((c) => c.ok), checks, good, scored }
}

/** A Tier 1 proposal waits 14 days, a brief 21 (v4.1 section 3, queue limits). */
export const PROPOSAL_EXPIRY_DAYS = 14
export const BRIEF_EXPIRY_DAYS = 21

export function expiresAt(from: Date, days: number): string {
  return new Date(from.getTime() + days * DAY).toISOString()
}

/**
 * Why a shadow brief can't go to Approvals now, or null. A super admin sends
 * one only in live mode, never while away, and only a proposed, unexpired
 * shadow brief (POST /api/admin/seo/briefs/[id]/send). The brief limits are
 * checked again by the route.
 */
export function shadowBriefSendProblem(input: {
  mode: SeoMode
  away: boolean
  shadow: boolean
  status: string
  expires_at: string | null
  now?: Date
}): string | null {
  if (input.mode !== 'live') {return 'SEO is in shadow mode: switch to live first'}
  if (input.away) {return 'Away mode is on: new briefs stay in shadow until it ends'}
  if (!input.shadow) {return 'This brief is already live'}
  if (input.status !== 'proposed') {return `This brief is ${input.status}`}
  if (input.expires_at && Date.parse(input.expires_at) <= (input.now ?? new Date()).getTime()) {return 'This shadow brief has expired'}
  return null
}

/** The mode stored in outreach_settings (a JSON string); anything else counts as shadow. */
export function parseSeoMode(value: unknown): SeoMode {
  return value === 'live' ? 'live' : 'shadow'
}

// ─── Refusals (/admin/seo/shadow) ───────────────────────────────────────────

/** One refused or dropped item from Agent 2's runs (agent_runs.counts.refusals). */
export interface RefusalRow {
  run_id: string
  started_at: string
  mode: string | null
  stage: string
  check: string
  tier: number | null
  kind: string
  path: string | null
  title: string | null
  reason: string
}

export const REFUSAL_RUNS = 10

/**
 * Flattens the refusals of recent runs, newest run first. A run that refused
 * items before refusal logging existed (counts.refused but no
 * counts.refusals) gets one row saying where the reasons are.
 */
export function refusalRows(runs: { id: string; started_at: string; counts: Record<string, unknown> | null }[]): RefusalRow[] {
  const out: RefusalRow[] = []
  for (const r of runs) {
    const c = r.counts ?? {}
    if (c.dry_run) {continue}
    const mode = typeof c.mode === 'string' ? c.mode : null
    const list = Array.isArray(c.refusals) ? (c.refusals as Record<string, unknown>[]) : null
    if (list) {
      for (const x of list) {
        out.push({
          run_id: r.id, started_at: r.started_at, mode,
          stage: String(x.stage ?? 'unknown'), check: String(x.check ?? 'unknown'),
          tier: typeof x.tier === 'number' ? x.tier : null, kind: String(x.kind ?? ''),
          path: typeof x.path === 'string' ? x.path : null, title: typeof x.title === 'string' ? x.title : null,
          reason: String(x.reason ?? ''),
        })
      }
      continue
    }
    const n = Number(c.refused) || 0
    if (n > 0) {
      out.push({
        run_id: r.id, started_at: r.started_at, mode, stage: 'unknown', check: 'not recorded', tier: null, kind: '',
        path: null, title: null,
        reason: `${n} item(s) refused before reasons were logged: see the Notes at the end of that run's weekly report (SEO approvals) or the Railway log lines starting "refused".`,
      })
    }
  }
  return out
}
