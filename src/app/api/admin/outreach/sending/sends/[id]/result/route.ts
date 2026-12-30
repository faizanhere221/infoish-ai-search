import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { NEEDS_SENDING_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { agentOnly, getOutreachCaller, mapDbError, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const bodySchema = z.object({
  claim_token: z.string().min(1).max(100),
  outcome: z.enum(['sent', 'retry', 'failed', 'rejected', 'unknown']),
  message_id: z.string().max(300).nullish(),
  smtp_response: z.string().max(500).nullish(),
  error: z.string().max(500).nullish(),
})

// POST /api/admin/outreach/sending/sends/[id]/result (the sender key only)
// What happened to one claimed email. sent logs contacted / followed up
// on the lead (as the sender account); rejected (the server refused the
// recipient) logs a bounce, which adds the email to the DNC list; retry
// puts it back for 30 minutes (3 tries); unknown waits for a person. The
// same sent result again changes nothing.
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (caller.agentName !== 'sender') {return agentOnly()}
  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).sending) {return NextResponse.json(NEEDS_SENDING_MIGRATION, { status: 409 })}
    const b = parsed.data
    const { data, error } = await supabase.rpc('outreach_send_result', {
      p_send_id: params.id, p_token: b.claim_token, p_outcome: b.outcome, p_message_id: b.message_id ?? null,
      p_smtp_response: b.smtp_response ?? null, p_error: b.error ?? null, p_user_id: caller.userId,
    })
    if (error) {
      const mapped = mapDbError(error)
      if (mapped) {return NextResponse.json({ error: mapped.message, code: mapped.code, detail: mapped.detail }, { status: mapped.status })}
      throw error
    }
    return NextResponse.json({ result: data })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/sending/sends/[id]/result' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
