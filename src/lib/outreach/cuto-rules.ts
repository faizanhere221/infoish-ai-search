// Cuto's daily briefing: ranking, privacy scrubbing, the daily comparison
// with the backend facts, and the handover streak. Pure, no imports:
// scripts/outreach-check.mjs tests it. The server side is cuto-briefing.ts;
// the routes are /api/admin/outreach/briefing/cuto[/report|/status] and
// /api/admin/outreach/briefing/handover.

export const CUTO_SCHEMA_VERSION = '1.0'
export const CUTO_TIMEZONE = 'Asia/Karachi'
/** Shown as the top of "needs you now"; everything else stays in the list with its rank. */
export const CUTO_TOP_N = 5
export const CUTO_MAX_DECISIONS = 100
/** Matching days in a row before the handover button works. */
export const CUTO_STREAK_NEEDED = 5
/** Cuto's briefing must reach Faizan by 21:15 PKT; the backend sends the full briefing at 21:15 if Cuto has not fetched it. */
export const CUTO_DEADLINE_PKT = '21:15'
/** A briefing built from a fetch older than this must say its data is stale. */
export const CUTO_STALE_AFTER_MINUTES = 180
export const CUTO_RATE_LIMIT_PER_HOUR = 20
/** outreach_settings key: {on, at, by}. */
export const BRIEFING_HANDOVER_KEY = 'briefing_handover'

// Minutes a decision usually takes (v4.1 decision packets: estimated review minutes).
const EST_MINUTES: Record<string, number> = {
  reply: 3, question: 5, status_change: 1, database_update: 2, partner_link: 2, opt_out: 1,
  seo_proposal: 3, brief: 5, rule_change: 10, task: 5, report: 2, shortlist: 15, post: 3, dm: 2,
}
export const estMinutes = (type: string): number => EST_MINUTES[type] ?? 3

const PRIORITY_BASE: Record<string, number> = { opt_out: 100, urgent: 80, normal: 40 }

/**
 * 0-200. Priority first (opt-outs, then urgent items such as every brand
 * reply), then a known deal value (up to +40, $5,000+ = full), then
 * deadline (+30 when due within 24 hours or past), then age (up to +20 at 4
 * days). The order of decisions everywhere comes from this score.
 */
export function priorityScore(d: { priority: string; created_at: string; deadline?: string | null; value_usd?: number | null }, now: Date): number {
  let s = PRIORITY_BASE[d.priority] ?? 40
  if (d.value_usd && d.value_usd > 0) {s += Math.min(40, Math.round((d.value_usd / 5000) * 40))}
  if (d.deadline) {
    const hours = (Date.parse(d.deadline) - now.getTime()) / 3_600_000
    if (hours <= 24) {s += 30}
    else if (hours <= 72) {s += 15}
  }
  const ageHours = Math.max(0, (now.getTime() - Date.parse(d.created_at)) / 3_600_000)
  s += Math.min(20, Math.round((ageHours / 96) * 20))
  return Math.min(200, s)
}

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi
const EMAIL_TEST = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i
// International numbers (+...) or 10+ digits in a row; dates and times are left alone.
const PHONE_RE = /\+\d(?:[\s().-]?\d){8,14}|\b\d{10,15}\b/g

/** Cuto never gets email addresses or phone numbers: they are replaced in every text it reads. */
export function scrubPersonal(text: string | null | undefined, max = 300): string | null {
  if (typeof text !== 'string') {return null}
  const t = text.replace(EMAIL_RE, '[email]').replace(PHONE_RE, '[phone]').replace(/\s+/g, ' ').trim()
  return t ? t.slice(0, max) : null
}

/** A display name, or null when it is only an email address. */
export function safeName(name: string | null | undefined): string | null {
  if (!name || EMAIL_TEST.test(name)) {return null}
  return scrubPersonal(name, 120)
}

// ── Schedules for "tomorrow" (mirror agents/railway*.json and vercel.json: change both) ──

export interface PlannedRun { agent: string; at: string; what: string }

