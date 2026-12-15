import { randomUUID } from 'node:crypto'
import { createServerSupabase } from '@/lib/db'
import { captureMessage } from '@/lib/error-tracking'
import { isMissingSchema, outreachSchemaVersion } from '@/lib/outreach/schema'
import {
  RETENTION_MAX_CLEAR, RETENTION_MAX_DELETE, YOUTUBE_SOURCE_FIELDS, YT_IDENTIFIER_FIELDS, YT_REFETCHED_FIELDS,
} from '@/lib/outreach/youtube'
export { RETENTION_DUE_SOON_DAYS } from '@/lib/outreach/youtube'
import { dueYouTubeLeads, refreshYouTube, simulateNotFound, type RefreshSummary } from '@/lib/outreach/youtube-refresh'
import { YT_HOURLY_TIME_MS } from '@/lib/outreach/youtube'

type Supabase = ReturnType<typeof createServerSupabase>

// Outreach data retention, run daily from /api/cron/daily-summary (never a
// second Vercel cron; the hourly YouTube refresh, runHourlyRefresh(), is
// called by an external scheduler). Since supabase/outreach_youtube_refresh_migration.sql
// and supabase/outreach_field_sources_migration.sql (schema 17) the rules are:
// - Only fields tagged youtube_api (field_sources) are refreshed or cleared;
//   web / browser and manual (typed) fields are kept.
// - YouTube data is REFRESHED from the API (youtube-refresh.ts) from 14 days.
//   No good refresh for 25 days: urgent briefing line. A youtube_api field
//   fetched 30+ days ago is cleared (never the lead; the channel / video URL
//   stays, so the next good refresh fills it again). Everything youtube_api
//   is cleared after 3 separate "not found / private" days; errors never
//   count.
// - Manual data (email, notes, status, tags, owner, contact history,
//   Database, rates, partners, brand contacts, anything typed) is never
//   changed.
// - 12 months without contact: soft delete. Hard delete only for rows
//   soft-deleted 30+ days ago.
// - 12 months without contact: partners too (except active / paused).
// - Caps: up to 1,000 YouTube field clears per run, oldest first, never a
//   pause (clears only empty API fields, which refill). Hard deletes: the
//   oldest 100 per run, the rest the next day, never a pause (schema 20,
//   outreach_retention_backlog_migration.sql). 12-month soft deletes: over
//   100, the cron soft-deletes nothing and reports "paused, needs review";
//   that pause holds back only the soft deletes (clears and hard deletes
//   still run; the hourly refresh is separate). The manual run works
//   through all three in steps.
// - Every change is a row in outreach_retention_log; every run a row in
//   outreach_retention_runs.
// - Live only when OUTREACH_RETENTION_LIVE=1 AND the switch on the Team page
//   is on (outreach_settings.retention_switch). The cron stays counting-only
//   until a super admin has done the first manual run.
// The SQL is the source of truth; these mirror its constants. Change both.

export const RETENTION_NO_CONTACT_MONTHS = 12 // lead soft-deleted after this long with no contact
export const RETENTION_SOFT_DELETED_DAYS = 30 // soft-deleted lead / removed contact deleted for good
export const RETENTION_MANUAL_MAX_ROUNDS = 40 // manual run: up to 40 steps (1,000 clears, 100 soft, 100 hard deletes each)
export const RETENTION_BACKUP_MAX_AGE_HOURS = 24

export const RETENTION_SETTING_KEYS = {
  switch: 'retention_switch',
  firstManual: 'retention_first_manual_at',
  backupCreators: 'retention_backup_creators_at',
  backupBrands: 'retention_backup_brands_at',
  rulesStart: 'youtube_rules_started_at', // set by the schema 17 migration: existing data counts its 25 / 30 days from here
} as const

// The fields a clear can empty: only these, only when tagged youtube_api and
// not typed (outreach_yt_clear_fields() in outreach_field_sources_migration.sql).
export const RETENTION_YOUTUBE_FIELDS = {
  creators: [...YOUTUBE_SOURCE_FIELDS.creator],
  brands: [...YOUTUBE_SOURCE_FIELDS.brand],
  refetched: 'creators: ' + YT_REFETCHED_FIELDS.creator.join(', ') + '; brands: ' + YT_REFETCHED_FIELDS.brand.join(', ') + ' (the rest are never re-fetched and clear at 30 days)',
  kept_at_30_days: YT_IDENTIFIER_FIELDS.join(', ') + ' (cleared only after 3 not-found days)',
  never_touched: 'web / browser and typed values, email, socials, notes, status, tags, owner, list, contact history, Creator / Client Database, rates, partners, brand contacts',
}

