import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { checkRequest, REQUEST_COLUMNS } from '@/lib/outreach/discovery-server'
import { NEEDS_DISCOVERY_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { adminOnly, getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const patchSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('close') }),
  z.object({ action: z.literal('reopen') }),
  z.object({ action: z.literal('edit'), request: z.record(z.string(), z.unknown()) }),
])

// PATCH /api/admin/outreach/discovery/requests/[id] (admins):
// { action: 'close' | 'reopen' } or { action: 'edit', request: {...} }.
// A request is filled by itself when enough candidates pass the check.
export async function PATCH(request: NextRequest, { params }: { params: { id: string } }) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin) {return adminOnly()}
  try {
    const parsed = patchSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Send close, reopen or edit', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).discovery) {return NextResponse.json(NEEDS_DISCOVERY_MIGRATION, { status: 409 })}
    const { data: cur, error: cErr } = await supabase.from('creator_requests').select(REQUEST_COLUMNS).eq('id', params.id).maybeSingle()
    if (cErr) {throw cErr}
    if (!cur) {return NextResponse.json({ error: 'Creator request not found' }, { status: 404 })}
    const now = new Date().toISOString()
    let update: Record<string, unknown>
    if (parsed.data.action === 'close') {
      if (cur.status === 'closed') {return NextResponse.json({ message: 'Already closed', request: cur })}
      update = { status: 'closed', closed_at: now, closed_by: caller.userId, updated_at: now }
    } else if (parsed.data.action === 'reopen') {
      if (cur.status === 'open') {return NextResponse.json({ message: 'Already open', request: cur })}
      update = { status: cur.found >= cur.needed ? 'filled' : 'open', closed_at: null, closed_by: null, updated_at: now }
    } else {
      const { values, errors } = checkRequest({ ...cur, ...parsed.data.request })
      if (!values) {
        const bad = Object.keys(errors)
        return NextResponse.json({ error: errors[bad[0]], fields: Object.fromEntries(bad.map((k) => [k, [errors[k]]])) }, { status: 400 })
      }
      update = { ...values, updated_at: now }
      if (cur.status !== 'closed') {update.status = cur.found >= values.needed ? 'filled' : 'open'}
    }
    const { data, error } = await supabase.from('creator_requests').update(update).eq('id', params.id).select(REQUEST_COLUMNS).single()
    if (error) {throw error}
    logAdminAction({ request, adminId: caller.userId, action: `outreach_creator_request_${parsed.data.action}`, targetType: 'creator_request', targetId: params.id, reason: 'person', before: { status: cur.status, needed: cur.needed }, after: { status: data.status, needed: data.needed } })
    return NextResponse.json({ message: 'Saved', request: data })
  } catch (err) {
    captureError(err, { route: 'PATCH /api/admin/outreach/discovery/requests/[id]' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
