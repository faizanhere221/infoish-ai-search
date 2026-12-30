import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { rateLimit } from '@/lib/rate-limit'
import { CANDIDATES_PER_REQUEST } from '@/lib/outreach/discovery'
import { discoveryRoom, submitCandidates } from '@/lib/outreach/discovery-server'
import { NEEDS_DISCOVERY_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const REQUESTS_PER_HOUR = 30

const bodySchema = z.object({
  creators: z.array(z.record(z.string(), z.unknown())).max(CANDIDATES_PER_REQUEST).optional(),
  brands: z.array(z.record(z.string(), z.unknown())).max(CANDIDATES_PER_REQUEST).optional(),
}).refine((b) => (b.creators?.length ?? 0) + (b.brands?.length ?? 0) > 0, { message: 'Send creators or brands' })

// POST /api/admin/outreach/discovery/candidates (the Cuto key with
// discovery:candidates, or admins): Cuto's suggestions.
// { creators?: [{ channel_url, niche, why_fits, source_url, name?, brief_id?,
//   request_id?, email?, email_found_on?, email_found_url?, flags?,
//   big_creator? }], brands?: [{ company, domain, why_fits, source_url,
//   signal? }] }, up to 50 of each. Every row gets the same checks as an
// import (duplicates, do-not-contact, fingerprints, deleted leads, blocks);
// a row that fails one is kept as skipped with the reason. Creators wait in
// the Check queue; brands go in as Found on the cuto list (with the signal,
// else waiting for the fit check). Never a source on YouTube, Instagram,
// TikTok, X or LinkedIn. The Cuto key adds at most 50 creators and 50 brands
// a Karachi day (row code outreach_discovery_cap). One result per row.
export async function POST(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  // The scope (middleware) limits agent keys to this route; only Cuto has it.
  if (!caller.isAdmin && !(caller.isAgent && caller.agentName === 'cuto')) {
    return NextResponse.json({ error: 'Only admins and Cuto send discovery candidates' }, { status: 403 })
  }
  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: `Send creators and / or brands: up to ${CANDIDATES_PER_REQUEST} of each`, fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).discovery) {return NextResponse.json(NEEDS_DISCOVERY_MIGRATION, { status: 409 })}
    if (caller.isAgent) {
      const rl = await rateLimit(`discovery-candidates:${caller.agentKeyId ?? caller.userId}`, REQUESTS_PER_HOUR, 3_600_000)
      if (!rl.allowed) {
        return NextResponse.json({ error: 'Too many candidate requests this hour', code: 'discovery_rate_limited' }, {
          status: 429, headers: { 'Retry-After': String(Math.ceil(rl.retryAfterMs / 1000)) },
        })
      }
    }
    const rows = [
      ...(parsed.data.creators ?? []).map((input, row) => ({ kind: 'creator' as const, input, row })),
      ...(parsed.data.brands ?? []).map((input, row) => ({ kind: 'brand' as const, input, row })),
    ]
    const results = await submitCandidates(supabase, caller, rows)
    const room = await discoveryRoom(supabase, caller.agentKeyId)
    const count = (f: (r: (typeof results)[number]) => boolean) => results.filter(f).length
    const summary = {
      creators_waiting: count((r) => r.kind === 'creator' && r.status === 'pending_check'),
      brands_added: count((r) => r.status === 'added'),
      signals_added: count((r) => r.status === 'signal_added'),
      skipped: count((r) => r.status === 'skipped'),
      refused: count((r) => !r.ok),
    }
    if (summary.creators_waiting + summary.brands_added + summary.signals_added > 0) {
      logAdminAction({
        request, adminId: caller.userId, action: 'outreach_discovery_candidates', targetType: 'discovery_candidates',
        targetId: results.find((r) => r.id)?.id ?? 'batch', reason: caller.isAgent ? 'cuto' : 'person', after: summary,
      })
    }
    return NextResponse.json({
      message: `${summary.creators_waiting} creators waiting for a check, ${summary.brands_added} brands added, ${summary.signals_added} signals added to brands we had, ${summary.skipped} skipped, ${summary.refused} refused`,
      summary,
      results,
      today: caller.isAgent ? room : null,
    })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/discovery/candidates' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