export interface RetentionMode {
  env_live: boolean
  switch_on: boolean
  live: boolean // env AND switch
  first_manual_at: string | null
  cron_live: boolean // live AND the first manual run is done
  backup: { creators: string | null; brands: string | null }
  rules_started_at: string | null
  label: 'counting only' | 'live' | 'live after the first manual run'
}

export function retentionEnvLive(): boolean {
  return process.env.OUTREACH_RETENTION_LIVE === '1'
}

export async function loadRetentionMode(supabase: Supabase): Promise<RetentionMode> {
  const { data } = await supabase.from('outreach_settings').select('key, value').in('key', Object.values(RETENTION_SETTING_KEYS))
  const v = new Map((data ?? []).map((r) => [r.key as string, r.value as unknown]))
  const str = (k: string) => (typeof v.get(k) === 'string' ? (v.get(k) as string) : null)
  const env_live = retentionEnvLive()
  const switch_on = v.get(RETENTION_SETTING_KEYS.switch) === true
  const live = env_live && switch_on
  const first_manual_at = str(RETENTION_SETTING_KEYS.firstManual)
  const cron_live = live && !!first_manual_at
  return {
    env_live, switch_on, live, first_manual_at, cron_live,
    backup: { creators: str(RETENTION_SETTING_KEYS.backupCreators), brands: str(RETENTION_SETTING_KEYS.backupBrands) },
    rules_started_at: str(RETENTION_SETTING_KEYS.rulesStart),
    label: cron_live ? 'live' : live ? 'live after the first manual run' : 'counting only',
  }
}

export async function setRetentionSetting(supabase: Supabase, key: string, value: unknown, userId: string | null) {
  const { error } = await supabase.from('outreach_settings').upsert({ key, value, updated_by: userId, updated_at: new Date().toISOString() })
  if (error) {throw error}
}

export function backupIsFresh(mode: RetentionMode, now: Date = new Date()): boolean {
  const ok = (iso: string | null) => !!iso && now.getTime() - Date.parse(iso) <= RETENTION_BACKUP_MAX_AGE_HOURS * 3_600_000
  return ok(mode.backup.creators) && ok(mode.backup.brands)
}

// outreach_retention() result (schema 17).
export interface RetentionCounts {
  dry_run: boolean
  mode: 'cron' | 'manual' | 'test'
  paused: boolean
  pause_reasons: string[]
  caps: { clear: number; delete: number }
  cleared: { creators: number; brands: number; not_found: number; stale_30_days: number }
  clear_total: number
  clear_remaining: number
  soft_deleted: { creators: number; brands: number; partners: number }
  soft_delete_total: number
  soft_delete_remaining: number
  hard_deleted: { creators: number; brands: number; contacts: number; partners: number }
  hard_delete_total: number
  hard_delete_remaining: number
  kept_needs_review: { creators_in_database: number; creators_partner_linked: number; brands_in_database: number }
  key_hashes_expired: number
  dnc_entries_kept: number
  activity_unlinked?: number
  key_hashes_written?: number
  backlog?: Record<string, unknown>
}

async function retentionRpc(supabase: Supabase, args: Record<string, unknown>): Promise<RetentionCounts> {
  const { data, error } = await supabase.rpc('outreach_retention', {
    p_max_clear: RETENTION_MAX_CLEAR, p_max_delete: RETENTION_MAX_DELETE, ...args,
  })
  if (error) {throw error}
  return data as RetentionCounts
}

// The SQL rules only, as a dry run (no run row, no API call): the manual
// run compares the backlog the super admin confirmed with this.
export async function retentionDryCounts(supabase: Supabase): Promise<RetentionCounts> {
  return retentionRpc(supabase, { p_dry_run: true, p_mode: 'cron' })
}

// Rows per table, for the manual run's before / after.
export async function retentionTableCounts(supabase: Supabase): Promise<Record<string, number>> {
  const head = async (table: string, col?: string, isNull?: boolean) => {
    let q = supabase.from(table).select('*', { count: 'exact', head: true })
    if (col) {q = isNull ? q.is(col, null) : q.not(col, 'is', null)}
    const { count, error } = await q
    if (error) {throw error}
    return count ?? 0
  }
  const [ca, cd, cc, ba, bd, bc, xa, xr, pa, pd, log] = await Promise.all([
    head('outreach_creators', 'deleted_at', true),
    head('outreach_creators', 'deleted_at', false),
    head('outreach_creators', 'yt_cleared_at', false),
    head('outreach_brands', 'deleted_at', true),
    head('outreach_brands', 'deleted_at', false),
    head('outreach_brands', 'yt_cleared_at', false),
    head('outreach_brand_contacts', 'deleted_at', true),
    head('outreach_brand_contacts', 'deleted_at', false),
    head('outreach_partners', 'deleted_at', true),
    head('outreach_partners', 'deleted_at', false),
    head('outreach_retention_log'),
  ])
  return {
    creators: ca, creators_soft_deleted: cd, creators_youtube_cleared: cc,
    brands: ba, brands_soft_deleted: bd, brands_youtube_cleared: bc,
    contacts: xa, contacts_removed: xr, partners: pa, partners_deleted: pd, retention_log_rows: log,
  }
}

