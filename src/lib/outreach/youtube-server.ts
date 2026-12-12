import { createServerSupabase } from '@/lib/db'
import type { OutreachFeatures } from '@/lib/outreach/schema'
import type { LeadFilters } from '@/lib/outreach/server'
import { RETENTION_DUE_SOON_DAYS, hideStaleYouTube, ytMetrics, type YtChannelRaw, type YtMetrics } from '@/lib/outreach/youtube'

type Supabase = ReturnType<typeof createServerSupabase>

// Filters that need schema 16: yt_hidden=1 (plain column filter) and
// retention_due=1 (ids from outreach_retention_due_soon()).
export async function applyRetentionFilters(supabase: Supabase, leadType: 'creator' | 'brand', f: LeadFilters, features: OutreachFeatures): Promise<void> {
  if (!features.youtubeRefresh) {
    f.ytHidden = false
    f.retentionDue = false
    return
  }
  if (f.retentionDue) {
    const { data, error } = await supabase.rpc('outreach_retention_due_soon', { p_days: RETENTION_DUE_SOON_DAYS })
    if (error) {throw error}
    const d = data as { creators: { ids: string[] }; brands: { ids: string[] } }
    f.onlyIds = leadType === 'creator' ? d.creators.ids : d.brands.ids
  }
}

export interface YtRowInfo {
  yt_hidden?: boolean
  yt_metrics?: YtMetrics | null
  yt_status?: { last_ok_at: string | null; not_found_days: number; last_error: string | null } | null
}

// Lead rows as shown: metrics calculated from the stored raw videos (never
// stored), the table's Avg views / Eng % filled from them when the row has
// none, and YouTube fields hidden once stale. Display only.
export async function withYouTube<T extends { lead_id: string; yt_fetched_at?: string | null; yt_cleared_at?: string | null; extra?: Record<string, unknown> | null }>(
  supabase: Supabase, leadType: 'creator' | 'brand', rows: T[], features: OutreachFeatures,
): Promise<(T & YtRowInfo)[]> {
  if (!features.youtubeRefresh || rows.length === 0) {return rows}
  const { data, error } = await supabase.from('outreach_yt_state')
    .select('lead_id, raw, last_ok_at, not_found_days, last_error')
    .eq('lead_type', leadType).in('lead_id', rows.map((r) => r.lead_id))
  if (error) {throw error}
  const states = new Map((data ?? []).map((s) => [s.lead_id as string, s]))
  const now = new Date()
  return rows.map((row) => {
    const s = states.get(row.lead_id)
    let out: T & YtRowInfo = { ...row }
    if (s) {
      out.yt_status = { last_ok_at: (s.last_ok_at as string | null) ?? null, not_found_days: Number(s.not_found_days) || 0, last_error: (s.last_error as string | null) ?? null }
      if (leadType === 'creator' && s.raw) {
        const m = ytMetrics(s.raw as YtChannelRaw, now)
        out.yt_metrics = m
        const r = out as unknown as Record<string, unknown>
        if (m && (r.avg_views === null || r.avg_views === undefined) && m.median_views_last10 !== null) {r.avg_views = m.median_views_last10}
        if (m && (r.engagement_pct === null || r.engagement_pct === undefined) && m.engagement_pct !== null) {r.engagement_pct = m.engagement_pct}
      }
    }
    out = hideStaleYouTube(out, leadType, now)
    return out
  })
}
