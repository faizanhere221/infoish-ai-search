// The 28 days before / after comparison for one applied Tier 1 change.
// Pure, no imports: agents/seo computes it (the Docker image copies this
// file), agents/seo/check.ts tests it, and the measure route stores what
// the agent sends.

export interface MeasureTotals {
  clicks: number
  impressions: number
  ctr: number
  position: number | null
}

export type MeasureOutcome = 'win' | 'loss' | 'neutral'

// Below this many impressions in both windows the numbers say nothing.
export const MEASURE_MIN_IMPRESSIONS = 50
// A change in clicks counts when it is at least this share AND this many clicks.
export const MEASURE_CLICK_SHARE = 0.1
export const MEASURE_CLICK_MIN = 5
// Or, with clicks flat, a CTR move of at least this share (impressions >= 100).
export const MEASURE_CTR_SHARE = 0.15

const DAY = 86_400_000
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10)

/** The two 28-day windows around the day a change went live (that day is in neither). */
export function measureWindows(appliedAt: string | Date, days = 28): { before: { from: string; to: string }; after: { from: string; to: string } } {
  const d = new Date(appliedAt)
  const day = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
  return {
    before: { from: isoDay(day - days * DAY), to: isoDay(day - DAY) },
    after: { from: isoDay(day + DAY), to: isoDay(day + days * DAY) },
  }
}

export function measureOutcome(before: MeasureTotals, after: MeasureTotals): { outcome: MeasureOutcome; note: string } {
  if (before.impressions < MEASURE_MIN_IMPRESSIONS && after.impressions < MEASURE_MIN_IMPRESSIONS) {
    return { outcome: 'neutral', note: `Too little data (under ${MEASURE_MIN_IMPRESSIONS} impressions in both windows)` }
  }
  const diff = after.clicks - before.clicks
  const share = before.clicks > 0 ? diff / before.clicks : (after.clicks > 0 ? 1 : 0)
  if (Math.abs(diff) >= MEASURE_CLICK_MIN && Math.abs(share) >= MEASURE_CLICK_SHARE) {
    const pct = Math.round(share * 100)
    return diff > 0
      ? { outcome: 'win', note: `Clicks ${before.clicks} to ${after.clicks} (+${pct}%)` }
      : { outcome: 'loss', note: `Clicks ${before.clicks} to ${after.clicks} (${pct}%)` }
  }
  if (before.impressions >= 100 && after.impressions >= 100 && before.ctr > 0) {
    const ctrShare = (after.ctr - before.ctr) / before.ctr
    if (Math.abs(ctrShare) >= MEASURE_CTR_SHARE) {
      const fmt = (c: number) => `${(c * 100).toFixed(1)}%`
      return ctrShare > 0
        ? { outcome: 'win', note: `CTR ${fmt(before.ctr)} to ${fmt(after.ctr)}, clicks about the same` }
        : { outcome: 'loss', note: `CTR ${fmt(before.ctr)} to ${fmt(after.ctr)}, clicks about the same` }
    }
  }
  return { outcome: 'neutral', note: `Clicks ${before.clicks} to ${after.clicks}, no clear change` }
}
