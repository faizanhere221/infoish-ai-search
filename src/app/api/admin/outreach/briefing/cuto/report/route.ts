import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { CUTO_AGENT, recordCutoRun } from '@/lib/outreach/cuto-briefing'
import { compareCutoBriefing, type CutoDigest } from '@/lib/outreach/cuto-rules'
import { NEEDS_AGENTS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const id = z.string().min(1).max(255)
const reportSchema = z.object({
  run_id: id,
  briefing_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  delivered_at: z.string().datetime({ offset: true }),
  channel: z.string().max(50).optional(),
  decisions_top: z.array(id).max(50),
  decision_count: z.number().int().min(0),
  numbers: z.record(z.number().nullable()).refine((o) => Object.keys(o).length <= 100, 'At most 100 numbers'),
  deals: z.array(id).max(200).default([]),
  notable: z.array(id).max(200).default([]),
  problems: z.array(z.string().max(300)).max(200).default([]),
  stale_flagged: z.boolean(),
}).strict()

// POST /api/admin/outreach/briefing/cuto/report (the cuto key, scope cuto:briefing)
// After Cuto delivers its briefing: what it showed (top decisions in order,
// the decision count, numbers by key, deal and notable lead ids, problem
// keys), when it was delivered and whether it flagged stale data. Compared
// with the digest saved at that fetch (compareCutoBriefing(): accuracy,
// omissions, ranking, stale data, delivery by 21:15 PKT) and saved as an
// agent_runs row (counts.kind briefing_report). The latest report per day
// counts for the handover streak.
export async function POST(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!(caller.isAgent && caller.agentName === CUTO_AGENT)) {
    return NextResponse.json({ error: 'Only the cuto agent key reports a briefing' }, { status: 403 })
  }

  try {
    const parsed = reportSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).agents) {return NextResponse.json(NEEDS_AGENTS_MIGRATION, { status: 409 })}
    const r = parsed.data
    const { data: fetchRun, error } = await supabase.from('agent_runs').select('id, status, started_at, counts')
      .eq('id', r.run_id).eq('agent', CUTO_AGENT).maybeSingle()
    if (error) {throw error}
    const counts = (fetchRun?.counts ?? {}) as { kind?: string; briefing_date?: string; digest?: CutoDigest }
    if (!fetchRun || counts.kind !== 'briefing_fetch' || fetchRun.status !== 'ok' || !counts.digest || counts.briefing_date !== r.briefing_date) {
      return NextResponse.json({ error: 'Unknown run_id: send the run_id of a successful briefing fetch for this briefing_date' }, { status: 404 })
    }
    const comparison = compareCutoBriefing(counts.digest, r, fetchRun.started_at as string)
    const reportId = await recordCutoRun(supabase, {
      keyId: caller.agentKeyId, status: 'ok',
      counts: {
        kind: 'briefing_report', briefing_date: r.briefing_date, fetch_run_id: r.run_id, delivered_at: r.delivered_at,
        channel: r.channel ?? null, comparison,
      },
    })
    return NextResponse.json({ message: comparison.pass ? 'Matches the backend facts' : 'Does not match the backend facts', report_id: reportId, comparison })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/briefing/cuto/report' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
