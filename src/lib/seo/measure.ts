// The 28 days before / after comparison for one applied Tier 1 change, and
// the v4.1 verdicts (docs/infoishai-agent-system-hybrid-v4-1-amendment.md,
// section 9). Pure, no imports: agents/seo computes it (the Docker image
// copies this file), agents/seo/check.ts tests it, and the measure route
// stores what the agent sends.

export interface MeasureTotals {
  clicks: number
  impressions: number
  ctr: number
  position: number | null
}

/** Per change. "Score down" is per proposal kind: scoredDownKinds(). */
export const MEASURE_VERDICTS = ['keep', 'watch', 'rollback', 'inconclusive'] as const
export type MeasureVerdict = (typeof MEASURE_VERDICTS)[number]

// Below this many impressions in both windows the numbers say nothing.
export const MEASURE_MIN_IMPRESSIONS = 50
// A change in clicks counts when it is at least this share AND this many clicks.
export const MEASURE_CLICK_SHARE = 0.1
export const MEASURE_CLICK_MIN = 5
// Or, with clicks flat, a CTR move of at least this share (impressions >= 100).
export const MEASURE_CTR_SHARE = 0.15
// "Stable position": the average position moved less than this.
export const MEASURE_POSITION_STABLE = 1.5
// More missing Search Console days than this in a window = a tracking gap.
export const MEASURE_MAX_MISSING_DAYS = 2
// With something overlapping the windows, only an effect this large and
// consistent (clicks, CTR and position all agree) still gets a verdict.
export const MEASURE_LARGE_SHARE = 0.3
export const MEASURE_LARGE_MIN = 10
// A watch verdict is measured once more, 28 days later.
export const MEASURE_MAX_ROUNDS = 2

const DAY = 86_400_000
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10)

/**
 * The two windows around the day a change went live (that day is in
 * neither). Round 2 (after a watch verdict) keeps the same before window and
 * moves the after window 28 days on.
 */
export function measureWindows(appliedAt: string | Date, days = 28, round = 1): { before: { from: string; to: string }; after: { from: string; to: string } } {
  const d = new Date(appliedAt)
  const day = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
  const shift = (Math.max(1, round) - 1) * days * DAY
  return {
    before: { from: isoDay(day - days * DAY), to: isoDay(day - DAY) },
    after: { from: isoDay(day + DAY + shift), to: isoDay(day + days * DAY + shift) },
  }
}

/** Days from the change until a round can be measured (windows end + Search Console lag). */
export function measureDueAfterDays(round: number, days = 28, lagDays = 3): number {
  return Math.max(1, round) * days + lagDays
}

export interface VerdictInput {
  before: MeasureTotals
  after: MeasureTotals
  /** Signups whose first landing page is this page (users table), if known. */
  signupsBefore?: number | null
  signupsAfter?: number | null
  /** Things that overlapped the windows: other changes on the page, site notes. */
  overlaps?: string[]
  /** Days of Search Console data missing in the before / after window. */
  missingDays?: { before: number; after: number }
}

export interface Verdict {
  verdict: MeasureVerdict
  note: string
}

const pctText = (share: number) => `${share >= 0 ? '+' : ''}${Math.round(share * 100)}%`
const ctrText = (c: number) => `${(c * 100).toFixed(1)}%`

