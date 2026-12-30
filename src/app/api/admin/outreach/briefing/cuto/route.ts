import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { buildCutoBriefing, CUTO_AGENT, CUTO_BASE_URL, recordCutoRun } from '@/lib/outreach/cuto-briefing'
import { CUTO_RATE_LIMIT_PER_HOUR, CUTO_SCHEMA_VERSION } from '@/lib/outreach/cuto-rules'
import { karachiToday } from '@/lib/outreach/rules'
import { NEEDS_AGENTS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { adminOnly, getOutreachCaller, unauthorized } from '@/lib/outreach/server'
import { rateLimit } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'
export const maxDuration = 60

// GET /api/admin/outreach/briefing/cuto?date=YYYY-MM-DD (Karachi day, default today)
// Cuto's daily briefing, schema 1.1 (src/lib/outreach/cuto-briefing.ts,
// contract in docs/cuto-schema.md): freshness per source, totals, the top 5
// decisions in detail and the rest counted by type, deals (20 max), numbers
// with definitions and comparison periods, notable replies with reply_ids
// (no message bodies, no email addresses), problems, tomorrow, the API docs.
//   The cuto agent key (scope cuto:fetch): every fetch is an agent_runs row
//   (counts.kind briefing_fetch, status ok / error, with the digest the
//   report is compared against); the answer carries its run_id. 20 an hour.
//   ?mode=test: logged as a test fetch, never counted for delivery.
//   Admins: the same briefing as a preview (preview: true), never logged.
export async function GET(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  const isCuto = caller.isAgent && caller.agentName === CUTO_AGENT
  if (!isCuto && !caller.isAdmin) {return adminOnly()}
  const date = request.nextUrl.searchParams.get('date') ?? karachiToday()
  const modeParam = request.nextUrl.searchParams.get('mode') ?? 'live'
  if (modeParam !== 'live' && modeParam !== 'test') {
    return NextResponse.json({ error: 'mode must be live or test', fields: { mode: ['Use live or test'] } }, { status: 400 })
  }
  const mode = modeParam
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
    return NextResponse.json({ error: 'date must be YYYY-MM-DD', fields: { date: ['Use YYYY-MM-DD'] } }, { status: 400 })
  }

  const supabase = createServerSupabase()
  try {
    if (!(await outreachFeatures(supabase)).agents) {return NextResponse.json(NEEDS_AGENTS_MIGRATION, { status: 409 })}
    if (isCuto) {
      const rl = await rateLimit(`cuto-briefing:${caller.agentKeyId ?? caller.userId}`, CUTO_RATE_LIMIT_PER_HOUR, 3_600_000)
      if (!rl.allowed) {
        return NextResponse.json({ error: 'Too many briefing fetches this hour', code: 'cuto_rate_limited' }, {
          status: 429, headers: { 'Retry-After': String(Math.ceil(rl.retryAfterMs / 1000)) },
        })
      }
    }
    const { briefing, digest } = await buildCutoBriefing(supabase, date, CUTO_BASE_URL, new Date(), caller.agentKeyId ?? null)
    if (!isCuto) {return NextResponse.json({ ...briefing, run_id: null, preview: true })}
    const runId = await recordCutoRun(supabase, {
      keyId: caller.agentKeyId, status: 'ok',
      counts: { kind: 'briefing_fetch', briefing_date: date, schema_version: CUTO_SCHEMA_VERSION, mode, digest },
    })
    return NextResponse.json({ ...briefing, mode, run_id: runId })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/briefing/cuto' })
    // A failed fetch is logged too: the 21:15 fallback sends the full briefing.
    if (isCuto) {
      try {
        await recordCutoRun(supabase, { keyId: caller.agentKeyId, status: 'error', counts: { kind: 'briefing_fetch', briefing_date: date, mode }, error: 'Server error building the briefing' })
      } catch (logErr) {
        captureError(logErr, { route: 'GET /api/admin/outreach/briefing/cuto', step: 'log failed fetch' })
      }
    }
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
