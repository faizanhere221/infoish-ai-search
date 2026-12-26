import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { diffText, parseSeed } from '@/lib/seo/seed'
import { getSeoCaller, loadActiveSeed, NEEDS_SEO_MIGRATION, seoForbidden, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const MAX_SEED_CHARS = 200_000

const pasteSchema = z.object({
  content: z.string().trim().min(200, 'Paste the whole seed file').max(MAX_SEED_CHARS),
  note: z.string().trim().max(500).nullable().optional(),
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
    const content = parsed.data.content.replace(/\r\n/g, '\n') + '\n'
    const supabase = createServerSupabase()
    if ((await seoSchemaVersion(supabase)) < 1) {return NextResponse.json(NEEDS_SEO_MIGRATION, { status: 409 })}

    const check = parseSeed(content)
    if (check.competitors.length === 0 || check.keywords.length === 0) {
      return NextResponse.json({ error: `This doesn't look like a seed file: ${check.warnings.join(' ')}`, warnings: check.warnings }, { status: 400 })
    }

    const active = await loadActiveSeed(supabase)
    if (active && active.content.replace(/\r\n/g, '\n').trim() === content.trim()) {
      return NextResponse.json({ error: 'This is the same as the active seed.' }, { status: 400 })
    }

    const { data: last, error: lastError } = await supabase.from('seo_seeds').select('version').order('version', { ascending: false }).limit(1).maybeSingle()
    if (lastError) {throw lastError}
    const version = (last?.version ?? 0) + 1

    const { data: seed, error: seedError } = await supabase.from('seo_seeds').insert({
      version, content, status: 'proposed', source: 'paste', note: parsed.data.note ?? null, created_by: caller.userId,
    }).select('id, version').single()
    if (seedError) {
      if (seedError.code === '23505') {return NextResponse.json({ error: 'Someone saved a seed a moment ago. Reload and try again.' }, { status: 409 })}
      throw seedError
    }

    const diff = diffText(active?.content ?? '', content)
    const summary = `${check.competitors.length} competitors, ${check.keywords.length} keywords${check.warnings.length ? `. Warnings: ${check.warnings.join(' ')}` : ''}`
    const { data: approval, error: approvalError } = await supabase.from('approvals').insert({
      type: 'rule_change',
      agent: 'seo',
      priority: 'normal',
      subject: `SEO seed version ${seed.version}${active ? ` (replaces version ${active.version})` : ''}`,
      draft: diff.slice(0, 20_000),
      original_draft: diff.slice(0, 20_000),
      note: `${parsed.data.note ? `${parsed.data.note}. ` : ''}${summary}`,
      payload: { seed_id: seed.id, version: seed.version },
      dedupe_key: `seo_seed:${seed.id}`,
    }).select('id').single()
    if (approvalError) {throw approvalError}
    await supabase.from('seo_seeds').update({ approval_id: approval.id }).eq('id', seed.id)

    logAdminAction({
      request, adminId: caller.userId, action: 'seo_seed_proposed', targetType: 'seo_seed', targetId: seed.id,
      reason: parsed.data.note || 'research handoff', after: { version: seed.version, approval_id: approval.id },
    })
    return NextResponse.json({ message: `Seed version ${seed.version} is waiting in Approvals`, seed, approval_id: approval.id, warnings: check.warnings }, { status: 201 })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/seo/seeds' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