function addCounts(a: RetentionCounts, b: RetentionCounts): RetentionCounts {
  return {
    ...b,
    cleared: {
      creators: a.cleared.creators + b.cleared.creators, brands: a.cleared.brands + b.cleared.brands,
      not_found: a.cleared.not_found + b.cleared.not_found, stale_30_days: a.cleared.stale_30_days + b.cleared.stale_30_days,
    },
    clear_total: a.clear_total,
    soft_delete_total: a.soft_delete_total,
    soft_deleted: {
      creators: a.soft_deleted.creators + b.soft_deleted.creators, brands: a.soft_deleted.brands + b.soft_deleted.brands,
      partners: (a.soft_deleted.partners ?? 0) + (b.soft_deleted.partners ?? 0),
    },
    hard_deleted: {
      creators: a.hard_deleted.creators + b.hard_deleted.creators, brands: a.hard_deleted.brands + b.hard_deleted.brands,
      contacts: a.hard_deleted.contacts + b.hard_deleted.contacts, partners: a.hard_deleted.partners + b.hard_deleted.partners,
    },
    hard_delete_total: a.hard_delete_total,
    activity_unlinked: (a.activity_unlinked ?? 0) + (b.activity_unlinked ?? 0),
    key_hashes_written: (a.key_hashes_written ?? 0) + (b.key_hashes_written ?? 0),
  }
}

export type RetentionTrigger = 'cron' | 'manual' | 'dry' | 'test'

export interface RetentionRunResult {
  run_id: string | null
  trigger: RetentionTrigger
  live: boolean
  mode: RetentionMode
  youtube: RefreshSummary | { skipped: 'counting' | 'not_requested'; due_creators?: number; due_brands?: number } | { simulated_not_found_days: number }
  retention: RetentionCounts
  rounds: number
  before?: Record<string, number>
  after?: Record<string, number>
}

export type RetentionOutcome =
  | { ok: true; result: RetentionRunResult }
  | { ok: false; reason: 'needs_migration' | 'failed'; error?: unknown }

export interface RetentionOptions {
  trigger: RetentionTrigger
  startedBy?: string | null
  youtube?: boolean // dry runs: call the YouTube API (quota) to show what the refresh would do
  testLeads?: { lead_type: 'creator' | 'brand'; lead_id: string }[]
  testPartnerIds?: string[]
  testNotFoundDays?: number
  testNowOffsetDays?: number
  timeMs?: number
}

