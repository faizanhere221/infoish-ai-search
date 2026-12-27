// Away mode (docs/infoishai-agent-system-hybrid-v4-1-amendment.md section 3,
// "Away / pause mode"). Pure, no imports: the app, scripts/seo-check.mjs and
// the briefing runner (agents/briefing, copied into the image) use it.
//
// Faizan sets a start and an end. There is no cover person and no
// delegation: while away, work that needs him waits, expires or pauses by
// rule. Mirrored in SQL by seo_away_active() (supabase/seo_away_mode_migration.sql):
// change both.
//
// Continues: inbox logging, reply matching, opt-outs, bounces, do-not-contact
// updates, instant alerts, SEO measurement and reports, technical checks.
// Pauses: publishing blog drafts, applying Tier 1 changes, activating a new
// seed, and new live SEO proposals / briefs (saved as shadow items instead,
// so nothing piles up for the return). Sending (shortlists, X DMs, Apollo,
// first touch) is not built; first_touch_days records whether first-touch
// sending may run for the first 1 to 3 days, for when it is.

export const AWAY_KEY = 'away_mode'
export const AWAY_MAX_DAYS = 60
export const FIRST_TOUCH_MAX_DAYS = 3
/** Days after the end on which the briefing shows the return triage list. */
export const AWAY_RETURN_DAYS = 3

const DAY = 86_400_000

export interface AwaySetting {
  start_at: string
  end_at: string
  /** 0 = first-touch sending pauses from the start; 1..3 = it runs that many days, then pauses. */
  first_touch_days: number
  note: string | null
  set_by: string | null
  set_at: string
  /** Set when away mode was ended early with "End now". */
  ended_early_at?: string | null
}

export type AwayStatus = 'off' | 'scheduled' | 'active' | 'returned'

export interface AwayState {
  status: AwayStatus
  setting: AwaySetting | null
}

/** What the app pauses while away (the card and the briefing list these). */
export const AWAY_PAUSES = [
  'publishing blog drafts',
  'applying Tier 1 SEO changes',
  'activating a new SEO seed',
  'new SEO proposals and briefs (saved as shadow items instead)',
] as const

export const AWAY_CONTINUES = [
  'inbox reading and reply matching',
  'opt-outs, bounces and the do-not-contact list',
  'instant alerts',
  'SEO measurement, reports and technical checks',
] as const

export function parseAway(value: unknown): AwaySetting | null {
  if (!value || typeof value !== 'object') {return null}
  const v = value as Record<string, unknown>
  if (typeof v.start_at !== 'string' || typeof v.end_at !== 'string') {return null}
  const start = Date.parse(v.start_at)
  const end = Date.parse(v.end_at)
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {return null}
  const ft = Number(v.first_touch_days)
  return {
    start_at: new Date(start).toISOString(),
    end_at: new Date(end).toISOString(),
    first_touch_days: Number.isInteger(ft) && ft >= 0 && ft <= FIRST_TOUCH_MAX_DAYS ? ft : 0,
    note: typeof v.note === 'string' && v.note.trim() ? v.note.trim().slice(0, 300) : null,
    set_by: typeof v.set_by === 'string' ? v.set_by : null,
    set_at: typeof v.set_at === 'string' ? v.set_at : new Date(start).toISOString(),
    ended_early_at: typeof v.ended_early_at === 'string' ? v.ended_early_at : null,
  }
}

/** Active from start_at (inclusive) to end_at (exclusive), like seo_away_active(). */
export function awayStatus(setting: AwaySetting | null, now: Date = new Date()): AwayStatus {
  if (!setting) {return 'off'}
  const t = now.getTime()
  const start = Date.parse(setting.start_at)
  const end = Date.parse(setting.end_at)
  if (t < start) {return 'scheduled'}
  if (t < end) {return 'active'}
  if (t < end + AWAY_RETURN_DAYS * DAY) {return 'returned'}
  return 'off'
}

export function isAway(setting: AwaySetting | null, now: Date = new Date()): boolean {
  return awayStatus(setting, now) === 'active'
}

/** First-touch sending: allowed only in the first first_touch_days days of an active away period. */
export function firstTouchAllowed(setting: AwaySetting | null, now: Date = new Date()): boolean {
  if (!isAway(setting, now)) {return true}
  const s = setting as AwaySetting
  return now.getTime() < Date.parse(s.start_at) + s.first_touch_days * DAY
}

