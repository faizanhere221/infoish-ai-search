import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { CHANNELS, PARTNER_STATUSES } from '@/lib/outreach/rules'
import { NEEDS_PARTNERS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, unauthorized } from '@/lib/outreach/server'
import { partnerAccess, partnerNotFound, partnerWriteError, withPartnerExtras } from '@/lib/outreach/partners-server'
import type { OutreachPartner } from '@/lib/outreach/types'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

type Params = { params: { partnerId: string } }

const schema = z.object({
  action: z.enum(['contacted', 'note', 'status']),
  status: z.enum(PARTNER_STATUSES).optional(),
  note: z.string().trim().max(2000).optional(),
  channel: z.enum(CHANNELS).optional(),
  // A date sets the next follow-up, null clears it, absent leaves it.
  follow_up_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
}).refine((b) => b.action !== 'status' || !!b.status, { message: 'Pick a status', path: ['status'] })
  .refine((b) => b.action !== 'note' || !!b.note, { message: 'Write the note', path: ['note'] })

// POST: log a contact, a note or a status change. Each writes one activity
// row with the state before, so the caller can undo it for 10 minutes.
export async function POST(request: NextRequest, { params }: Params) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}

  try {
    const parsed = schema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).partners) {return NextResponse.json(NEEDS_PARTNERS_MIGRATION, { status: 409 })}
    const p = await partnerAccess(supabase, caller, params.partnerId)
    if (!p) {return partnerNotFound()}

    const b = parsed.data
    const { data, error } = await supabase.rpc('outreach_partner_log', {
      p_partner_id: p.partner_id,
      p_action: `partner_${b.action}`,
      p_user_id: caller.userId,
      p_status: b.status ?? null,
      p_note: b.note ?? null,
      p_channel: b.channel ?? null,
      p_follow_up: b.follow_up_date ?? null,
      p_set_follow_up: b.follow_up_date !== undefined,
    })
    if (error) {
      const answer = await partnerWriteError(supabase, error, p, p.partner_id)
      if (answer) {return answer}
      throw error
    }
    const result = data as { activity_id: string; partner: OutreachPartner }
    const [partner] = await withPartnerExtras(supabase, [result.partner])
    return NextResponse.json({ activity_id: result.activity_id, partner })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/partners/[partnerId]/actions' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
