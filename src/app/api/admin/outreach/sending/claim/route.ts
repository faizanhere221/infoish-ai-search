import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { firstTouchAllowed } from '@/lib/away/rules'
import { loadAway } from '@/lib/away/server'
import { CLAIM_LIMIT_MAX } from '@/lib/outreach/sending'
import { gateFor, loadSendMailboxes, loadSendSettings } from '@/lib/outreach/sending-server'
import { NEEDS_SENDING_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { agentOnly, getOutreachCaller, mapDbError, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const bodySchema = z.object({ limit: z.number().int().min(1).max(CLAIM_LIMIT_MAX).default(3) })

// POST /api/admin/outreach/sending/claim (the sender key only)
// The emails to send now, each with a claim token good for 15 minutes.
// Every rule is checked here and in outreach_send_claim(): the gate, the
// mode, the pause and bounce gates, DNC and fingerprints, the send window,
// one company contact at a time, mailbox caps and spacing, away mode for
// first emails. The runner sends only what this returns.
export async function POST(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (caller.agentName !== 'sender' || !caller.agentKeyId) {return agentOnly()}
  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => ({})))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).sending) {return NextResponse.json(NEEDS_SENDING_MIGRATION, { status: 409 })}
    const [settings, mailboxes, away] = await Promise.all([loadSendSettings(supabase), loadSendMailboxes(supabase), loadAway(supabase)])
    const gate = gateFor(settings, mailboxes)
    if (!gate.ok) {return NextResponse.json({ sends: [], held: 'gate', gate: gate.items.filter((i) => !i.ok) })}
    const { data, error } = await supabase.rpc('outreach_send_claim', {
      p_key_id: caller.agentKeyId, p_limit: parsed.data.limit, p_first_touch_ok: firstTouchAllowed(away.setting),
    })
    if (error) {
      const mapped = mapDbError(error)
      if (mapped) {return NextResponse.json({ error: mapped.message, code: mapped.code }, { status: mapped.status })}
      throw error
    }
    return NextResponse.json(data)
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/sending/claim' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
