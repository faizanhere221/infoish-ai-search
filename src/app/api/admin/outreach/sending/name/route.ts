import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { EMAIL_NAME_MAX, cleanEmailName } from '@/lib/outreach/sending'
import { setEmailName } from '@/lib/outreach/sending-server'
import { NEEDS_SENDING_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { adminOnly, getOutreachCaller, mapDbError, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const bodySchema = z.object({
  lead_id: z.string().regex(/^B-\d+$/),
  name: z.string().max(200).nullable(),
})

// POST /api/admin/outreach/sending/name (admins)
// The company name a brand's emails use (extra.email_name), for the Sending
// page's "needs name check" list. Saved through outreach_edit_lead(), so it
// is logged as an edit on the lead. name null clears it.
export async function POST(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin) {return adminOnly()}
  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const { lead_id, name } = parsed.data
    if (name !== null && !cleanEmailName(name)) {
      return NextResponse.json({ error: `Use the company name as plain text, 1 to ${EMAIL_NAME_MAX} characters, no links or dashes.`, fields: { name: ['Not a usable name'] } }, { status: 400 })
    }
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).sending) {return NextResponse.json(NEEDS_SENDING_MIGRATION, { status: 409 })}
    const result = await setEmailName(supabase, lead_id, name, caller.userId)
    if (result === 'not_found') {return NextResponse.json({ error: 'Brand not found' }, { status: 404 })}
    return NextResponse.json({ result, name: name === null ? null : cleanEmailName(name) })
  } catch (err) {
    const mapped = mapDbError(err as { message?: string; code?: string })
    if (mapped) {return NextResponse.json({ error: mapped.message, code: mapped.code }, { status: mapped.status })}
    captureError(err, { route: 'POST /api/admin/outreach/sending/name' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
