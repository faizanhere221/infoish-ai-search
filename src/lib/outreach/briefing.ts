import { createServerSupabase } from '@/lib/db'
import { anthropicProblem, anthropicProblemNote } from '@/lib/agent-errors'
import { monthToDateCost, type MonthCost } from '@/lib/outreach/agent-runs'
import { loadRetentionMode } from '@/lib/outreach/retention'
import { addDays, isBrandItem, karachiDayStart, karachiToday, YT_CLEAR_DAYS, ytDueCutoff } from '@/lib/outreach/rules'
import { outreachFeatures } from '@/lib/outreach/schema'
import { RETENTION_DUE_SOON_DAYS, YT_FAILING_AFTER_DAYS, ytFailingCutoff } from '@/lib/outreach/youtube'
import { fetchAllRows, loadTeam, postgrestList } from '@/lib/outreach/server'
import { ytNothingToLookUpBrandIds } from '@/lib/outreach/youtube-server'
import { captureError } from '@/lib/error-tracking'
import { cutoDelivery, cutoRunRows, type CutoDelivery } from '@/lib/outreach/cuto-rules'
import { daysBetween, seedIsStale } from '@/lib/seo/limits'
import { SEO_SCHEMA, seoSchemaVersion } from '@/lib/seo/server'
import { loadTechAlerts, loadTechFacts, type TechTop } from '@/lib/seo/technical-server'
import { budgetStatus, LANE_LABELS, type Lane } from '@/lib/costs/budget'
import { queueSummary } from '@/lib/queue/server'
import { openShortlistsMissingVetting } from '@/lib/outreach/vetting-server'
import type { QueueSummary } from '@/lib/queue/rules'
import { awayBriefing } from '@/lib/away/server'
import { briefingTopBrands, type BriefingTopBrands } from '@/lib/outreach/brand-signals-server'
import { briefingDiscovery, type BriefingDiscovery } from '@/lib/outreach/discovery-server'
import type { AwayBriefing } from '@/lib/away/rules'
import { costAlertsSince, costLedgerReady, monthSpend, syncCostAlerts, utcMonth } from '@/lib/costs/ledger-server'

type Supabase = ReturnType<typeof createServerSupabase>

// Facts for Agent 7's daily briefing (GET /api/admin/outreach/briefing) and
// its instant alerts (GET /api/admin/outreach/briefing/alerts). Read-only:
// counts are made here, so the agent never pages through raw rows and
// PostgREST's 1,000-row cap never cuts a number short. The day is a Karachi
// calendar day, like every other outreach count.

const NOTE_MAX = 300
const clip = (s: unknown, n = NOTE_MAX) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, n) : null)

export interface BriefingApproval {
  id: string
  type: string
  priority: string
  agent: string
  lead_type: string | null
  lead_id: string | null
  name: string | null // lead name / company, else the sender
  note: string | null
  created_at: string
}

export interface BriefingFacts {
  date: string // YYYY-MM-DD, Karachi
  day_start: string
  day_end: string
  generated_at: string
  approvals: {
    pending: number
    by_type: Record<string, number>
    by_priority: Record<string, number>
    oldest_pending_at: string | null
    open_questions: number
    items: BriefingApproval[] // pending, highest priority first, up to 25
  }
  learnings_new: number
  // Creators on open shortlists (pending shortlist approvals) with no green or
  // amber vetting check from the last 90 days. Absent before outreach_vetting_migration.sql.
  shortlist_vetting?: { creators: number; shortlists: number }
  // not cleared yet: past 28 days already, or reaching 28 days within 2 days
  youtube_due: { creators: number; brands: number; cutoff: string; overdue_creators: number; overdue_brands: number }
  deals: {
    lead_id: string
    company: string | null
    status: string
    owner: string | null
    contact: string | null
    follow_up_date: string | null
    last_activity_at: string | null
  }[]
  today: {
    creators_added: number
    brands_added: number
    sent: number // contacted + followed up, emails and DMs
    replies: number
    opt_outs: number
    bounces: number
    not_interested: number
    database_creators_added: number
    database_creators_with_rates: number
  }
  reply_rate_7d: { sent: number; replies: number; pct: number | null }
  notable: {
    lead_type: string | null
    lead_id: string | null
    name: string | null
    from: string | null
    categories: string[]
    summary: string | null
    items: string[] // approval types the agent queued for this sender today
    urgent: boolean
  }[]
  runs: {
    agent: string
    started_at: string
    finished_at: string | null
    status: string
    error: string | null
    read: number | null
    approvals_added: number | null
    errors: number | null
    error_causes: Record<string, number> // Agent 5: errors by cause (counts.error_causes)
    stuck_skipped: number // Agent 5: messages moved past after 3 failed runs
    mailbox_errors: string[]
    cost_usd: number
  }[]
  last_run: Record<string, string | null> // agent -> latest started_at (any time)
  followups_due_tomorrow: { creators: number; brands: number }
  cost: MonthCost
  // Queue caps and what expired / deferred / closed as stale in the last 24 hours (src/lib/queue).
  queue?: QueueSummary
  // Away mode: what pauses while away, the triage list for 3 days after (src/lib/away).
  away?: AwayBriefing
  briefing_emails_today: number // emails Agent 7 sent this Karachi day (its own send limit)
  // Schema 16 (outreach_youtube_refresh_migration.sql); absent before it.
  retention?: RetentionFacts
  // Agent 2 (seo_agent_migration.sql); absent before it.
  seo?: SeoBriefingFacts
  // Cuto's briefing handover; absent when it could not be read.
  cuto?: CutoFacts
  // Top brands to contact (outreach_brand_signals_migration.sql, schema 25):
  // ready / needs-contacts counts and the best 5. Only for today's briefing;
  // absent before the migration or on a read error.
  top_brands?: BriefingTopBrands
  // Cuto's discovery (outreach_discovery_migration.sql, schema 30): the Check
  // queue, the day's checks and suggestions, open creator requests. Absent
  // before the migration or on a read error.
  discovery?: BriefingDiscovery
}

