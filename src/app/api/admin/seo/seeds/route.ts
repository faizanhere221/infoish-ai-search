import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { checkRepairLog } from '@/lib/seo/seed-repair'
import { proposeSeed } from '@/lib/seo/seed-propose'
import { getSeoCaller, loadActiveSeed, NEEDS_SEO_MIGRATION, seoForbidden, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const MAX_SEED_CHARS = 200_000

const pasteSchema = z.object({
  content: z.string().trim().min(200, 'Paste the whole seed file').max(MAX_SEED_CHARS),
  note: z.string().trim().max(500).nullable().optional(),
  // The repair_log from the check (SEO, Research "Check only", or POST /seed/validate).
  repair_log: z.unknown().optional(),
})

// GET /api/admin/seo/seeds (admins): every seed version, newest first,
// without the content, plus how many competitors / keywords are active.
export async function GET(request: NextRequest) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!caller.isAdmin) {return seoForbidden()}

  try {
    const supabase = createServerSupabase()
    if ((await seoSchemaVersion(supabase)) < 1) {return NextResponse.json({ ready: false, seeds: [] })}
    const active = await loadActiveSeed(supabase)
    const [seeds, competitors, keywords] = await Promise.all([
      supabase.from('seo_seeds').select('id, version, status, source, note, approval_id, created_at, activated_at, synced_at')
        .order('version', { ascending: false }).limit(100),
      supabase.from('seo_competitors').select('id', { count: 'exact', head: true }).eq('active', true),
      supabase.from('seo_keywords').select('id', { count: 'exact', head: true }).eq('active', true),
    ])
    for (const r of [seeds, competitors, keywords]) {if (r.error) {throw r.error}}
    return NextResponse.json({
      ready: true,
      active: active ? { id: active.id, version: active.version, activated_at: active.activated_at ?? active.created_at, content: active.content } : null,
      seeds: seeds.data ?? [],
      counts: { competitors: competitors.count ?? 0, keywords: keywords.count ?? 0 },
    })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/seo/seeds' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// POST /api/admin/seo/seeds (admins): the twice-monthly research handoff.
// Saves the pasted seed as a new version (status proposed) and adds a
// rule_change item to Approvals with the diff against the active seed.
// Approving it (approvals/[id]) makes it active and re-syncs competitors
// and keywords; rejecting it keeps the active seed.
export async function POST(request: NextRequest) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!caller.isAdmin) {return seoForbidden()}

  try {
    const parsed = pasteSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const supabase = createServerSupabase()
    if ((await seoSchemaVersion(supabase)) < 1) {return NextResponse.json(NEEDS_SEO_MIGRATION, { status: 409 })}

    const log = checkRepairLog(parsed.data.repair_log)
    if (!log.ok) {return NextResponse.json({ error: log.error, fields: { repair_log: [log.error] } }, { status: 400 })}
    const result = await proposeSeed(supabase, {
      content: parsed.data.content, note: parsed.data.note ?? null, createdBy: caller.userId, source: 'paste', repairLog: log.log,
    })
    if (!result.ok) {return NextResponse.json({ error: result.error, errors: result.errors, warnings: result.warnings }, { status: result.status })}
    const { seed, approvalId } = result

    logAdminAction({
      request, adminId: caller.userId, action: 'seo_seed_proposed', targetType: 'seo_seed', targetId: seed.id,
      reason: parsed.data.note || 'research handoff', after: { version: seed.version, approval_id: approvalId },
    })
    return NextResponse.json({ message: `Seed version ${seed.version} is waiting in Approvals`, seed, approval_id: approvalId, warnings: result.warnings }, { status: 201 })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/seo/seeds' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
