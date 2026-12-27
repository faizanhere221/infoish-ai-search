import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { activateSeed, getSeoCaller, loadActiveSeed, needsSeoFile, SEO_SCHEMA, seoForbidden, seoSchemaVersion, seoUnauthorized, type SeedRow } from '@/lib/seo/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const bodySchema = z.object({ reason: z.string().trim().min(3, 'Say why').max(500) })

// POST /api/admin/seo/seeds/[id]/reactivate (admins): seed rollback (v4.1
// section 8). Makes a superseded version that was approved before the
// active one again, through seo_activate_seed(), which also syncs its
// competitors and keywords. A never-approved seed can't come back this way.
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!caller.isAdmin) {return seoForbidden()}
  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const supabase = createServerSupabase()
    if ((await seoSchemaVersion(supabase)) < SEO_SCHEMA.seedSafety) {
      return NextResponse.json(needsSeoFile('seo_seed_safety_migration.sql'), { status: 409 })
    }
    const { data, error } = await supabase.from('seo_seeds').select('*').eq('id', params.id).maybeSingle()
    if (error) {throw error}
    const seed = data as SeedRow | null
    if (!seed) {return NextResponse.json({ error: 'Seed not found' }, { status: 404 })}
    if (seed.status !== 'superseded' || !seed.activated_at) {
      return NextResponse.json({ error: 'Only an earlier approved version can be made active again' }, { status: 409 })
    }
    const before = await loadActiveSeed(supabase)
    const { result, warnings } = await activateSeed(supabase, seed, caller.userId)
    logAdminAction({
      request, adminId: caller.userId, action: 'seo_seed_reactivated', targetType: 'seo_seed', targetId: seed.id,
      reason: parsed.data.reason, before: { active_version: before?.version ?? null }, after: { active_version: seed.version },
    })
    return NextResponse.json({ message: `Seed version ${seed.version} is active again`, result, warnings })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/seo/seeds/[id]/reactivate' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
