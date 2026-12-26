import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { getSeoCaller, NEEDS_SEO_MIGRATION, seoForbidden, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const bodySchema = z.object({
  proposal_id: z.string().min(1).max(255),
  reason: z.string().trim().min(1, 'Say why').max(500),
})

// POST /api/admin/seo/changes/rollback (admins): one-click rollback of an
// applied Tier 1 change. seo_rollback_change() puts each field back to the
// value it had before (NULL = the value in code), refused if a later change
// touched the same field. The page refreshes at once (revalidatePath).
// Rolling back does not reset the page's 28-day cooldown.
export async function POST(request: NextRequest) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!caller.isAdmin) {return seoForbidden()}

  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const supabase = createServerSupabase()
    if ((await seoSchemaVersion(supabase)) < 1) {return NextResponse.json(NEEDS_SEO_MIGRATION, { status: 409 })}

    const { data: rows, error: rowsError } = await supabase.from('seo_changes_log').select('path, field, old_value, new_value').eq('proposal_id', parsed.data.proposal_id)
    if (rowsError) {throw rowsError}
    if (!rows || rows.length === 0) {return NextResponse.json({ error: 'Change not found' }, { status: 404 })}

    const { data, error } = await supabase.rpc('seo_rollback_change', { p_proposal_id: parsed.data.proposal_id, p_user: caller.userId })
    if (error) {
      if ((error.message ?? '').includes('seo_newer_change')) {
        return NextResponse.json({ error: `A later change touched the ${error.details ?? 'same'} field. Roll that one back first.` }, { status: 409 })
      }
      throw error
    }
    const result = data as { already?: boolean; fields?: number }
    if (result.already) {return NextResponse.json({ message: 'Already rolled back' })}

    revalidatePath(rows[0].path)
    logAdminAction({
      request, adminId: caller.userId, action: 'seo_change_rolled_back', targetType: 'seo_change', targetId: parsed.data.proposal_id,
      reason: parsed.data.reason,
      before: Object.fromEntries(rows.map((r) => [r.field, r.new_value])),
      after: Object.fromEntries(rows.map((r) => [r.field, r.old_value])),
    })
    return NextResponse.json({ message: `Rolled back ${rows[0].path}`, fields: result.fields ?? rows.length })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/seo/changes/rollback' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
