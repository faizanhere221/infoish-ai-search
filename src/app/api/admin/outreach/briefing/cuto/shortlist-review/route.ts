import { createHash } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { CUTO_AGENT, recordCutoRun } from '@/lib/outreach/cuto-briefing'
import { CUTO_COVER_EMAIL_MAX, CUTO_REVIEW_NOTE_MAX, cutoReviewProblems, shortlistVersion } from '@/lib/outreach/shortlist'
import { NEEDS_BRIEFS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const reviewSchema = z.object({
  idempotency_key: z.string().regex(/^[A-Za-z0-9._:-]{8,100}$/, '8 to 100 letters, digits or . _ : -'),
  run_id: z.string().min(1).max(255),
  approval_id: z.string().min(1).max(255),
  shortlist_version: z.string().regex(/^v[0-9a-f]{16}$/),
  review_note: z.string().trim().min(1).max(CUTO_REVIEW_NOTE_MAX),
  cover_email: z.string().trim().min(1).max(CUTO_COVER_EMAIL_MAX).optional(),
}).strict()

// A fetch is good for a review for 26 hours (the day's packet and a margin).
const RUN_MAX_AGE_MS = 26 * 3_600_000

// POST /api/admin/outreach/briefing/cuto/shortlist-review (the cuto key, scope cuto:shortlist)
// Cuto's review of a pending shortlist from its packet (schema 1.4,
// docs/cuto-schema.md): a review note and an optional cover-email draft,
// saved on the Approvals item (context.cuto_review) for Faizan. It never
// changes the rows, rates, fees, totals or creators: the body has no such
// field (strict) and the write touches context only.
//   run_id            the briefing fetch whose packet carried the shortlist
//   shortlist_version the version in that packet; 409 cuto_shortlist_changed
//                     when the shortlist changed since (fetch again)
//   idempotency_key   the same key and body answers the saved review; a
//                     different body, 409. One review per version.
export async function POST(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!(caller.isAgent && caller.agentName === CUTO_AGENT)) {
    return NextResponse.json({ error: 'Only the cuto agent key reviews a shortlist' }, { status: 403 })
  }
  try {
    const parsed = reviewSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const r = parsed.data
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).briefs) {return NextResponse.json(NEEDS_BRIEFS_MIGRATION, { status: 409 })}
    const hash = createHash('sha256').update(JSON.stringify(r)).digest('hex')

    const { data: item, error } = await supabase.from('approvals').select('id, type, agent, status, context, payload, updated_at').eq('id', r.approval_id).maybeSingle()
    if (error) {throw error}
    if (!item || item.type !== 'shortlist' || item.agent !== 'shortlist') {
      return NextResponse.json({ error: 'Unknown approval_id: send one from the packet\'s shortlists', code: 'cuto_unknown_shortlist' }, { status: 404 })
    }
    const ctx = (item.context ?? {}) as Record<string, unknown>
    const prior = (ctx.cuto_review ?? null) as { idempotency_key?: string; body_hash?: string; shortlist_version?: string } | null
    if (prior?.idempotency_key === r.idempotency_key) {
      if (prior.body_hash !== hash) {return NextResponse.json({ error: 'This idempotency_key was used for a different review', code: 'cuto_idempotency_conflict' }, { status: 409 })}
      return NextResponse.json({ message: 'Already saved', idempotent_replay: true, review: ctx.cuto_review })
    }
    if (item.status !== 'pending') {return NextResponse.json({ error: 'This shortlist was decided already', code: 'cuto_shortlist_closed' }, { status: 409 })}
    const version = shortlistVersion((item.payload ?? {}) as Record<string, unknown>)
    if (version !== r.shortlist_version) {
      return NextResponse.json({ error: 'The shortlist changed since your fetch. Fetch the briefing again and review the new version.', code: 'cuto_shortlist_changed', shortlist_version: version }, { status: 409 })
    }
    if (prior?.shortlist_version === version) {
      return NextResponse.json({ error: 'This version is reviewed already', code: 'cuto_shortlist_reviewed' }, { status: 409 })
    }

    const { data: fetchRun, error: runErr } = await supabase.from('agent_runs').select('id, status, started_at, counts')
      .eq('id', r.run_id).eq('agent', CUTO_AGENT).maybeSingle()
    if (runErr) {throw runErr}
    const kind = (fetchRun?.counts as Record<string, unknown> | undefined)?.kind
    if (!fetchRun || kind !== 'briefing_fetch' || fetchRun.status !== 'ok' || Date.now() - Date.parse(fetchRun.started_at as string) > RUN_MAX_AGE_MS) {
      return NextResponse.json({ error: 'Unknown run_id: send the run_id of a successful briefing fetch from the last 26 hours', code: 'cuto_unknown_run' }, { status: 404 })
    }

    const problems = cutoReviewProblems(r.review_note, r.cover_email ?? null)
    if (problems.length) {return NextResponse.json({ error: 'Fix the text and send it again', code: 'cuto_review_rules', problems }, { status: 400 })}

    const review = {
      idempotency_key: r.idempotency_key, body_hash: hash, run_id: r.run_id, shortlist_version: version,
      review_note: r.review_note, cover_email: r.cover_email ?? null, at: new Date().toISOString(), key_id: caller.agentKeyId,
    }
    // Context only, and only if nothing changed the item since it was read.
    const { data: saved, error: upErr } = await supabase.from('approvals')
      .update({ context: { ...ctx, cuto_review: review }, updated_at: review.at })
      .eq('id', item.id).eq('status', 'pending').eq('updated_at', item.updated_at as string).select('id').maybeSingle()
    if (upErr) {throw upErr}
    if (!saved) {return NextResponse.json({ error: 'The shortlist changed a moment ago. Fetch the briefing again.', code: 'cuto_shortlist_changed' }, { status: 409 })}
    await recordCutoRun(supabase, {
      keyId: caller.agentKeyId, status: 'ok',
      counts: { kind: 'shortlist_review', approval_id: item.id, shortlist_version: version, fetch_run_id: r.run_id, idempotency_key: r.idempotency_key, cover_email: !!r.cover_email },
    })
    const { idempotency_key: _k, body_hash: _h, ...shown } = review
    void _k; void _h
    return NextResponse.json({ message: 'Review saved on the shortlist', review: shown }, { status: 201 })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/briefing/cuto/shortlist-review' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
