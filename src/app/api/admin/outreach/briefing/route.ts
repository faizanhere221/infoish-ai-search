import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { loadBriefingFacts } from '@/lib/outreach/briefing'
import { legacyRetentionDryRun, RETENTION_YOUTUBE_FIELDS, runRetentionJob } from '@/lib/outreach/retention'
import { karachiToday } from '@/lib/outreach/rules'
import { NEEDS_AGENTS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { adminOnly, getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'
export const maxDuration = 60

// GET ?date=YYYY-MM-DD (Karachi day, default today): the facts for Agent 7's
// daily briefing (src/lib/outreach/briefing.ts). Read-only. Agent keys need
// the briefing:read scope (middleware); people need admin or super admin.
// &retention=1 adds a DRY RUN of the retention job (trigger 'dry', never
// anything else; one outreach_retention_runs row records it): what it would
// clear, soft-delete and hard-delete now, the fields a clear empties, the
// mode. &youtube=1 also asks the YouTube API what the refresh would do
// (uses quota, writes nothing).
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
    const dry = await runRetentionJob(supabase, { trigger: 'dry', youtube: sp.get('youtube') === '1', timeMs: 45_000 })
    if (dry.ok) {
      const r = dry.result
      return NextResponse.json({
        briefing,
        retention: { counts: r.retention, youtube: r.youtube, mode: r.mode.label, live: r.mode.cron_live, run_id: r.run_id, youtube_fields: RETENTION_YOUTUBE_FIELDS },
      })
    }
    if (dry.reason !== 'needs_migration') {
      captureError(dry.error, { route: 'GET /api/admin/outreach/briefing (retention dry run)' })
      return NextResponse.json({ briefing, retention: { error: 'The dry run failed.' } })
    }
    const legacy = await legacyRetentionDryRun(supabase)
    return NextResponse.json({
      briefing,
      retention: legacy.ok
        ? { legacy: true, counts: legacy.counts, live: false, error: 'Run supabase/outreach_youtube_refresh_migration.sql for the new rules.' }
        : { error: 'Run supabase/outreach_youtube_refresh_migration.sql first.' },
    })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/briefing' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
