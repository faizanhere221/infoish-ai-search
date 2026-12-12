import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { loadBriefingFacts } from '@/lib/outreach/briefing'
import { RETENTION_YOUTUBE_FIELDS, retentionIsLive, runOutreachRetention } from '@/lib/outreach/retention'
import { karachiToday } from '@/lib/outreach/rules'
import { NEEDS_AGENTS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { adminOnly, getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// GET ?date=YYYY-MM-DD (Karachi day, default today): the facts for Agent 7's
// daily briefing (src/lib/outreach/briefing.ts). Read-only. Agent keys need
// the briefing:read scope (middleware); people need admin or super admin.
// &retention=1 adds a DRY RUN of the retention job (outreach_retention with
// p_dry_run = true, never anything else): what it would clear and delete
// now, the fields the YouTube clear empties, and whether the cron applies it.
export async function GET(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAgent && !caller.isAdmin) {return adminOnly()}
  const sp = request.nextUrl.searchParams
  const date = sp.get('date') ?? karachiToday()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
    return NextResponse.json({ error: 'date must be YYYY-MM-DD', fields: { date: ['Use YYYY-MM-DD'] } }, { status: 400 })
  }

  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).agents) {return NextResponse.json(NEEDS_AGENTS_MIGRATION, { status: 409 })}
    const briefing = await loadBriefingFacts(supabase, date)
    if (sp.get('retention') !== '1') {return NextResponse.json({ briefing })}
    const dry = await runOutreachRetention(supabase, true)
    if (!dry.ok && dry.reason !== 'needs_migration') {captureError(dry.error, { route: 'GET /api/admin/outreach/briefing (retention dry run)' })}
    return NextResponse.json({
      briefing,
      retention: dry.ok
        ? { counts: dry.counts, live: retentionIsLive(), youtube_fields: RETENTION_YOUTUBE_FIELDS }
        : { error: dry.reason === 'needs_migration' ? 'Run supabase/outreach_retention_migration.sql first.' : 'The dry run failed.' },
    })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/briefing' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
