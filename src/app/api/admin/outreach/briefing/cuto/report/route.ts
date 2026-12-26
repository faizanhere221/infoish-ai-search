import { createHash } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { CUTO_AGENT, recordCutoRun } from '@/lib/outreach/cuto-briefing'
import {
  compareCutoBriefing, CUTO_DELIVERY_CHANNELS, CUTO_REPORT_MODES, CUTO_TOP_N, cutoDelivery, type CutoDigest,
} from '@/lib/outreach/cuto-rules'
import { NEEDS_AGENTS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const id = z.string().min(1).max(255)
// Every field the checks read is required (schema 1.1): no defaults.
const reportSchema = z.object({
  idempotency_key: z.string().regex(/^[A-Za-z0-9._:-]{8,100}$/, '8 to 100 letters, digits or . _ : -'),
  mode: z.enum(CUTO_REPORT_MODES),
  run_id: id,
  briefing_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  delivered_at: z.string().datetime({ offset: true }),
  delivery_channel: z.enum(CUTO_DELIVERY_CHANNELS),
  decisions_top: z.array(id).max(CUTO_TOP_N),
  decision_count: z.number().int().min(0),
  others_by_type: z.record(z.number().int().min(0)).refine((o) => Object.keys(o).length <= 50, 'At most 50 types'),
  numbers: z.record(z.number().finite().nullable()).refine((o) => Object.keys(o).length <= 100, 'At most 100 numbers'),
  deals: z.array(id).max(50),
  notable: z.array(id).max(200),
  problems: z.array(z.string().min(1).max(300)).max(200),
  stale_flagged: z.boolean(),
  // Optional: Cuto's view on the order. Saved for review, never compared.
  suggested_reorder: z.object({
    ids: z.array(id).min(1).max(20),
    reason: z.string().trim().min(1).max(500),
  }).strict().optional(),
}).strict()

type Report = z.infer<typeof reportSchema>

const bodyHash = (r: Report) => createHash('sha256').update(JSON.stringify(r)).digest('hex')

// POST /api/admin/outreach/briefing/cuto/report (the cuto key, scope cuto:report)
// Cuto's delivery confirmation, schema 1.1 (docs/cuto-schema.md). Send it
// once the briefing is posted in Faizan's Muse chat (posted, not read):
// delivered_at and delivery_channel ('muse_app') say when and where. The
// 21:15 PKT fallback email goes out unless a live report of today's
// briefing_date links a successful fetch of today's packet that was not
// stale at delivery, delivered by 21:15 (cutoDelivery()). A failed fetch
// gets no report. The report also says what Cuto showed (the top 5 in the
// backend order, the decision total and the others by type, numbers by key,
// deal lead ids, reply_ids, problem keys) and whether it flagged the packet
// stale; it is compared with the digest saved at that fetch
// (compareCutoBriefing()) and saved as an agent_runs row (counts.kind
// briefing_report).
//   idempotency_key: the same key with the same body returns the saved
//   result (no new row); with a different body, 409.
//   mode 'test': compared and returned, never counted for delivery, the
//   history or the streak.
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
    const r = parsed.data
    if (Date.parse(r.delivered_at) > Date.now() + 5 * 60_000) {
      return NextResponse.json({ error: 'delivered_at is in the future', fields: { delivered_at: ['Send the time the briefing was posted'] } }, { status: 400 })
    }
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).agents) {return NextResponse.json(NEEDS_AGENTS_MIGRATION, { status: 409 })}

    // Idempotency: one report per key.
    const hash = bodyHash(r)
    const { data: prior, error: priorErr } = await supabase.from('agent_runs').select('id, counts')
      .eq('agent', CUTO_AGENT).eq('counts->>kind', 'briefing_report').eq('counts->>idempotency_key', r.idempotency_key)
      .order('started_at', { ascending: true }).limit(1).maybeSingle()
    if (priorErr) {throw priorErr}
    if (prior) {
      const pc = (prior.counts ?? {}) as Record<string, unknown>
      if (pc.body_hash !== hash) {
        return NextResponse.json({ error: 'This idempotency_key was used for a different report', code: 'cuto_idempotency_conflict' }, { status: 409 })
      }
      return NextResponse.json({ message: 'Already saved', idempotent_replay: true, report_id: prior.id, mode: pc.mode, delivery: pc.delivery ?? null, comparison: pc.comparison ?? null })
    }

    const { data: fetchRun, error } = await supabase.from('agent_runs').select('id, status, started_at, counts')
      .eq('id', r.run_id).eq('agent', CUTO_AGENT).maybeSingle()
    if (error) {throw error}
    const counts = (fetchRun?.counts ?? {}) as { kind?: string; briefing_date?: string; mode?: string; digest?: CutoDigest }
    const fetchMode = counts.mode === 'test' ? 'test' : 'live'
    // A live report needs a live fetch; a test report can use either.
    if (!fetchRun || counts.kind !== 'briefing_fetch' || fetchRun.status !== 'ok' || !counts.digest || counts.briefing_date !== r.briefing_date
      || (r.mode === 'live' && fetchMode === 'test')) {
      return NextResponse.json({ error: 'Unknown run_id: send the run_id of a successful briefing fetch for this briefing_date (a live report needs a live fetch)', code: 'cuto_unknown_run' }, { status: 404 })
    }
    const fetchedAt = fetchRun.started_at as string
    const comparison = compareCutoBriefing(counts.digest, r, fetchedAt)
    const crmAsOf = counts.digest.sources?.find((s) => s.affects_packet)?.as_of ?? fetchedAt
    const delivery = cutoDelivery(r.briefing_date,
      [{ id: r.run_id, status: 'ok', started_at: fetchedAt, briefing_date: r.briefing_date, crm_as_of: crmAsOf }],
      [{ fetch_run_id: r.run_id, briefing_date: r.briefing_date, delivered_at: r.delivered_at, delivery_channel: r.delivery_channel, reported_at: new Date().toISOString() }])
    const reportId = await recordCutoRun(supabase, {
      keyId: caller.agentKeyId, status: 'ok',
      counts: {
        kind: 'briefing_report', mode: r.mode, idempotency_key: r.idempotency_key, body_hash: hash,
        briefing_date: r.briefing_date, fetch_run_id: r.run_id,
        delivered_at: r.delivered_at, delivery_channel: r.delivery_channel, delivery_status: delivery.status, delivery, comparison,
        ...(r.suggested_reorder ? { suggested_reorder: r.suggested_reorder } : {}),
      },
    })
    const message = r.mode === 'test'
      ? 'Test report saved: compared, never counted for delivery or the streak'
      : delivery.confirmed ? 'Delivery confirmed' : `Delivery not confirmed: ${delivery.detail}. The 21:15 PKT fallback still sends.`
    return NextResponse.json({ message, report_id: reportId, mode: r.mode, delivery, comparison })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/briefing/cuto/report' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
