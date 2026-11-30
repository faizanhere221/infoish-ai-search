import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { NEEDS_PARTNERS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, leadAccess, unauthorized } from '@/lib/outreach/server'
import { partnerAccess, partnerNotFound, partnerWriteError } from '@/lib/outreach/partners-server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

type Params = { params: { partnerId: string } }

const schema = z.object({
  lead_id: z.string().regex(/^C-\d+$/, 'A creator lead id, like C-0123'),
  link: z.boolean(),
})

// POST: { lead_id, link }. Links a creator lead to this partner ("Managed
// by" on the creator) or removes the link. Used from the partner panel and
// from the creator's profile. A member needs to own both the partner and
// the creator (anyone else's answers 404).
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
    if (!(await leadAccess(supabase, caller, 'creator', parsed.data.lead_id))) {
      return NextResponse.json({ error: 'Creator not found' }, { status: 404 })
    }

    const { data, error } = await supabase.rpc('outreach_partner_link', {
      p_partner_id: p.partner_id, p_lead_id: parsed.data.lead_id, p_link: parsed.data.link, p_user_id: caller.userId,
    })
    if (error) {
      const answer = await partnerWriteError(supabase, error, p, p.partner_id)
      if (answer) {return answer}
      throw error
    }
    return NextResponse.json({ changed: data === true, message: parsed.data.link ? 'Creator linked' : 'Link removed' })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/partners/[partnerId]/creators' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
