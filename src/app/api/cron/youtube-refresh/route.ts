import { NextRequest, NextResponse } from 'next/server'
import { waitUntil } from '@vercel/functions'
import { createServerSupabase } from '@/lib/db'
import { captureError, captureMessage } from '@/lib/error-tracking'
import { isAuthorizedCronRequest } from '@/lib/cron-auth'
import { runHourlyRefresh } from '@/lib/outreach/retention'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'
// The refresh runs after the response (waitUntil) and stops itself at
// YT_HOURLY_TIME_MS (env, ms; default 40 s, 5 to 50 s), inside this limit.
export const maxDuration = 60

const ROUTE = 'GET /api/cron/youtube-refresh'

// Runs after the response: the outcome goes to the run row in
// outreach_retention_runs (written by runHourlyRefresh) and failures to Sentry.
async function refreshInBackground() {
  try {
    const outcome = await runHourlyRefresh(createServerSupabase())
    if (!outcome.ok) {
      if (outcome.reason === 'needs_migration') {
        captureMessage('youtube-refresh: run supabase/outreach_youtube_hourly_migration.sql first', 'warning', { route: ROUTE })
        return
      }
      captureError(outcome.error, { route: ROUTE })
    }
  } catch (error) {
    captureError(error, { route: ROUTE })
  }
}

// GET /api/cron/youtube-refresh: the hourly outreach YouTube refresh. Not
// on Vercel's own cron (Hobby allows one daily cron, daily-summary): call
// it every hour from an external scheduler with the CRON_SECRET bearer, like
// message-digest (docs/NOTIFICATIONS.md). Answers 202 at once and refreshes
// after the response, so a scheduler with a 30 s timeout (cron-job.org)
// never times out. The refresh does work only while the retention job is
// live (the same gate as the daily cron) and something is due; all runs of
// a Karachi day share 2,000 quota units. Results: outreach_retention_runs.
export async function GET(request: NextRequest) {
  if (!isAuthorizedCronRequest(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  try {
    waitUntil(refreshInBackground())
    return NextResponse.json({ ok: true, started: true }, { status: 202 })
  } catch (error) {
    captureError(error, { route: ROUTE })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