export interface CutoFacts {
  handover_on: boolean // a super admin handed the daily briefing to Cuto
  fetch_today: { at: string; ok: boolean } | null // Cuto's fetch of this day's briefing (a good one wins)
  delivery: CutoDelivery // confirmed only by a report linked to a good, fresh fetch, by 21:15 PKT (cutoDelivery())
  briefing_sent_today: boolean // the Railway briefing already emailed a full briefing this day
}

// The SEO line: Search Console clicks / impressions for the 7 days ending
// 3 days ago (GSC lags) vs the 7 before, SEO items and blog drafts waiting,
// and whether the research seed is older than 20 days.
export interface SeoBriefingFacts {
  window_end: string
  clicks: { this_week: number; last_week: number }
  impressions: { this_week: number; last_week: number }
  waiting: number
  drafts_waiting: number
  seed: { version: number; age_days: number; stale: boolean } | null
  // Technical SEO issues (seo_technical_migration.sql); absent before it.
  technical?: { open: number; by_severity: Record<'critical' | 'high' | 'medium' | 'low', number>; top: TechTop[] }
}

export interface RetentionFacts {
  mode: 'counting only' | 'live' | 'live after the first manual run'
  last_run: {
    id: string
    trigger: string
    started_at: string
    live: boolean
    paused: boolean
    pause_reasons: string[]
    error: string | null
    refreshed: number | null
    quota_used: number | null
    youtube_stopped: string | null
    youtube_skipped: string | null
    cleared: number
    soft_deleted: number
    hard_deleted: number
  } | null
  youtube: {
    failing_days: number // YT_FAILING_AFTER_DAYS
    failing_creators: number // YouTube data with no good refresh for 25+ days (cleared at 30)
    failing_brands: number // brands with nothing to look up (no example video) left out: they count in unresolvable
    not_found_pending: number // 1-2 not-found days so far (cleared at 3)
    refresh_failing: number // last check was an API error
    unresolvable: number // URL / example video the refresh can't check
  }
  due_soon: { days: number; creators: number; brands: number; partners: number } // reach 24 months without contact
  // Schema 20: hard deletes carry over (oldest 100 a run) and a pause holds
  // back the 12-month soft deletes only.
  carry_over: boolean
  // Rows soft-deleted 30+ days ago still waiting after the latest run, and
  // those deleted for good by live runs this Karachi day. null: no run yet.
  deleted_backlog: { waiting: number; removed_today: number } | null
}

