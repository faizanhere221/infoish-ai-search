import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { getPostsCaller, needsPostingMigration, postsSuperAdminOnly, postsUnauthorized } from '@/lib/posts/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// DELETE /api/admin/posts/names/[id] (super admin)
// Revokes an approval (the row stays, with who and when). From the next
// check on, a draft naming them is refused. Posts already live are not
// touched: remove those on LinkedIn by hand.
export async function DELETE(request: NextRequest, { params }: { params: { id: string } }) {
  const caller = getPostsCaller(request)
  if (!caller) {return postsUnauthorized()}
  if (!caller.isSuperAdmin) {return postsSuperAdminOnly()}

  try {
    const supabase = createServerSupabase()
    const missing = await needsPostingMigration(supabase)
    if (missing) {return missing}
    const id = params.id.slice(0, 255)
    const raw = (await request.json().catch(() => null)) as { reason?: unknown } | null
    const reason = typeof raw?.reason === 'string' && raw.reason.trim() ? raw.reason.trim().slice(0, 500) : 'revoked'
    const now = new Date().toISOString()
    const { data, error } = await supabase.from('post_name_approvals').update({ revoked_at: now, revoked_by: caller.userId })
      .eq('id', id).is('revoked_at', null).select('id, name').maybeSingle()
    if (error) {throw error}
    if (!data) {
      const { data: cur } = await supabase.from('post_name_approvals').select('id').eq('id', id).maybeSingle()
      return cur ? NextResponse.json({ message: 'Revoked already' }) : NextResponse.json({ error: 'Not found' }, { status: 404 })
    }
    logAdminAction({
      request, adminId: caller.userId, action: 'post_name_revoked', targetType: 'post_name', targetId: id,
      reason, before: { name: data.name }, after: { revoked_at: now },
    })
    return NextResponse.json({ message: `${data.name} revoked: drafts naming them are refused from now on` })
  } catch (err) {
    captureError(err, { route: 'DELETE /api/admin/posts/names/[id]' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
