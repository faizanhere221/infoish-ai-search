// The monthly API budget (v4.1 section 7): a $50 shared cap split into
// subcaps ("lanes"). Pure, no imports: the app, the SQL function
// cost_reserve() (supabase/cost_ledger_migration.sql, mirrors LANE_CAPS,
// legacyLane() and the reserve rules: change both) and the runner read it.
//
// Month = UTC calendar month, the month Anthropic bills.

export const SHARED_CAP_USD = 50

export const LANES = ['seo', 'outreach', 'discovery', 'reserve', 'contingency', 'posting'] as const
export type Lane = (typeof LANES)[number]

// supabase/posting_agent_migration.sql holds the current SQL copy.
export const LANE_CAPS: Record<Lane, number> = {
  seo: 8, // Agent 2 + research + web search + API blog writing
  outreach: 12, // reply classification and rate extraction (Agent 5), Agent 7's headline
  discovery: 8, // candidate triage and clustering
  reserve: 16, // brand replies, shortlist support, urgent exception extraction only ($18 until 2026-12-29)
  contingency: 4, // Faizan-approved overruns only: never reserved automatically
  posting: 2, // Agent 1 drafts and checks (Faizan, 2026-12-29: $2 taken from the reserve)
}

export const LANE_LABELS: Record<Lane, string> = {
  seo: 'SEO',
  outreach: 'Outreach',
  discovery: 'Discovery',
  reserve: 'High-value reserve',
  contingency: 'Contingency',
  posting: 'Posting',
}

// The high-value reserve is released only for these.
export const RESERVE_PURPOSES = ['brand_reply', 'shortlist', 'urgent_exception'] as const
export type ReservePurpose = (typeof RESERVE_PURPOSES)[number]

// Agent 5 classifying an inbound reply (to catch opt-outs). It never pauses
// at 90% of the shared cap, and it is the one use of the contingency lane by
// an agent, once the outreach lane is at 100% (Faizan, 2026-12-27). Past
// contingency the runner uses the keyword check and flags the reply for
// review (priority opt_out): never skipped for budget.
export const OPT_OUT_CLASSIFY_PURPOSE = 'opt_out_classification'

export const ALERT_LEVELS = [70, 90] as const
// At this share of the shared cap, non-urgent work stops and the rest is held for the reserve.
export const SHARED_PAUSE_PCT = 90

// Which agent may reserve in which lane.
export const AGENT_LANES: Record<string, Lane[]> = {
  seo: ['seo'],
  seo_research: ['seo'],
  writer: ['seo'],
  outreach: ['outreach', 'reserve', 'contingency'],
  briefing: ['outreach'],
  creator_discovery: ['discovery'],
  brand_discovery: ['discovery'],
  shortlists: ['reserve'],
  posting: ['posting'],
}

/** Lane of an agent run not on the ledger yet (its agent_runs.cost_usd). Mirrored in SQL. */
export function legacyLane(agent: string): Lane {
  if (agent === 'seo' || agent === 'seo_research' || agent === 'writer') {return 'seo'}
  if (agent === 'creator_discovery' || agent === 'brand_discovery') {return 'discovery'}
  if (agent === 'shortlists') {return 'reserve'}
  if (agent === 'posting') {return 'posting'}
  return 'outreach'
}

export type LaneSpend = Record<Lane, number>

export function emptySpend(): LaneSpend {
  return { seo: 0, outreach: 0, discovery: 0, reserve: 0, contingency: 0, posting: 0 }
}

export function sharedSpent(s: LaneSpend): number {
  return LANES.reduce((t, l) => t + (s[l] || 0), 0)
}

const pct = (spent: number, cap: number) => (cap > 0 ? Math.round((spent / cap) * 1000) / 10 : 0)

export type ReserveDecision = { ok: true } | { ok: false; code: string; reason: string }

/**
 * May a step reserve `usd` in `lane`? The same rules as cost_reserve() in
 * SQL, which is the one that decides (under a lock); this copy is for the
 * runner's own pre-check and the tests.
 */
