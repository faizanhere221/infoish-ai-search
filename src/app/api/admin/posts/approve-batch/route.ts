import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import type { ApprovalRow } from '@/lib/outreach/approvals'
import { isMonday } from '@/lib/posts/rules'
import { getPostsCaller, needsPostingMigration, postsAdminOnly, postsUnauthorized } from '@/lib/posts/server'
import { syncPostDecision } from '@/lib/posts/drafts-server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const schema = z.object({ week_of: z.string().refine(isMonday, 'Must be a Monday (YYYY-MM-DD)') })

// POST /api/admin/posts/approve-batch (admins)
// Body: { week_of }
// Approves every pending company-page post draft of that week at once
// (v4.1: company posts are approved as a weekly batch; personal posts one
// by one in Approvals). Each item is claimed with the same conditional
// UPDATE as a single decision, so one decided meanwhile is skipped.
export async function POST(request: NextRequest) {
  const caller = getPostsCaller(request)
  if (!caller) {return postsUnauthorized()}
  if (!caller.isAdmin) {return postsAdminOnly()}

  try {
    const parsed = schema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const week = parsed.data.week_of
    const supabase = createServerSupabase()
    const missing = await needsPostingMigration(supabase)
    if (missing) {return missing}

    const { data: items, error } = await supabase.from('approvals').select('*')
      .eq('type', 'post_draft').eq('status', 'pending')
      .eq('context->>week_of', week).eq('context->>channel', 'linkedin_company').limit(20)
    if (error) {throw error}
    const now = new Date().toISOString()
    let approved = 0
    for (const it of (items ?? []) as ApprovalRow[]) {
      const { data: claimed, error: cErr } = await supabase.from('approvals')
        .update({ status: 'approved', decided_by: caller.userId, decided_at: now, decision_note: 'Weekly company batch', apply_error: null, updated_at: now })
        .eq('id', it.id).eq('status', 'pending').select('*').maybeSingle()
      if (cErr) {throw cErr}
      if (!claimed) {continue}
      await syncPostDecision(supabase, claimed as ApprovalRow, caller.userId)
      approved++
    }
    logAdminAction({
      request, adminId: caller.userId, action: 'post_company_batch_approved', targetType: 'post_week', targetId: week,
      reason: 'weekly company batch', after: { approved },
    })
    return NextResponse.json({ message: approved ? `Approved ${approved} company post${approved === 1 ? '' : 's'}` : 'Nothing waiting for this week', approved })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/posts/approve-batch' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
