import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { briefClaimError, CLAIM_TTL_MINUTES } from '@/lib/seo/brief-claims'
import { getSeoCaller, isWriter, SEO_SCHEMA, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const schema = z.object({
  // One per writing attempt; a retry sends the same key and gets the same claim.
  idempotency_key: z.string().trim().min(8).max(100),
  // The brief's version from GET /briefs/[id]; a mismatch means it changed.
  version: z.number().int().positive().optional(),
})

// POST /api/admin/seo/briefs/[id]/claim (writer only, scope briefs:draft)
// Claims an approved brief for 2 hours (seo_claim_brief()): answers
// {claim_token, expires_at, version}. The draft save needs the token. The
// same idempotency key again returns the same claim, or {consumed, post_id}
// once its draft is saved. Any other claim on a claimed, drafted or
// published brief fails closed (409).
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!isWriter(caller)) {return NextResponse.json({ error: 'Only the writer key claims briefs' }, { status: 403 })}
  try {
    const parsed = schema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const supabase = createServerSupabase()
    if ((await seoSchemaVersion(supabase)) < SEO_SCHEMA.briefClaims) {
      return NextResponse.json({ error: 'Run supabase/seo_brief_claims_migration.sql first. Until then, save the draft without a claim.', code: 'seo_migration_needed' }, { status: 409 })
    }
    const { data, error } = await supabase.rpc('seo_claim_brief', {
      p_brief_id: params.id.slice(0, 255), p_key_id: caller.agentKeyId, p_idempotency_key: parsed.data.idempotency_key,
      p_version: parsed.data.version ?? null, p_ttl_minutes: CLAIM_TTL_MINUTES,
    })
    if (error) {
      const answer = briefClaimError(error)
      if (answer) {return answer}
      throw error
    }
    const r = data as { replay?: boolean; consumed?: boolean; claim_token?: string; expires_at?: string; version: number; post_id?: string }
    if (r.consumed) {return NextResponse.json({ message: 'This claim already produced a draft', consumed: true, post_id: r.post_id, version: r.version })}
    return NextResponse.json({ message: r.replay ? 'Claim already held' : 'Claimed', claim: { token: r.claim_token, expires_at: r.expires_at }, version: r.version, replay: !!r.replay }, { status: r.replay ? 200 : 201 })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/seo/briefs/[id]/claim' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
