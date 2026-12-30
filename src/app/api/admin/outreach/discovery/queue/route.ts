import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { BACKUP_THRESHOLD } from '@/lib/outreach/discovery'
import { loadQueue, pendingCheckCount, QUEUE_VIEWS, queueContext, type QueueView } from '@/lib/outreach/discovery-server'
import { NEEDS_DISCOVERY_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, loadTeam, teamNameMap, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// GET /api/admin/outreach/discovery/queue?view=pending|passed|failed|skipped|brands&limit=&offset=
// (staff, never an agent key): the Check queue. Pending creator candidates
// put request rows first, then the oldest. Each row says who has it claimed
// (claim_mine for yours) and what it was suggested for.
export async function GET(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (caller.isAgent) {return NextResponse.json({ error: 'People check candidates' }, { status: 403 })}
  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).discovery) {return NextResponse.json(NEEDS_DISCOVERY_MIGRATION, { status: 409 })}
    const p = request.nextUrl.searchParams
    const view = (QUEUE_VIEWS as readonly string[]).includes(p.get('view') ?? '') ? (p.get('view') as QueueView) : 'pending'
    const limit = Math.min(Math.max(Number(p.get('limit')) || 50, 1), 100)
    const offset = Math.max(Number(p.get('offset')) || 0, 0)
    const [{ items, total }, pending, team] = await Promise.all([loadQueue(supabase, view, limit, offset), pendingCheckCount(supabase), loadTeam(supabase)])
    const names = teamNameMap(team)
    const now = Date.now()
    const rows = (await queueContext(supabase, items)).map((i) => {
      const live = Boolean(i.claimed_by && i.claim_expires_at && Date.parse(i.claim_expires_at) > now)
      return {
        ...i,
        agent_key_id: undefined,
        claimed: live,
        claim_mine: live && i.claimed_by === caller.userId,
        claimed_by_name: live && i.claimed_by ? names.get(i.claimed_by) ?? 'Someone' : null,
        checked_by_name: i.checked_by ? names.get(i.checked_by) ?? null : null,
      }
    })
    return NextResponse.json({ view, items: rows, total, pending, backup_threshold: BACKUP_THRESHOLD, limit, offset })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/discovery/queue' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
