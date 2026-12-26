import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { requireSuperAdmin } from '@/lib/admin-auth'
import { logAdminAction } from '@/lib/admin-action'
import { loadCutoDays, loadHandover } from '@/lib/outreach/cuto-briefing'
import { BRIEFING_HANDOVER_KEY, CUTO_STREAK_NEEDED, cutoStreak } from '@/lib/outreach/cuto-rules'
import { karachiToday } from '@/lib/outreach/rules'
import { NEEDS_AGENTS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const bodySchema = z.object({
  on: z.boolean(),
  reason: z.string().trim().min(3).max(500),
}).strict()

// POST /api/admin/outreach/briefing/handover (super admin) {on, reason}
// Never automatic: a person clicks it on the Cuto page.
//   on:  only after Cuto's briefing matched the backend facts 5 days in a
//        row. The Railway briefing then sends alerts only, plus the 21:15
//        PKT fallback: no good Cuto fetch today = the full briefing by email.
//   off: any time. The Railway briefing sends the full briefing again.
// Logged with logAdminAction.
export async function POST(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  const denied = requireSuperAdmin(request)
  if (denied) {return denied}

  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).agents) {return NextResponse.json(NEEDS_AGENTS_MIGRATION, { status: 409 })}
    const { on, reason } = parsed.data
    const current = await loadHandover(supabase)
    if (current.on === on) {return NextResponse.json({ message: on ? 'Cuto already sends the briefing' : 'The backend already sends the briefing', handover: current })}

    if (on) {
      const today = karachiToday()
      const days = await loadCutoDays(supabase, today)
      const streak = cutoStreak(days.filter((d) => d.pass !== null).map((d) => ({ date: d.date, pass: d.pass === true })), today)
      if (streak < CUTO_STREAK_NEEDED) {
        return NextResponse.json({
          error: `Cuto's briefing has matched ${streak} day(s) in a row; ${CUTO_STREAK_NEEDED} are needed`,
          code: 'cuto_streak_short', streak, streak_needed: CUTO_STREAK_NEEDED,
        }, { status: 409 })
      }
    }
    const next = { on, at: new Date().toISOString(), by: caller.userId }
    const { error } = await supabase.from('outreach_settings')
      .upsert({ key: BRIEFING_HANDOVER_KEY, value: next, updated_by: caller.userId, updated_at: next.at })
    if (error) {throw error}
    logAdminAction({
      request, adminId: caller.userId, action: 'briefing_handover_changed', targetType: 'outreach', targetId: BRIEFING_HANDOVER_KEY, reason,
      before: { on: current.on }, after: { on },
    })
    return NextResponse.json({
      message: on ? 'Cuto sends the briefing. The backend sends alerts and the 21:15 fallback.' : 'The backend sends the full briefing again.',
      handover: next,
    })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/briefing/handover' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