export async function loadRetentionFacts(supabase: Supabase): Promise<RetentionFacts | undefined> {
  if (!(await outreachFeatures(supabase)).youtubeRefresh) {return undefined}
  const mode0 = await loadRetentionMode(supabase)
  const failCut = ytFailingCutoff(new Date(), mode0.rules_started_at ? new Date(mode0.rules_started_at) : null)
  // Brands with nothing to look up (no example video) are never "failing":
  // they are counted under "can't check" (unresolvable) instead.
  const nothingToLookUp = failCut ? await ytNothingToLookUpBrandIds(supabase) : []
  const failingCount = (table: 'outreach_creators' | 'outreach_brands') => {
    if (!failCut) {return Promise.resolve(0)}
    let q = supabase.from(table).select('lead_id', { count: 'exact', head: true }).is('deleted_at', null).lt('yt_refreshed_at', failCut.toISOString())
    if (table === 'outreach_brands' && nothingToLookUp.length) {q = q.not('lead_id', 'in', postgrestList(nothingToLookUp))}
    return headCount(q)
  }
  const dayStart = karachiDayStart(karachiToday()).toISOString()
  const [mode, run, failC, failB, notFound, apiErrors, unresolvable, due, features, todayRuns] = await Promise.all([
    Promise.resolve(mode0),
    supabase.from('outreach_retention_runs').select('id, trigger, mode, paused, pause_reasons, counts, youtube, error, started_at')
      .in('trigger', ['cron', 'manual']).order('started_at', { ascending: false }).limit(1).maybeSingle(),
    failingCount('outreach_creators'),
    failingCount('outreach_brands'),
    headCount(supabase.from('outreach_yt_state').select('lead_id', { count: 'exact', head: true }).gt('not_found_days', 0).is('cleared_reason', null)),
    headCount(supabase.from('outreach_yt_state').select('lead_id', { count: 'exact', head: true }).not('last_error', 'is', null).not('last_error', 'in', '(unresolvable_url,no_example_video)')),
    headCount(supabase.from('outreach_yt_state').select('lead_id', { count: 'exact', head: true }).in('last_error', ['unresolvable_url', 'no_example_video'])),
    supabase.rpc('outreach_retention_due_soon', { p_days: RETENTION_DUE_SOON_DAYS }),
    outreachFeatures(supabase),
    supabase.from('outreach_retention_runs').select('counts').in('trigger', ['cron', 'manual']).eq('mode', 'live').gte('started_at', dayStart).limit(100),
  ])
  if (run.error) {throw run.error}
  if (due.error) {throw due.error}
  if (todayRuns.error) {throw todayRuns.error}
  const r = run.data
  const c = (r?.counts ?? {}) as {
    cleared?: Record<string, number>; soft_deleted?: Record<string, number>; hard_deleted?: Record<string, number>
    hard_delete_total?: number; hard_delete_remaining?: number
  }
  const y = (r?.youtube ?? {}) as { refreshed?: number; quota_used?: number; stopped?: string; skipped?: string }
  const sum = (o?: Record<string, number>) => Object.values(o ?? {}).reduce((a, b) => a + (Number(b) || 0), 0)
  const d = due.data as { creators: { count: number }; brands: { count: number }; partners?: { count: number } }
  const removedToday = (todayRuns.data ?? []).reduce((n, x) => n + sum((x.counts as { hard_deleted?: Record<string, number> } | null)?.hard_deleted), 0)
  // A counting-only run deletes nothing, so everything counted still waits.
  const waiting = r ? Number((r.mode === 'live' ? c.hard_delete_remaining : c.hard_delete_total) ?? 0) : 0
  return {
    mode: mode.label,
    last_run: r ? {
      id: r.id as string, trigger: r.trigger as string, started_at: r.started_at as string, live: r.mode === 'live',
      paused: !!r.paused, pause_reasons: (r.pause_reasons as string[] | null) ?? [], error: clip(r.error, 200),
      refreshed: typeof y.refreshed === 'number' ? y.refreshed : null, quota_used: typeof y.quota_used === 'number' ? y.quota_used : null,
      youtube_stopped: y.stopped ?? null, youtube_skipped: y.skipped ?? null,
      cleared: sum(c.cleared), soft_deleted: sum(c.soft_deleted), hard_deleted: sum(c.hard_deleted),
    } : null,
    youtube: { failing_days: YT_FAILING_AFTER_DAYS, failing_creators: failC, failing_brands: failB, not_found_pending: notFound, refresh_failing: apiErrors, unresolvable },
    due_soon: { days: RETENTION_DUE_SOON_DAYS, creators: d.creators.count, brands: d.brands.count, partners: d.partners?.count ?? 0 },
    carry_over: features.retentionCarryOver,
    deleted_backlog: r ? { waiting, removed_today: removedToday } : null,
  }
}

const OPEN_DEAL_STATUSES = ['replied', 'call_booked']
const SEND_ACTIONS = ['contacted', 'followed_up']

async function headCount(q: PromiseLike<{ count: number | null; error: unknown }>): Promise<number> {
  const { count, error } = await q
  if (error) {throw error}
  return count ?? 0
}

function nameFromContext(ctx: Record<string, unknown> | null): string | null {
  if (!ctx) {return null}
  return clip(ctx.lead_name, 120) ?? clip(ctx.from, 120)
}

