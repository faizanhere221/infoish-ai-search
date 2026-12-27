import { createServerSupabase } from '@/lib/db'
import { karachiToday } from '@/lib/outreach/rules'
import { outreachFeatures } from '@/lib/outreach/schema'
import {
  shortlistEligible, shortlistExclusionText, vettingSummary, type VettingRow, type VettingSummary,
} from '@/lib/outreach/vetting'

type Supabase = ReturnType<typeof createServerSupabase>

// Server side of the vetting checklist (supabase/outreach_vetting_migration.sql).
// Pure rules live in vetting.ts.

const COLUMNS = 'id, lead_id, checked_at, checked_by, source, period, ads_share_pct, target_country_share_pct, top_countries, presenter_real, notes, attachments, approval_id, verdict, expires_on, created_at'

// Every check of these creators, newest first. Empty before the migration.
export async function loadVettingRows(supabase: Supabase, leadIds: string[]): Promise<Map<string, VettingRow[]>> {
  const out = new Map<string, VettingRow[]>()
  const ids = [...new Set(leadIds)]
  if (ids.length === 0 || !(await outreachFeatures(supabase)).vetting) {return out}
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase.from('creator_vetting').select(COLUMNS)
      .in('lead_id', ids.slice(i, i + 200))
      .order('checked_at', { ascending: false }).order('created_at', { ascending: false })
      .limit(5000)
    if (error) {throw error}
    for (const r of (data ?? []) as VettingRow[]) {
      const list = out.get(r.lead_id) ?? []
      list.push(r)
      out.set(r.lead_id, list)
    }
  }
  return out
}

// Where each creator stands today (status none when never checked).
export async function vettingSummaries(supabase: Supabase, leadIds: string[], today = karachiToday()): Promise<Map<string, VettingSummary>> {
  const rows = await loadVettingRows(supabase, leadIds)
  return new Map(leadIds.map((id) => [id, vettingSummary(rows.get(id) ?? [], today)]))
}

export interface ShortlistVettingCheck {
  ok: boolean
  missing: { lead_id: string; reason: string }[]
  summaries: Map<string, VettingSummary>
}

// Shortlists take only creators with a green or amber check from the last 90 days.
export async function checkShortlistVetting(supabase: Supabase, leadIds: string[], today = karachiToday()): Promise<ShortlistVettingCheck> {
  const summaries = await vettingSummaries(supabase, leadIds, today)
  const missing = leadIds.flatMap((id) => {
    const s = summaries.get(id)
    return s && shortlistEligible(s.status) ? [] : [{ lead_id: id, reason: s ? shortlistExclusionText(s) : 'no vetting check yet' }]
  })
  return { ok: missing.length === 0, missing, summaries }
}

// Creators on open shortlists (pending shortlist approvals) with no valid
// green or amber check: the briefing's count. Null before the migration.
export async function openShortlistsMissingVetting(supabase: Supabase, today = karachiToday()): Promise<{ creators: number; shortlists: number } | null> {
  if (!(await outreachFeatures(supabase)).vetting) {return null}
  const { data, error } = await supabase.from('approvals').select('id, payload').eq('type', 'shortlist').eq('status', 'pending').limit(500)
  if (error) {throw error}
  const byItem = new Map<string, string[]>()
  for (const a of (data ?? []) as { id: string; payload: Record<string, unknown> | null }[]) {
    const ids = Array.isArray(a.payload?.creator_lead_ids) ? (a.payload.creator_lead_ids as unknown[]).filter((x): x is string => typeof x === 'string') : []
    byItem.set(a.id, ids)
  }
  const all = [...new Set([...byItem.values()].flat())]
  const { missing } = await checkShortlistVetting(supabase, all, today)
  const missingSet = new Set(missing.map((m) => m.lead_id))
  const shortlists = [...byItem.values()].filter((ids) => ids.some((id) => missingSet.has(id))).length
  return { creators: missingSet.size, shortlists }
}
