import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { fetchAllRows } from '@/lib/outreach/server'
import { monthToDateCost, utcMonthStart } from '@/lib/outreach/agent-runs'
import { loadCreatorCounts } from '@/lib/seo/creator-counts'
import { scoredDownKinds } from '@/lib/seo/measure'
import { loadKindScores, signupsByLanding } from '@/lib/seo/measure-server'
import { loadSeoModeState } from '@/lib/seo/shadow-server'
import * as limits from '@/lib/seo/limits'
import { STATIC_PAGES } from '@/lib/seo/static-pages'
import { loadInventory } from '@/lib/seo/inventory-server'
import { loadAway } from '@/lib/away/server'
import { getSeoCaller, isSeoAgent, loadActiveSeed, NEEDS_SEO_MIGRATION, SEO_SCHEMA, seoForbidden, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const DAY = 86_400_000

async function signups(supabase: ReturnType<typeof createServerSupabase>, from: Date, to: Date) {
  const out: Record<string, number> = {}
  for (const t of ['brand', 'creator']) {
    const { count, error } = await supabase.from('users').select('id', { count: 'exact', head: true })
      .eq('user_type', t).gte('created_at', from.toISOString()).lt('created_at', to.toISOString())
    if (error) {throw error}
    out[t] = count ?? 0
  }
  return out
}

// GET /api/admin/seo/context (Agent 2, scope seo:read; admins)
// What a run needs before it proposes anything: the hard limits, which
// pages exist and their current overrides, pages still in their 28-day
// cooldown, Tier 1 / brief / page counts this week, what is already
// pending (so nothing is proposed twice), recent rejections (to learn
// from), live creator counts per country and niche, our own signups,
// the GSC data we hold, and this agent's spend and web searches this month.
export async function GET(request: NextRequest) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!caller.isAdmin && !isSeoAgent(caller)) {return seoForbidden()}

  try {
    const supabase = createServerSupabase()
    const version = await seoSchemaVersion(supabase)
    if (version < 1) {return NextResponse.json(NEEDS_SEO_MIGRATION, { status: 409 })}
    const now = new Date()
    const weekAgo = new Date(now.getTime() - 7 * DAY)
    const cooldownStart = new Date(now.getTime() - limits.PAGE_COOLDOWN_DAYS * DAY)

    const seed = await loadActiveSeed(supabase)
    const modeState = await loadSeoModeState(supabase, version)
    const [keywords, competitors, posts, overrides, recentChanges, proposals7d, pending, rejected, briefs7d, runs, gscLast] = await Promise.all([
      supabase.from('seo_keywords').select('id, keyword, cluster, audience, country, priority, gsc_position, gsc_impressions, gsc_clicks, gsc_page').eq('active', true).order('priority').limit(1000),
      supabase.from('seo_competitors').select('id, name, domain, why, watch, sitemap_url, rss_url, last_checked_at, last_error').eq('active', true).limit(100),
      supabase.from('blog_posts').select('slug, title, published_at').eq('status', 'published').limit(1000),
      supabase.from('seo_overrides').select('path, title, description, faq, internal_links, updated_at').limit(1000),
      supabase.from('seo_changes_log').select('path, applied_at, proposal_id').gte('applied_at', cooldownStart.toISOString()).limit(1000),
      supabase.from('seo_proposals').select('tier, kind, status, created_at').gte('created_at', weekAgo.toISOString()).neq('status', 'rejected').limit(1000),
      supabase.from('seo_proposals').select('tier, kind, path, query, title, dedupe_key, created_at').eq('status', 'pending').limit(1000),
      supabase.from('seo_proposals').select('tier, kind, path, title, decided_at, approval_id').eq('status', 'rejected')
        .gte('created_at', new Date(now.getTime() - 60 * DAY).toISOString()).limit(200),
      supabase.from('seo_briefs').select('slug, status, created_at').gte('created_at', weekAgo.toISOString()).neq('status', 'rejected').limit(200),
      fetchAllRows<{ cost_usd: number | string | null; counts: Record<string, unknown> | null }>(
        (from, to) => supabase.from('agent_runs').select('cost_usd, counts').eq('agent', 'seo').gte('started_at', utcMonthStart(now).toISOString()).range(from, to),
        5000,
      ),
      supabase.from('gsc_daily').select('date').order('date', { ascending: false }).limit(1).maybeSingle(),
    ])
    for (const r of [keywords, competitors, posts, overrides, recentChanges, proposals7d, pending, rejected, briefs7d, gscLast]) {if (r.error) {throw r.error}}

    // Rejection notes, so the agent learns why.
    const approvalIds = (rejected.data ?? []).map((r) => r.approval_id).filter((id): id is string => !!id)
    const notes = new Map<string, string | null>()
    if (approvalIds.length) {
      const { data, error } = await supabase.from('approvals').select('id, decision_note').in('id', approvalIds.slice(0, 200))
      if (error) {throw error}
      for (const a of data ?? []) {notes.set(a.id, a.decision_note)}
    }

    const cooldown = new Map<string, string>()
    for (const c of recentChanges.data ?? []) {
      const until = new Date(new Date(c.applied_at).getTime() + limits.PAGE_COOLDOWN_DAYS * DAY).toISOString()
      const prev = cooldown.get(c.path)
      if (!prev || prev < until) {cooldown.set(c.path, until)}
    }
    const tier1Applied = new Set((recentChanges.data ?? []).filter((c) => c.applied_at >= weekAgo.toISOString()).map((c) => c.proposal_id)).size
    const p7 = proposals7d.data ?? []
    // Ends on Search Console's last day with data, not today minus 3 (gscWeekWindows()).
    const gscWindows = limits.gscWeekWindows((gscLast.data?.date as string | undefined) ?? null, now)
    const [thisWeek, lastWeek, gscThis, gscPrev, cost, creators] = await Promise.all([
      signups(supabase, weekAgo, now),
      signups(supabase, new Date(now.getTime() - 14 * DAY), weekAgo),
      supabase.rpc('seo_gsc_totals', { p_from: gscWindows.this_week.from, p_to: gscWindows.this_week.to }),
      supabase.rpc('seo_gsc_totals', { p_from: gscWindows.last_week.from, p_to: gscWindows.last_week.to }),
      monthToDateCost(supabase, now),
      loadCreatorCounts(supabase),
    ])
    if (gscThis.error) {throw gscThis.error}
    if (gscPrev.error) {throw gscPrev.error}

    // From schema 3: signups by first landing page (first-party) and the
    // proposal kinds scored down by their results (measureVerdict()).
    const measurement = version >= SEO_SCHEMA.measurement
      ? await Promise.all([signupsByLanding(supabase, weekAgo, now), signupsByLanding(supabase, new Date(now.getTime() - 14 * DAY), weekAgo), loadKindScores(supabase, now)])
      : null

    // URL inventory (schema 7): what each page is for, and what is covered.
    const inventory = version >= SEO_SCHEMA.inventory
      ? (await loadInventory(supabase)).filter((r) => !r.missing).map((r) => ({
        path: r.path, source: r.source, intent: r.intent, cluster: r.cluster, status: r.status,
        is_primary: r.is_primary, competing_path: r.competing_path, indexable: r.indexable,
      }))
      : null

    // The SEO lane (cost ledger from schema 9: usage + open reservations, so a
    // Batch job still running counts at its reserved estimate).
    const seoSpent = cost.lanes.find((l) => l.lane === 'seo')?.spent_usd ?? runs.reduce((s, r) => s + (Number(r.cost_usd) || 0), 0)
    const webSearches = runs.reduce((s, r) => s + (Number(r.counts?.web_searches) || 0), 0)

    return NextResponse.json({
      // shadow (schema 4): proposals and briefs are saved for scoring, never sent to Approvals.
      mode: modeState.mode,
      // Away mode (src/lib/away): live proposals and briefs are saved as shadow items until it ends.
      away: await loadAway(supabase).then((a) => ({ status: a.status, end_at: a.setting?.end_at ?? null })).catch(() => null),
      seed: seed ? { id: seed.id, version: seed.version, activated_at: seed.activated_at ?? seed.created_at, stale: limits.seedIsStale(seed.activated_at ?? seed.created_at, now) } : null,
      limits: {
        tier1_per_week: limits.TIER1_PER_WEEK,
        page_cooldown_days: limits.PAGE_COOLDOWN_DAYS,
        new_pages_per_week: limits.NEW_PAGES_PER_WEEK,
        web_search_per_month: limits.WEB_SEARCH_PER_MONTH,
        budget_usd: limits.SEO_BUDGET_USD,
        real_creator_min: limits.REAL_CREATOR_MIN,
        briefs_per_run: limits.BRIEFS_PER_RUN,
        page_candidates_per_run: limits.PAGE_CANDIDATES_PER_RUN,
      },
      used: {
        tier1_applied_7d: tier1Applied,
        tier1_proposed_7d: p7.filter((p) => p.tier === 1).length,
        pages_proposed_7d: p7.filter((p) => p.kind === 'page').length,
        briefs_7d: (briefs7d.data ?? []).length,
        web_searches_month: webSearches,
        seo_spent_usd: Math.round(seoSpent * 10_000) / 10_000,
        shared: cost,
        // true: reserve each paid step (POST /api/admin/outreach/agent-runs/costs/reserve).
        ledger: cost.ledger,
      },
      pages: [
        ...STATIC_PAGES.map((p) => ({ path: p.path, kind: p.path.startsWith('/blog/') ? 'post' : 'page' })),
        ...(posts.data ?? []).map((p) => ({ path: `/blog/${p.slug}`, kind: 'db_post', title: p.title })),
      ],
      overrides: overrides.data ?? [],
      cooldown: Array.from(cooldown.entries()).map(([path, until]) => ({ path, until })),
      pending: pending.data ?? [],
      rejected: (rejected.data ?? []).map((r) => ({ ...r, note: r.approval_id ? notes.get(r.approval_id) ?? null : null })),
      keywords: keywords.data ?? [],
      competitors: competitors.data ?? [],
      creators,
      signups: { this_week: thisWeek, last_week: lastWeek, source: 'users table (first-party)' },
      landing_signups: measurement ? { this_week: measurement[0], last_week: measurement[1], source: 'users.first_landing_page (first-party, visitors who accepted analytics cookies)' } : null,
      scored_down: measurement ? scoredDownKinds(measurement[2]) : [],
      inventory,
      gsc: { last_date: gscLast.data?.date ?? null, this_week: gscThis.data, last_week: gscPrev.data, windows: gscWindows },
    })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/seo/context' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