export async function loadBriefingFacts(supabase: Supabase, date: string = karachiToday()): Promise<BriefingFacts> {
  const start = karachiDayStart(date)
  const end = karachiDayStart(addDays(date, 1))
  const s = start.toISOString()
  const e = end.toISOString()
  const now = new Date()
  const ytCutoff = ytDueCutoff(now).toISOString()
  const ytOverdue = new Date(now.getTime() - YT_CLEAR_DAYS * 24 * 3_600_000).toISOString()

  const [
    pendingRows, learningsNew, ytCreators, ytBrands, ytCreatorsOver, ytBrandsOver, deals, team, activity, activity7,
    creatorsAdded, brandsAdded, dbAdded, runs, lastRuns, dueCreators, dueBrands, cost, notableRows, retention,
  ] = await Promise.all([
    fetchAllRows<{ id: string; type: string; priority: string; agent: string; lead_type: string | null; lead_id: string | null; note: string | null; context: Record<string, unknown> | null; created_at: string; priority_rank: number | null }>(
      (from, to) => supabase.from('approvals').select('id, type, priority, agent, lead_type, lead_id, note, context, created_at, priority_rank')
        .eq('status', 'pending').order('priority_rank', { ascending: true }).order('created_at', { ascending: true }).range(from, to),
      5000,
    ),
    headCount(supabase.from('learnings').select('id', { count: 'exact', head: true }).eq('status', 'new')),
    headCount(supabase.from('outreach_creators').select('lead_id', { count: 'exact', head: true }).is('deleted_at', null).is('yt_cleared_at', null).lte('yt_fetched_at', ytCutoff)),
    headCount(supabase.from('outreach_brands').select('lead_id', { count: 'exact', head: true }).is('deleted_at', null).is('yt_cleared_at', null).lte('yt_fetched_at', ytCutoff)),
    headCount(supabase.from('outreach_creators').select('lead_id', { count: 'exact', head: true }).is('deleted_at', null).is('yt_cleared_at', null).lte('yt_fetched_at', ytOverdue)),
    headCount(supabase.from('outreach_brands').select('lead_id', { count: 'exact', head: true }).is('deleted_at', null).is('yt_cleared_at', null).lte('yt_fetched_at', ytOverdue)),
    supabase.from('outreach_brands').select('lead_id, company, status, owner_user_id, contact_name, follow_up_date, last_activity_at')
      .is('deleted_at', null).in('status', OPEN_DEAL_STATUSES)
      .order('follow_up_date', { ascending: true, nullsFirst: false }).limit(20),
    loadTeam(supabase),
    fetchAllRows<{ action: string; lead_type: string }>(
      (from, to) => supabase.from('outreach_activity').select('action, lead_type')
        .gte('created_at', s).lt('created_at', e).is('undone_at', null).in('lead_type', ['creator', 'brand']).range(from, to),
      20_000,
    ),
    fetchAllRows<{ action: string }>(
      (from, to) => supabase.from('outreach_activity').select('action')
        .gte('created_at', karachiDayStart(addDays(date, -6)).toISOString()).lt('created_at', e).is('undone_at', null)
        .in('lead_type', ['creator', 'brand']).in('action', [...SEND_ACTIONS, 'replied']).range(from, to),
      50_000,
    ),
    headCount(supabase.from('outreach_creators').select('lead_id', { count: 'exact', head: true }).is('deleted_at', null).gte('created_at', s).lt('created_at', e)),
    headCount(supabase.from('outreach_brands').select('lead_id', { count: 'exact', head: true }).is('deleted_at', null).gte('created_at', s).lt('created_at', e)),
    supabase.from('outreach_creator_db').select('lead_id').is('removed_at', null).gte('added_at', s).lt('added_at', e).limit(1000),
    supabase.from('agent_runs').select('agent, started_at, finished_at, status, error, counts, cost_usd').neq('agent', 'cuto')
      .gte('started_at', new Date(now.getTime() - 24 * 3_600_000).toISOString()).order('started_at', { ascending: false }).limit(200),
    supabase.from('agent_runs').select('agent, started_at').is('counts->>dry_run', null).neq('agent', 'cuto').order('started_at', { ascending: false }).limit(500),
    headCount(supabase.from('outreach_creators').select('lead_id', { count: 'exact', head: true }).is('deleted_at', null).eq('follow_up_date', addDays(date, 1))),
    headCount(supabase.from('outreach_brands').select('lead_id', { count: 'exact', head: true }).is('deleted_at', null).eq('follow_up_date', addDays(date, 1))),
    monthToDateCost(supabase, now),
    supabase.from('approvals').select('type, priority, lead_type, lead_id, note, context, created_at')
      .eq('agent', 'outreach').gte('created_at', s).lt('created_at', e).order('created_at', { ascending: true }).limit(500),
    loadRetentionFacts(supabase),
  ])
  for (const r of [deals, dbAdded, runs, lastRuns, notableRows]) {if (r.error) {throw r.error}}

  // Approvals waiting
  const byType: Record<string, number> = {}
  const byPriority: Record<string, number> = {}
  for (const a of pendingRows) {
    byType[a.type] = (byType[a.type] ?? 0) + 1
    byPriority[a.priority] = (byPriority[a.priority] ?? 0) + 1
  }
  const oldest = pendingRows.reduce<string | null>((m, a) => (!m || a.created_at < m ? a.created_at : m), null)

  // Today's numbers
  const count = (actions: string[]) => activity.filter((a) => actions.includes(a.action)).length
  const sent7 = activity7.filter((a) => SEND_ACTIONS.includes(a.action)).length
  const replies7 = activity7.filter((a) => a.action === 'replied').length

  const dbIds = (dbAdded.data ?? []).map((r) => r.lead_id as string)
  let withRates = 0
  if (dbIds.length) {
    const { data: rated, error } = await supabase.from('outreach_creator_rates').select('lead_id').in('lead_id', dbIds).limit(5000)
    if (error) {throw error}
    withRates = new Set((rated ?? []).map((r) => r.lead_id as string)).size
  }

  // Notable replies: one entry per sender Agent 5 queued items for today.
  const notableMap = new Map<string, BriefingFacts['notable'][number]>()
  for (const a of notableRows.data ?? []) {
    const ctx = (a.context ?? {}) as Record<string, unknown>
    const key = (a.lead_id as string | null) ?? String(ctx.from ?? '')
    if (!key) {continue}
    const n = notableMap.get(key) ?? {
      lead_type: a.lead_type as string | null, lead_id: a.lead_id as string | null, name: nameFromContext(ctx),
      from: clip(ctx.from, 160), categories: [], summary: null, items: [], urgent: false,
    }
    if (typeof ctx.category === 'string' && !n.categories.includes(ctx.category)) {n.categories.push(ctx.category)}
    // The status change / question note carries the classifier's summary.
    if (!n.summary && (a.type === 'status_change' || a.type === 'question' || a.type === 'opt_out')) {n.summary = clip(a.note)}
    n.items.push(a.type as string)
    if (a.priority === 'urgent' || a.priority === 'opt_out') {n.urgent = true}
    notableMap.set(key, n)
  }

  const names = new Map(team.map((t) => [t.user_id, t.display_name]))
  const lastRun: Record<string, string | null> = {}
  for (const r of lastRuns.data ?? []) {if (!lastRun[r.agent as string]) {lastRun[r.agent as string] = r.started_at as string}}

  // Dry runs count toward the month's cost (monthToDateCost) but are not the
  // agent running: left out of the runs and "has not run" checks.
  const runRows = (runs.data ?? []).filter((r) => (r.counts as Record<string, unknown> | null)?.dry_run !== true).map((r) => {
    const c = (r.counts ?? {}) as Record<string, unknown>
    const boxes = (c.mailboxes ?? {}) as Record<string, { error?: string }>
    return {
      agent: r.agent as string,
      started_at: r.started_at as string,
      finished_at: (r.finished_at as string | null) ?? null,
      status: r.status as string,
      error: clip(r.error, 200),
      read: typeof c.read === 'number' ? c.read : null,
      approvals_added: typeof c.approvals_added === 'number' ? c.approvals_added : null,
      errors: typeof c.errors === 'number' ? c.errors : null,
      error_causes: Object.fromEntries(Object.entries((c.error_causes ?? {}) as Record<string, unknown>).filter((e): e is [string, number] => typeof e[1] === 'number').slice(0, 10).map(([k, v]) => [k.slice(0, 100), v])),
      stuck_skipped: typeof c.stuck_skipped === 'number' ? c.stuck_skipped : 0,
      mailbox_errors: Object.entries(boxes).filter(([, v]) => v?.error).map(([box, v]) => `${box}: ${clip(v.error, 120)}`),
      cost_usd: Number(r.cost_usd) || 0,
    }
  })
  const briefingEmailsToday = (runs.data ?? [])
    .filter((r) => r.agent === 'briefing' && (r.started_at as string) >= s && (r.started_at as string) < e)
    .reduce((n, r) => n + (Number((r.counts as Record<string, unknown> | null)?.emails_sent) || 0), 0)
  const [seo, cuto, queue, away, shortlistVetting, topBrands, discovery] = await Promise.all([
    loadSeoFacts(supabase, now), loadCutoFacts(supabase, date),
    // Never breaks the briefing: left out on any error.
    queueSummary(supabase, now).catch((err) => { captureError(err, { where: 'loadBriefingFacts queue' }); return undefined }),
    awayBriefing(supabase, now).catch((err) => { captureError(err, { where: 'loadBriefingFacts away' }); return undefined }),
    openShortlistsMissingVetting(supabase).catch((err) => { captureError(err, { where: 'loadBriefingFacts shortlist vetting' }); return undefined }),
    date === karachiToday(now)
      ? briefingTopBrands(supabase).catch((err) => { captureError(err, { where: 'loadBriefingFacts top brands' }); return undefined })
      : Promise.resolve(undefined),
    briefingDiscovery(supabase, date, s, e).catch((err) => { captureError(err, { where: 'loadBriefingFacts discovery' }); return undefined }),
  ])

  return {
    date,
    day_start: s,
    day_end: e,
    generated_at: now.toISOString(),
    approvals: {
      pending: pendingRows.length,
      by_type: byType,
      by_priority: byPriority,
      oldest_pending_at: oldest,
      open_questions: byType.question ?? 0,
      items: pendingRows.slice(0, 25).map((a) => ({
        id: a.id, type: a.type, priority: a.priority, agent: a.agent, lead_type: a.lead_type, lead_id: a.lead_id,
        name: nameFromContext(a.context), note: clip(a.note), created_at: a.created_at,
      })),
    },
    learnings_new: learningsNew,
    ...(shortlistVetting ? { shortlist_vetting: shortlistVetting } : {}),
    youtube_due: { creators: ytCreators, brands: ytBrands, cutoff: ytCutoff, overdue_creators: ytCreatorsOver, overdue_brands: ytBrandsOver },
    deals: (deals.data ?? []).map((d) => ({
      lead_id: d.lead_id as string,
      company: (d.company as string | null) ?? null,
      status: d.status as string,
      owner: d.owner_user_id ? names.get(d.owner_user_id as string) ?? null : null,
      contact: (d.contact_name as string | null) ?? null,
      follow_up_date: (d.follow_up_date as string | null) ?? null,
      last_activity_at: (d.last_activity_at as string | null) ?? null,
    })),
    today: {
      creators_added: creatorsAdded,
      brands_added: brandsAdded,
      sent: count(SEND_ACTIONS),
      replies: count(['replied']),
      opt_outs: count(['opted_out']),
      bounces: count(['bounced']),
      not_interested: count(['not_interested']),
      database_creators_added: dbIds.length,
      database_creators_with_rates: withRates,
    },
    reply_rate_7d: { sent: sent7, replies: replies7, pct: sent7 > 0 ? Math.round((replies7 / sent7) * 1000) / 10 : null },
    notable: [...notableMap.values()].slice(0, 15),
    runs: runRows,
    last_run: lastRun,
    followups_due_tomorrow: { creators: dueCreators, brands: dueBrands },
    cost,
    briefing_emails_today: briefingEmailsToday,
    ...(queue ? { queue } : {}),
    ...(away && away.status !== 'off' ? { away } : {}),
    ...(retention ? { retention } : {}),
    ...(seo ? { seo } : {}),
    ...(cuto ? { cuto } : {}),
    ...(topBrands ? { top_brands: topBrands } : {}),
    ...(discovery ? { discovery } : {}),
  }
}