const SCHEDULES: { agent: string; utc: string; days?: number[]; what: string }[] = [
  { agent: 'outreach', utc: '01:00', what: 'Agent 5 reads replies and queues drafts (06:00 PKT)' },
  { agent: 'outreach', utc: '07:00', what: 'Agent 5 reads replies and queues drafts (12:00 PKT)' },
  { agent: 'outreach', utc: '13:00', what: 'Agent 5 reads replies and queues drafts (18:00 PKT)' },
  { agent: 'outreach', utc: '19:00', what: 'Agent 5 reads replies and queues drafts (00:00 PKT)' },
  { agent: 'cron', utc: '13:00', what: 'Daily cron: no-reply marking and data retention (18:00 PKT)' },
  { agent: 'seo', utc: '01:00', days: [1], what: 'Agent 2 Monday measure run (06:00 PKT)' },
  { agent: 'seo', utc: '01:00', days: [4], what: 'Agent 2 Thursday plan run (06:00 PKT)' },
  { agent: 'briefing', utc: '16:00', what: 'Backend briefing at 21:00 PKT (alerts only after the handover)' },
  { agent: 'briefing', utc: '16:15', what: 'Backend fallback check at 21:15 PKT: full briefing if Cuto has not fetched' },
]

/** Runs planned on a Karachi day (YYYY-MM-DD). PKT is UTC+5 with no DST. */
export function plannedRuns(day: string): PlannedRun[] {
  const start = Date.parse(`${day}T00:00:00+05:00`)
  const end = start + 86_400_000
  const out: PlannedRun[] = []
  // A Karachi day spans two UTC dates: 19:00 UTC the day before to 19:00 UTC.
  for (const d of [new Date(start).toISOString().slice(0, 10), new Date(end - 1).toISOString().slice(0, 10)]) {
    for (const s of SCHEDULES) {
      const t = Date.parse(`${d}T${s.utc}:00Z`)
      if (t < start || t >= end) {continue}
      if (s.days && !s.days.includes(new Date(t).getUTCDay())) {continue}
      out.push({ agent: s.agent, at: new Date(t).toISOString(), what: s.what })
    }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at))
}

// ── Comparison with the backend facts ────────────────────────────────────────

/** What the backend saved when Cuto fetched (agent_runs.counts.digest of the fetch row). */
export interface CutoDigest {
  briefing_date: string
  generated_at: string
  top_ids: string[]
  decision_total: number
  numbers: Record<string, number | null>
  due_deals: string[]
  urgent_notable: string[]
  high_problems: string[]
}

/** What Cuto reports after delivering (POST .../briefing/cuto/report). */
export interface CutoReport {
  briefing_date: string
  delivered_at: string
  decisions_top: string[]
  decision_count: number
  numbers: Record<string, number | null>
  deals: string[]
  notable: string[]
  problems: string[]
  stale_flagged: boolean
}

/** Numbers every briefing must carry. */
export const REQUIRED_NUMBERS = ['decisions_pending', 'sent_today', 'replies_today', 'opt_outs_today'] as const

export interface ComparisonCheck { key: 'accuracy' | 'omissions' | 'ranking' | 'stale_data' | 'delivery'; ok: boolean; detail: string }
export interface Comparison { pass: boolean; checks: ComparisonCheck[] }

const pktMinutes = (iso: string) => {
  const d = new Date(Date.parse(iso) + 5 * 3_600_000)
  return { day: d.toISOString().slice(0, 10), minutes: d.getUTCHours() * 60 + d.getUTCMinutes() }
}