export function reserveDecision(spend: LaneSpend, lane: Lane, usd: number | null, purpose: string | null, agent: string): ReserveDecision {
  if (usd === null || !Number.isFinite(usd)) {return { ok: false, code: 'price_unknown', reason: 'no price for this model in the price table' }}
  if (!(AGENT_LANES[agent] ?? []).includes(lane)) {return { ok: false, code: 'lane_not_allowed', reason: `${agent} has no ${LANE_LABELS[lane]} budget` }}
  if (lane === 'contingency') {
    if (agent !== 'outreach' || purpose !== OPT_OUT_CLASSIFY_PURPOSE) {
      return { ok: false, code: 'contingency', reason: 'contingency is only for opt-out classification once the outreach lane is full' }
    }
    if ((spend.outreach || 0) + usd <= LANE_CAPS.outreach) {
      return { ok: false, code: 'contingency', reason: 'the outreach lane still has room: use it first' }
    }
  }
  if (lane === 'reserve' && !(RESERVE_PURPOSES as readonly string[]).includes(purpose ?? '')) {
    return { ok: false, code: 'reserve_purpose', reason: 'the high-value reserve is only for brand replies, shortlists and urgent exceptions' }
  }
  const laneAfter = (spend[lane] || 0) + usd
  if (laneAfter > LANE_CAPS[lane]) {
    return { ok: false, code: 'lane_cap', reason: `${LANE_LABELS[lane]} would reach $${laneAfter.toFixed(2)} of its $${LANE_CAPS[lane]} this month` }
  }
  const shared = sharedSpent(spend)
  if (shared + usd > SHARED_CAP_USD) {
    return { ok: false, code: 'shared_cap', reason: `all agents would reach $${(shared + usd).toFixed(2)} of the $${SHARED_CAP_USD} this month` }
  }
  // Opt-out classification never pauses at 90% (the reserve does not either).
  if (lane !== 'reserve' && lane !== 'contingency' && purpose !== OPT_OUT_CLASSIFY_PURPOSE && pct(shared, SHARED_CAP_USD) >= SHARED_PAUSE_PCT) {
    return { ok: false, code: 'shared_pause', reason: `all agents at ${pct(shared, SHARED_CAP_USD)}% of $${SHARED_CAP_USD}: non-urgent work stops, the rest is held for brand replies and shortlists` }
  }
  return { ok: true }
}

export interface LaneStatus {
  lane: Lane | 'shared'
  label: string
  spent_usd: number
  cap_usd: number
  pct: number
  level: 0 | 70 | 90 | 100
}

function levelOf(p: number): LaneStatus['level'] {
  if (p >= 100) {return 100}
  if (p >= 90) {return 90}
  if (p >= 70) {return 70}
  return 0
}

/** Every lane and the shared cap with its alert level (70 / 90 / 100 = stopped). */
export function budgetStatus(spend: LaneSpend): LaneStatus[] {
  const rows: LaneStatus[] = LANES.map((l) => {
    const p = pct(spend[l] || 0, LANE_CAPS[l])
    return { lane: l, label: LANE_LABELS[l], spent_usd: Math.round((spend[l] || 0) * 10_000) / 10_000, cap_usd: LANE_CAPS[l], pct: p, level: levelOf(p) }
  })
  const shared = sharedSpent(spend)
  const sp = pct(shared, SHARED_CAP_USD)
  rows.push({ lane: 'shared', label: 'All agents', spent_usd: Math.round(shared * 10_000) / 10_000, cap_usd: SHARED_CAP_USD, pct: sp, level: levelOf(sp) })
  return rows
}

/** One briefing line per lane at 70% or more; empty when all are below. */
export function budgetLines(rows: LaneStatus[]): string[] {
  return rows.filter((r) => r.level >= 70).map((r) => {
    const tail = r.level >= 100
      ? (r.lane === 'shared' ? 'every paid step stops until next month' : 'its paid steps stop until next month')
      : r.level >= 90
        ? (r.lane === 'shared' ? 'non-urgent work stopped, the rest held for brand replies and shortlists' : 'close to its hard stop')
        : 'watch it'
    return `Budget: ${r.label} at ${r.pct}% ($${r.spent_usd.toFixed(2)} of $${r.cap_usd}), ${tail}.`
  })
}