export interface AwayInput {
  start_at?: unknown
  end_at?: unknown
  first_touch_days?: unknown
  note?: unknown
}

/** Checks a new away period. Start may be now or later (up to 1 hour back for clock skew). */
export function validateAway(input: AwayInput, now: Date = new Date()): { ok: true; start_at: string; end_at: string; first_touch_days: number; note: string | null } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {}
  const start = typeof input.start_at === 'string' ? Date.parse(input.start_at) : NaN
  const end = typeof input.end_at === 'string' ? Date.parse(input.end_at) : NaN
  if (!Number.isFinite(start)) {errors.start_at = 'Pick a start date and time'}
  if (!Number.isFinite(end)) {errors.end_at = 'Pick an end date and time'}
  if (Number.isFinite(start) && start < now.getTime() - 3_600_000) {errors.start_at = 'The start is in the past'}
  if (Number.isFinite(start) && Number.isFinite(end)) {
    if (end <= start) {errors.end_at = 'The end comes after the start'}
    else if (end - start > AWAY_MAX_DAYS * DAY) {errors.end_at = `At most ${AWAY_MAX_DAYS} days`}
  }
  const ftRaw = input.first_touch_days ?? 0
  const ft = Number(ftRaw)
  if (!Number.isInteger(ft) || ft < 0 || ft > FIRST_TOUCH_MAX_DAYS) {errors.first_touch_days = `0 to ${FIRST_TOUCH_MAX_DAYS} days`}
  const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim() : null
  if (note && note.length > 300) {errors.note = 'At most 300 characters'}
  if (Object.keys(errors).length) {return { ok: false, errors }}
  return { ok: true, start_at: new Date(start).toISOString(), end_at: new Date(end).toISOString(), first_touch_days: ft, note }
}

/** Karachi time (UTC+5, no DST) as "27 Dec 14:30". */
export function pktLabel(iso: string): string {
  const d = new Date(Date.parse(iso) + 5 * 3_600_000)
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const mm = String(d.getUTCMinutes()).padStart(2, '0')
  return `${d.getUTCDate()} ${months[d.getUTCMonth()]} ${hh}:${mm}`
}

/** What waits for Faizan on return: pending items, those added while away, what expired. */
export interface AwayTriage {
  pending: number
  added_while_away: number
  expired_while_away: number
  /** Pending approvals by type, most first. */
  by_type: { type: string; count: number }[]
  oldest_pending_at: string | null
  /** SEO items saved as shadow while away (scored on SEO, Shadow; never applied). */
  shadow_while_away: number
}

export interface AwayBriefing {
  status: AwayStatus
  start_at: string | null
  end_at: string | null
  triage?: AwayTriage | null
}

/** Briefing lines: what is paused while away; the triage list after the return. */
export function awayLines(a: AwayBriefing | null | undefined): string[] {
  if (!a || a.status === 'off' || !a.start_at || !a.end_at) {return []}
  if (a.status === 'scheduled') {
    return [`Away mode starts ${pktLabel(a.start_at)} PKT and ends ${pktLabel(a.end_at)} PKT.`]
  }
  if (a.status === 'active') {
    return [
      `Away mode until ${pktLabel(a.end_at)} PKT. Paused: ${AWAY_PAUSES.join(', ')}.`,
      `Still running: ${AWAY_CONTINUES.join(', ')}.`,
    ]
  }
  const t = a.triage
  const out = [`Back from away mode (${pktLabel(a.start_at)} to ${pktLabel(a.end_at)} PKT). Nothing was caught up in a burst: work runs inside the normal caps.`]
  if (t) {
    out.push(`Waiting for you: ${t.pending} approval${t.pending === 1 ? '' : 's'}, ${t.added_while_away} added while you were away; ${t.expired_while_away} expired or closed by rule.`)
    if (t.by_type.length) {out.push(`By type: ${t.by_type.slice(0, 6).map((b) => `${b.type.replace(/_/g, ' ')} ${b.count}`).join(', ')}.`)}
    if (t.oldest_pending_at) {out.push(`Oldest waiting since ${pktLabel(t.oldest_pending_at)} PKT.`)}
    if (t.shadow_while_away) {out.push(`${t.shadow_while_away} SEO item${t.shadow_while_away === 1 ? ' was' : 's were'} saved as shadow while away (score them on SEO, Shadow; none was applied).`)}
  }
  return out
}