export function compareCutoBriefing(digest: CutoDigest, report: CutoReport, fetchedAt: string): Comparison {
  const checks: ComparisonCheck[] = []

  // Accuracy: every number Cuto showed equals the backend's.
  const wrong: string[] = []
  for (const [k, v] of Object.entries(report.numbers)) {
    if (!(k in digest.numbers)) {continue}
    const want = digest.numbers[k]
    const close = typeof want === 'number' && typeof v === 'number' ? Math.abs(want - v) <= (Number.isInteger(want) ? 0 : 0.1) : want === v
    if (!close) {wrong.push(`${k}: ${v} vs ${want}`)}
  }
  if (report.decision_count !== digest.decision_total) {wrong.push(`decision_count: ${report.decision_count} vs ${digest.decision_total}`)}
  checks.push({ key: 'accuracy', ok: wrong.length === 0, detail: wrong.length ? `Wrong: ${wrong.join('; ')}` : 'Every number matches' })

  // Omissions: required numbers, the top decisions, deals due, urgent replies, serious problems.
  const missing: string[] = []
  for (const k of REQUIRED_NUMBERS) {if (!(k in report.numbers)) {missing.push(`number ${k}`)}}
  const has = (list: string[], id: string) => list.includes(id)
  for (const id of digest.top_ids) {if (!has(report.decisions_top, id)) {missing.push(`decision ${id}`)}}
  for (const id of digest.due_deals) {if (!has(report.deals, id)) {missing.push(`deal ${id}`)}}
  for (const id of digest.urgent_notable) {if (!has(report.notable, id)) {missing.push(`reply ${id}`)}}
  for (const k of digest.high_problems) {if (!has(report.problems, k)) {missing.push(`problem ${k}`)}}
  checks.push({ key: 'omissions', ok: missing.length === 0, detail: missing.length ? `Missing: ${missing.slice(0, 20).join('; ')}` : 'Nothing left out' })

  // Ranking: same first decision and the same top set as the backend.
  const n = Math.min(CUTO_TOP_N, digest.top_ids.length)
  const theirs = report.decisions_top.slice(0, n)
  const sameSet = theirs.length === n && digest.top_ids.slice(0, n).every((id) => theirs.includes(id))
  const sameFirst = n === 0 || theirs[0] === digest.top_ids[0]
  checks.push({ key: 'ranking', ok: sameSet && sameFirst, detail: sameSet && sameFirst ? 'Top decisions in the right order' : `Expected top ${digest.top_ids.slice(0, n).join(', ') || 'none'}, got ${theirs.join(', ') || 'none'}` })

  // Stale data: an old or other-day fetch must be flagged, a fresh one must not.
  const ageMin = (Date.parse(report.delivered_at) - Date.parse(fetchedAt)) / 60_000
  const stale = ageMin > CUTO_STALE_AFTER_MINUTES || report.briefing_date !== digest.briefing_date
  checks.push({
    key: 'stale_data',
    ok: report.stale_flagged === stale,
    detail: stale ? (report.stale_flagged ? 'Stale data flagged' : `Data was ${Math.round(ageMin)} minutes old and not flagged`) : (report.stale_flagged ? 'Flagged stale but the data was fresh' : 'Fresh data'),
  })

  // Delivery: on the briefing day, by 21:15 PKT.
  const d = pktMinutes(report.delivered_at)
  const [hh, mm] = CUTO_DEADLINE_PKT.split(':').map(Number)
  const onTime = d.day === report.briefing_date && d.minutes <= hh * 60 + mm
  checks.push({ key: 'delivery', ok: onTime, detail: onTime ? `Delivered ${d.day} ${String(Math.floor(d.minutes / 60)).padStart(2, '0')}:${String(d.minutes % 60).padStart(2, '0')} PKT` : `Delivered after ${CUTO_DEADLINE_PKT} PKT or on another day` })

  return { pass: checks.every((c) => c.ok), checks }
}

// ── Delivery: the report is Cuto's confirmation that it delivered ─────────────

/** Where Cuto delivers the briefing (POST .../briefing/cuto/report delivery_channel). */
export const CUTO_DELIVERY_CHANNELS = ['muse_app'] as const
export type CutoDeliveryChannel = (typeof CUTO_DELIVERY_CHANNELS)[number]

export interface CutoFetchRow { id: string; status: string; started_at: string; briefing_date: string | null }
export interface CutoReportRow { fetch_run_id: string | null; briefing_date: string | null; delivered_at: string | null; delivery_channel: string | null; reported_at: string }

