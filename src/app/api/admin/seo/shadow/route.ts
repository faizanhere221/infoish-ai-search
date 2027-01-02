import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { getSeoCaller, needsSeoFile, SEO_SCHEMA, seoForbidden, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'
import { REFUSAL_RUNS, refusalRows, SHADOW_SAMPLE_SIZE } from '@/lib/seo/shadow'
import { loadSeoModeState, loadShadowGate } from '@/lib/seo/shadow-server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const PROPOSAL_COLUMNS = 'id, tier, kind, path, query, title, rationale, evidence, before, after, status, created_at, expires_at, shadow_verdict, shadow_flags, shadow_note, scored_at'

// GET /api/admin/seo/shadow (admins)
// Agent 2's shadow mode: the mode, the go-live gate (shadowGate()), the next
// sample of unscored shadow proposals (at most 5, Tier 1 first, oldest
// first; scoring one brings the next), the latest scored ones and the
// shadow briefs, what recent runs refused (and which check) and a Batch API
// job still waiting to be collected. Nothing here reaches Approvals.
export async function GET(request: NextRequest) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!caller.isAdmin) {return seoForbidden()}

  try {
    const supabase = createServerSupabase()
    const version = await seoSchemaVersion(supabase)
    if (version < SEO_SCHEMA.shadow) {return NextResponse.json(needsSeoFile('seo_shadow_migration.sql'), { status: 409 })}
    const state = await loadSeoModeState(supabase, version)
    const since = state.started_at ?? new Date(0).toISOString()
    const [gate, unscored, scored, briefs, totals, runs, latest] = await Promise.all([
      loadShadowGate(supabase, state),
      supabase.from('seo_proposals').select(PROPOSAL_COLUMNS).eq('shadow', true).is('shadow_verdict', null).gte('created_at', since)
        .order('tier', { ascending: true }).order('created_at', { ascending: true }).limit(SHADOW_SAMPLE_SIZE),
      supabase.from('seo_proposals').select(PROPOSAL_COLUMNS).eq('shadow', true).not('shadow_verdict', 'is', null)
        .order('scored_at', { ascending: false }).limit(30),
      supabase.from('seo_briefs').select('id, slug, title, keyword, audience, country, angle, outline, status, expires_at, created_at').eq('shadow', true)
        .order('created_at', { ascending: false }).limit(20),
      supabase.from('seo_proposals').select('id', { count: 'exact', head: true }).eq('shadow', true).is('shadow_verdict', null).gte('created_at', since),
      supabase.from('agent_runs').select('id, started_at, counts').eq('agent', 'seo').is('counts->>dry_run', null)
        .order('started_at', { ascending: false }).limit(REFUSAL_RUNS),
      // The run /agent-runs/latest gives the runner: its cursor holds a running batch.
      supabase.from('agent_runs').select('id, started_at, pb_id:cursor->pending_batch->>id, pb_created_at:cursor->pending_batch->>created_at')
        .eq('agent', 'seo').in('status', ['ok', 'partial']).is('counts->>dry_run', null)
        .order('started_at', { ascending: false }).limit(1).maybeSingle(),
    ])
    for (const r of [unscored, scored, briefs, totals, runs, latest]) {if (r.error) {throw r.error}}
    const pb = latest.data as { pb_id: string | null; pb_created_at: string | null } | null
    return NextResponse.json({
      mode: state.mode,
      started_at: state.started_at,
      rollback_test: state.rollback_test,
      gate,
      sample: unscored.data ?? [],
      unscored_total: totals.count ?? 0,
      scored: scored.data ?? [],
      briefs: briefs.data ?? [],
      refusals: refusalRows((runs.data ?? []) as { id: string; started_at: string; counts: Record<string, unknown> | null }[]),
      pending_batch: pb?.pb_id ? { id: pb.pb_id, created_at: pb.pb_created_at } : null,
      can_switch: caller.isSuperAdmin,
    })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/seo/shadow' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
