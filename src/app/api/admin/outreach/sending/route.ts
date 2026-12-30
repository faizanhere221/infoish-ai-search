import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { GATE_MANUAL_ITEMS, SEND_MODES, SEND_MODE_KEYS, SEND_SETTING, SEND_STREAMS, mailboxEnableProblems, parseGate, warmupWeek } from '@/lib/outreach/sending'
import { karachiToday } from '@/lib/outreach/rules'
import { loadSendMailboxes, loadSendSettings, sendingStatus } from '@/lib/outreach/sending-server'
import { NEEDS_SENDING_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { adminOnly, getOutreachCaller, superAdminOnly, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// GET /api/admin/outreach/sending (admins): the status the Sending page
// shows, and every mailbox with its sending fields and what it lacks.
export async function GET(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin) {return adminOnly()}
  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).sending) {return NextResponse.json(NEEDS_SENDING_MIGRATION, { status: 409 })}
    const today = karachiToday()
    const [status, mailboxes] = await Promise.all([sendingStatus(supabase), loadSendMailboxes(supabase)])
    return NextResponse.json({
      status,
      mailboxes: mailboxes.map((m) => ({
        ...m, problems: mailboxEnableProblems(m),
        warmup_week: m.send_warmup_started_on ? warmupWeek(m.send_warmup_started_on, m.send_warmup_held_days, today) : null,
      })),
    })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/sending' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

const patchSchema = z.object({
  mode: z.object({ stream: z.enum(SEND_STREAMS), mode: z.enum(SEND_MODES) }).optional(),
  gate: z.object({ item: z.enum(GATE_MANUAL_ITEMS), ok: z.boolean() }).optional(),
  pause: z.boolean().optional(),
  bulk_approve: z.boolean().optional(),
  fit_check: z.boolean().optional(),
  note: z.string().trim().max(300).optional(),
}).refine((v) => Object.keys(v).some((k) => k !== 'note'), { message: 'Nothing to update' })

// PATCH /api/admin/outreach/sending (super admins, logged)
//   { mode: {stream, mode} }  off | approve_each per stream
//   { gate: {item, ok} }      tick privacy_approved / opt_out_confirmed
//   { pause: true | false }   stop every claim / resume (resume restarts
//                             the bounce count from now)
//   { bulk_approve }          "Approve all of today's" on Approvals, only
//                             after 14 clean days of sending
//   { fit_check }             the homepage fit check switch
export async function PATCH(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isSuperAdmin) {return superAdminOnly()}
  try {
    const parsed = patchSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).sending) {return NextResponse.json(NEEDS_SENDING_MIGRATION, { status: 409 })}
    const b = parsed.data
    const now = new Date().toISOString()
    const before = await loadSendSettings(supabase)
    const rows: { key: string; value: unknown; updated_by: string; updated_at: string }[] = []
    const off: string[] = []
    const row = (key: string, value: unknown) => rows.push({ key, value, updated_by: caller.userId, updated_at: now })

    if (b.mode) {row(SEND_MODE_KEYS[b.mode.stream], b.mode.mode)}
    if (b.gate) {
      const { data } = await supabase.from('outreach_settings').select('value').eq('key', SEND_SETTING.gate).maybeSingle()
      const g = parseGate(data?.value)
      row(SEND_SETTING.gate, { ...g, [b.gate.item]: b.gate.ok ? { by: caller.userId, at: now } : null })
    }
    if (b.pause === true) {row(SEND_SETTING.paused, { at: now, reason: 'manual', by: caller.userId, note: b.note ?? null })}
    if (b.pause === false) {
      off.push(SEND_SETTING.paused)
      row(SEND_SETTING.bounceResetAt, now)
    }
    if (b.bulk_approve !== undefined) {
      if (b.bulk_approve) {
        const status = await sendingStatus(supabase)
        if (!status.bulk_approve.unlocked) {
          return NextResponse.json({ error: `"Approve all of today's" turns on only after 14 clean days of sending. ${status.bulk_approve.reason ?? ''}`.trim(), code: 'outreach_bulk_locked' }, { status: 409 })
        }
        row(SEND_SETTING.bulkApprove, true)
      } else {off.push(SEND_SETTING.bulkApprove)}
    }
    if (b.fit_check !== undefined) {row(SEND_SETTING.fitCheck, b.fit_check)}

    if (rows.length) {
      const { error } = await supabase.from('outreach_settings').upsert(rows)
      if (error) {throw error}
    }
    if (off.length) {
      const { error } = await supabase.from('outreach_settings').delete().in('key', off)
      if (error) {throw error}
    }
    logAdminAction({
      request, adminId: caller.userId, action: 'outreach_sending_changed', targetType: 'outreach_settings', targetId: 'sending',
      reason: b.note ?? 'sending settings', before: { modes: before.modes, paused: Boolean(before.paused), bulk: before.bulkApprove, fit: before.fitCheck },
      after: { mode: b.mode ?? null, gate: b.gate ?? null, pause: b.pause ?? null, bulk_approve: b.bulk_approve ?? null, fit_check: b.fit_check ?? null },
    })
    return NextResponse.json({ message: 'Saved', status: await sendingStatus(supabase) })
  } catch (err) {
    captureError(err, { route: 'PATCH /api/admin/outreach/sending' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