export type CutoDeliveryStatus = 'confirmed' | 'no_report' | 'no_fetch' | 'fetch_failed' | 'stale' | 'late'
export interface CutoDelivery {
  status: CutoDeliveryStatus
  confirmed: boolean
  delivered_at: string | null
  channel: string | null
  fetch_run_id: string | null
  detail: string
}

const DELIVERY_RANK: Record<CutoDeliveryStatus, number> = { confirmed: 0, late: 1, stale: 2, fetch_failed: 3, no_fetch: 4, no_report: 5 }

function judgeReport(date: string, r: CutoReportRow, fetches: Map<string, CutoFetchRow>): CutoDelivery {
  const base = { delivered_at: r.delivered_at, channel: r.delivery_channel, fetch_run_id: r.fetch_run_id }
  const f = r.fetch_run_id ? fetches.get(r.fetch_run_id) : undefined
  if (!f) {return { ...base, status: 'no_fetch', confirmed: false, detail: 'Report not linked to a fetch of this briefing' }}
  if (f.status !== 'ok') {return { ...base, status: 'fetch_failed', confirmed: false, detail: 'Report linked to a failed fetch' }}
  if (f.briefing_date !== date || !r.delivered_at) {return { ...base, status: 'stale', confirmed: false, detail: "Report for another day's packet" }}
  const ageMin = (Date.parse(r.delivered_at) - Date.parse(f.started_at)) / 60_000
  if (ageMin > CUTO_STALE_AFTER_MINUTES) {return { ...base, status: 'stale', confirmed: false, detail: `Packet was ${Math.round(ageMin)} minutes old at delivery` }}
  const d = pktMinutes(r.delivered_at)
  const [hh, mm] = CUTO_DEADLINE_PKT.split(':').map(Number)
  if (d.day !== date || d.minutes > hh * 60 + mm) {return { ...base, status: 'late', confirmed: false, detail: `Delivered after ${CUTO_DEADLINE_PKT} PKT` }}
  return { ...base, status: 'confirmed', confirmed: true, detail: `Delivered ${String(Math.floor(d.minutes / 60)).padStart(2, '0')}:${String(d.minutes % 60).padStart(2, '0')} PKT${r.delivery_channel ? ` via ${r.delivery_channel}` : ''}` }
}

/** Cuto's agent_runs rows split into fetches and delivery reports (counts.kind). */
export function cutoRunRows(rows: { id: unknown; status: unknown; started_at: unknown; counts: unknown }[]): { fetches: CutoFetchRow[]; reports: CutoReportRow[] } {
  const fetches: CutoFetchRow[] = []
  const reports: CutoReportRow[] = []
  const str = (v: unknown) => (typeof v === 'string' ? v : null)
  for (const r of rows) {
    const c = (r.counts ?? {}) as Record<string, unknown>
    if (c.kind === 'briefing_fetch') {
      fetches.push({ id: String(r.id), status: String(r.status), started_at: String(r.started_at), briefing_date: str(c.briefing_date) })
    } else if (c.kind === 'briefing_report') {
      reports.push({
        fetch_run_id: str(c.fetch_run_id), briefing_date: str(c.briefing_date), delivered_at: str(c.delivered_at),
        delivery_channel: str(c.delivery_channel), reported_at: String(r.started_at),
      })
    }
  }
  return { fetches, reports }
}

/**
 * Was today's briefing delivered? Only a report for this briefing_date,
 * with delivered_at, linked to a successful fetch of this day's packet, at
 * most 180 minutes old at delivery and delivered by 21:15 PKT, confirms it.
 * Anything else (no report, a failed fetch, a stale packet, late) means the
 * backend sends the fallback: a duplicate briefing is fine, a silent
 * failure is not.
 */
