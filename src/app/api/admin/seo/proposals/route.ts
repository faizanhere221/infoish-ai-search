import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { loadCreatorCounts, verifiedCount } from '@/lib/seo/creator-counts'
import {
  NEW_PAGES_PER_WEEK, PAGE_COOLDOWN_DAYS, REAL_CREATOR_MIN, TIER1_KINDS, TIER1_PER_WEEK,
} from '@/lib/seo/limits'
import { STATIC_PAGES } from '@/lib/seo/static-pages'
import { checkTier1Values, isOverridePath } from '@/lib/seo/values'
import { getSeoCaller, isSeoAgent, NEEDS_SEO_MIGRATION, SEO_SCHEMA, seoAgentOnly, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'
import { expiresAt, PROPOSAL_EXPIRY_DAYS } from '@/lib/seo/shadow'
import { QUEUE_CAPS } from '@/lib/queue/rules'
import { loadSeoModeState } from '@/lib/seo/shadow-server'
import { loadAway } from '@/lib/away/server'
import { loadOverrideRow, tier1PageProblems } from '@/lib/seo/live-verify'
import { buildRollbackPlan, type RollbackPlan } from '@/lib/seo/verify'
import { NICHES } from '@/utils/constants'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const DAY = 86_400_000

// Which kinds belong to which tier. Tier 1 is the only tier ever applied,
// and only when a person approves it.
const KINDS_BY_TIER: Record<number, readonly string[]> = {
  0: ['report', 'measurement'],
  1: TIER1_KINDS,
  2: ['page', 'refresh', 'schema', 'broken_link'],
  3: ['tier3'],
  4: ['task'],
}

const evidenceRow = z.object({
  query: z.string().max(1000).optional(),
  page: z.string().max(2000).optional(),
  country: z.string().max(3).optional(),
  clicks: z.number().min(0).optional(),
  impressions: z.number().min(0).optional(),
  ctr: z.number().min(0).max(1).optional(),
  position: z.number().min(0).max(1000).optional(),
})

const bodySchema = z.object({
  tier: z.number().int().min(0).max(4),
  kind: z.string().max(30),
  path: z.string().max(500).nullable().optional(),
  query: z.string().max(1000).nullable().optional(),
  title: z.string().trim().min(3).max(300),
  rationale: z.string().trim().max(5000).nullable().optional(),
  // A readable version for the card (report text, task steps, page plan).
  details: z.string().max(20_000).nullable().optional(),
  evidence: z.object({
    summary: z.string().max(2000).optional(),
    window: z.string().max(100).optional(),
    rows: z.array(evidenceRow).max(50).optional(),
  }).passthrough().default({}),
  before: z.record(z.unknown()).nullable().optional(),
  after: z.record(z.unknown()).nullable().optional(),
  // Page candidates (tier 2, kind page): the country (ISO) and niche the page covers.
  country: z.string().regex(/^[A-Z]{2}$/).nullable().optional(),
  niche: z.string().max(100).nullable().optional(),
  run_id: z.string().max(255).nullable().optional(),
  dedupe_key: z.string().min(1).max(255),
  // Evidence and provenance ids (seo_sources, from the seed validation step).
  source_ids: z.array(z.string().max(255)).max(50).optional(),
})

// Limits count shadow rows and live rows apart, so the shadow week shows
// the real volume and live counting starts fresh at the switch.
function sameLane<Q>(q: Q, hasShadow: boolean, shadow: boolean): Q {
  return hasShadow ? (q as unknown as { eq: (column: string, value: boolean) => Q }).eq('shadow', shadow) : q
}

const approvalTypeFor = (tier: number) => (tier === 4 ? 'task' : tier === 0 ? 'report' : 'seo_proposal')

// POST /api/admin/seo/proposals (Agent 2, scope seo:propose)
// Adds a proposal and its Approvals item. Refused here, before anything
// reaches Approvals:
//   * a kind that doesn't belong to its tier
//   * Tier 1: a path that isn't one of our public pages, a value that breaks
//     the content rules (values.ts: lengths, banned words, dashes, pricing
//     wording = Tier 3), a page changed in the last 28 days, a page with a
//     Tier 1 proposal already pending, more than 5 Tier 1 proposals in 7 days
//   * Tier 2 page: fewer than 10 verified creator profiles for its country /
//     niche (propose a Tier 4 "recruit creators" task instead), more than 3
//     page proposals in 7 days
// Approving never happens here; approving in Approvals applies Tier 1 only.
// Shadow mode (schema 4, outreach_settings.seo_mode = 'shadow'): every
// Tier 1-4 proposal is saved with shadow = true and no Approvals item, under
// the same limits counted among shadow rows only, and is scored on
// /admin/seo/shadow. Tier 0 reports still go to Approvals.
export async function POST(request: NextRequest) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!isSeoAgent(caller)) {return seoAgentOnly()}

  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const input = parsed.data
    if (!KINDS_BY_TIER[input.tier].includes(input.kind)) {
      return NextResponse.json({ error: `Tier ${input.tier} takes ${KINDS_BY_TIER[input.tier].join(', ')}` }, { status: 400 })
    }
    const supabase = createServerSupabase()
    const version = await seoSchemaVersion(supabase)
    if (version < 1) {return NextResponse.json(NEEDS_SEO_MIGRATION, { status: 409 })}
    const modeState = await loadSeoModeState(supabase, version)
    const hasShadow = version >= SEO_SCHEMA.shadow
    // Away mode (src/lib/away): live Tier 1-4 proposals are saved as shadow
    // items too, so nothing piles up in Approvals for the return.
    const away = input.tier >= 1 && hasShadow && modeState.mode === 'live' && (await loadAway(supabase)).status === 'active'
    const shadow = hasShadow && (modeState.mode === 'shadow' || away) && input.tier >= 1

    const { data: existing, error: existingError } = await supabase.from('seo_proposals').select('id, status, approval_id').eq('dedupe_key', input.dedupe_key).maybeSingle()
    if (existingError) {throw existingError}
    if (existing) {return NextResponse.json({ message: 'Already proposed', proposal: existing, duplicate: true })}

    const now = Date.now()
    const weekAgo = new Date(now - 7 * DAY).toISOString()
    let after: Record<string, unknown> | null = input.after ?? null
    let rollbackPlan: RollbackPlan | null = null

    if (input.tier === 1) {
      const path = input.path ?? ''
      if (!isOverridePath(path)) {return NextResponse.json({ error: 'path: one of our public pages, like /blog/post-slug' }, { status: 400 })}
      // FAQ and internal links render only on blog posts (<SeoExtras>).
      if ((input.kind === 'faq' || input.kind === 'internal_links') && !path.startsWith('/blog/')) {
        return NextResponse.json({ error: 'FAQ and internal link blocks go on blog posts only (/blog/...)' }, { status: 400 })
      }
      const known = STATIC_PAGES.some((p) => p.path === path)
      if (!known) {
        const slug = path.startsWith('/blog/') ? path.slice('/blog/'.length) : null
        const { data: post, error } = slug
          ? await supabase.from('blog_posts').select('id').eq('slug', slug).eq('status', 'published').maybeSingle()
          : { data: null, error: null }
        if (error) {throw error}
        if (!post) {return NextResponse.json({ error: `${path} is not one of our pages` }, { status: 400 })}
      }
      const values = checkTier1Values(input.kind, after)
      if (!values.ok) {return NextResponse.json({ error: values.error, fields: { after: [values.error] } }, { status: 400 })}
      after = values.values
      if (version >= SEO_SCHEMA.tier1Safety) {
        const pageProblem = await tier1PageProblems(supabase, path, values.values, null, version)
        if (pageProblem) {return NextResponse.json({ error: pageProblem.error, code: pageProblem.code, fields: { after: [pageProblem.error] } }, { status: 409 })}
        // Rollback readiness, stored before anyone approves it (v4.1 section 5).
        rollbackPlan = buildRollbackPlan(path, Object.keys(values.values), await loadOverrideRow(supabase, path), input.before ?? null)
      }

      const [last, pendingSame, week, pendingAll] = await Promise.all([
        supabase.from('seo_changes_log').select('applied_at').eq('path', path).order('applied_at', { ascending: false }).limit(1).maybeSingle(),
        sameLane(supabase.from('seo_proposals').select('id', { count: 'exact', head: true }).eq('path', path).eq('tier', 1).eq('status', 'pending'), hasShadow, shadow),
        sameLane(supabase.from('seo_proposals').select('id', { count: 'exact', head: true }).eq('tier', 1).gte('created_at', weekAgo).neq('status', 'rejected'), hasShadow, shadow),
        sameLane(supabase.from('seo_proposals').select('id', { count: 'exact', head: true }).eq('tier', 1).eq('status', 'pending'), hasShadow, shadow),
      ])
      for (const r of [last, pendingSame, week, pendingAll]) {if (r.error) {throw r.error}}
      if (last.data && new Date(last.data.applied_at).getTime() > now - PAGE_COOLDOWN_DAYS * DAY) {
        return NextResponse.json({ error: `${path} changed less than ${PAGE_COOLDOWN_DAYS} days ago`, code: 'seo_page_cooldown' }, { status: 409 })
      }
      if ((pendingSame.count ?? 0) > 0) {
        return NextResponse.json({ error: `${path} already has a Tier 1 proposal waiting`, code: 'seo_page_pending' }, { status: 409 })
      }
      if ((week.count ?? 0) >= TIER1_PER_WEEK) {
        return NextResponse.json({ error: `${TIER1_PER_WEEK} Tier 1 proposals in the last 7 days already`, code: 'seo_week_limit' }, { status: 409 })
      }
      // Queue cap (v4.1 section 3): 5 Tier 1 proposals waiting at most; Agent 2 then measures only.
      if ((pendingAll.count ?? 0) >= QUEUE_CAPS.seo_tier1) {
        return NextResponse.json({ error: `${QUEUE_CAPS.seo_tier1} Tier 1 proposals are waiting already: no new ones until some are decided or expire`, code: 'queue_full' }, { status: 409 })
      }
    }

    if (input.tier === 2 && input.kind === 'page') {
      if (input.niche && !(NICHES as readonly string[]).includes(input.niche)) {
        return NextResponse.json({ error: 'niche: one of the marketplace niches' }, { status: 400 })
      }
      const { count, error } = await sameLane(supabase.from('seo_proposals').select('id', { count: 'exact', head: true })
        .eq('kind', 'page').gte('created_at', weekAgo).neq('status', 'rejected'), hasShadow, shadow)
      if (error) {throw error}
      if ((count ?? 0) >= NEW_PAGES_PER_WEEK) {
        return NextResponse.json({ error: `${NEW_PAGES_PER_WEEK} page candidates in the last 7 days already`, code: 'seo_page_limit' }, { status: 409 })
      }
      if (input.country || input.niche) {
        const counts = await loadCreatorCounts(supabase)
        const verified = verifiedCount(counts, input.country ?? null, input.niche ?? null)
        if (verified < REAL_CREATOR_MIN) {
          return NextResponse.json({
            error: `Only ${verified} verified creator profiles for this page (needs ${REAL_CREATOR_MIN}). Propose a Tier 4 task to recruit creators instead.`,
            code: 'seo_not_enough_creators', verified,
          }, { status: 409 })
        }
        input.evidence = { ...input.evidence, verified_creators: verified }
      }
    }

    const { data: prop, error: propError } = await supabase.from('seo_proposals').insert({
      tier: input.tier, kind: input.kind, path: input.path ?? null, query: input.query ?? null,
      title: input.title, rationale: input.rationale ?? null, evidence: input.evidence,
      before: input.before ?? null, after, run_id: input.run_id ?? null, dedupe_key: input.dedupe_key,
      ...(hasShadow ? {
        shadow,
        source_ids: input.source_ids ?? [],
        expires_at: input.tier === 1 ? expiresAt(new Date(now), PROPOSAL_EXPIRY_DAYS) : null,
      } : {}),
      ...(rollbackPlan ? { rollback_plan: rollbackPlan } : {}),
    }).select('id').single()
    if (propError) {
      if (propError.code === '23505') {return NextResponse.json({ message: 'Already proposed', duplicate: true })}
      if (propError.code === '23503') {return NextResponse.json({ error: 'Unknown run' }, { status: 400 })}
      throw propError
    }

    if (shadow) {
      return NextResponse.json({ message: away ? 'Away mode: saved as a shadow item (scored on SEO, Shadow; nothing reaches Approvals)' : 'Saved in shadow mode (scored on SEO, Shadow; nothing reaches Approvals)', proposal: { id: prop.id }, shadow: true, away }, { status: 201 })
    }

    const { data: approval, error: approvalError } = await supabase.from('approvals').insert({
      type: approvalTypeFor(input.tier),
      agent: 'seo',
      priority: 'normal',
      subject: input.title,
      draft: input.details ?? null,
      original_draft: input.details ?? null,
      note: input.rationale ?? null,
      payload: {
        proposal_id: prop.id, tier: input.tier, kind: input.kind, path: input.path ?? null, title: input.title,
        before: input.before ?? null, after, evidence: input.evidence,
        ...(input.country ? { country: input.country } : {}), ...(input.niche ? { niche: input.niche } : {}),
      },
      run_id: input.run_id ?? null,
      key_id: caller.agentKeyId,
      dedupe_key: `seo_proposal:${prop.id}`,
    }).select('id').single()
    if (approvalError) {
      await supabase.from('seo_proposals').delete().eq('id', prop.id)
      throw approvalError
    }
    await supabase.from('seo_proposals').update({ approval_id: approval.id }).eq('id', prop.id)
    return NextResponse.json({ message: 'Added to Approvals', proposal: { id: prop.id, approval_id: approval.id } }, { status: 201 })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/seo/proposals' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
