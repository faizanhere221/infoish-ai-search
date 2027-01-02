import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { BRIEFS_PER_RUN } from '@/lib/seo/limits'
import { staticBlogSlugs } from '@/lib/seo/static-pages'
import { isInternalPath, textProblems } from '@/lib/seo/values'
import { getSeoCaller, needsSeoFile, SEO_SCHEMA, seoForbidden, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'
import { BRIEF_EXPIRY_DAYS, expiresAt, shadowBriefSendProblem } from '@/lib/seo/shadow'
import { loadSeoModeState } from '@/lib/seo/shadow-server'
import { QUEUE_CAPS } from '@/lib/queue/rules'
import { loadAway } from '@/lib/away/server'
import { normalizeKeyword } from '@/lib/seo/seed'
import { briefCoveredBy } from '@/lib/seo/inventory'
import { loadInventory } from '@/lib/seo/inventory-server'
import { briefText, type BriefTextInput } from '@/lib/seo/brief-text'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const DAY = 86_400_000
const bodySchema = z.object({ reason: z.string().trim().max(500).optional() }).default({})

type BriefRow = BriefTextInput & { id: string; status: string; shadow: boolean; expires_at: string | null; created_at: string; run_id: string | null }

// POST /api/admin/seo/briefs/[id]/send (super admins)
// Sends a shadow brief (saved while SEO was in shadow mode) to Approvals as
// if Agent 2 had proposed it now. Live mode only, never while away
// (shadowBriefSendProblem()). Every check of the agent's POST /briefs runs
// again: the slug is new, the title and links pass, the cluster is not
// covered, and the live limits (BRIEFS_PER_RUN in 7 days, QUEUE_CAPS.seo_briefs
// waiting). The brief turns live in one conditional UPDATE (shadow = true,
// status proposed), so a double click sends it once; the limits are counted
// again after it, and an overshoot puts it back in shadow (fails closed).
// created_at and expires_at move to now, so the 7-day limit and the 21-day
// expiry count from the send. Logged with logAdminAction.
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!caller.isSuperAdmin) {return seoForbidden()}

  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => ({})))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const supabase = createServerSupabase()
    const version = await seoSchemaVersion(supabase)
    if (version < SEO_SCHEMA.shadow) {return NextResponse.json(needsSeoFile('seo_shadow_migration.sql'), { status: 409 })}

    const id = String(params.id).slice(0, 255)
    const { data: row, error: rowError } = await supabase.from('seo_briefs')
      .select('id, slug, title, keyword, audience, country, angle, outline, sources, facts, internal_links, status, shadow, expires_at, created_at, run_id')
      .eq('id', id).maybeSingle()
    if (rowError) {throw rowError}
    if (!row) {return NextResponse.json({ error: 'Brief not found' }, { status: 404 })}
    const b = row as BriefRow

    const mode = (await loadSeoModeState(supabase, version)).mode
    const away = (await loadAway(supabase)).status === 'active'
    const problem = shadowBriefSendProblem({ mode, away, shadow: b.shadow, status: b.status, expires_at: b.expires_at })
    if (problem) {return NextResponse.json({ error: problem, code: 'seo_brief_not_sendable' }, { status: 409 })}

    // The agent route's content checks, again.
    const bad = (b.internal_links ?? []).find((l) => !isInternalPath(l.href))
    if (bad) {return NextResponse.json({ error: `internal_links: ${bad.href} is not a path on our site` }, { status: 409 })}
    const titleProblems = textProblems(b.title, { pricingAllowed: true })
    if (titleProblems.length) {return NextResponse.json({ error: `title: ${titleProblems.join('; ')}` }, { status: 409 })}
    if (staticBlogSlugs().includes(b.slug)) {return NextResponse.json({ error: `/blog/${b.slug} already exists` }, { status: 409 })}
    const [post, open] = await Promise.all([
      supabase.from('blog_posts').select('id').eq('slug', b.slug).maybeSingle(),
      supabase.from('seo_briefs').select('id').eq('slug', b.slug).eq('shadow', false).neq('status', 'rejected').limit(1).maybeSingle(),
    ])
    for (const r of [post, open]) {if (r.error) {throw r.error}}
    if (post.data) {return NextResponse.json({ error: `/blog/${b.slug} already exists` }, { status: 409 })}
    if (open.data) {return NextResponse.json({ error: `A live brief for /blog/${b.slug} exists already`, code: 'seo_brief_duplicate' }, { status: 409 })}
    if (version >= SEO_SCHEMA.inventory) {
      const { data: kw, error: kwError } = await supabase.from('seo_keywords').select('cluster')
        .eq('keyword_norm', normalizeKeyword(b.keyword)).limit(1).maybeSingle()
      if (kwError) {throw kwError}
      const covered = briefCoveredBy(await loadInventory(supabase), kw?.cluster ?? null)
      if (covered) {return NextResponse.json({ error: covered, code: 'seo_intent_covered' }, { status: 409 })}
    }

    // Live limits before and after the switch (the after count includes this brief).
    const countLive = async () => {
      const [week, pending] = await Promise.all([
        supabase.from('seo_briefs').select('id', { count: 'exact', head: true }).eq('shadow', false).neq('status', 'rejected')
          .gte('created_at', new Date(Date.now() - 7 * DAY).toISOString()),
        supabase.from('seo_briefs').select('id', { count: 'exact', head: true }).eq('shadow', false).eq('status', 'proposed'),
      ])
      for (const r of [week, pending]) {if (r.error) {throw r.error}}
      return { week: week.count ?? 0, pending: pending.count ?? 0 }
    }
    const limitError = (c: { week: number; pending: number }, extra: number) => {
      if (c.week + extra > BRIEFS_PER_RUN) {return NextResponse.json({ error: `${BRIEFS_PER_RUN} live briefs in the last 7 days already`, code: 'seo_brief_limit' }, { status: 409 })}
      if (c.pending + extra > QUEUE_CAPS.seo_briefs) {return NextResponse.json({ error: `${QUEUE_CAPS.seo_briefs} briefs are waiting for a decision already: decide some first`, code: 'queue_full' }, { status: 409 })}
      return null
    }
    const before = limitError(await countLive(), 1)
    if (before) {return before}

    const now = new Date()
    const { data: flipped, error: flipError } = await supabase.from('seo_briefs')
      .update({ shadow: false, created_at: now.toISOString(), expires_at: expiresAt(now, BRIEF_EXPIRY_DAYS) })
      .eq('id', b.id).eq('shadow', true).eq('status', 'proposed').select('id').maybeSingle()
    if (flipError) {
      if (flipError.code === '23505') {return NextResponse.json({ error: `A live brief for /blog/${b.slug} exists already`, code: 'seo_brief_duplicate' }, { status: 409 })}
      throw flipError
    }
    if (!flipped) {return NextResponse.json({ error: 'This brief was sent or changed already', code: 'seo_brief_not_sendable' }, { status: 409 })}
    const restore = () => supabase.from('seo_briefs').update({ shadow: true, created_at: b.created_at, expires_at: b.expires_at }).eq('id', b.id).eq('shadow', false).eq('status', 'proposed')

    const after = limitError(await countLive(), 0)
    if (after) {
      await restore()
      return after
    }

    const text = briefText(b)
    const note = `Proposed by Agent 2 in shadow mode on ${b.created_at.slice(0, 10)}; sent to Approvals by a super admin on ${now.toISOString().slice(0, 10)}.${parsed.data.reason ? ` ${parsed.data.reason}` : ''}`
    const { data: approval, error: approvalError } = await supabase.from('approvals').insert({
      type: 'brief',
      agent: 'seo',
      priority: 'normal',
      subject: b.title,
      draft: text,
      original_draft: text,
      note,
      payload: { brief_id: b.id, slug: b.slug, title: b.title, evidence: { from_shadow: true, shadow_created_at: b.created_at } },
      run_id: b.run_id ?? null,
      dedupe_key: `seo_brief:${b.id}`,
    }).select('id').single()
    if (approvalError) {
      await restore()
      if (approvalError.code === '23505') {return NextResponse.json({ error: 'This brief is on Approvals already', code: 'seo_brief_duplicate' }, { status: 409 })}
      throw approvalError
    }
    const { error: linkError } = await supabase.from('seo_briefs').update({ approval_id: approval.id }).eq('id', b.id)
    if (linkError) {throw linkError}
    logAdminAction({
      request, adminId: caller.userId, action: 'seo_shadow_brief_sent', targetType: 'seo_brief', targetId: b.id, reason: parsed.data.reason || 'Shadow brief sent to Approvals',
      before: { shadow: true }, after: { shadow: false, approval_id: approval.id },
    })
    return NextResponse.json({ message: 'Sent to Approvals', brief: { id: b.id, approval_id: approval.id } }, { status: 201 })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/seo/briefs/[id]/send' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