export function measureVerdict(v: VerdictInput): Verdict {
  const { before, after } = v
  const missing = v.missingDays ?? { before: 0, after: 0 }
  if (missing.before > MEASURE_MAX_MISSING_DAYS || missing.after > MEASURE_MAX_MISSING_DAYS) {
    return { verdict: 'inconclusive', note: `Search Console data missing for ${missing.before} day(s) before and ${missing.after} after (tracking gap)` }
  }
  if (before.impressions < MEASURE_MIN_IMPRESSIONS && after.impressions < MEASURE_MIN_IMPRESSIONS) {
    return { verdict: 'inconclusive', note: `Too little data (under ${MEASURE_MIN_IMPRESSIONS} impressions in both windows)` }
  }

  const diff = after.clicks - before.clicks
  const share = before.clicks > 0 ? diff / before.clicks : (after.clicks > 0 ? 1 : 0)
  const clicksMoved = Math.abs(diff) >= MEASURE_CLICK_MIN && Math.abs(share) >= MEASURE_CLICK_SHARE
  const ctrShare = before.ctr > 0 ? (after.ctr - before.ctr) / before.ctr : 0
  const ctrMoved = before.impressions >= 100 && after.impressions >= 100 && before.ctr > 0 && Math.abs(ctrShare) >= MEASURE_CTR_SHARE
  // Positive = the page moved down the results.
  const posDelta = before.position !== null && after.position !== null ? after.position - before.position : 0
  const positionStable = Math.abs(posDelta) < MEASURE_POSITION_STABLE
  const sb = v.signupsBefore ?? null
  const sa = v.signupsAfter ?? null
  const signupsUp = sb !== null && sa !== null && sa >= sb + 2

  const clicksLine = `Clicks ${before.clicks} to ${after.clicks}${before.clicks > 0 ? ` (${pctText(share)})` : ''}`
  const ctrLine = `CTR ${ctrText(before.ctr)} to ${ctrText(after.ctr)}`
  const posLine = before.position !== null && after.position !== null ? `position ${before.position.toFixed(1)} to ${after.position.toFixed(1)}` : null
  const signupLine = sb !== null && sa !== null ? `signups from the page ${sb} to ${sa}` : null
  const facts = [clicksLine, ctrLine, posLine, signupLine].filter(Boolean).join(', ')

  const overlaps = (v.overlaps ?? []).filter(Boolean)
  if (overlaps.length) {
    const large = Math.abs(diff) >= MEASURE_LARGE_MIN && Math.abs(share) >= MEASURE_LARGE_SHARE
    const consistent = Math.sign(diff) === Math.sign(after.ctr - before.ctr) && (diff > 0 ? posDelta <= 0 : posDelta >= 0)
    if (!(large && consistent)) {
      return { verdict: 'inconclusive', note: `${facts}. Overlaps: ${overlaps.join('; ')}` }
    }
  }

  if (clicksMoved && diff < 0) {
    // Fewer clicks with a lower CTR or a worse position: the change likely hurt.
    if (after.ctr < before.ctr || posDelta >= MEASURE_POSITION_STABLE) {
      return { verdict: 'rollback', note: `${facts}. Candidate for rollback (you decide on SEO, Changes)` }
    }
    return { verdict: 'watch', note: `${facts}. Fewer clicks but CTR held: measured again in 28 days` }
  }
  if (clicksMoved && diff > 0) {return { verdict: 'keep', note: facts }}
  if (ctrMoved && ctrShare > 0 && positionStable) {return { verdict: 'keep', note: `${facts}. CTR up at a stable position` }}
  if (signupsUp && diff >= 0) {return { verdict: 'keep', note: `${facts}. More signups from the page` }}
  if (ctrMoved && ctrShare < 0 && positionStable) {
    return { verdict: 'watch', note: `${facts}. CTR down at a stable position: measured again in 28 days` }
  }
  return { verdict: 'watch', note: `${facts}. No clear change: measured again in 28 days` }
}

/** The verdict after the last allowed round: a second "watch" stays watch (kept, never re-measured). */
export function finalRound(round: number): boolean {
  return round >= MEASURE_MAX_ROUNDS
}

export interface KindScore {
  kind: string
  keep: number
  watch: number
  rollback: number
  inconclusive: number
  approved: number
  rejected: number
}

/**
 * Proposal kinds that lost or were turned down repeatedly in the last 90
 * days ("score down", v4.1 section 9): 2+ rollback verdicts outnumbering
 * keeps, or 3+ rejections outnumbering approvals. The runner stops proposing
 * a kind on this list until you review it.
 */
export function scoredDownKinds(scores: KindScore[]): { kind: string; reason: string }[] {
  const out: { kind: string; reason: string }[] = []
  for (const s of scores) {
    if (s.rollback >= 2 && s.rollback > s.keep) {
      out.push({ kind: s.kind, reason: `${s.rollback} rollback verdicts vs ${s.keep} keep in 90 days` })
    } else if (s.rejected >= 3 && s.rejected > s.approved) {
      out.push({ kind: s.kind, reason: `${s.rejected} rejected vs ${s.approved} approved in 90 days` })
    }
  }
  return out
}

/** The note every SEO report carries about what Search Console leaves out. */
export const GSC_DATA_NOTE = 'Search Console leaves out anonymised and low-volume queries, so query rows will not add up to page totals, and the last days are revised.'

/** Landing-page signups are directional: a page can be where someone arrived without being why they signed up. */
export const SMALL_SAMPLE = 5