// Cuto's fetches and delivery reports of this day's briefing (agent_runs,
// counts.kind briefing_fetch / briefing_report) and the handover switch: the
// Railway briefing's 21:15 fallback sends unless delivery is confirmed.
// Never breaks the briefing: on any error it is left out, and the runner then
// sends the full briefing as before the handover.
async function loadCutoFacts(supabase: Supabase, date: string): Promise<CutoFacts | undefined> {
  try {
    const from = karachiDayStart(date).toISOString()
    const to = karachiDayStart(addDays(date, 1)).toISOString()
    const [handover, cutoRuns, sent] = await Promise.all([
      supabase.from('outreach_settings').select('value').eq('key', 'briefing_handover').maybeSingle(),
      // Fetches and delivery reports of this briefing_date.
      supabase.from('agent_runs').select('id, status, started_at, counts').eq('agent', 'cuto').in('counts->>kind', ['briefing_fetch', 'briefing_report'])
        .eq('counts->>briefing_date', date).order('started_at', { ascending: false }).limit(200),
      supabase.from('agent_runs').select('counts').eq('agent', 'briefing').eq('counts->>mode', 'briefing')
        .gte('started_at', from).lt('started_at', to).limit(100),
    ])
    if (handover.error) {throw handover.error}
    if (cutoRuns.error) {throw cutoRuns.error}
    if (sent.error) {throw sent.error}
    const { fetches, reports } = cutoRunRows(cutoRuns.data ?? [])
    const last = fetches.find((r) => r.status === 'ok') ?? fetches[0]
    return {
      handover_on: (handover.data?.value as { on?: unknown } | null)?.on === true,
      fetch_today: last ? { at: last.started_at, ok: last.status === 'ok' } : null,
      delivery: cutoDelivery(date, fetches, reports),
      briefing_sent_today: (sent.data ?? []).some((r) => (Number((r.counts as Record<string, unknown> | null)?.emails_sent) || 0) > 0),
    }
  } catch (err) {
    captureError(err, { where: 'loadCutoFacts' })
    return undefined
  }
}

