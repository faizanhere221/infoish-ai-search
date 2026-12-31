import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { checkSendingDomain } from '@/lib/outreach/sending-server'
import { NEEDS_SENDING_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { adminOnly, getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// POST /api/admin/outreach/sending/mailboxes/[id]/dns (admins)
// Reads the mailbox domain's MX, SPF (Hostinger include), DKIM
// (hostingermail-a/b/c, or the older hostingermail1/2/3) and DMARC records and stores the result. A mailbox
// is turned on for sending only with every check passed.
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin) {return adminOnly()}
  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).sending) {return NextResponse.json(NEEDS_SENDING_MIGRATION, { status: 409 })}
    const { data: mb, error } = await supabase.from('outreach_mailboxes').select('id, address').eq('id', params.id).maybeSingle()
    if (error) {throw error}
    if (!mb) {return NextResponse.json({ error: 'Mailbox not found' }, { status: 404 })}
    const domain = String(mb.address).split('@')[1] ?? ''
    if (!domain) {return NextResponse.json({ error: 'The mailbox address has no domain.' }, { status: 400 })}
    let check
    try {
      check = await checkSendingDomain(domain)
    } catch {
      return NextResponse.json({ error: 'The DNS lookup failed (timeout or resolver error). Try again in a minute.', code: 'outreach_dns_failed' }, { status: 503 })
    }
    const now = new Date().toISOString()
    const { error: uErr } = await supabase.from('outreach_mailboxes').update({ dns_check: check, dns_checked_at: now }).eq('id', mb.id)
    if (uErr) {throw uErr}
    return NextResponse.json({ dns: check, checked_at: now })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/sending/mailboxes/[id]/dns' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
