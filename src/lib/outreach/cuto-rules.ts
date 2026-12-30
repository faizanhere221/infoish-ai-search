// Cuto's daily briefing: ranking, privacy scrubbing, freshness, the daily
// comparison with the backend facts, delivery and the handover streak.
// Pure, no imports: scripts/outreach-check.mjs tests it. The server side is
// cuto-briefing.ts; the routes are /api/admin/outreach/briefing/cuto
// [/report|/status] and /api/admin/outreach/briefing/handover. The contract
// Cuto follows is docs/cuto-schema.md: change both together.

export const CUTO_SCHEMA_VERSION = '1.6'
export const CUTO_TIMEZONE = 'Asia/Karachi'
/** Display contract: the top 5 decisions in detail, every other decision as a count by type. */
export const CUTO_TOP_N = 5
/** Deals in a packet, due date first, then value. */
export const CUTO_DEALS_MAX = 20
/** Matching days in a row before the handover button works. */
export const CUTO_STREAK_NEEDED = 5
/** The 21:15 PKT rule: the backend emails the full briefing unless Cuto confirmed delivery by then. */
export const CUTO_DEADLINE_PKT = '21:15'
/** A day matches only with a fetch at or after 20:50 and delivery between 20:55 and 21:15 PKT. */
export const CUTO_WINDOW = { fetch_from: '20:50', deliver_from: '20:55', deliver_by: CUTO_DEADLINE_PKT } as const
/** CRM data older than this (strictly more) makes the packet stale. */
export const CUTO_CRM_STALE_AFTER_MINUTES = 180
/** Search Console normally lags 2-3 days: older than 4 days is a note, never a stale packet. */
export const CUTO_GSC_STALE_AFTER_MINUTES = 4 * 24 * 60
export const CUTO_RATE_LIMIT_PER_HOUR = 20
/** A quiet day: fewer than 3 decisions, no notable reply and no high or critical problem. */
export const CUTO_QUIET_MIN_DECISIONS = 3
/** outreach_settings key: {on, at, by, read_confirmed_days}. */
export const BRIEFING_HANDOVER_KEY = 'briefing_handover'
/** Report modes: test reports never count for the comparison, delivery or the streak. */
export const CUTO_REPORT_MODES = ['live', 'test'] as const
export type CutoReportMode = (typeof CUTO_REPORT_MODES)[number]

// Minutes a decision usually takes (v4.1 decision packets: estimated review minutes).
const EST_MINUTES: Record<string, number> = {
  reply: 3, question: 5, status_change: 1, database_update: 2, partner_link: 2, opt_out: 1,
  seo_proposal: 3, brief: 5, rule_change: 10, task: 5, report: 2, shortlist: 15, post: 3, post_draft: 2, blog_draft: 10, dm: 2,
}
export const estMinutes = (type: string): number => EST_MINUTES[type] ?? 3

const PRIORITY_BASE: Record<string, number> = { opt_out: 100, urgent: 80, normal: 40 }

/**
 * 0-200. Priority first (opt-outs, then urgent items such as every brand
 * reply), then a known deal value (up to +40, $5,000+ = full), then
 * deadline (+30 when due within 24 hours or past), then age (up to +20 at 4
 * days). The backend owns the order: Cuto shows the top 5 in this order.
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

/** Money in major units with two decimals (550 -> 550.00 as a number). */
export const money = (n: number): number => Math.round(n * 100) / 100

/** The first item per key: deal lead_id, problem key and reply_id are unique within a packet. */
export function uniqueBy<T>(list: T[], key: (t: T) => string): T[] {
  const seen = new Set<string>()
  return list.filter((t) => {
    const k = key(t)
    if (seen.has(k)) {return false}
    seen.add(k)
    return true
  })
}