const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10)

// Never breaks the briefing: before the SEO migration, or on any error, the
// line is left out.
async function loadSeoFacts(supabase: Supabase, now: Date): Promise<SeoBriefingFacts | undefined> {
  try {
    const version = await seoSchemaVersion(supabase)
    if (version < 1) {return undefined}
    const DAY = 86_400_000
    const t = now.getTime()
    const [cur, prev, waiting, drafts, seed] = await Promise.all([
      supabase.rpc('seo_gsc_totals', { p_from: isoDay(t - 9 * DAY), p_to: isoDay(t - 3 * DAY) }),
      supabase.rpc('seo_gsc_totals', { p_from: isoDay(t - 16 * DAY), p_to: isoDay(t - 10 * DAY) }),
      headCount(supabase.from('approvals').select('id', { count: 'exact', head: true }).eq('agent', 'seo').eq('status', 'pending')),
      headCount(supabase.from('blog_posts').select('id', { count: 'exact', head: true }).eq('status', 'pending_review')),
      supabase.from('seo_seeds').select('version, activated_at, created_at').eq('status', 'active').maybeSingle(),
    ])
    for (const r of [cur, prev, seed]) {if (r.error) {throw r.error}}
    const c = (cur.data ?? {}) as { clicks?: number; impressions?: number }
    const p = (prev.data ?? {}) as { clicks?: number; impressions?: number }
    const activated = seed.data ? (seed.data.activated_at ?? seed.data.created_at) as string : null
    // Its own guard: a failed issues read never hides the rest of the SEO line.
    const technical = version >= SEO_SCHEMA.technical
      ? await loadTechFacts(supabase).catch((err) => { captureError(err, { where: 'loadTechFacts' }); return undefined })
      : undefined
    return {
      ...(technical ? { technical } : {}),
      window_end: isoDay(t - 3 * DAY),
      clicks: { this_week: Number(c.clicks) || 0, last_week: Number(p.clicks) || 0 },
      impressions: { this_week: Number(c.impressions) || 0, last_week: Number(p.impressions) || 0 },
      waiting,
      drafts_waiting: drafts,
      seed: seed.data && activated ? { version: seed.data.version as number, age_days: daysBetween(activated, now), stale: seedIsStale(activated, now) } : null,
    }
  } catch (err) {
    captureError(err, { where: 'loadSeoFacts' })
    return undefined
  }
}

