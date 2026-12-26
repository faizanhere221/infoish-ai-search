import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { daysBetween, seedIsStale, SEED_STALE_DAYS } from '@/lib/seo/limits'
import {
  getSeoCaller, isSeoResearch, loadActiveSeed, NEEDS_SEO_MIGRATION, seoForbidden, seoSchemaVersion, seoUnauthorized,
} from '@/lib/seo/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// GET /api/admin/seo/seed/active (admins; the research key, scope seo:seed:read)
// The active seed the research task starts from: its version and markdown.
// Read-only. Agent 2 reads the same seed at /api/admin/seo/seed.
export async function GET(request: NextRequest) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!caller.isAdmin && !isSeoResearch(caller)) {return seoForbidden()}

  try {
    const supabase = createServerSupabase()
    if ((await seoSchemaVersion(supabase)) < 1) {return NextResponse.json(NEEDS_SEO_MIGRATION, { status: 409 })}
    const seed = await loadActiveSeed(supabase)
    if (!seed) {return NextResponse.json({ error: 'No active seed yet.' }, { status: 404 })}
    const activated = seed.activated_at ?? seed.created_at
    return NextResponse.json({
      seed: {
        id: seed.id,
        version: seed.version,
        content: seed.content,
        activated_at: activated,
        age_days: daysBetween(activated, new Date()),
        stale: seedIsStale(activated),
        stale_after_days: SEED_STALE_DAYS,
      },
    })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/seo/seed/active' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
