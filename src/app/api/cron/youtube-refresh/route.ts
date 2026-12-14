import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { isAuthorizedCronRequest } from '@/lib/cron-auth'
import { runHourlyRefresh } from '@/lib/outreach/retention'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'
// The refresh stops itself at YT_HOURLY_TIME_MS (env, ms; default 40 s, 5 to 50 s).
export const maxDuration = 60

// GET /api/cron/youtube-refresh: the hourly outreach YouTube refresh. Not
// on Vercel's own cron (Hobby allows one daily cron, daily-summary): call
// it every hour from an external scheduler with the CRON_SECRET bearer, like
// message-digest (docs/NOTIFICATIONS.md). It does work only while the
// retention job is live (the same gate as the daily cron) and something is
// due; all runs of a Karachi day share 2,000 quota units.
export async function GET(request: NextRequest) {
  if (!isAuthorizedCronRequest(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  try {
    const outcome = await runHourlyRefresh(createServerSupabase())
    if (!outcome.ok) {
      if (outcome.reason === 'needs_migration') {
        return NextResponse.json({ ran: false, reason: 'Run supabase/outreach_youtube_hourly_migration.sql first.' })
      }
      captureError(outcome.error, { route: 'GET /api/cron/youtube-refresh' })
      return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
    }
    if (!outcome.ran) {return NextResponse.json(outcome)}
    const y = outcome.youtube
    return NextResponse.json({
      ran: true, run_id: outcome.run_id, skipped: y.skipped ?? null,
      refreshed: y.refreshed, not_found: y.not_found, errors: y.errors, quota_used: y.quota_used,
      quota_used_today: (y.quota_used_today ?? 0) + y.quota_used, left: y.left_for_tomorrow,
    })
  } catch (error) {
    captureError(error, { route: 'GET /api/cron/youtube-refresh' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
