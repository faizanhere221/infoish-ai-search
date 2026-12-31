import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { SEND_CAP_MAX, cleanSignature, mailboxEnableProblems } from '@/lib/outreach/sending'
import { MAILBOX_SEND_COLUMNS, type SendMailbox } from '@/lib/outreach/sending-server'
import { NEEDS_SENDING_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, superAdminOnly, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const text = (max: number) => z.string().trim().max(max).nullable()
const bodySchema = z.object({
  send_enabled: z.boolean().optional(),
  send_cap_brands: z.number().int().min(0).max(SEND_CAP_MAX.brand).optional(),
  send_cap_creators: z.number().int().min(0).max(SEND_CAP_MAX.creator).optional(),
  sender_first_name: text(60).optional(),
  sender_title: text(60).optional(),
  // 1 to 3 plain-text lines (cleanSignature()); line breaks kept.
  signature: z.string().max(300).nullable().optional(),
  pause: z.boolean().optional(),
})

// PATCH /api/admin/outreach/sending/mailboxes/[id] (super admins, logged)
// Turn a mailbox on for sending (only with the DNS check passed, the
// sender's name, title and signature, and never infoishai.com or a shared
// address), set its caps (brands 0 to 10, creators 0 to 5; the warm-up
// starts lower), pause / resume it. Resume restarts its bounce count and
// holds the warm-up for the days it was paused.
export async function PATCH(request: NextRequest, { params }: { params: { id: string } }) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isSuperAdmin) {return superAdminOnly()}
  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const b = parsed.data
    if (Object.values(b).every((v) => v === undefined)) {return NextResponse.json({ error: 'Nothing to update' }, { status: 400 })}
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).sending) {return NextResponse.json(NEEDS_SENDING_MIGRATION, { status: 409 })}
    const { data: cur, error: cErr } = await supabase.from('outreach_mailboxes').select(MAILBOX_SEND_COLUMNS).eq('id', params.id).maybeSingle()
    if (cErr) {throw cErr}
    if (!cur) {return NextResponse.json({ error: 'Mailbox not found' }, { status: 404 })}
    const mb = cur as unknown as SendMailbox
    const now = new Date()
    const updates: Record<string, unknown> = {}
    for (const k of ['send_cap_brands', 'send_cap_creators', 'sender_first_name', 'sender_title'] as const) {
      if (b[k] !== undefined) {updates[k] = typeof b[k] === 'string' ? (b[k] as string) || null : b[k]}
    }
    if (b.signature !== undefined) {
      const sig = cleanSignature(b.signature)
      if (sig.error) {return NextResponse.json({ error: sig.error, fields: { signature: [sig.error] } }, { status: 400 })}
      updates.signature = sig.value
    }
    if (b.send_enabled !== undefined) {updates.send_enabled = b.send_enabled}
    if (b.pause === true && !mb.send_paused_at) {
      updates.send_paused_at = now.toISOString()
      updates.send_pause_reason = 'manual'
    }
    if (b.pause === false && mb.send_paused_at) {
      const days = Math.max(0, Math.ceil((now.getTime() - Date.parse(mb.send_paused_at)) / 86_400_000))
      updates.send_paused_at = null
      updates.send_pause_reason = null
      updates.send_bounce_reset_at = now.toISOString()
      if (mb.send_warmup_started_on) {updates.send_warmup_held_days = (mb.send_warmup_held_days ?? 0) + days}
    }
    const next = { ...mb, ...updates } as SendMailbox
    if (next.send_enabled) {
      const problems = mailboxEnableProblems(next)
      if (problems.length) {return NextResponse.json({ error: problems.join(' '), code: 'outreach_mailbox_not_ready', problems }, { status: 409 })}
    }
    if (Object.keys(updates).length === 0) {return NextResponse.json({ mailbox: mb })}
    const { data, error } = await supabase.from('outreach_mailboxes').update({ ...updates, updated_at: now.toISOString() }).eq('id', params.id).select(MAILBOX_SEND_COLUMNS).maybeSingle()
    if (error) {throw error}
    logAdminAction({
      request, adminId: caller.userId, action: 'outreach_mailbox_sending_updated', targetType: 'outreach_mailbox', targetId: params.id,
      reason: b.pause === true ? 'paused' : b.pause === false ? 'resumed' : 'sending settings',
      before: { send_enabled: mb.send_enabled, caps: [mb.send_cap_brands, mb.send_cap_creators], paused: Boolean(mb.send_paused_at) }, after: updates,
    })
    return NextResponse.json({ mailbox: data })
  } catch (err) {
    captureError(err, { route: 'PATCH /api/admin/outreach/sending/mailboxes/[id]' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