// One run. `cron`: live only when cron_live, else counting only (no API
// calls, no writes). `manual`: the caller (route) checked the switch, the
// backup and the confirmation; clears, soft deletes and hard deletes go in
// steps (1,000 / 100 / 100) until done.
// `dry`: counts, writes nothing (API calls only with youtube: true). `test`:
// the given outreach-check leads only.
export async function runRetentionJob(supabase: Supabase, opts: RetentionOptions): Promise<RetentionOutcome> {
  if ((await outreachSchemaVersion(supabase)) < 17) {return { ok: false, reason: 'needs_migration' }}
  const mode = await loadRetentionMode(supabase)
  const live = opts.trigger === 'test' ? true : opts.trigger === 'manual' ? mode.live : opts.trigger === 'cron' ? mode.cron_live : false
  const runId = randomUUID()
  const now = new Date()
  // A dry run without the YouTube API (the Team page card, the briefing's
  // --retention) spends nothing and changes nothing: no run row.
  const record = opts.trigger !== 'dry' || !!opts.youtube

  if (record) {
    const { error: insErr } = await supabase.from('outreach_retention_runs').insert({
      id: runId, trigger: opts.trigger, mode: live ? 'live' : 'counting', started_by: opts.startedBy ?? null,
    })
    if (insErr) {return { ok: false, reason: isMissingSchema(insErr) ? 'needs_migration' : 'failed', error: insErr }}
  }

  try {
    const before = opts.trigger === 'manual' ? await retentionTableCounts(supabase) : undefined

    let youtube: RetentionRunResult['youtube']
    if (opts.trigger === 'test') {
      const days = Math.max(0, Math.min(opts.testNotFoundDays ?? 0, 5))
      // Karachi days ending at today + the test's day offset.
      const end = now.getTime() + (opts.testNowOffsetDays ?? 0) * 86_400_000
      const dayList = Array.from({ length: days }, (_, i) => new Date(end - (days - 1 - i) * 86_400_000 + 5 * 3_600_000).toISOString().slice(0, 10))
      if (days && opts.testLeads?.length) {await simulateNotFound(supabase, runId, opts.testLeads, dayList)}
      youtube = { simulated_not_found_days: days }
    } else if (live) {
      youtube = await refreshYouTube(supabase, { dryRun: false, runId, timeMs: opts.timeMs })
    } else if (opts.trigger === 'dry' && opts.youtube) {
      youtube = await refreshYouTube(supabase, { dryRun: true, runId, timeMs: opts.timeMs })
    } else {
      const due = await dueYouTubeLeads(supabase, now)
      youtube = {
        skipped: opts.trigger === 'dry' ? 'not_requested' : 'counting',
        due_creators: due.filter((d) => d.lead_type === 'creator').length,
        due_brands: due.filter((d) => d.lead_type === 'brand').length,
      }
    }

    let retention: RetentionCounts
    let rounds = 1
    if (opts.trigger === 'test') {
      retention = await retentionRpc(supabase, {
        p_dry_run: false, p_run_id: runId, p_mode: 'test', p_lead_ids: [...(opts.testLeads ?? []).map((l) => l.lead_id), ...(opts.testPartnerIds ?? [])],
        p_now: new Date(now.getTime() + (opts.testNowOffsetDays ?? 0) * 86_400_000).toISOString(),
      })
    } else if (!live) {
      retention = await retentionRpc(supabase, { p_dry_run: true, p_run_id: runId, p_mode: 'cron' })
    } else if (opts.trigger === 'cron') {
      retention = await retentionRpc(supabase, { p_dry_run: false, p_run_id: runId, p_mode: 'cron' })
    } else {
      retention = await retentionRpc(supabase, { p_dry_run: false, p_run_id: runId, p_mode: 'manual' })
      const left = (r: RetentionCounts) => r.clear_remaining + r.soft_delete_remaining + r.hard_delete_remaining
      // Stop well inside the route's 60 s; the next manual run carries on.
      const until = Date.now() + 40_000
      while (!retention.paused && left(retention) > 0 && rounds < RETENTION_MANUAL_MAX_ROUNDS && Date.now() < until) {
        const next = await retentionRpc(supabase, { p_dry_run: false, p_run_id: runId, p_mode: 'manual' })
        retention = addCounts(retention, next)
        rounds++
      }
    }

    const after = opts.trigger === 'manual' ? await retentionTableCounts(supabase) : undefined
    if (opts.trigger === 'manual' && live && !mode.first_manual_at) {
      await setRetentionSetting(supabase, RETENTION_SETTING_KEYS.firstManual, new Date().toISOString(), opts.startedBy ?? null)
    }

    const { backlog: _backlog, ...stored } = retention
    if (record) {await supabase.from('outreach_retention_runs').update({
      paused: retention.paused, pause_reasons: retention.pause_reasons ?? [], counts: stored, youtube,
      before_counts: before ?? null, after_counts: after ?? null, finished_at: new Date().toISOString(),
    }).eq('id', runId)}

    if (retention.paused && opts.trigger === 'cron' && live) {
      captureMessage(`Outreach retention paused, needs review: ${retention.pause_reasons.join('; ')}`, 'warning', {
        route: 'GET /api/cron/daily-summary', step: 'outreach_retention', run_id: runId,
      })
    }
    return { ok: true, result: { run_id: record ? runId : null, trigger: opts.trigger, live, mode, youtube, retention, rounds, before, after } }
  } catch (error) {
    if (record) {await supabase.from('outreach_retention_runs').update({
      error: error instanceof Error ? error.message.slice(0, 500) : 'failed', finished_at: new Date().toISOString(),
    }).eq('id', runId)}
    return { ok: false, reason: isMissingSchema(error as { code?: string }) ? 'needs_migration' : 'failed', error }
  }
}