export function cutoDelivery(date: string, fetches: CutoFetchRow[], reports: CutoReportRow[]): CutoDelivery {
  const byId = new Map(fetches.filter((f) => f.briefing_date === date).map((f) => [f.id, f]))
  const judged = reports.filter((r) => r.briefing_date === date).map((r) => judgeReport(date, r, byId))
  if (judged.length) {
    judged.sort((a, b) => DELIVERY_RANK[a.status] - DELIVERY_RANK[b.status])
    return judged[0]
  }
  const mine = [...byId.values()]
  const none = { confirmed: false, delivered_at: null, channel: null, fetch_run_id: null }
  if (mine.length && !mine.some((f) => f.status === 'ok')) {return { ...none, status: 'fetch_failed', detail: 'Every fetch of this briefing failed; no report' }}
  return { ...none, status: 'no_report', detail: mine.length ? 'Fetched, but no delivery report' : 'No fetch and no delivery report' }
}

/**
 * Matching days in a row, counted back from today (a day not reported yet
 * today is skipped, not counted as a miss). `days`: the latest comparison
 * per Karachi day.
 */
export function cutoStreak(days: { date: string; pass: boolean }[], today: string): number {
  const byDate = new Map(days.map((d) => [d.date, d.pass]))
  let streak = 0
  let cursor = today
  if (!byDate.has(cursor)) {cursor = shiftDay(cursor, -1)}
  while (byDate.get(cursor) === true) {
    streak++
    cursor = shiftDay(cursor, -1)
  }
  return streak
}

function shiftDay(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
}

/** How the API behaves, sent with every briefing so Cuto never guesses. */
export const CUTO_DOCS = {
  auth: 'Authorization: Bearer iak_... (the cuto agent key). Checked on every request: the key, the account (role agent, active) and the scope.',
  error_format: '{ "error": "plain message", "code"?: "machine_code", "fields"?: { "field": ["problem"] } }',
  status_codes: {
    200: 'OK (report: delivery and comparison saved; the latest report of a day counts for the comparison, any confirmed one for delivery)',
    400: 'Invalid input (see fields)',
    401: 'Missing, wrong or revoked key, or the agent account is disabled',
    403: 'The key has no scope for this route',
    404: 'Unknown run_id (report, code cuto_unknown_run): not a successful fetch of that briefing_date',
    409: 'Run the migration first (code outreach_migration_needed)',
    429: `Rate limited: ${CUTO_RATE_LIMIT_PER_HOUR} briefing fetches an hour per key (Retry-After header, seconds)`,
    500: 'Server error: retry once after a minute; the backend sends the full briefing at 21:15 PKT if no fetch succeeded',
  },
  rate_limit: `${CUTO_RATE_LIMIT_PER_HOUR} GET /briefing/cuto per key per hour; reports have no limit of their own.`,
  delivery: `POST /briefing/cuto/report is the delivery confirmation: send it after the briefing reached Faizan, with delivered_at and delivery_channel "muse_app". At ${CUTO_DEADLINE_PKT} PKT the backend emails the full briefing unless a report of today's briefing_date links a successful fetch of today's packet, at most ${CUTO_STALE_AFTER_MINUTES} minutes old at delivery, delivered by ${CUTO_DEADLINE_PKT}. A fetch alone never counts. A duplicate briefing is fine; a silent failure is not.`,
  key_expiry: 'Keys do not expire. Rotate every 90 days or at once if exposed: a super admin creates a new cuto key on the Team page, Cuto switches to it, then the old key is revoked. Only the key hash is stored.',
  revocation_test: 'Revoke the key on the Team page, then call GET /api/admin/outreach/briefing/cuto: the answer is 401 on the very next request (no cache). scripts/security-check.mjs checks the boundaries with CUTO_AGENT_KEY.',
  logging: 'Every fetch is an agent_runs row (agent cuto, counts.kind briefing_fetch, status ok or error). Every report is a row with counts.kind briefing_report, the delivery status and the comparison; the 21:15 fallback reads both.',
  privacy: 'No message bodies, email addresses or phone numbers. Names that are only an email address come as null.',
  times: `Every time is ISO 8601 UTC; briefing_date and the deadline are ${CUTO_TIMEZONE} (UTC+5, no DST).`,
} as const