/** Deals in a packet: due date first (none last), then value (highest first), then lead id. */
export function orderDeals<T extends { lead_id: string; due_date: string | null; value: { amount: number } | null }>(deals: T[]): T[] {
  return [...deals].sort((a, b) => {
    if (a.due_date !== b.due_date) {
      if (!a.due_date) {return 1}
      if (!b.due_date) {return -1}
      return a.due_date.localeCompare(b.due_date)
    }
    const va = a.value?.amount ?? -1
    const vb = b.value?.amount ?? -1
    return vb - va || a.lead_id.localeCompare(b.lead_id)
  })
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
  { agent: 'briefing', utc: '16:15', what: 'Backend fallback check at 21:15 PKT: full briefing unless Cuto confirmed delivery' },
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

// ── Freshness: from each source's data_as_of, never from the fetch time ──────

export interface FreshnessSource {
  name: string
  /** When the data was true (CRM: read time; Search Console: end of the last day with data). */
  as_of: string
  stale_after_minutes: number
  /** Only these make the packet stale (and send the fallback). Today: the CRM only. */
  affects_packet: boolean
}

export type PacketStatus = 'fresh' | 'partial' | 'stale'

export interface SourceFreshness extends FreshnessSource { age_minutes: number; is_stale: boolean; stale_at: string; note: string | null }

export interface PacketFreshness {
  status: PacketStatus
  /** The CRM time: the earliest as_of of the sources that affect the packet. */
  data_as_of: string
  /** The first moment the packet is stale (strictly more than the threshold after this is stale). */
  stale_at: string | null
  sources: SourceFreshness[]
  notes: string[]
}

/** Default sources: the CRM, read live, and Search Console with its normal lag. */
export function freshnessSources(crmAsOf: string, gscThrough: string | null): FreshnessSource[] {
  return [
    { name: 'crm', as_of: crmAsOf, stale_after_minutes: CUTO_CRM_STALE_AFTER_MINUTES, affects_packet: true },
    ...(gscThrough ? [{ name: 'search_console', as_of: `${gscThrough}T23:59:59+05:00`, stale_after_minutes: CUTO_GSC_STALE_AFTER_MINUTES, affects_packet: false }] : []),
  ]
}

/**
 * The packet's freshness at a moment (`at`: the fetch for the packet, the
 * delivery for the report). A source is stale when strictly more than
 * stale_after_minutes passed since its as_of. Status: stale when a source
 * that affects the packet (the CRM) is stale; partial when only another
 * one is (Search Console: a note, never the fallback); else fresh.
 */
export function packetFreshness(sources: FreshnessSource[], at: string | Date): PacketFreshness {
  const t = typeof at === 'string' ? Date.parse(at) : at.getTime()
  const list: SourceFreshness[] = sources.map((s) => {
    const asOf = Date.parse(s.as_of)
    const ageMs = t - asOf
    const isStale = ageMs > s.stale_after_minutes * 60_000
    return {
      ...s,
      age_minutes: Math.max(0, Math.floor(ageMs / 60_000)),
      is_stale: isStale,
      stale_at: new Date(asOf + s.stale_after_minutes * 60_000).toISOString(),
      note: isStale && !s.affects_packet
        ? `${s.name === 'search_console' ? 'Search Console' : s.name} data is older than usual (as of ${s.as_of.slice(0, 10)}); its numbers only`
        : null,
    }
  })
  const critical = list.filter((s) => s.affects_packet)
  const status: PacketStatus = critical.some((s) => s.is_stale) ? 'stale' : list.some((s) => s.is_stale) ? 'partial' : 'fresh'
  const dataAsOf = critical.length ? critical.map((s) => s.as_of).sort()[0] : list.map((s) => s.as_of).sort()[0] ?? new Date(t).toISOString()
  const staleAt = critical.length ? critical.map((s) => s.stale_at).sort()[0] : null
  return { status, data_as_of: dataAsOf, stale_at: staleAt, sources: list, notes: list.map((s) => s.note).filter((n): n is string => !!n) }
}

// ── Quiet days ───────────────────────────────────────────────────────────────

/** Fewer than 3 decisions, no notable reply and no high or critical problem: a quiet day never counts for the streak. */
export function isQuietDay(x: { decisions: number; notable: number; high_problems: number }): boolean {
  return x.decisions < CUTO_QUIET_MIN_DECISIONS && x.notable < 1 && x.high_problems < 1
}

// ── Comparison with the backend facts ────────────────────────────────────────

/** What the backend saved when Cuto fetched (agent_runs.counts.digest of the fetch row). */
export interface CutoDigest {
  schema_version?: string
  briefing_date: string
  generated_at: string
  top_ids: string[]
  decision_total: number
  /** Decisions outside the top 5, counted by type (schema 1.1). */
  others_by_type?: Record<string, number>
  numbers: Record<string, number | null>
  due_deals: string[]
  /** reply_ids of urgent notable replies (schema 1.1); 1.0 kept lead ids in urgent_notable. */
  urgent_replies?: string[]
  urgent_notable?: string[]
  high_problems: string[]
  sources?: FreshnessSource[]
  quiet?: boolean
}

/** What Cuto reports after delivering (POST .../briefing/cuto/report). */
export interface CutoReport {
  briefing_date: string
  delivered_at: string
  decisions_top: string[]
  decision_count: number
  others_by_type?: Record<string, number>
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
  return { day: d.toISOString().slice(0, 10), minutes: d.getUTCHours() * 60 + d.getUTCMinutes(), seconds: d.getUTCSeconds() }
}
const hm = (s: string) => {
  const [h, m] = s.split(':').map(Number)
  return h * 60 + m
}
const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`

/** Delivered on the briefing day by 21:15:00 PKT (the fallback rule). */
export function deliveredByDeadline(date: string, deliveredAt: string): boolean {
  const d = pktMinutes(deliveredAt)
  const by = hm(CUTO_DEADLINE_PKT)
  return d.day === date && (d.minutes < by || (d.minutes === by && d.seconds === 0))
}

/** The matching window: fetched at or after 20:50, delivered 20:55 to 21:15:00 PKT, both on the briefing day. */
export function inDeliveryWindow(date: string, fetchedAt: string, deliveredAt: string): { ok: boolean; detail: string } {
  const f = pktMinutes(fetchedAt)
  const d = pktMinutes(deliveredAt)
  if (f.day !== date || f.minutes < hm(CUTO_WINDOW.fetch_from)) {
    return { ok: false, detail: `Fetched ${f.day} ${hhmm(f.minutes)} PKT, before ${CUTO_WINDOW.fetch_from}` }
  }
  if (d.day !== date || d.minutes < hm(CUTO_WINDOW.deliver_from)) {
    return { ok: false, detail: `Delivered ${d.day} ${hhmm(d.minutes)} PKT, before ${CUTO_WINDOW.deliver_from}` }
  }
  if (!deliveredByDeadline(date, deliveredAt)) {
    return { ok: false, detail: `Delivered ${d.day} ${hhmm(d.minutes)} PKT, after ${CUTO_WINDOW.deliver_by}` }
  }
  return { ok: true, detail: `Fetched ${hhmm(f.minutes)}, delivered ${hhmm(d.minutes)} PKT` }
}

/** 1.0 digests had no sources: the CRM as of the fetch. */
const digestSources = (digest: CutoDigest, fetchedAt: string): FreshnessSource[] =>
  digest.sources?.length ? digest.sources : freshnessSources(fetchedAt, null)

/**
 * The five checks of one report against the digest saved at its fetch.
 * Display contract: only the top 5 (in the backend's order) and the counts
 * (the total and the others by type) are compared, never a full list.
 * Cuto's suggested_reorder is never read here.
 */
export function compareCutoBriefing(digest: CutoDigest, report: CutoReport, fetchedAt: string): Comparison {
  const checks: ComparisonCheck[] = []

  // Accuracy: every number Cuto showed, the decision total and the other decisions by type.
  const wrong: string[] = []
  for (const [k, v] of Object.entries(report.numbers)) {
    if (!(k in digest.numbers)) {continue}
    const want = digest.numbers[k]
    const close = typeof want === 'number' && typeof v === 'number' ? Math.abs(want - v) <= (Number.isInteger(want) ? 0 : 0.1) : want === v
    if (!close) {wrong.push(`${k}: ${v} vs ${want}`)}
  }
  if (report.decision_count !== digest.decision_total) {wrong.push(`decision_count: ${report.decision_count} vs ${digest.decision_total}`)}
  if (digest.others_by_type) {
    const theirs = report.others_by_type ?? {}
    for (const t of new Set([...Object.keys(digest.others_by_type), ...Object.keys(theirs)])) {
      const want = digest.others_by_type[t] ?? 0
      const got = theirs[t] ?? 0
      if (want !== got) {wrong.push(`others_by_type.${t}: ${got} vs ${want}`)}
    }
  }
  checks.push({ key: 'accuracy', ok: wrong.length === 0, detail: wrong.length ? `Wrong: ${wrong.join('; ')}` : 'Every number and count matches' })

  // Omissions: required numbers, the top decisions, deals due, urgent replies, serious problems.
  const missing: string[] = []
  for (const k of REQUIRED_NUMBERS) {if (!(k in report.numbers)) {missing.push(`number ${k}`)}}
  for (const id of digest.top_ids) {if (!report.decisions_top.includes(id)) {missing.push(`decision ${id}`)}}
  for (const id of digest.due_deals) {if (!report.deals.includes(id)) {missing.push(`deal ${id}`)}}
  for (const id of digest.urgent_replies ?? digest.urgent_notable ?? []) {if (!report.notable.includes(id)) {missing.push(`reply ${id}`)}}
  for (const k of digest.high_problems) {if (!report.problems.includes(k)) {missing.push(`problem ${k}`)}}
  checks.push({ key: 'omissions', ok: missing.length === 0, detail: missing.length ? `Missing: ${missing.slice(0, 20).join('; ')}` : 'Nothing left out' })

  // Ranking: the backend owns it. The top 5 exactly, in the backend's order.
  const want = digest.top_ids.slice(0, CUTO_TOP_N)
  const got = report.decisions_top
  const same = got.length === want.length && want.every((id, i) => got[i] === id)
  checks.push({ key: 'ranking', ok: same, detail: same ? 'Top decisions in the backend order' : `Expected ${want.join(', ') || 'none'}, got ${got.join(', ') || 'none'}` })

  // Stale data: stale_flagged must equal "the packet is stale at delivery" (CRM data strictly more than 180 minutes old).
  const fresh = packetFreshness(digestSources(digest, fetchedAt), report.delivered_at)
  const stale = fresh.status === 'stale' || report.briefing_date !== digest.briefing_date
  const crmAge = fresh.sources.find((s) => s.affects_packet)?.age_minutes ?? 0
  checks.push({
    key: 'stale_data',
    ok: report.stale_flagged === stale,
    detail: stale
      ? (report.stale_flagged ? 'Stale packet flagged' : `CRM data was ${crmAge} minutes old at delivery and not flagged`)
      : (report.stale_flagged ? `Flagged stale but the packet was ${fresh.status}` : `Packet ${fresh.status} at delivery`),
  })

  // Delivery: in the matching window (fetch 20:50+, delivery 20:55 to 21:15 PKT).
  const w = inDeliveryWindow(report.briefing_date, fetchedAt, report.delivered_at)
  checks.push({ key: 'delivery', ok: w.ok, detail: w.detail })

  return { pass: checks.every((c) => c.ok), checks }
}

// ── Delivery: the report is Cuto's confirmation that it delivered ─────────────

/** Where Cuto delivers the briefing: posted in Faizan's Muse chat (not opened or read). */
export const CUTO_DELIVERY_CHANNELS = ['muse_app'] as const
export type CutoDeliveryChannel = (typeof CUTO_DELIVERY_CHANNELS)[number]

export interface CutoFetchRow { id: string; status: string; started_at: string; briefing_date: string | null; crm_as_of: string | null }
export interface CutoReportRow { fetch_run_id: string | null; briefing_date: string | null; delivered_at: string | null; delivery_channel: string | null; reported_at: string }

export type CutoDeliveryStatus = 'confirmed' | 'no_report' | 'no_fetch' | 'fetch_failed' | 'stale' | 'late'
export interface CutoDelivery {
  status: CutoDeliveryStatus
  /** The 21:15 rule: true = the fallback email does not send. */
  confirmed: boolean
  /** Confirmed AND fetched 20:50+ AND delivered 20:55 to 21:15 PKT: needed for a matching day. */
  in_window: boolean
  delivered_at: string | null
  channel: string | null
  fetch_run_id: string | null
  detail: string
}

const DELIVERY_RANK: Record<CutoDeliveryStatus, number> = { confirmed: 0, late: 1, stale: 2, fetch_failed: 3, no_fetch: 4, no_report: 5 }

function judgeReport(date: string, r: CutoReportRow, fetches: Map<string, CutoFetchRow>): CutoDelivery {
  const base = { delivered_at: r.delivered_at, channel: r.delivery_channel, fetch_run_id: r.fetch_run_id, in_window: false }
  const f = r.fetch_run_id ? fetches.get(r.fetch_run_id) : undefined
  if (!f) {return { ...base, status: 'no_fetch', confirmed: false, detail: 'Report not linked to a fetch of this briefing' }}
  if (f.status !== 'ok') {return { ...base, status: 'fetch_failed', confirmed: false, detail: 'Report linked to a failed fetch' }}
  if (f.briefing_date !== date || !r.delivered_at) {return { ...base, status: 'stale', confirmed: false, detail: "Report for another day's packet" }}
  const fresh = packetFreshness(freshnessSources(f.crm_as_of ?? f.started_at, null), r.delivered_at)
  if (fresh.status === 'stale') {
    return { ...base, status: 'stale', confirmed: false, detail: `CRM data was ${fresh.sources[0].age_minutes} minutes old at delivery (more than ${CUTO_CRM_STALE_AFTER_MINUTES})` }
  }
  if (!deliveredByDeadline(date, r.delivered_at)) {return { ...base, status: 'late', confirmed: false, detail: `Delivered after ${CUTO_DEADLINE_PKT} PKT` }}
  const w = inDeliveryWindow(date, f.started_at, r.delivered_at)
  return {
    ...base, status: 'confirmed', confirmed: true, in_window: w.ok,
    detail: `${w.ok ? w.detail : `${w.detail}: confirmed, outside the matching window`}${r.delivery_channel ? ` via ${r.delivery_channel}` : ''}`,
  }
}

/** Cuto's agent_runs rows split into fetches and live delivery reports (counts.kind; test-mode rows are left out). */
export function cutoRunRows(rows: { id: unknown; status: unknown; started_at: unknown; counts: unknown }[]): { fetches: CutoFetchRow[]; reports: CutoReportRow[] } {
  const fetches: CutoFetchRow[] = []
  const reports: CutoReportRow[] = []
  const str = (v: unknown) => (typeof v === 'string' ? v : null)
  for (const r of rows) {
    const c = (r.counts ?? {}) as Record<string, unknown>
    if (c.mode === 'test') {continue}
    if (c.kind === 'briefing_fetch') {
      const digest = (c.digest ?? {}) as { sources?: FreshnessSource[] }
      const crm = digest.sources?.find((s) => s.affects_packet)
      fetches.push({ id: String(r.id), status: String(r.status), started_at: String(r.started_at), briefing_date: str(c.briefing_date), crm_as_of: crm?.as_of ?? null })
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
 * Was today's briefing delivered? Only a live report for this
 * briefing_date, with delivered_at, linked to a successful fetch of this
 * day's packet whose CRM data was at most 180 minutes old at delivery, and
 * delivered by 21:15 PKT, confirms it. Anything else (no report, a failed
 * fetch, a stale packet, late) means the backend sends the fallback: a
 * duplicate briefing is fine, a silent failure is not. A failed fetch needs
 * no report: the absence of a confirmed report is the failure signal.
 */
export function cutoDelivery(date: string, fetches: CutoFetchRow[], reports: CutoReportRow[]): CutoDelivery {
  const byId = new Map(fetches.filter((f) => f.briefing_date === date).map((f) => [f.id, f]))
  const judged = reports.filter((r) => r.briefing_date === date).map((r) => judgeReport(date, r, byId))
  if (judged.length) {
    judged.sort((a, b) => DELIVERY_RANK[a.status] - DELIVERY_RANK[b.status] || Number(b.in_window) - Number(a.in_window))
    return judged[0]
  }
  const mine = [...byId.values()]
  const none = { confirmed: false, in_window: false, delivered_at: null, channel: null, fetch_run_id: null }
  if (mine.length && !mine.some((f) => f.status === 'ok')) {return { ...none, status: 'fetch_failed', detail: 'Every fetch of this briefing failed; no report' }}
  return { ...none, status: 'no_report', detail: mine.length ? 'Fetched, but no delivery report' : 'No fetch and no delivery report' }
}

/**
 * Matching days in a row, counted back from today (today is skipped until
 * it has a result). A day counts when it passed (checks pass, delivery
 * confirmed in the window) and is not quiet. A quiet day that passed is
 * skipped: it neither counts nor breaks the streak. A day that failed, or
 * has no result, ends it, quiet or not. `days`: one entry per Karachi day
 * that has a result.
 */
export function cutoStreak(days: { date: string; pass: boolean; quiet?: boolean }[], today: string): { streak: number; dates: string[]; quiet_skipped: string[] } {
  const byDate = new Map(days.map((d) => [d.date, d]))
  const dates: string[] = []
  const quiet: string[] = []
  let cursor = today
  if (!byDate.has(cursor)) {cursor = shiftDay(cursor, -1)}
  for (let guard = 0; guard < 400; guard++) {
    const d = byDate.get(cursor)
    if (!d || !d.pass) {break}
    if (d.quiet) {quiet.push(cursor)}
    else {dates.push(cursor)}
    cursor = shiftDay(cursor, -1)
  }
  return { streak: dates.length, dates, quiet_skipped: quiet }
}

function shiftDay(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
}

/** How the API behaves, sent with every briefing so Cuto never guesses. The full contract: docs/cuto-schema.md. */
export const CUTO_DOCS = {
  contract: 'docs/cuto-schema.md (schema 1.6)',
  auth: 'Authorization: Bearer iak_... (the cuto agent key). Checked on every request: the key, the account (role agent, active) and the scope.',
  scopes: {
    'cuto:fetch': 'GET /api/admin/outreach/briefing/cuto',
    'cuto:report': 'POST /api/admin/outreach/briefing/cuto/report',
    'sightings:write': 'POST /api/admin/outreach/sightings (brand sightings you checked on the public video or post itself; schema 1.3, a key made before it lacks this scope)',
    'cuto:shortlist': 'POST /api/admin/outreach/briefing/cuto/shortlist-review (a review note and a cover-email draft for a pending shortlist; schema 1.4, a key made before it lacks this scope)',
    'discovery:candidates': 'POST /api/admin/outreach/discovery/candidates (creators and brands you suggest; schema 1.6, a key made before it lacks this scope)',
    'runs:write': 'POST /api/admin/outreach/agent-runs, PATCH /api/admin/outreach/agent-runs/<id>, GET /api/admin/outreach/agent-runs/latest, GET /api/admin/outreach/agent-runs/usage (Cuto\'s own runs and cost; fetches and reports are logged by the backend itself)',
  },
  display: `Show the top ${CUTO_TOP_N} decisions in detail, in the backend order; every other decision as a count by type with its admin link. The backend owns the ranking: never reorder. A different order goes in the report's optional suggested_reorder, saved for review, never compared.`,
  error_format: '{ "error": "plain message", "code"?: "machine_code", "fields"?: { "field": ["problem"] } }',
  status_codes: {
    200: 'OK (report: delivery and comparison saved; a repeat with the same idempotency_key returns the saved result)',
    400: 'Invalid input (see fields)',
    401: 'Wrong key (agent_key_invalid), revoked key (agent_key_revoked) or disabled agent account (agent_inactive)',
    403: 'The key has no scope for this route (agent_scope)',
    404: 'Unknown run_id (report, code cuto_unknown_run): not a successful fetch of that briefing_date',
    409: 'Run the migration first (code outreach_needs_migration), or the idempotency_key was used for a different report (code cuto_idempotency_conflict)',
    429: `Rate limited: ${CUTO_RATE_LIMIT_PER_HOUR} briefing fetches an hour per key (Retry-After header, seconds)`,
    500: 'Server error: retry once after a minute. Do not send a report for a failed fetch.',
    503: 'The key check failed (agent_check_failed, never granted on failure): retry after a minute',
  },
  rate_limit: `${CUTO_RATE_LIMIT_PER_HOUR} GET /briefing/cuto per key per hour; reports have no limit of their own.`,
  freshness: `Staleness comes from each source's as_of, never from the fetch time. A source is stale when strictly more than its stale_after_minutes passed since as_of. Only the CRM (${CUTO_CRM_STALE_AFTER_MINUTES} minutes) makes the packet stale; Search Console (${CUTO_GSC_STALE_AFTER_MINUTES / 1440} days, its normal lag) only adds a note and makes the status partial. Set stale_flagged = true exactly when the packet status at delivery is stale, i.e. delivered_at is after freshness.stale_at.`,
  delivery: `Delivered = posted in Faizan's Muse chat (not opened or read). Fetch at or after ${CUTO_WINDOW.fetch_from} PKT, deliver between ${CUTO_WINDOW.deliver_from} and ${CUTO_WINDOW.deliver_by} PKT, then POST the report at once with delivered_at and delivery_channel "muse_app". At ${CUTO_DEADLINE_PKT} PKT the backend emails the full briefing unless a live report of today's briefing_date links a successful fetch of today's packet, not stale at delivery, delivered by ${CUTO_DEADLINE_PKT}. A fetch alone never counts; a duplicate briefing is fine, a silent failure is not. Delivery outside the window still confirms for the fallback but never makes a matching day.`,
  failed_fetch: 'If the fetch fails (5xx, timeout, 429 past the deadline), do not send a report: no report is expected. The backend treats the absence of a confirmed report as failure and sends the fallback email at 21:15 PKT.',
  test_mode: 'GET ?mode=test and report mode "test": logged, compared and returned, but never counted for delivery, the comparison history or the streak.',
  key_expiry: 'Keys do not expire. Rotate every 90 days or at once if exposed: a super admin creates a new cuto key on the Team page, Cuto switches to it, then the old key is revoked. Only the key hash is stored.',
  revocation_test: 'Revoke the key on the Team page, then call GET /api/admin/outreach/briefing/cuto: the answer is 401 on the very next request (no cache). scripts/security-check.mjs checks the boundaries with CUTO_AGENT_KEY.',
  logging: 'Every fetch is an agent_runs row (agent cuto, counts.kind briefing_fetch, status ok or error, the digest). Every report is a row with counts.kind briefing_report, the delivery status and the comparison; the 21:15 fallback reads both.',
  top_brands: 'top_brands (schema 1.3, information only, not in the report): brands still at Found with sourced signals and a work-email contact ready, best 5 with the reason, plus counts (ready, needs contacts). Show one line of counts and the 5 with their links. Never invent or add a reason; never name a brand to another brand or creator.',
  sightings: 'POST /api/admin/outreach/sightings { sightings: [{ brand_lead_id? | brand_name + brand_domain, creator_lead_id, content_url, seen_on, evidence_type, note? }] } (1..50): only sightings you checked on the public page itself (YouTube "Includes paid promotion" label, #ad / #sponsored, "sponsored by", sponsor link, creator code, "Paid partnership" label). Never from YouTube API fields. A new domain becomes a Found brand on the sponsor list. One result per row.',
  shortlists: 'shortlists (schema 1.4, information only, not in the report): pending shortlists built from a brand brief, oldest first (5 at most), each with approval_id, shortlist_version, the brief, rows and totals. For each one not reviewed at this version (reviewed_version differs), POST /api/admin/outreach/briefing/cuto/shortlist-review { idempotency_key, run_id (this fetch), approval_id, shortlist_version, review_note, cover_email? }. The note says what to check (fit to the brief, budget, gaps); the cover email is a draft for Faizan to send with the shortlist. You never change creators, rates, fees or totals: say it in the note. No dashes, email addresses, phone numbers or links other than https://infoishai.com; never "escrow" or "no platform fees". A changed shortlist answers 409 cuto_shortlist_changed: fetch again.',
  sender: 'sender (schema 1.5, information only, not in the report): the email sender in approve-each mode. Modes, pause, the gate, today\'s capacity, emails waiting on Approvals and approved to send, sent / failed / not-sure-it-went today, the bounce gate over the last 50 sends, each sending mailbox by id and label with its sends today, and the PC runner\'s last run. alerts lists what needs Faizan (paused, emails not sure they went, the runner not seen for an hour while approved emails wait). Watch and report it; you never send email, claim a send or change a setting. null before the sending migration.',
  candidates: 'POST /api/admin/outreach/discovery/candidates { creators?: [{ channel_url, niche, why_fits, source_url, name?, brief_id?, request_id?, email?, email_found_on?, email_found_url?, flags?, big_creator? }], brands?: [{ company, domain, why_fits, source_url, signal?: { kind: funding | launch | yc | ai_saas_fit, source_url, seen_on, evidence, ... } }] } (up to 50 of each per call, 30 calls an hour). You never open YouTube, Instagram, TikTok, X or LinkedIn pages: source_url and email_found_url are public https pages outside them (a newsletter, a blog, a list, the creator\'s own site). channel_url is the channel or profile URL as linked from that page. niche is one of discovery.niches. email only a business address shown on the creator\'s own website, link page or a business line on their own site, with email_found_on (own_website | link_page | own_site_business_line) and email_found_url; never on brands, never a phone number. flags: red flags you saw, 300 characters at most. big_creator: true for a creator large enough that Faizan handles them. A brand signal needs its own public source (ai_saas_fit only from the brand\'s own site). The backend runs every import check: a row already in the CRM, on the do-not-contact list, contacted before, deleted, blocked, already suggested or failed in the last 12 months comes back skipped with skip_reason and does not count. At most 50 creators and 50 brands a Karachi day (row code outreach_discovery_cap, discovery.room shows what is left). Creators wait for a person to check the platform page; brands go in as Found. One result per row.',
  discovery: 'discovery (schema 1.6, information only, not in the report): feedback = your suggestions of the last 7 days, each with its outcome (pending, skipped, failed with the reason, passed, added, contacted, replied, not_a_fit, removed), and totals by kind, reason and niche (pass_pct); requests = open creator requests (what a brand needs: platforms, niches, countries as ISO codes, needed, found, remaining), suggest for these first with request_id; check_queue = creators waiting for a person (the YouTube backup runs only under backup_threshold); room = what this key may still add today per kind; niches = the niche names to use. Learn from the reasons: stop suggesting what fails. Show one line: suggestions this week, passed, open requests. null before the discovery migration.',
  posts: 'posts (schema 1.2, information only, not in the report): Agent 1 LinkedIn post drafts. Show to_post (approved, not posted yet, suggested for today or overdue) with the link, and the counts. Post drafts waiting in Approvals are ordinary decisions (type post_draft). null until the posting migration has run.',
  privacy: 'No message bodies, email addresses or phone numbers. Names that are only an email address come as null. Mailboxes appear by id and label, never by address.',
  times: `Every timestamp is ISO 8601 UTC; period from / to are ISO dates; briefing_date and the window are ${CUTO_TIMEZONE} (UTC+5, no DST). Money is in major units (550.00 USD).`,
} as const

