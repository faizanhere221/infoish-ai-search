import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { requireSuperAdmin } from '@/lib/admin-auth'
import { logAdminAction } from '@/lib/admin-action'
import { getSeoCaller, needsSeoFile, SEO_SCHEMA, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'
import { SEO_MODE_KEY, SEO_SHADOW_STARTED_KEY } from '@/lib/seo/shadow'
import { loadSeoModeState, loadShadowGate, setSetting } from '@/lib/seo/shadow-server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const bodySchema = z.object({
  mode: z.enum(['live', 'shadow']),
  reason: z.string().trim().min(3).max(500),
}).strict()

// POST /api/admin/seo/mode (super admin) {mode, reason}
//   live:   only when the shadow gate passes (shadowGate(): 7 days, a
//           Monday and a Thursday run, 5+ scored, 80%+ good, no pricing or
//           invented-fact error, rollback test passed). Tier 1 then goes
//           straight to the cap of 5 a week; nothing is applied without an
//           approval.
//   shadow: any time. The shadow week starts again from now.
// Logged with logAdminAction.
export async function POST(request: NextRequest) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  const denied = requireSuperAdmin(request)
  if (denied) {return denied}

  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const supabase = createServerSupabase()
    const version = await seoSchemaVersion(supabase)
    if (version < SEO_SCHEMA.shadow) {return NextResponse.json(needsSeoFile('seo_shadow_migration.sql'), { status: 409 })}
    const state = await loadSeoModeState(supabase, version)
    const { mode, reason } = parsed.data
    if (state.mode === mode) {return NextResponse.json({ message: `Already ${mode}`, mode })}

    if (mode === 'live') {
      const gate = await loadShadowGate(supabase, state)
      if (!gate.ok) {
        return NextResponse.json({
          error: 'The shadow gate has not passed yet',
          code: 'seo_gate_not_passed',
          missing: gate.checks.filter((c) => !c.ok).map((c) => c.label),
        }, { status: 409 })
      }
    } else {
      await setSetting(supabase, SEO_SHADOW_STARTED_KEY, new Date().toISOString(), caller.userId)
    }
    await setSetting(supabase, SEO_MODE_KEY, mode, caller.userId)
    logAdminAction({
      request, adminId: caller.userId, action: 'seo_mode_changed', targetType: 'seo', targetId: SEO_MODE_KEY, reason,
      before: { mode: state.mode }, after: { mode },
    })
    return NextResponse.json({ message: mode === 'live' ? 'SEO is live: approved Tier 1 changes apply, at most 5 a week' : 'SEO is back in shadow mode', mode })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/seo/mode' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
