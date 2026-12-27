import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError, captureMessage } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { getSeoCaller, needsSeoFile, SEO_SCHEMA, seoForbidden, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'
import { verifyChange } from '@/lib/seo/live-verify'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'
export const maxDuration = 60

const bodySchema = z.object({ proposal_id: z.string().min(1).max(255) })

// POST /api/admin/seo/changes/verify (admins): reads the live page for an
// applied or rolled-back Tier 1 change (v4.1 section 5). Called by the
// Approvals page right after an apply, by /admin/seo/changes after a
// rollback, and from its Verify button.
// An applied change the live page does not show (or a page that no longer
// loads) is rolled back at once: seo_rollback_change(), cache refresh,
// logged. Call again to check the rollback (state rolled_back).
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
    if ((await seoSchemaVersion(supabase)) < SEO_SCHEMA.tier1Safety) {
      return NextResponse.json(needsSeoFile('seo_tier1_safety_migration.sql'), { status: 409 })
    }
    const done = await verifyChange(supabase, parsed.data.proposal_id)
    if (!done) {return NextResponse.json({ error: 'Change not found' }, { status: 404 })}
    const { path, outcome } = done

    if (outcome.ok) {
      return NextResponse.json({
        message: outcome.state === 'applied' ? `${path} shows the change` : `${path} shows the earlier value again`,
        verify: outcome,
      })
    }

    if (outcome.state === 'rolled_back') {
      captureMessage('SEO rollback not visible on the live page', 'error', { path, proposal: parsed.data.proposal_id })
      return NextResponse.json({ message: `${path} does not show the earlier value yet. Check the page and try Verify again.`, verify: outcome })
    }

    // Applied, but the page does not show it: roll back now.
    const { error } = await supabase.rpc('seo_rollback_change', { p_proposal_id: parsed.data.proposal_id, p_user: caller.userId })
    if (error) {
      captureError(error, { step: 'seo auto-rollback', proposal: parsed.data.proposal_id })
      return NextResponse.json({ error: `${path} does not show the change and the automatic rollback failed. Roll it back on SEO, Changes.`, verify: outcome }, { status: 500 })
    }
    revalidatePath(path)
    logAdminAction({
      request, adminId: caller.userId, action: 'seo_change_auto_rolled_back', targetType: 'seo_change', targetId: parsed.data.proposal_id,
      reason: outcome.unreachable ? `live page did not load: ${outcome.error ?? 'unknown'}` : outcome.checks.filter((c) => !c.ok).map((c) => `${c.field}: ${c.detail}`).join('; '),
    })
    return NextResponse.json({
      message: `${path} did not show the change, so it was rolled back. Checking the rollback next.`,
      verify: outcome,
      rolled_back: true,
    })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/seo/changes/verify' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
