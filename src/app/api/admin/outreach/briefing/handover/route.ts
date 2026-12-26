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
  // Turning on: the super admin confirms they read Cuto's actual text for the streak days.
  read_confirmed: z.boolean().optional(),
}).strict()

// POST /api/admin/outreach/briefing/handover (super admin) {on, reason}
// Never automatic: a person clicks it on the Cuto page.
//   on:  only after 5 matching days in a row (checks pass, delivery
//        confirmed in the window, not a quiet day), and read_confirmed: true
//        (the person read Cuto's actual text for those days; the dates are
//        logged). The Railway briefing then sends alerts only, plus the
//        21:15 PKT fallback: no confirmed delivery = the full briefing by email.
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
    const { on, reason, read_confirmed: readConfirmed } = parsed.data
    const current = await loadHandover(supabase)
    let readDays: string[] = []
    if (current.on === on) {return NextResponse.json({ message: on ? 'Cuto already sends the briefing' : 'The backend already sends the briefing', handover: current })}

    if (on) {
      const today = karachiToday()
      const days = await loadCutoDays(supabase, today)
      const s = cutoStreak(days.filter((d) => d.pass !== null).map((d) => ({ date: d.date, pass: d.pass === true, quiet: d.quiet === true })), today)
      if (s.streak < CUTO_STREAK_NEEDED) {
        return NextResponse.json({
          error: `Cuto's briefing has matched ${s.streak} day(s) in a row; ${CUTO_STREAK_NEEDED} are needed`,
          code: 'cuto_streak_short', streak: s.streak, streak_needed: CUTO_STREAK_NEEDED,
        }, { status: 409 })
      }
      if (readConfirmed !== true) {
        return NextResponse.json({
          error: "Confirm you read Cuto's actual briefing text for these days",
          code: 'cuto_read_not_confirmed', fields: { read_confirmed: [`Read Cuto's text for ${s.dates.join(', ')}`] }, streak_dates: s.dates,
        }, { status: 400 })
      }
      readDays = s.dates
    }
    const next = { on, at: new Date().toISOString(), by: caller.userId, ...(on ? { read_confirmed_days: readDays } : {}) }
    const { error } = await supabase.from('outreach_settings')
      .upsert({ key: BRIEFING_HANDOVER_KEY, value: next, updated_by: caller.userId, updated_at: next.at })
    if (error) {throw error}
    logAdminAction({
      request, adminId: caller.userId, action: 'briefing_handover_changed', targetType: 'outreach', targetId: BRIEFING_HANDOVER_KEY, reason,
      before: { on: current.on }, after: { on, ...(on ? { read_confirmed_days: readDays } : {}) },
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
