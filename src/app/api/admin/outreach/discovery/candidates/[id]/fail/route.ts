import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { FAIL_REASON_LABELS, validateFail } from '@/lib/outreach/discovery'
import { NEEDS_DISCOVERY_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, mapDbError, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const bodySchema = z.object({
  reason: z.string(),
  note: z.string().max(500).optional().nullable(),
  // What the person saw (kept for Cuto's feedback): presenter, views, last upload.
  check: z.object({
    presenter_real: z.boolean().nullable().optional(),
    fake_engagement: z.boolean().nullable().optional(),
    niche_fit: z.boolean().nullable().optional(),
    last_upload_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  }).optional(),
})

// POST /api/admin/outreach/discovery/candidates/[id]/fail (staff, with the
// candidate claimed): { reason, note?, check? }. No lead is made; the email
// Cuto sent is cleared, and the same channel is skipped for 12 months.
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (caller.isAgent) {return NextResponse.json({ error: 'People check candidates' }, { status: 403 })}
  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Pick why it failed', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const { values, errors } = validateFail(parsed.data)
    if (!values) {
      const bad = Object.keys(errors)
      return NextResponse.json({ error: errors[bad[0]], fields: Object.fromEntries(bad.map((k) => [k, [errors[k]]])) }, { status: 400 })
    }
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).discovery) {return NextResponse.json(NEEDS_DISCOVERY_MIGRATION, { status: 409 })}
    const { error } = await supabase.rpc('outreach_discovery_fail', {
      p_id: params.id, p_user_id: caller.userId, p_reason: values.reason, p_note: values.note, p_check: parsed.data.check ?? null,
    })
    if (error) {
      const mapped = mapDbError(error)
      if (mapped) {return NextResponse.json({ error: mapped.message, code: mapped.code }, { status: mapped.status })}
      throw error
    }
    return NextResponse.json({ message: `Failed: ${FAIL_REASON_LABELS[values.reason]}.` })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/discovery/candidates/[id]/fail' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