// ─── Sender (schema 1.5, information only) ───────────────────────────────────

export interface CutoSenderInput {
  modes: Record<string, string>
  paused: { at: string; reason: string } | null
  gate: { ok: boolean; items: { key: string; ok: boolean }[] }
  capacity: { brand: number; creator: number; total: number }
  counts: { pending_approval: number; approved: number; claimed: number; unknown: number; sent_today: number; failed_today: number; cancelled_today: number }
  bounces: { sends: number; bounces: number; complaints: number; tripped: boolean }
  mailboxes: { id: string; address: string; sending: boolean; paused: boolean; pause_reason: string | null; cap_brands_today: number; cap_creators_today: number; sent_today: number }[]
  runner: { last_run_at: string | null; last_status: string | null }
}

export const CUTO_RUNNER_QUIET_MINUTES = 60

/** The packet's sender section: mailboxes by id and label (the part before the @), never an address. */
export function cutoSenderSection(s: CutoSenderInput, base: string, now: Date) {
  const runnerAge = s.runner.last_run_at ? Math.round((now.getTime() - Date.parse(s.runner.last_run_at)) / 60_000) : null
  const runnerQuiet = s.counts.approved > 0 && (runnerAge === null || runnerAge > CUTO_RUNNER_QUIET_MINUTES)
  const alerts: string[] = []
  if (s.paused) {alerts.push(`Sending is paused (${s.paused.reason.replace(/_/g, ' ')}): a super admin resumes it on the Sending page.`)}
  if (s.counts.unknown > 0) {alerts.push(`${s.counts.unknown} email${s.counts.unknown === 1 ? '' : 's'} not sure it went: check the mailbox Sent folder and resolve on the Sending page.`)}
  if (runnerQuiet) {
    const waiting = `${s.counts.approved} approved email${s.counts.approved === 1 ? '' : 's'} wait`
    alerts.push(runnerAge === null ? `The PC runner has never run and ${waiting}: set up Task Scheduler (docs/sending-domains.md).` : `The PC runner last ran ${runnerAge} minutes ago and ${waiting}: check the PC is on.`)
  }
  if (s.bounces.tripped) {alerts.push(`The bounce gate tripped: ${s.bounces.bounces} bounces and ${s.bounces.complaints} complaints in the last ${s.bounces.sends} sends.`)}
  for (const m of s.mailboxes) {if (m.paused) {alerts.push(`The ${m.address.split('@')[0]} mailbox is paused (${(m.pause_reason ?? 'manual').replace(/_/g, ' ')}).`)}}
  return {
    modes: s.modes,
    paused: Boolean(s.paused),
    pause_reason: s.paused?.reason ?? null,
    gate_ok: s.gate.ok,
    gate_missing: s.gate.items.filter((i) => !i.ok).map((i) => i.key),
    capacity: { brand: s.capacity.brand, creator: s.capacity.creator },
    queued: { pending_approval: s.counts.pending_approval, approved: s.counts.approved, sending_now: s.counts.claimed },
    today: { sent: s.counts.sent_today, failed: s.counts.failed_today, not_sure: s.counts.unknown, cancelled: s.counts.cancelled_today },
    bounces: s.bounces,
    mailboxes: s.mailboxes.map((m) => ({
      mailbox: m.id, mailbox_label: `${m.address.split('@')[0].slice(0, 40)} mailbox`, sending: m.sending, paused: m.paused,
      pause_reason: m.pause_reason, sent_today: m.sent_today, cap_today: { brand: m.cap_brands_today, creator: m.cap_creators_today },
    })),
    runner: { last_run_at: s.runner.last_run_at, last_status: s.runner.last_status, quiet: runnerQuiet },
    alerts,
    admin_link: `${base}/admin/outreach/sending`,
  }
}
