import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { getSeoCaller, needsSeoFile, SEO_SCHEMA, seoForbidden, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'
import { SHADOW_FLAGS } from '@/lib/seo/shadow'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const scoreSchema = z.object({
  verdict: z.enum(['good', 'bad']),
  flags: z.array(z.enum(SHADOW_FLAGS)).max(SHADOW_FLAGS.length).default([]),
  note: z.string().trim().max(1000).optional(),
}).strict().refine((v) => v.verdict === 'bad' || !v.flags.some((f) => f === 'pricing_error' || f === 'invented_fact'), {
  message: 'A proposal with a pricing error or an invented fact is never good',
  path: ['flags'],
})

// PATCH /api/admin/seo/shadow/[proposalId] (admins)
// Scores one shadow proposal: good or bad, with flags (no evidence,
// pricing error, invented fact, missed duplicate, wrong page, weak value)
// and a note. Scoring again replaces the score. Only shadow rows.
export async function PATCH(request: NextRequest, { params }: { params: { id: string } }) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!caller.isAdmin) {return seoForbidden()}

  try {
    const parsed = scoreSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const supabase = createServerSupabase()
    if ((await seoSchemaVersion(supabase)) < SEO_SCHEMA.shadow) {
      return NextResponse.json(needsSeoFile('seo_shadow_migration.sql'), { status: 409 })
    }
    const { verdict, flags, note } = parsed.data
    const { data, error } = await supabase.from('seo_proposals').update({
      shadow_verdict: verdict,
      shadow_flags: Array.from(new Set(flags)),
      shadow_note: note || null,
      scored_at: new Date().toISOString(),
      scored_by: caller.userId,
    }).eq('id', params.id.slice(0, 255)).eq('shadow', true).select('id').maybeSingle()
    if (error) {throw error}
    if (!data) {return NextResponse.json({ error: 'Shadow proposal not found' }, { status: 404 })}
    return NextResponse.json({ message: 'Scored', proposal: { id: data.id, verdict } })
  } catch (err) {
    captureError(err, { route: 'PATCH /api/admin/seo/shadow/[id]' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
