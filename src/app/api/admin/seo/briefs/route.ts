import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { BRIEFS_PER_RUN } from '@/lib/seo/limits'
import { staticBlogSlugs } from '@/lib/seo/static-pages'
import { isInternalPath, textProblems } from '@/lib/seo/values'
import { getSeoCaller, isSeoAgent, isWriter, NEEDS_SEO_MIGRATION, SEO_SCHEMA, WRITABLE_BRIEF_STATUSES, seoAgentOnly, seoForbidden, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'
import { BRIEF_EXPIRY_DAYS, expiresAt } from '@/lib/seo/shadow'
import { QUEUE_CAPS } from '@/lib/queue/rules'
import { loadSeoModeState } from '@/lib/seo/shadow-server'
import { loadAway } from '@/lib/away/server'
import { normalizeKeyword } from '@/lib/seo/seed'
import { briefCoveredBy } from '@/lib/seo/inventory'
import { loadInventory } from '@/lib/seo/inventory-server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const DAY = 86_400_000

const BRIEF_COLUMNS = 'id, slug, title, keyword, audience, country, angle, outline, sources, facts, internal_links, status, created_at, approved_at, drafted_at, published_at'

// GET /api/admin/seo/briefs
//   writer (scope briefs:read): approved briefs not drafted yet, oldest
//     approval first (?all=1 adds drafted ones, for a redraft).
//   admins: every brief, newest first (?status=).
export async function GET(request: NextRequest) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  const writer = isWriter(caller)
  if (!caller.isAdmin && !writer) {return seoForbidden()}

  try {
    const supabase = createServerSupabase()
    const version = await seoSchemaVersion(supabase)
    if (version < 1) {return NextResponse.json(NEEDS_SEO_MIGRATION, { status: 409 })}
    const sp = request.nextUrl.searchParams
    // From schema 12 a brief carries its version and claim (claimable = approved).
    const claims = version >= SEO_SCHEMA.briefClaims
    let q = supabase.from('seo_briefs').select(claims ? `${BRIEF_COLUMNS}, version, claim_expires_at` : BRIEF_COLUMNS).limit(200)
    if (writer) {
      const open = claims ? ['approved'] : ['approved', 'drafting']
      q = q.in('status', sp.get('all') === '1' ? [...WRITABLE_BRIEF_STATUSES] : open).order('approved_at', { ascending: true })
    } else {
      const status = sp.get('status')
      if (status) {q = q.eq('status', status.slice(0, 20))}
      q = q.order('created_at', { ascending: false })
    }
    const { data, error } = await q
    if (error) {throw error}
    return NextResponse.json({ briefs: data ?? [] })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/seo/briefs' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

const briefSchema = z.object({
  slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(100),
  title: z.string().trim().min(10).max(120),
  keyword: z.string().trim().min(3).max(200),
  audience: z.enum(['brand', 'creator']),
  country: z.string().regex(/^[A-Z]{2}$/).nullable().optional(),
  angle: z.string().trim().min(20).max(2000),
  outline: z.array(z.object({ heading: z.string().trim().min(3).max(200), points: z.array(z.string().max(500)).max(10).default([]) })).min(3).max(12),
  // Outside sources the writer may cite (https only).
  sources: z.array(z.object({ url: z.string().url().max(2000).refine((u) => u.startsWith('https://'), 'https only'), note: z.string().max(300).optional() })).max(15).default([]),
  // First-party numbers the post may use. Approving the brief = Faizan
  // confirms them; the writer uses no other numbers.
  facts: z.array(z.object({ fact: z.string().trim().min(5).max(500), source: z.string().max(300) })).max(15).default([]),
  internal_links: z.array(z.object({ href: z.string().max(300), label: z.string().max(100) })).max(10).default([]),
  rationale: z.string().trim().max(3000),
  evidence: z.record(z.unknown()).default({}),
  run_id: z.string().max(255).nullable().optional(),
  dedupe_key: z.string().min(1).max(255).optional(),
})

function briefText(b: z.infer<typeof briefSchema>): string {
  const lines = [
    `Title: ${b.title}`,
    `Keyword: ${b.keyword} (${b.audience}${b.country ? `, ${b.country}` : ''})`,
    `URL: /blog/${b.slug}`,
    '',
    `Angle: ${b.angle}`,
    '',
    'Outline:',
    ...b.outline.flatMap((s, i) => [`${i + 1}. ${s.heading}`, ...s.points.map((p) => `   - ${p}`)]),
  ]
  if (b.facts.length) {lines.push('', 'Facts the post may use (approving confirms them):', ...b.facts.map((f) => `- ${f.fact} (${f.source})`))}
  if (b.sources.length) {lines.push('', 'Sources:', ...b.sources.map((s) => `- ${s.url}${s.note ? ` (${s.note})` : ''}`))}
  if (b.internal_links.length) {lines.push('', 'Internal links:', ...b.internal_links.map((l) => `- ${l.label}: ${l.href}`))}
  return lines.join('\n')
}

// POST /api/admin/seo/briefs (Agent 2, scope seo:propose)
// A writing brief, added to Approvals (type brief). At most BRIEFS_PER_RUN
// briefs in 7 days; the slug must be new (no TSX post, no database post, no
// open brief). The writing task reads it only after it is approved.
export async function POST(request: NextRequest) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!isSeoAgent(caller)) {return seoAgentOnly()}

  try {
    const parsed = briefSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const b = parsed.data
    const bad = b.internal_links.find((l) => !isInternalPath(l.href))
    if (bad) {return NextResponse.json({ error: `internal_links: ${bad.href} is not a path on our site` }, { status: 400 })}
    const titleProblems = textProblems(b.title, { pricingAllowed: true })
    if (titleProblems.length) {return NextResponse.json({ error: `title: ${titleProblems.join('; ')}` }, { status: 400 })}
    if (staticBlogSlugs().includes(b.slug)) {return NextResponse.json({ error: `/blog/${b.slug} already exists` }, { status: 409 })}

    const supabase = createServerSupabase()
    const version = await seoSchemaVersion(supabase)
    if (version < 1) {return NextResponse.json(NEEDS_SEO_MIGRATION, { status: 409 })}
    // Shadow mode (schema 4): saved with shadow = true, no Approvals item,
    // limits counted among shadow briefs; the writer never sees it.
    const hasShadow = version >= SEO_SCHEMA.shadow
    // Away mode (src/lib/away): a live brief is saved as a shadow item too.
    const liveMode = hasShadow && (await loadSeoModeState(supabase, version)).mode === 'live'
    const away = liveMode && (await loadAway(supabase)).status === 'active'
    const shadow = hasShadow && (!liveMode || away)
    let openQ = supabase.from('seo_briefs').select('id, status, approval_id').eq('slug', b.slug).neq('status', 'rejected')
    let weekQ = supabase.from('seo_briefs').select('id', { count: 'exact', head: true }).gte('created_at', new Date(Date.now() - 7 * DAY).toISOString()).neq('status', 'rejected')
    let pendingQ = supabase.from('seo_briefs').select('id', { count: 'exact', head: true }).eq('status', 'proposed')
    if (hasShadow) {
      openQ = openQ.eq('shadow', shadow)
      weekQ = weekQ.eq('shadow', shadow)
      pendingQ = pendingQ.eq('shadow', shadow)
    }

    const [post, open, week, pending] = await Promise.all([
      supabase.from('blog_posts').select('id').eq('slug', b.slug).maybeSingle(),
      openQ.limit(1).maybeSingle(),
      weekQ,
      pendingQ,
    ])
    for (const r of [post, open, week, pending]) {if (r.error) {throw r.error}}
    if (open.data) {return NextResponse.json({ message: 'Already proposed', brief: open.data, duplicate: true })}
    if (post.data) {return NextResponse.json({ error: `/blog/${b.slug} already exists` }, { status: 409 })}
    if ((week.count ?? 0) >= BRIEFS_PER_RUN) {
      return NextResponse.json({ error: `${BRIEFS_PER_RUN} briefs in the last 7 days already`, code: 'seo_brief_limit' }, { status: 409 })
    }
    // Queue cap (v4.1 section 3): 3 briefs waiting for a decision at most.
    if ((pending.count ?? 0) >= QUEUE_CAPS.seo_briefs) {
      return NextResponse.json({ error: `${QUEUE_CAPS.seo_briefs} briefs are waiting for a decision already: no new ones until some are decided or expire`, code: 'queue_full' }, { status: 409 })
    }
    // Cannibalisation (schema 7, v4.1 section 6): no new post for a cluster a
    // kept page already covers. The cluster comes from the seed keyword.
    if (version >= SEO_SCHEMA.inventory) {
      const { data: kw, error: kwError } = await supabase.from('seo_keywords').select('cluster')
        .eq('keyword_norm', normalizeKeyword(b.keyword)).limit(1).maybeSingle()
      if (kwError) {throw kwError}
      const covered = briefCoveredBy(await loadInventory(supabase), kw?.cluster ?? null)
      if (covered) {return NextResponse.json({ error: covered, code: 'seo_intent_covered' }, { status: 409 })}
    }

    const { data: brief, error: briefError } = await supabase.from('seo_briefs').insert({
      slug: b.slug, title: b.title, keyword: b.keyword, audience: b.audience, country: b.country ?? null,
      angle: b.angle, outline: b.outline, sources: b.sources, facts: b.facts, internal_links: b.internal_links,
      run_id: b.run_id ?? null,
      ...(hasShadow ? { shadow, expires_at: expiresAt(new Date(), BRIEF_EXPIRY_DAYS) } : {}),
    }).select('id').single()
    if (briefError) {
      if (briefError.code === '23505') {return NextResponse.json({ message: 'Already proposed', duplicate: true })}
      throw briefError
    }
    if (shadow) {
      return NextResponse.json({ message: away ? 'Away mode: saved as a shadow brief (nothing reaches Approvals)' : 'Saved in shadow mode (nothing reaches Approvals)', brief: { id: brief.id }, shadow: true, away }, { status: 201 })
    }

    const text = briefText(b)
    const { data: approval, error: approvalError } = await supabase.from('approvals').insert({
      type: 'brief',
      agent: 'seo',
      priority: 'normal',
      subject: b.title,
      draft: text,
      original_draft: text,
      note: b.rationale,
      payload: { brief_id: brief.id, slug: b.slug, title: b.title, evidence: b.evidence },
      run_id: b.run_id ?? null,
      key_id: caller.agentKeyId,
      dedupe_key: b.dedupe_key ? `seo_brief:${b.dedupe_key}` : `seo_brief:${brief.id}`,
    }).select('id').single()
    if (approvalError) {
      await supabase.from('seo_briefs').delete().eq('id', brief.id)
      if (approvalError.code === '23505') {return NextResponse.json({ message: 'Already proposed', duplicate: true })}
      throw approvalError
    }
    await supabase.from('seo_briefs').update({ approval_id: approval.id }).eq('id', brief.id)
    return NextResponse.json({ message: 'Added to Approvals', brief: { id: brief.id, approval_id: approval.id } }, { status: 201 })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/seo/briefs' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
