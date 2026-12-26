import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { getSeoCaller, needsSeoFile, SEO_SCHEMA, seoForbidden, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const bodySchema = z.object({
  status: z.enum(['open', 'acknowledged', 'resolved', 'ignored']),
  note: z.string().trim().max(1000).optional(),
}).strict()

// PATCH /api/admin/seo/issues/[id] (admins) {status, note}
// acknowledged = someone is on it; resolved = fixed (the next run reopens
// it if it is still there); ignored = not fixing, never raised again.
// Changes nothing on the site. Logged with logAdminAction.
export async function PATCH(request: NextRequest, { params }: { params: { id: string } }) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!caller.isAdmin) {return seoForbidden()}
  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const supabase = createServerSupabase()
    if ((await seoSchemaVersion(supabase)) < SEO_SCHEMA.technical) {return NextResponse.json(needsSeoFile('seo_technical_migration.sql'), { status: 409 })}
    const { status, note } = parsed.data
    const { data: before, error: readErr } = await supabase.from('seo_technical_issues').select('id, status').eq('id', params.id).maybeSingle()
    if (readErr) {throw readErr}
    if (!before) {return NextResponse.json({ error: 'Issue not found' }, { status: 404 })}
    const now = new Date().toISOString()
    const done = status === 'resolved' || status === 'ignored'
    const { data, error } = await supabase.from('seo_technical_issues').update({
      status, updated_at: now, ...(note !== undefined ? { note } : {}),
      resolved_at: done ? now : null, resolved_by: done ? caller.userId : null,
    }).eq('id', params.id).select('*').single()
    if (error) {throw error}
    logAdminAction({
      request, adminId: caller.userId, action: 'seo_issue_status', targetType: 'seo', targetId: params.id, reason: note || `Status set to ${status}`,
      before: { status: before.status }, after: { status },
    })
    return NextResponse.json({ issue: data })
  } catch (err) {
    captureError(err, { route: 'PATCH /api/admin/seo/issues/[id]' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
