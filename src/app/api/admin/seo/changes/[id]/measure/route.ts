import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { getSeoCaller, isSeoAgent, NEEDS_SEO_MIGRATION, seoAgentOnly, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const windowSchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  clicks: z.number().min(0),
  impressions: z.number().min(0),
  ctr: z.number().min(0).max(1),
  position: z.number().min(0).max(1000).nullable(),
})

const bodySchema = z.object({
  before: windowSchema,
  after: windowSchema,
  outcome: z.enum(['win', 'loss', 'neutral']),
  note: z.string().max(1000).optional(),
})

// POST /api/admin/seo/changes/[proposalId]/measure (Agent 2, scope seo:ingest)
// The 28-day before / after comparison for one applied Tier 1 change
// (outcome from measureOutcome() in src/lib/seo/measure.ts). Written once:
// a change already measured answers 200 without changing it.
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
    if ((await seoSchemaVersion(supabase)) < 1) {return NextResponse.json(NEEDS_SEO_MIGRATION, { status: 409 })}
    const { before, after, outcome, note } = parsed.data
    const { data, error } = await supabase.from('seo_changes_log')
      .update({ measured_at: new Date().toISOString(), measure: { before, after, note: note ?? null }, outcome })
      .eq('proposal_id', params.id).is('measured_at', null).select('id')
    if (error) {throw error}
    if (!data || data.length === 0) {
      const { count, error: countError } = await supabase.from('seo_changes_log').select('id', { count: 'exact', head: true }).eq('proposal_id', params.id)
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
