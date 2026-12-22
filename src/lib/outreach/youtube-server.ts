import { createServerSupabase } from '@/lib/db'
import type { OutreachFeatures } from '@/lib/outreach/schema'
import type { LeadFilters } from '@/lib/outreach/server'
import {
  RETENTION_DUE_SOON_DAYS, resolveFieldSources, ytFailingCutoff, ytMetrics, ytNothingToLookUp, YT_NOTHING_TO_LOOK_UP,
  type FieldSource, type FieldSources, type YtChannelRaw, type YtDueState, type YtMetrics,
} from '@/lib/outreach/youtube'

type Supabase = ReturnType<typeof createServerSupabase>

// When the schema 17 rules started (outreach_settings.youtube_rules_started_at):
// data already in the CRM counts its 25 / 30 days from then.
export async function youtubeRulesStart(supabase: Supabase): Promise<Date | null> {
  const { data } = await supabase.from('outreach_settings').select('value').eq('key', 'youtube_rules_started_at').maybeSingle()
  const v = data?.value
  return typeof v === 'string' && Number.isFinite(Date.parse(v)) ? new Date(v) : null
}

// Brands recorded as "nothing to look up" (no example video) whose link still
// gives no video id: left out of "YouTube refresh failing" (count and
// filter). The briefing lists them under "can't check" instead.
export async function ytNothingToLookUpBrandIds(supabase: Supabase): Promise<string[]> {
  const { data, error } = await supabase.from('outreach_yt_state').select('lead_id, target_id, last_ok_at, last_checked_on, not_found_days, last_error, cleared_reason')
    .eq('lead_type', 'brand').eq('last_error', YT_NOTHING_TO_LOOK_UP).is('target_id', null).limit(5000)
  if (error) {throw error}
  const states = new Map((data ?? []).map((s) => [s.lead_id as string, s as YtDueState]))
  if (states.size === 0) {return []}
  const out: string[] = []
  const ids = [...states.keys()]
  for (let i = 0; i < ids.length; i += 200) {
    const { data: brands, error: bErr } = await supabase.from('outreach_brands').select('lead_id, extra').in('lead_id', ids.slice(i, i + 200))
    if (bErr) {throw bErr}
    for (const b of brands ?? []) {
      const v = (b.extra as Record<string, unknown> | null)?.example_video_url
      if (ytNothingToLookUp('brand', typeof v === 'string' ? v : null, states.get(b.lead_id as string))) {out.push(b.lead_id as string)}
    }
  }
  return out.sort()
}

// Filters and the source table that need schema 17: yt_failing=1 (no good
// refresh for 25+ days, brands with nothing to look up left out),
// retention_due=1 (ids from
// outreach_retention_due_soon()) and the creators view with the calculated
// metrics (sorting on Avg views / Eng % / views-to-subs).
export async function applyRetentionFilters(supabase: Supabase, leadType: 'creator' | 'brand', f: LeadFilters, features: OutreachFeatures): Promise<void> {
  if (!features.youtubeRefresh) {
    f.ytFailing = false
    f.retentionDue = false
    f.useView = false
    return
  }
  f.useView = true
  if (f.ytFailing) {
    const cutoff = ytFailingCutoff(new Date(), await youtubeRulesStart(supabase))
    f.ytFailingBefore = cutoff ? cutoff.toISOString() : null
    if (cutoff && leadType === 'brand') {f.ytFailingExclude = await ytNothingToLookUpBrandIds(supabase)}
  }
  if (f.retentionDue) {
    const { data, error } = await supabase.rpc('outreach_retention_due_soon', { p_days: RETENTION_DUE_SOON_DAYS })
    if (error) {throw error}
    const d = data as { creators: { ids: string[] }; brands: { ids: string[] } }
    f.onlyIds = leadType === 'creator' ? d.creators.ids : d.brands.ids
  }
}

export interface YtRowInfo {
  yt_metrics?: YtMetrics | null
  yt_status?: { last_ok_at: string | null; not_found_days: number; last_error: string | null; cleared_reason: string | null } | null
}

// Lead rows as shown: metrics calculated from the stored raw videos (never
// stored) and the table's Avg views / Eng % filled from them when the row
// has none (a typed value wins). Display only; nothing is hidden: stale API
// data is cleared by the retention job at 30 days instead.
export async function withYouTube<T extends { lead_id: string; extra?: Record<string, unknown> | null }>(
  supabase: Supabase, leadType: 'creator' | 'brand', rows: T[], features: OutreachFeatures,
): Promise<(T & YtRowInfo)[]> {
  if (!features.youtubeRefresh || rows.length === 0) {return rows}
  const { data, error } = await supabase.from('outreach_yt_state')
    .select('lead_id, raw, last_ok_at, not_found_days, last_error, cleared_reason')
    .eq('lead_type', leadType).in('lead_id', rows.map((r) => r.lead_id))
  if (error) {throw error}
  const states = new Map((data ?? []).map((s) => [s.lead_id as string, s]))
  const now = new Date()
  return rows.map((row) => {
    const s = states.get(row.lead_id)
    const out: T & YtRowInfo = { ...row }
    if (s) {
      out.yt_status = {
        last_ok_at: (s.last_ok_at as string | null) ?? null, not_found_days: Number(s.not_found_days) || 0,
        last_error: (s.last_error as string | null) ?? null, cleared_reason: (s.cleared_reason as string | null) ?? null,
      }
      if (leadType === 'creator' && s.raw) {
        const m = ytMetrics(s.raw as YtChannelRaw, now)
        out.yt_metrics = m
        const r = out as unknown as Record<string, unknown>
        if (m && (r.avg_views === null || r.avg_views === undefined) && m.median_views_last10 !== null) {r.avg_views = m.median_views_last10}
        if (m && (r.engagement_pct === null || r.engagement_pct === undefined) && m.engagement_pct !== null) {r.engagement_pct = m.engagement_pct}
      }
    }
    return out
  })
}

// Where each field of one lead came from: youtube_api / web / manual
// (typed: named by a not-undone `edited` activity row).
export async function leadFieldSources(
  supabase: Supabase, leadType: 'creator' | 'brand', row: Record<string, unknown>, features: OutreachFeatures,
): Promise<Record<string, FieldSource> | null> {
  if (!features.youtubeRefresh) {return null}
  const { data, error } = await supabase.from('outreach_activity').select('changes')
    .eq('lead_type', leadType).eq('lead_id', String(row.lead_id)).eq('action', 'edited').is('undone_at', null).limit(1000)
  if (error) {throw error}
  const typed = new Set<string>()
  for (const a of data ?? []) {
    if (!a.changes || typeof a.changes !== 'object') {continue}
    const changes = a.changes as Record<string, unknown>
    Object.keys(changes).forEach((k) => typed.add(k))
    // An edit of extra is one 'extra' change with the whole old / new object:
    // each key it changed counts as typed (mirrors outreach_typed_fields()).
    const ex = changes.extra as { old?: Record<string, unknown> | null; new?: Record<string, unknown> | null } | undefined
    if (ex?.new && typeof ex.new === 'object') {
      for (const [k, v] of Object.entries(ex.new)) {
        if (JSON.stringify(ex.old?.[k]) !== JSON.stringify(v)) {typed.add(`extra.${k}`)}
      }
    }
  }
  return resolveFieldSources(row, row.field_sources as FieldSources | null, [...typed])
}