// The hourly YouTube refresh (GET /api/cron/youtube-refresh, schema 19).
// Same gate as the daily cron: live only when cron_live; otherwise it does
// nothing (no API call, no row). Nothing due: no row either. Otherwise one
// outreach_retention_runs row (trigger 'refresh'). The 2,000-unit daily cap
// is shared with every other run (refreshYouTube()). A refresh run started
// in the last 2 minutes and not finished yet: this call does nothing
// ('already_running'), so a retried or doubled call can't overshoot the cap.
export type HourlyRefreshOutcome =
  | { ok: true; ran: false; reason: 'counting' | 'nothing_due' | 'already_running'; due?: number }
  | { ok: true; ran: true; run_id: string; youtube: RefreshSummary }
  | { ok: false; reason: 'needs_migration' | 'failed'; error?: unknown }

// Time budget of one hourly run: YT_HOURLY_TIME_MS env var (ms), else the
// default; kept between 5 s and 50 s so the run ends inside the route's 60 s.
export function hourlyRefreshTimeMs(raw = process.env.YT_HOURLY_TIME_MS): number {
  const n = Number(raw)
  if (!raw || !Number.isFinite(n)) {return YT_HOURLY_TIME_MS}
  return Math.min(50_000, Math.max(5_000, Math.round(n)))
}

export async function runHourlyRefresh(supabase: Supabase): Promise<HourlyRefreshOutcome> {
  if ((await outreachSchemaVersion(supabase)) < 19) {return { ok: false, reason: 'needs_migration' }}
  const mode = await loadRetentionMode(supabase)
  if (!mode.cron_live) {return { ok: true, ran: false, reason: 'counting' }}
  const now = new Date()
  const { data: running, error: runErr } = await supabase.from('outreach_retention_runs').select('id')
    .eq('trigger', 'refresh').is('finished_at', null).gte('started_at', new Date(now.getTime() - 120_000).toISOString()).limit(1)
  if (runErr) {return { ok: false, reason: 'failed', error: runErr }}
  if (running && running.length > 0) {return { ok: true, ran: false, reason: 'already_running' }}
  const due = await dueYouTubeLeads(supabase, now)
  if (due.length === 0) {return { ok: true, ran: false, reason: 'nothing_due', due: 0 }}

  const runId = randomUUID()
  const { error: insErr } = await supabase.from('outreach_retention_runs').insert({ id: runId, trigger: 'refresh', mode: 'live' })
  if (insErr) {return { ok: false, reason: isMissingSchema(insErr) ? 'needs_migration' : 'failed', error: insErr }}
  try {
    const youtube = await refreshYouTube(supabase, { dryRun: false, runId, timeMs: hourlyRefreshTimeMs(), now, due })
    await supabase.from('outreach_retention_runs').update({ youtube, finished_at: new Date().toISOString() }).eq('id', runId)
    return { ok: true, ran: true, run_id: runId, youtube }
  } catch (error) {
    await supabase.from('outreach_retention_runs').update({
      error: error instanceof Error ? error.message.slice(0, 500) : 'failed', finished_at: new Date().toISOString(),
    }).eq('id', runId)
    return { ok: false, reason: 'failed', error }
  }
}

// One line for logs.
export function retentionSummary(r: RetentionRunResult): string {
  const c = r.retention
  const y = r.youtube as Partial<RefreshSummary> & { skipped?: string }
  return [
    `${r.trigger}, ${r.live ? 'live' : 'counting only'}${c.paused ? `, PAUSED (${c.pause_reasons.join('; ')})` : ''}`,
    y.skipped ? `YouTube refresh ${y.skipped}` : `YouTube refreshed ${y.refreshed ?? 0}, not found ${y.not_found ?? 0}, errors ${y.errors ?? 0}, quota ${y.quota_used ?? 0}`,
    `cleared ${c.cleared.creators + c.cleared.brands} (not found ${c.cleared.not_found}, 30 days ${c.cleared.stale_30_days})`,
    `soft-deleted at ${RETENTION_NO_CONTACT_MONTHS} months ${c.soft_deleted.creators + c.soft_deleted.brands + (c.soft_deleted.partners ?? 0)}`,
    `hard-deleted ${c.hard_deleted.creators + c.hard_deleted.brands + c.hard_deleted.contacts + c.hard_deleted.partners} of ${c.hard_delete_total}`,
  ].join('; ')
}

// Before schema 16: the old function, always a dry run (the kill switch
// lives in the new schema, so nothing is ever live before it).
export async function legacyRetentionDryRun(supabase: Supabase): Promise<{ ok: true; counts: unknown } | { ok: false; error: unknown }> {
  const { data, error } = await supabase.rpc('outreach_retention', { p_dry_run: true })
  return error ? { ok: false, error } : { ok: true, counts: data }
}
