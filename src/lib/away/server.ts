import { NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { AWAY_KEY, awayStatus, parseAway, pktLabel, type AwayBriefing, type AwayState, type AwayTriage } from '@/lib/away/rules'

type Supabase = ReturnType<typeof createServerSupabase>

// Server side of away mode (rules in src/lib/away/rules.ts). The setting
// lives in outreach_settings (key away_mode), so it works before
// seo_away_mode_migration.sql; that migration adds the SQL guard on Tier 1
// applies and publishing (seo_away_active()).

export async function loadAway(supabase: Supabase, now: Date = new Date()): Promise<AwayState> {
  const { data, error } = await supabase.from('outreach_settings').select('value').eq('key', AWAY_KEY).maybeSingle()
  if (error) {throw error}
  const setting = parseAway(data?.value)
  return { status: awayStatus(setting, now), setting }
}

export const AWAY_REFUSALS = {
  publish: 'Away mode is on: blog posts are not published until it ends. End away mode on the Approvals page to publish now.',
  tier1: 'Away mode is on: Tier 1 changes are not applied until it ends. End away mode on the Approvals page to apply now.',
  seed: 'Away mode is on: a new seed is not activated until it ends. End away mode on the Approvals page to activate it now.',
} as const

/** 409 when away mode is on and the action pauses, else null. */
export async function awayRefusal(supabase: Supabase, action: keyof typeof AWAY_REFUSALS): Promise<NextResponse | null> {
  const away = await loadAway(supabase)
  if (away.status !== 'active') {return null}
  return NextResponse.json({ error: AWAY_REFUSALS[action], code: 'away_mode', until: away.setting?.end_at ?? null }, { status: 409 })
}

/** The message when an action pauses, else null (for code that throws its own error type). */
export async function awayBlocks(supabase: Supabase, action: keyof typeof AWAY_REFUSALS): Promise<string | null> {
  const away = await loadAway(supabase)
  return away.status === 'active' ? `${AWAY_REFUSALS[action]} (until ${pktLabel(away.setting?.end_at ?? new Date().toISOString())} PKT)` : null
}

/** What waits on return: pending approvals, those added while away, what closed by rule, SEO shadow items. */
export async function awayTriage(supabase: Supabase, startAt: string, endAt: string): Promise<AwayTriage> {
  const [pending, closed, shadowProps, shadowBriefs] = await Promise.all([
    supabase.from('approvals').select('type, created_at').eq('status', 'pending').order('created_at', { ascending: true }).limit(5000),
    // Closed by the expiry job: rejected with nobody deciding.
    supabase.from('approvals').select('id', { count: 'exact', head: true }).eq('status', 'rejected').is('decided_by', null)
      .gte('decided_at', startAt).lt('decided_at', endAt),
    supabase.from('seo_proposals').select('id', { count: 'exact', head: true }).eq('shadow', true).gte('created_at', startAt).lt('created_at', endAt),
    supabase.from('seo_briefs').select('id', { count: 'exact', head: true }).eq('shadow', true).gte('created_at', startAt).lt('created_at', endAt),
  ])
  if (pending.error) {throw pending.error}
  if (closed.error) {throw closed.error}
  const rows = (pending.data ?? []) as { type: string; created_at: string }[]
  const byType = new Map<string, number>()
  for (const r of rows) {byType.set(r.type, (byType.get(r.type) ?? 0) + 1)}
  const s = Date.parse(startAt)
  const e = Date.parse(endAt)
  return {
    pending: rows.length,
    added_while_away: rows.filter((r) => { const t = Date.parse(r.created_at); return t >= s && t < e }).length,
    expired_while_away: closed.count ?? 0,
    by_type: [...byType.entries()].map(([type, count]) => ({ type, count })).sort((a, b) => b.count - a.count || a.type.localeCompare(b.type)),
    oldest_pending_at: rows[0]?.created_at ?? null,
    // Shadow columns exist from seo_shadow_migration.sql; before it, none.
    shadow_while_away: (shadowProps.error ? 0 : shadowProps.count ?? 0) + (shadowBriefs.error ? 0 : shadowBriefs.count ?? 0),
  }
}

/** The briefing's away facts: status, dates, and the triage list after the return. */
export async function awayBriefing(supabase: Supabase, now: Date = new Date()): Promise<AwayBriefing> {
  const away = await loadAway(supabase, now)
  const s = away.setting
  if (!s || away.status === 'off') {return { status: 'off', start_at: null, end_at: null }}
  const triage = away.status === 'returned' ? await awayTriage(supabase, s.start_at, s.end_at) : null
  return { status: away.status, start_at: s.start_at, end_at: s.end_at, triage }
}