// Emails Agent 7 sent this Karachi day (counts.emails_sent of its runs): its
// mailbox has its own daily limit, enforced by the runner.
export async function briefingEmailsToday(supabase: Supabase, now = new Date()): Promise<number> {
  const day = karachiToday(now)
  const { data, error } = await supabase.from('agent_runs').select('counts')
    .eq('agent', 'briefing').gte('started_at', karachiDayStart(day).toISOString())
    .lt('started_at', karachiDayStart(addDays(day, 1)).toISOString()).limit(1000)
  if (error) {throw error}
  return (data ?? []).reduce((n, r) => n + (Number((r.counts as Record<string, unknown> | null)?.emails_sent) || 0), 0)
}

export interface BriefingAlert {
  id: string
  // unclassified: a reply Agent 5 could not classify (API budget used up)
  // and flagged for review at opt-out priority (type question).
  // seed_refused: the research job could not get a seed past /seed/validate
  // after its repair rounds and proposed nothing (docs/seo-research-prompt.md).
  // anthropic: an agent run failed on used-up Anthropic credit or a refused API key.
  kind: 'brand_reply' | 'opt_out' | 'unclassified' | 'seo_issue' | 'budget' | 'seed_refused' | 'anthropic'
  lead_type: string | null
  lead_id: string | null
  name: string | null
  from: string | null
  mailbox: string | null
  category: string | null
  note: string | null
  created_at: string
}

