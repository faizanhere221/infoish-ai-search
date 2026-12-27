import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { adminOnly, getOutreachCaller, superAdminOnly, unauthorized } from '@/lib/outreach/server'
import { AWAY_CONTINUES, AWAY_KEY, AWAY_PAUSES, firstTouchAllowed, validateAway, type AwaySetting } from '@/lib/away/rules'
import { awayTriage, loadAway } from '@/lib/away/server'
import { SEO_SCHEMA, seoSchemaVersion } from '@/lib/seo/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// Away mode (v4.1 section 3). GET: admins and agent keys with approvals:read
// (the runners read it). POST: super admins only, logged.
//   {action: 'set', start_at, end_at, first_touch_days?, note?}
//   {action: 'end'}    ends an active period now (the return triage follows)
//   {action: 'cancel'} removes a period that has not started
export async function GET(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin && !caller.isAgent) {return adminOnly()}
  try {
    const supabase = createServerSupabase()
    const away = await loadAway(supabase)
    const s = away.setting
    const triage = s && away.status === 'returned' ? await awayTriage(supabase, s.start_at, s.end_at) : null
    return NextResponse.json({
      status: away.status,
      away: s,
      first_touch_allowed: firstTouchAllowed(s),
      pauses: AWAY_PAUSES,
      continues: AWAY_CONTINUES,
      // The SQL guard on Tier 1 applies and publishing (seo_away_mode_migration.sql).
      sql_guard: (await seoSchemaVersion(supabase)) >= SEO_SCHEMA.away,
      triage,
    })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/away' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

const bodySchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('set'),
    start_at: z.string().max(40),
    end_at: z.string().max(40),
    first_touch_days: z.number().int().optional(),
    note: z.string().max(1000).nullable().optional(),
  }),
  z.object({ action: z.literal('end') }),
  z.object({ action: z.literal('cancel') }),
])

export async function POST(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (caller.isAgent || !caller.isSuperAdmin) {return superAdminOnly()}
  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const supabase = createServerSupabase()
    const before = await loadAway(supabase)
    const now = new Date()
    const body = parsed.data
    let value: AwaySetting | null
    let message: string

    if (body.action === 'set') {
      if (before.status === 'active') {
        return NextResponse.json({ error: 'Away mode is on. End it first, then set a new period.', code: 'away_active' }, { status: 409 })
      }
      const v = validateAway(body, now)
      if (!v.ok) {return NextResponse.json({ error: 'Check the highlighted fields', fields: v.errors }, { status: 400 })}
      value = { start_at: v.start_at, end_at: v.end_at, first_touch_days: v.first_touch_days, note: v.note, set_by: caller.userId, set_at: now.toISOString(), ended_early_at: null }
      message = 'Away mode set'
    } else if (body.action === 'end') {
      if (before.status !== 'active' || !before.setting) {return NextResponse.json({ error: 'Away mode is not on.' }, { status: 409 })}
      value = { ...before.setting, end_at: now.toISOString(), ended_early_at: now.toISOString() }
      message = 'Away mode ended'
    } else {
      if (before.status !== 'scheduled') {return NextResponse.json({ error: 'There is no away period waiting to start.' }, { status: 409 })}
      value = null
      message = 'Away period removed'
    }

    const { error } = value
      ? await supabase.from('outreach_settings').upsert({ key: AWAY_KEY, value, updated_by: caller.userId, updated_at: now.toISOString() })
      : await supabase.from('outreach_settings').delete().eq('key', AWAY_KEY)
    if (error) {throw error}
    logAdminAction({
      request, adminId: caller.userId, action: `away_mode_${body.action}`, targetType: 'settings', targetId: AWAY_KEY,
      reason: message, before: before.setting ? { ...before.setting } : null, after: value ? { ...value } : null,
    })
    const after = await loadAway(supabase)
    return NextResponse.json({ message, status: after.status, away: after.setting })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/away' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
