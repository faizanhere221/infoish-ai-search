import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { BACKUP_THRESHOLD, backupNeeded } from '@/lib/outreach/discovery'
import { pendingCheckCount } from '@/lib/outreach/discovery-server'
import { NEEDS_DISCOVERY_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// GET /api/admin/outreach/discovery/backup (the creator_discovery key with
// discovery:backup, or staff): the backup gate for the YouTube API job. Cuto
// is the main source of creators; the backup runs only while fewer than
// BACKUP_THRESHOLD (20) creator candidates wait in the Check queue.
// Answers { run, pending_checks, threshold }. Before the discovery
// migration there is no queue: { run: true, pending_checks: null }.
export async function GET(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (caller.isAgent && caller.agentName !== 'creator_discovery') {
    return NextResponse.json({ error: 'Only the creator discovery job reads the backup gate' }, { status: 403 })
  }
  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).discovery) {
      // Staff see the migration answer; the job keeps running as before.
      if (!caller.isAgent) {return NextResponse.json(NEEDS_DISCOVERY_MIGRATION, { status: 409 })}
      return NextResponse.json({ run: true, pending_checks: null, threshold: BACKUP_THRESHOLD })
    }
    const pending = await pendingCheckCount(supabase)
    return NextResponse.json({ run: backupNeeded(pending), pending_checks: pending, threshold: BACKUP_THRESHOLD })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/discovery/backup' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