// New urgent brand-reply and opt-out items from Agent 5 since `since`.
// Creator items flagged urgent (legal, payment...) are not brand replies
// and are left out: they reach Faizan through the queue and the briefing.
export async function loadBriefingAlerts(supabase: Supabase, since: string, limit = 50): Promise<BriefingAlert[]> {
  const { data, error } = await supabase.from('approvals')
    .select('id, type, priority, lead_type, lead_id, note, context, created_at')
    .eq('agent', 'outreach').in('priority', ['urgent', 'opt_out']).gt('created_at', since)
    .order('created_at', { ascending: true }).limit(limit)
  if (error) {throw error}
  const out: BriefingAlert[] = []
  for (const a of data ?? []) {
    const optOut = a.priority === 'opt_out'
    const ctx = (a.context ?? {}) as Record<string, unknown>
    // Brand by the CRM lead type, else the sender role Agent 5 recorded.
    // Urgent alone is not a brand: an agency or a creator's manager is not.
    // Older items without sender_kind keep the old rule (urgent, no lead).
    const senderKind = typeof ctx.sender_kind === 'string' ? ctx.sender_kind : null
    const brand = senderKind === null && !a.lead_type ? a.priority === 'urgent' : isBrandItem(a.lead_type as string | null, senderKind)
    if (!optOut && !brand) {continue}
    out.push({
      id: a.id as string,
      kind: optOut ? (a.type === 'question' ? 'unclassified' : 'opt_out') : 'brand_reply',
      lead_type: (a.lead_type as string | null) ?? null,
      lead_id: (a.lead_id as string | null) ?? null,
      name: nameFromContext(ctx),
      from: clip(ctx.from, 160),
      mailbox: clip(ctx.mailbox, 160),
      category: clip(ctx.category, 40),
      note: clip(a.note),
      created_at: a.created_at as string,
    })
  }
  // Critical technical SEO issues (noindex, robots, canonical, pricing copy)
  // alert at once too. Never breaks the alerts: left out on any error.
  try {
    if ((await seoSchemaVersion(supabase)) >= SEO_SCHEMA.technical) {
      for (const t of await loadTechAlerts(supabase, since)) {
        out.push({
          id: t.id, kind: 'seo_issue', lead_type: null, lead_id: null, name: t.label, from: null, mailbox: null,
          category: t.type, note: clip(`${t.path}: ${t.summary}`), created_at: t.at,
        })
      }
    }
  } catch (err) {
    captureError(err, { where: 'loadBriefingAlerts seo issues' })
  }
  // Budget (cost ledger, schema 9): a lane or the shared cap at 90% or 100%,
  // once a month each. Crossings are recorded here too, so spend from runs
  // not on the ledger yet (Agent 5) alerts by its next alerts run.
  try {
    if (await costLedgerReady(supabase)) {
      const now = new Date()
      await syncCostAlerts(supabase, utcMonth(now), budgetStatus(await monthSpend(supabase, now, true)))
      for (const b of await costAlertsSince(supabase, new Date(since))) {
        const label = b.lane === 'shared' ? 'All agents' : LANE_LABELS[b.lane as Lane] ?? b.lane
        out.push({
          id: `budget:${b.month}:${b.lane}:${b.level}`, kind: 'budget', lead_type: null, lead_id: null, name: label, from: null, mailbox: null,
          category: String(b.level),
          note: `${label} at ${b.level}% of its monthly cap ($${b.spent_usd.toFixed(2)} of $${b.cap_usd})`,
          created_at: b.crossed_at,
        })
      }
    }
  } catch (err) {
    captureError(err, { where: 'loadBriefingAlerts budget' })
  }
  // A seed the research job gave up on: its run row (agent seo_research,
  // counts.kind seed_refused, counts.errors). Never breaks the alerts.
  try {
    const { data: runs, error: rErr } = await supabase.from('agent_runs')
      .select('id, counts, finished_at, started_at').eq('agent', 'seo_research').eq('counts->>kind', 'seed_refused')
      .is('counts->>dry_run', null).gt('started_at', since).order('started_at', { ascending: true }).limit(10)
    if (rErr) {throw rErr}
    for (const r of runs ?? []) {
      const c = (r.counts ?? {}) as Record<string, unknown>
      const errors = Array.isArray(c.errors) ? c.errors.filter((e): e is string => typeof e === 'string').map((e) => e.slice(0, 200)) : []
      out.push({
        id: `seed_refused:${String(r.id)}`, kind: 'seed_refused', lead_type: null, lead_id: null, name: 'SEO seed', from: null, mailbox: null,
        category: typeof c.rounds === 'number' ? String(c.rounds) : null,
        note: clip(errors.slice(0, 8).join(' | ') || 'No errors were recorded.', 1600),
        created_at: String(r.finished_at ?? r.started_at),
      })
    }
  } catch (err) {
    captureError(err, { where: 'loadBriefingAlerts seed refused' })
  }
  // Anthropic credit used up or the API key refused, in any agent's run
  // (dry runs included: the account is the same). One alert per agent and
  // problem in the window. Never breaks the alerts.
  try {
    const { data: runs, error: rErr } = await supabase.from('agent_runs')
      .select('id, agent, status, error, counts, finished_at, started_at')
      .in('status', ['error', 'partial']).gt('started_at', since).order('started_at', { ascending: true }).limit(200)
    if (rErr) {throw rErr}
    const seen = new Set<string>()
    for (const r of runs ?? []) {
      const problem = anthropicProblem(r.error as string | null, r.counts)
      if (!problem) {continue}
      const key = `${String(r.agent)}:${problem}`
      if (seen.has(key)) {continue}
      seen.add(key)
      out.push({
        id: `anthropic:${String(r.id)}`, kind: 'anthropic', lead_type: null, lead_id: null, name: String(r.agent), from: null, mailbox: null,
        category: problem, note: anthropicProblemNote(problem), created_at: String(r.finished_at ?? r.started_at),
      })
    }
  } catch (err) {
    captureError(err, { where: 'loadBriefingAlerts anthropic' })
  }
  return out.sort((a, b) => a.created_at.localeCompare(b.created_at))
}
