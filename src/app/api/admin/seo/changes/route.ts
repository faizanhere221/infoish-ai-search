import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { GSC_LAG_DAYS, MEASURE_WINDOW_DAYS } from '@/lib/seo/limits'
import { loadDueMeasurements } from '@/lib/seo/measure-server'
import { getSeoCaller, isSeoAgent, NEEDS_SEO_MIGRATION, SEO_SCHEMA, seoForbidden, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const DAY = 86_400_000

interface LogRow {
  id: string
  proposal_id: string | null
  path: string
  field: string
  old_value: unknown
  new_value: unknown
  code_value: unknown
  applied_at: string
  applied_by: string | null
  rolled_back_at: string | null
  measured_at: string | null
  measure: Record<string, unknown> | null
  outcome: string | null
  data_through?: string | null
  annotations?: string[] | null
  /** What the live page showed after apply / rollback (seo_tier1_safety_migration.sql). */
  verify?: Record<string, unknown> | null
}

// GET /api/admin/seo/changes
//   admins: every applied Tier 1 change, newest first, one entry per
//           proposal with its fields (old / new value) and measurement.
//   ?due=1 (Agent 2, scope seo:read; admins): changes applied at least
//           28 + 3 days ago (Search Console lags ~3 days), not rolled back,
//           not measured yet. The agent compares the 28 days before and
//           after and posts the result to /changes/[proposalId]/measure.
//           From schema 3 (seo_measurement_migration.sql) the answer is
//           `measurements`: round 1 and round 2 (a watch verdict, 28 days
//           later), each with its windows, overlaps (other changes on the
//           page, site notes), missing Search Console days and signups whose
//           first landing page is the page (loadDueMeasurements()).
export async function GET(request: NextRequest) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  const due = request.nextUrl.searchParams.get('due') === '1'
  if (!caller.isAdmin && !(isSeoAgent(caller) && due)) {return seoForbidden()}

  try {
    const supabase = createServerSupabase()
    const version = await seoSchemaVersion(supabase)
    if (version < 1) {return NextResponse.json(NEEDS_SEO_MIGRATION, { status: 409 })}
    if (due && version >= SEO_SCHEMA.measurement) {
      return NextResponse.json({ measurements: await loadDueMeasurements(supabase) })
    }
    let q = supabase.from('seo_changes_log').select('*').order('applied_at', { ascending: false }).limit(500)
    if (due) {
      const cutoff = new Date(Date.now() - (MEASURE_WINDOW_DAYS + GSC_LAG_DAYS) * DAY).toISOString()
      q = q.lte('applied_at', cutoff).is('measured_at', null).is('rolled_back_at', null)
    }
    const { data, error } = await q
    if (error) {throw error}
    const rows = (data ?? []) as LogRow[]

    const proposalIds = Array.from(new Set(rows.map((r) => r.proposal_id).filter((id): id is string => !!id)))
    const titles = new Map<string, { title: string; kind: string; query: string | null }>()
    if (proposalIds.length) {
      const { data: props, error: propsError } = await supabase.from('seo_proposals').select('id, title, kind, query').in('id', proposalIds.slice(0, 500))
      if (propsError) {throw propsError}
      for (const p of props ?? []) {titles.set(p.id, { title: p.title, kind: p.kind, query: p.query })}
    }

    const grouped = new Map<string, { proposal_id: string | null; path: string; applied_at: string; rolled_back_at: string | null; measured_at: string | null; measure: unknown; outcome: string | null; data_through: string | null; annotations: string[]; verify: unknown; title: string | null; kind: string | null; query: string | null; fields: Omit<LogRow, 'proposal_id' | 'path'>[] }>()
    for (const r of rows) {
      const key = r.proposal_id ?? r.id
      const entry = grouped.get(key) ?? {
        proposal_id: r.proposal_id, path: r.path, applied_at: r.applied_at, rolled_back_at: r.rolled_back_at,
        measured_at: r.measured_at, measure: r.measure, outcome: r.outcome,
        data_through: r.data_through ?? null, annotations: r.annotations ?? [], verify: r.verify ?? null,
        title: r.proposal_id ? titles.get(r.proposal_id)?.title ?? null : null,
        kind: r.proposal_id ? titles.get(r.proposal_id)?.kind ?? null : null,
        query: r.proposal_id ? titles.get(r.proposal_id)?.query ?? null : null,
        fields: [],
      }
      entry.fields.push({ id: r.id, field: r.field, old_value: r.old_value, new_value: r.new_value, code_value: r.code_value, applied_at: r.applied_at, applied_by: r.applied_by, rolled_back_at: r.rolled_back_at, measured_at: r.measured_at, measure: r.measure, outcome: r.outcome })
      grouped.set(key, entry)
    }
    return NextResponse.json({ changes: Array.from(grouped.values()) })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/seo/changes' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
