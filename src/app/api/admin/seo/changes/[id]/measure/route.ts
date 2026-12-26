import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { MEASURE_MAX_ROUNDS, MEASURE_VERDICTS } from '@/lib/seo/measure'
import { getSeoCaller, isSeoAgent, needsSeoFile, SEO_SCHEMA, seoAgentOnly, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

const windowSchema = z.object({
  from: day,
  to: day,
  clicks: z.number().min(0),
  impressions: z.number().min(0),
  ctr: z.number().min(0).max(1),
  position: z.number().min(0).max(1000).nullable(),
})

const bodySchema = z.object({
  round: z.number().int().min(1).max(MEASURE_MAX_ROUNDS).default(1),
  before: windowSchema,
  after: windowSchema,
  verdict: z.enum(MEASURE_VERDICTS),
  note: z.string().max(1000).optional(),
  data_through: day.nullable().optional(),
  annotations: z.array(z.string().max(300)).max(30).optional(),
  signups_before: z.number().int().min(0).nullable().optional(),
  signups_after: z.number().int().min(0).nullable().optional(),
})

// POST /api/admin/seo/changes/[proposalId]/measure (Agent 2, scope seo:ingest)
// The 28-day before / after verdict for one applied Tier 1 change
// (measureVerdict() in src/lib/seo/measure.ts): keep, watch, rollback or
// inconclusive. Round 1 is written once; a watch verdict takes one round 2,
// 28 days later, which keeps round 1 in measure.history. Sending a round
// already written answers 200 without changing it.
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!isSeoAgent(caller)) {return seoAgentOnly()}

  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const supabase = createServerSupabase()
    if ((await seoSchemaVersion(supabase)) < SEO_SCHEMA.measurement) {
      return NextResponse.json(needsSeoFile('seo_measurement_migration.sql'), { status: 409 })
    }
    const d = parsed.data
    const proposalId = params.id.slice(0, 255)
    const measure: Record<string, unknown> = {
      round: d.round,
      before: d.before,
      after: d.after,
      note: d.note ?? null,
      signups_before: d.signups_before ?? null,
      signups_after: d.signups_after ?? null,
    }
    const fields = {
      measured_at: new Date().toISOString(),
      outcome: d.verdict,
      data_through: d.data_through ?? null,
      annotations: d.annotations ?? [],
    }

    let q
    if (d.round === 1) {
      q = supabase.from('seo_changes_log').update({ ...fields, measure }).eq('proposal_id', proposalId).is('measured_at', null)
    } else {
      // Round 2 only after a round 1 watch verdict; round 1 goes to history.
      const { data: prev, error: prevError } = await supabase.from('seo_changes_log').select('measure')
        .eq('proposal_id', proposalId).eq('outcome', 'watch').eq('measure->>round', '1').limit(1).maybeSingle()
      if (prevError) {throw prevError}
      if (!prev) {
        const { count, error: countError } = await supabase.from('seo_changes_log').select('id', { count: 'exact', head: true }).eq('proposal_id', proposalId)
        if (countError) {throw countError}
        if (!count) {return NextResponse.json({ error: 'Change not found' }, { status: 404 })}
        return NextResponse.json({ message: 'Already measured' })
      }
      q = supabase.from('seo_changes_log').update({ ...fields, measure: { ...measure, history: [prev.measure] } })
        .eq('proposal_id', proposalId).eq('outcome', 'watch').eq('measure->>round', '1')
    }
    const { data, error } = await q.select('id')
    if (error) {throw error}
    if (!data || data.length === 0) {
      const { count, error: countError } = await supabase.from('seo_changes_log').select('id', { count: 'exact', head: true }).eq('proposal_id', proposalId)
      if (countError) {throw countError}
      if (!count) {return NextResponse.json({ error: 'Change not found' }, { status: 404 })}
      return NextResponse.json({ message: 'Already measured' })
    }
    return NextResponse.json({ message: 'Saved', fields: data.length })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/seo/changes/[id]/measure' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
