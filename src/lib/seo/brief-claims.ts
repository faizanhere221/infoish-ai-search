import { NextResponse } from 'next/server'

// Brief claims (supabase/seo_brief_claims_migration.sql, schema 12; v4.1
// section 4). The writer claims an approved brief with an idempotency key,
// then saves its one draft with the claim token. Every rule lives in the SQL
// functions (seo_claim_brief, seo_save_draft, seo_publish_post); this maps
// their errors to plain answers.

/** How long a claim holds the brief before it returns to approved. */
export const CLAIM_TTL_MINUTES = 120

const ANSWERS: Record<string, { status: number; error: string; code: string }> = {
  seo_brief_not_found: { status: 404, error: 'Brief not found', code: 'seo_brief_not_found' },
  seo_claim_bad_key: { status: 400, error: 'idempotency_key: 8 to 100 characters', code: 'seo_claim_bad_key' },
  seo_brief_not_claimable: { status: 409, error: 'This brief is not open for a claim (claimed by another run, drafted, published or rejected).', code: 'seo_brief_not_claimable' },
  seo_brief_version: { status: 409, error: 'The brief changed since you read it. Read it again and claim with the new version.', code: 'seo_brief_version' },
  seo_claim_expired: { status: 409, error: 'This claim ended. Read the brief again and claim it with a new idempotency key.', code: 'seo_claim_expired' },
  seo_claim_invalid: { status: 409, error: 'No claim matches this token. Claim the brief first.', code: 'seo_claim_invalid' },
  seo_draft_waiting_review: { status: 409, error: 'A draft for this brief is waiting for review. It is never overwritten; Faizan sends it back first.', code: 'seo_draft_waiting_review' },
  seo_brief_published: { status: 409, error: 'This brief is already published.', code: 'seo_brief_published' },
  seo_slug_taken: { status: 409, error: 'Another post already uses this slug.', code: 'seo_slug_taken' },
  seo_post_not_publishable: { status: 409, error: 'Only a draft waiting for review is published.', code: 'seo_post_not_publishable' },
  seo_post_sent_back: { status: 409, error: 'This draft was sent back to the writer. Publish the new version when it comes.', code: 'seo_post_sent_back' },
  seo_draft_changed: { status: 409, error: 'The draft changed since you opened it. Reload it, check it again, then publish.', code: 'seo_draft_changed' },
  seo_brief_not_ready: { status: 409, error: 'The brief behind this draft is not in the drafted state, so the draft is not published.', code: 'seo_brief_not_ready' },
}

export function briefClaimError(error: { message?: string; details?: string } | null | undefined): NextResponse | null {
  const m = error?.message ?? ''
  const key = Object.keys(ANSWERS).find((k) => m.includes(k))
  if (!key) {return null}
  const a = ANSWERS[key]
  return NextResponse.json({ error: a.error, code: a.code, ...(error?.details ? { detail: error.details } : {}) }, { status: a.status })
}
