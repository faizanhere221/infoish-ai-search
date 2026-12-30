import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { SEND_SETTING } from '@/lib/outreach/sending'
import { NEEDS_SENDING_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { adminOnly, getOutreachCaller, mapDbError, superAdminOnly, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const bodySchema = z.discriminatedUnion('action', [
  // A person checked the mailbox's Sent folder for an email the runner could not report.
  z.object({ action: z.literal('resolve_unknown'), outcome: z.enum(['sent', 'failed']) }),
  // Stop an email that has not gone yet.
  z.object({ action: z.literal('cancel'), note: z.string().trim().max(300).optional() }),
  // The recipient marked it as spam (super admins): every claim stops.
  z.object({ action: z.literal('complaint'), note: z.string().trim().max(300).optional() }),
])

// PATCH /api/admin/outreach/sending/sends/[id] (admins; complaint: super admins). Logged.
export async function PATCH(request: NextRequest, { params }: { params: { id: string } }) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin) {return adminOnly()}
  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const b = parsed.data
    if (b.action === 'complaint' && !caller.isSuperAdmin) {return superAdminOnly()}
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).sending) {return NextResponse.json(NEEDS_SENDING_MIGRATION, { status: 409 })}
    const { data: send, error: sErr } = await supabase.from('outreach_sends')
      .select('id, status, claim_token, mailbox_id, to_email_norm, brand_lead_id, creator_lead_id, approval_id').eq('id', params.id).maybeSingle()
    if (sErr) {throw sErr}
    if (!send) {return NextResponse.json({ error: 'Email not found' }, { status: 404 })}
    const now = new Date().toISOString()
    const log = (action: string, after: Record<string, unknown>) => logAdminAction({
      request, adminId: caller.userId, action, targetType: 'outreach_send', targetId: send.id as string, reason: 'note' in b && b.note ? b.note : b.action,
      before: { status: send.status }, after,
    })

    if (b.action === 'resolve_unknown') {
      if (send.status !== 'unknown') {return NextResponse.json({ error: 'Only an email marked "not sure it went" is resolved here.', code: 'outreach_send_not_unknown' }, { status: 409 })}
      const { data, error } = await supabase.rpc('outreach_send_result', {
        p_send_id: send.id, p_token: send.claim_token, p_outcome: b.outcome, p_message_id: null,
        p_smtp_response: null, p_error: b.outcome === 'failed' ? 'checked by a person: not in the Sent folder' : null, p_user_id: caller.userId,
      })
      if (error) {
        const mapped = mapDbError(error)
        if (mapped) {return NextResponse.json({ error: mapped.message, code: mapped.code }, { status: mapped.status })}
        throw error
      }
      log('outreach_send_resolved', { outcome: b.outcome })
      return NextResponse.json({ message: 'Saved', result: data })
    }

    if (b.action === 'cancel') {
      const { data, error } = await supabase.from('outreach_sends')
        .update({ status: 'cancelled', cancelled_reason: 'cancelled_by_person', updated_at: now })
        .eq('id', send.id).in('status', ['pending_approval', 'approved']).select('id')
      if (error) {throw error}
      if (!data?.length) {return NextResponse.json({ error: 'This email is already claimed, sent or closed.', code: 'outreach_send_not_cancellable' }, { status: 409 })}
      if (send.approval_id) {
        await supabase.from('approvals').update({ status: 'rejected', closed_reason: 'superseded', decided_at: now, decision_note: 'Email cancelled on the Sending page' })
          .eq('id', send.approval_id).eq('status', 'pending')
      }
      log('outreach_send_cancelled', {})
      return NextResponse.json({ message: 'Cancelled' })
    }

    // complaint
    if (send.status !== 'sent') {return NextResponse.json({ error: 'A complaint is recorded on a sent email.', code: 'outreach_send_not_sent' }, { status: 409 })}
    const { error: cErr } = await supabase.from('outreach_sends').update({ complaint_at: now, updated_at: now }).eq('id', send.id)
    if (cErr) {throw cErr}
    await supabase.from('outreach_mailboxes').update({ send_paused_at: now, send_pause_reason: 'complaint' }).eq('id', send.mailbox_id)
    await supabase.from('outreach_settings').upsert({ key: SEND_SETTING.paused, value: { at: now, reason: 'complaint', by: caller.userId, send_id: send.id }, updated_by: caller.userId, updated_at: now })
    const { error: dErr } = await supabase.from('outreach_dnc').upsert(
      { key_type: 'email', key_value: send.to_email_norm, reason: 'opted_out', note: 'Spam complaint', lead_id: send.brand_lead_id ?? send.creator_lead_id, created_by: caller.userId },
      { onConflict: 'key_type,key_value', ignoreDuplicates: true },
    )
    if (dErr) {throw dErr}
    log('outreach_send_complaint', { paused: true })
    return NextResponse.json({ message: 'Complaint recorded. Sending is paused and the address is on the do-not-contact list.' })
  } catch (err) {
    captureError(err, { route: 'PATCH /api/admin/outreach/sending/sends/[id]' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
