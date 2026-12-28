import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { BLOCK_NOTE_MAX, BLOCK_REASONS, validateBlock } from '@/lib/outreach/blocks'
import { karachiToday } from '@/lib/outreach/rules'
import { NEEDS_CREATOR_BLOCK_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, leadAccess, leadNotFound, leadTypeFromSegment, mapDbError, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

type Params = { params: { type: string; leadId: string } }

const blockSchema = z.object({
  reason: z.enum(BLOCK_REASONS),
  note: z.string().max(BLOCK_NOTE_MAX).nullish(),
  blocked_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
})
const unblockSchema = z.object({ note: z.string().max(BLOCK_NOTE_MAX).nullish() })

function guard(request: NextRequest, params: Params['params']) {
  const caller = getOutreachCaller(request)
  if (!caller) {return { response: unauthorized() }}
  if (!caller.isAdmin) {return { response: NextResponse.json({ error: 'Only admins block or unblock creators' }, { status: 403 }) }}
  if (leadTypeFromSegment(params.type) !== 'creator') {return { response: NextResponse.json({ error: 'Not found' }, { status: 404 }) }}
  return { caller }
}

function dbError(error: { message?: string; code?: string }, route: string) {
  const mapped = mapDbError(error)
  if (mapped) {return NextResponse.json({ error: mapped.message, code: mapped.code }, { status: mapped.status })}
  captureError(error, { route })
  return NextResponse.json({ error: 'Failed to save' }, { status: 500 })
}

// POST /api/admin/outreach/leads/creators/[leadId]/block: "Block from
// campaigns" (admins). { reason, note, blocked_on }; "other" needs a note.
// Separate from do-not-contact. Logged with logAdminAction.
export async function POST(request: NextRequest, { params }: Params) {
  const g = guard(request, params)
  if (!g.caller) {return g.response}
  const caller = g.caller
  try {
    const parsed = blockSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid block', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const { values, errors } = validateBlock(parsed.data, karachiToday())
    if (!values) {
      const bad = Object.keys(errors)
      return NextResponse.json({ error: errors[bad[0]], fields: Object.fromEntries(bad.map((f) => [f, [errors[f]]])) }, { status: 400 })
    }
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).creatorBlock) {return NextResponse.json(NEEDS_CREATOR_BLOCK_MIGRATION, { status: 409 })}
    if (!(await leadAccess(supabase, caller, 'creator', params.leadId))) {return leadNotFound()}

    const { data, error } = await supabase.rpc('outreach_creator_block', {
      p_lead_id: params.leadId, p_user_id: caller.userId, p_reason: values.reason, p_note: values.note, p_blocked_on: values.blocked_on,
    })
    if (error) {return dbError(error, 'POST /api/admin/outreach/leads/[leadId]/block')}
    logAdminAction({
      request, adminId: caller.userId, action: 'outreach_creator_blocked', targetType: 'outreach_creator',
      targetId: params.leadId, reason: values.note ?? values.reason, after: { reason: values.reason, blocked_on: values.blocked_on },
    })
    return NextResponse.json({ message: 'Blocked from campaigns', block: data }, { status: 201 })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/leads/[leadId]/block' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// DELETE: unblock (admins), { note? }. The block row stays as history.
export async function DELETE(request: NextRequest, { params }: Params) {
  const g = guard(request, params)
  if (!g.caller) {return g.response}
  const caller = g.caller
  try {
    const parsed = unblockSchema.safeParse(await request.json().catch(() => ({})))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid note', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const note = parsed.data.note?.trim() || null
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).creatorBlock) {return NextResponse.json(NEEDS_CREATOR_BLOCK_MIGRATION, { status: 409 })}
    if (!(await leadAccess(supabase, caller, 'creator', params.leadId))) {return leadNotFound()}

    const { data, error } = await supabase.rpc('outreach_creator_unblock', { p_lead_id: params.leadId, p_user_id: caller.userId, p_note: note })
    if (error) {return dbError(error, 'DELETE /api/admin/outreach/leads/[leadId]/block')}
    logAdminAction({
      request, adminId: caller.userId, action: 'outreach_creator_unblocked', targetType: 'outreach_creator',
      targetId: params.leadId, reason: note ?? 'unblocked', after: data as Record<string, unknown>,
    })
    return NextResponse.json({ message: 'Unblocked', result: data })
  } catch (err) {
    captureError(err, { route: 'DELETE /api/admin/outreach/leads/[leadId]/block' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
