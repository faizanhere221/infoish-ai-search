import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { karachiToday } from '@/lib/outreach/rules'
import { isMissingSchema, NEEDS_AGENTS_MIGRATION, NEEDS_FOLLOWUPS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { MAILBOX_AGENT_FIELDS, mailboxCreateSchema } from '@/lib/outreach/schemas'
import { adminOnly, getOutreachCaller, loadTeam, unauthorized } from '@/lib/outreach/server'
import { capacitySummary, loadMailboxesWithUsage, loadUserStats, memberPaces } from '@/lib/outreach/stats'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// GET: every mailbox with today's limit and sends, plus total capacity vs
// what the monthly targets need. Everyone on the team sees it.
export async function GET(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}

  try {
    const supabase = createServerSupabase()
    const today = karachiToday()
    const [mailboxes, team, stats, features] = await Promise.all([
      loadMailboxesWithUsage(supabase, today),
      loadTeam(supabase),
      loadUserStats(supabase, today),
      outreachFeatures(supabase),
    ])
    const capacity = capacitySummary(mailboxes, memberPaces(team, stats, today))
    // webmailUrl: the webmail_url column exists (outreach_followups_migration.sql).
    // agentSettings: agent_enabled + follow-up settings exist (outreach_agents_migration.sql).
    return NextResponse.json({ mailboxes, capacity, today, features: { webmailUrl: features.followUps, agentSettings: features.agents } })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/mailboxes' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// POST (admin): add a mailbox.
export async function POST(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin) {return adminOnly()}

  try {
    const parsed = mailboxCreateSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }

    // webmail_url only when set, so adding a mailbox works before the follow-ups migration.
    const { webmail_url, ...fields } = parsed.data
    const row: Record<string, unknown> = webmail_url ? { ...fields, webmail_url } : fields
    const supabase = createServerSupabase()
    const { data, error } = await supabase.from('outreach_mailboxes').insert(row).select('*').single()
    if (error) {
      if (isMissingSchema(error) && MAILBOX_AGENT_FIELDS.some((k) => fields[k] !== undefined)) {return NextResponse.json(NEEDS_AGENTS_MIGRATION, { status: 409 })}
      if (webmail_url && isMissingSchema(error)) {return NextResponse.json(NEEDS_FOLLOWUPS_MIGRATION, { status: 409 })}
      if (error.code === '23505') {return NextResponse.json({ error: 'This mailbox already exists' }, { status: 409 })}
      if (error.code === '23503') {return NextResponse.json({ error: 'Owner not found' }, { status: 400 })}
      captureError(error, { route: 'POST /api/admin/outreach/mailboxes' })
      return NextResponse.json({ error: 'Failed to add mailbox' }, { status: 500 })
    }

    logAdminAction({
      request, adminId: caller.userId, action: 'outreach_mailbox_added', targetType: 'outreach_mailbox',
      targetId: data.id, reason: 'mailbox added', after: parsed.data,
    })
    return NextResponse.json({ message: 'Mailbox added', mailbox: data }, { status: 201 })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/mailboxes' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
