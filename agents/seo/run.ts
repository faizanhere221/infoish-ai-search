// Agent 2: SEO. Monday "measure", Thursday "plan" (Railway cron
// 0 1 * * 1,4 UTC = 06:00 PKT). It reads Search Console, GA4 and public
// competitor pages, and adds items to Approvals through /api/admin/seo with
// its own key. It never changes the site and never publishes.
//
//   npm run seo                  picks by the Karachi weekday
//   npm run seo -- --measure     the Monday run now
//   npm run seo -- --plan        the Thursday run now
//   npm run seo:dry [-- --plan]  reads Google and the API, prints what it
//                                found; no writes, no model calls, no run row
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkTier1Values, isInternalPath, textProblems } from '../../src/lib/seo/values.ts'
import { gscWeekWindows, GSC_LAG_DAYS, REAL_CREATOR_MIN, TIER1_PER_WEEK, BRIEFS_PER_RUN, NEW_PAGES_PER_WEEK, PAGE_CANDIDATES_PER_RUN, WEB_SEARCH_PER_MONTH } from '../../src/lib/seo/limits.ts'
import { GSC_DATA_NOTE, measureVerdict, SMALL_SAMPLE } from '../../src/lib/seo/measure.ts'
import { AdminApi, ApiError, type EstimateItemInput } from '../lib/api.ts'
import { estimateItem, Ledger } from '../lib/ledger.ts'
import { loadSeoConfig, type SeoConfig } from '../lib/config.ts'
import { AGENTS_DIR, REPO_DIR, loadEnv, requireEnv } from '../lib/env.ts'
import { SeoApi } from './api.ts'
import { collectCompetitor, ourPageMeta, techTrends } from './fetchers.ts'
import { Google } from './google.ts'
import { googleCredsFromEnv } from './google-auth.ts'
import { SeoModel, type BatchRequest, type SeoTask } from './model.ts'
import { runTechnicalCheck, type TechResult } from './technical.ts'
import { externalBlock, stripInstructions } from '../../src/lib/seo/untrusted.ts'
import {
  DAY, budgetGate, contentLikeUrl, coveredClusters, daysToPull, detectCandidates, isoDay, isoWeek, pickMode, tier1BlockedPaths, tier1KindsFor, urlForPath,
  webSearchesLeft, type Candidate, type GscRow, type Mode,
} from './rules.ts'
import { planSchema, proposalSchema, relevanceSchema, triageSchema, type ProposalOut } from './schemas.ts'
import { verifiedFor, type ProposalInput, type SeoContext, type SeoCursor } from './types.ts'

const REFRESH_PER_RUN = 2
const TASKS_PER_RUN = 3
const TIER3_PER_RUN = 2
const MEASURE_PER_RUN = 20

/**
 * Signups this week by first landing page and user type (users table,
 * first-party, only visitors who accepted analytics cookies), next to last
 * week. Directional: the page is where they arrived, not proof it is why
 * they signed up.
 */
function landingLines(ctx: SeoContext): string[] {
  const l = ctx.landing_signups
  if (!l) {return []}
  const sum = (rows: typeof l.this_week, type: 'brand' | 'creator') => rows.filter((r) => r.user_type === type).reduce((n, r) => n + r.signups, 0)
  const byPage = new Map<string, { brand: number; creator: number; profile: number; last: number }>()
  for (const r of l.this_week) {
    const key = r.landing_page ?? '(not recorded)'
    const e = byPage.get(key) ?? { brand: 0, creator: 0, profile: 0, last: 0 }
    e[r.user_type] += r.signups
    e.profile += r.with_profile
    byPage.set(key, e)
  }
  for (const r of l.last_week) {
    const e = byPage.get(r.landing_page ?? '(not recorded)')
    if (e) {e.last += r.signups}
  }
  const total = sum(l.this_week, 'brand') + sum(l.this_week, 'creator')
  if (!total) {return ['Signups by first landing page: none this week.']}
  const rows = Array.from(byPage.entries()).sort((a, b) => (b[1].brand + b[1].creator) - (a[1].brand + a[1].creator)).slice(0, 8)
  return [
    `Signups by first landing page (first-party, visitors who accepted analytics cookies)${total < SMALL_SAMPLE ? ', small sample' : ''}:`,
    ...rows.map(([page, e]) => `- ${page}: ${e.brand} brand, ${e.creator} creator, ${e.profile} with a profile (last week ${e.last})`),
  ]
}
const INGEST_CHUNK = 5000

/**
 * One refused or dropped item, kept in counts.refusals so /admin/seo/shadow
 * shows what was refused and by which check. stage: who refused it (the
 * runner's own check, or the API); check: the rule or the API's error code.
 */
export interface Refusal {
  stage: 'scored_down' | 'tier1_values' | 'batch_result' | 'brief_check' | 'api'
  check: string
  tier: number | null
  kind: string
  path: string | null
  title: string | null
  reason: string
}
const MAX_REFUSALS_LOGGED = 50

interface Counts extends Record<string, unknown> {
  /** collect: --collect, posting a pending batch only (never a Monday / Thursday run for the shadow gate). */
  mode: Mode | 'collect'
  budget_usd: number
  seo_budget_usd: number
  gsc_days: number
  gsc_rows: number
  ga4_days: number
  ga4_rows: number
  ga4_user_type_missing: boolean
  candidates: number
  proposals: number
  shadow: number
  refused: number
  refusals: Refusal[]
  briefs: number
  measured: number
  competitors_checked: number
  competitor_errors: number
  web_searches: number
  google_requests: number
  /** Credentials the Google requests ended on: service_account, or oauth after the fallback. */
  google_auth?: 'service_account' | 'oauth'
  learnings: number
  skipped_budget: string | null
  /** Paid steps the cost ledger deferred (lane cap, shared cap, 90% pause, unknown price). */
  deferred: { step: string; code: string }[]
  batch: string | null
  tokens?: Record<string, unknown>
}

interface PendingMeta { custom_id: string; kind: string; path: string; query: string | null; before: Record<string, unknown> | null; evidence: Record<string, unknown>; user: string }

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60)
const clip = (s: string | null | undefined, n: number) => (s == null ? null : s.slice(0, n))
const pct = (a: number, b: number) => (b > 0 ? `${a >= b ? '+' : ''}${Math.round(((a - b) / b) * 100)}%` : 'n/a')

class Run {
  counts: Counts
  cursor: SeoCursor
  notes: string[] = []
  now = new Date()
  week = isoWeek(new Date())
  runId: string | null = null
  readonly ledger: Ledger

  constructor(
    readonly mode: Mode | 'collect',
    readonly dry: boolean,
    readonly cfg: SeoConfig,
    readonly api: AdminApi,
    readonly seo: SeoApi,
    readonly google: Google,
    readonly model: SeoModel | null,
    readonly ctx: SeoContext,
    cursor: SeoCursor,
  ) {
    this.cursor = { ...cursor }
    this.counts = {
      mode, budget_usd: cfg.budget.shared_monthly_usd, seo_budget_usd: cfg.budget.own_monthly_usd,
      gsc_days: 0, gsc_rows: 0, ga4_days: 0, ga4_rows: 0, ga4_user_type_missing: false, candidates: 0, proposals: 0, shadow: 0, refused: 0, refusals: [],
      briefs: 0, measured: 0, competitors_checked: 0, competitor_errors: 0, web_searches: 0, google_requests: 0, learnings: 0,
      skipped_budget: null, deferred: [], batch: null,
    }
    // Cost ledger (schema 9): every paid step reserves first, settles after.
    this.ledger = new Ledger(api, 'seo', () => this.runId, ctx.used.ledger === true && !dry)
  }

  /** Upper estimate of one request of a task (text sizes in characters). */
  estimate(task: SeoTask, userChars: number, extra: { batch?: boolean; webSearches?: number } = {}): EstimateItemInput {
    const m = this.cfg.models[task]
    return estimateItem({ model: m.model, systemChars: this.model?.system.length ?? 0, userChars, maxTokens: m.max_tokens, ...extra })
  }

  private deferStep(step: string, r: { code: string; reason: string }) {
    this.counts.skipped_budget ??= `${step}: ${r.reason}`
    this.counts.deferred.push({ step, code: r.code })
    this.log(`Deferred ${step} (${r.code}): ${r.reason}`)
  }

  /**
   * A paid step: the budget check, then a cost-ledger reservation, then the
   * call, then settle with what it used. null when it may not run (dry run,
   * budget, deferred).
   */
  async paid<T>(step: string, estimate: EstimateItemInput[], fn: (model: SeoModel) => Promise<T>): Promise<T | null> {
    if (!this.canSpend()) {return null}
    const model = this.model as SeoModel
    const r = await this.ledger.reserve(step, estimate)
    if (!r.ok) {
      this.deferStep(step, r)
      return null
    }
    try {
      return await fn(model)
    } finally {
      await this.ledger.settle(r.id, model.takeLines())
    }
  }

  log(msg: string) {
    console.log(msg)
  }

  /** May the run call a model now? Records the first reason it may not. */
  canSpend(): boolean {
    if (!this.model) {return false}
    const g = budgetGate({
      sharedPct: this.ctx.used.shared.pct + (this.model.cost() / this.cfg.budget.shared_monthly_usd) * 100,
      pauseAtPct: this.cfg.budget.pause_at_pct,
      seoSpentUsd: this.ctx.used.seo_spent_usd,
      runCostUsd: this.model.cost(),
      ownCapUsd: this.cfg.budget.own_monthly_usd,
    })
    if (!g.ok) {
      this.counts.skipped_budget ??= g.reason
      return false
    }
    return true
  }

  /** Counts a refused or dropped item, keeps why (counts.refusals) and adds the report note. */
  refuse(r: Refusal, note: string) {
    this.counts.refused++
    if (this.counts.refusals.length < MAX_REFUSALS_LOGGED) {
      this.counts.refusals.push({ ...r, path: r.path ? r.path.slice(0, 300) : null, title: r.title ? r.title.slice(0, 300) : null, reason: r.reason.slice(0, 500) })
    }
    this.notes.push(note)
    this.log(`  refused [${r.stage}: ${r.check}] ${r.kind} ${r.path ?? r.title ?? ''}: ${r.reason}`)
  }

  async propose(p: ProposalInput): Promise<boolean> {
    // A kind scored down by its results waits for your review (scoredDownKinds()).
    const down = (this.ctx.scored_down ?? []).find((k) => k.kind === p.kind)
    if (down && p.tier >= 1 && p.tier <= 2) {
      this.refuse({ stage: 'scored_down', check: 'scored_down_kind', tier: p.tier, kind: p.kind, path: p.path ?? null, title: p.title, reason: down.reason },
        `Not proposed: ${p.kind} ${p.path ?? p.title} (kind scored down: ${down.reason})`)
      return false
    }
    if (this.dry) {
      this.log(`  [dry] would propose tier ${p.tier} ${p.kind} ${p.path ?? ''}: ${p.title}`)
      return true
    }
    const r = await this.seo.propose({ ...p, run_id: this.runId })
    if (r.ok) {
      if (!r.duplicate) {this.counts.proposals++}
      if (r.shadow && !r.duplicate) {this.counts.shadow++}
      this.log(`  ${r.duplicate ? 'already proposed' : r.shadow ? 'shadow' : 'proposed'}: tier ${p.tier} ${p.kind} ${p.path ?? ''} ${p.title}`)
      return true
    }
    this.refuse({ stage: 'api', check: r.code ?? `http_${r.status}`, tier: p.tier, kind: p.kind, path: p.path ?? null, title: p.title, reason: r.error ?? 'refused' },
      `Refused by the API (${r.code ?? r.status}): ${p.kind} ${p.path ?? p.title}: ${r.error}`)
    return false
  }

  // ---------- learning ----------

  async learn() {
    if (this.dry) {return}
    const since = this.cursor.learned_at ?? null
    let newest = since
    for (const status of ['rejected', 'redo', 'edited'] as const) {
      const { approvals } = await this.api.decidedApprovals(status, since)
      for (const a of approvals) {
        if (a.decided_at && (!newest || a.decided_at > newest)) {newest = a.decided_at}
        const what = `${status === 'edited' ? 'Edited and approved' : status === 'redo' ? 'Sent back for a redo' : 'Rejected'}: ${a.type} "${a.subject ?? ''}"`
        const lesson = status === 'edited'
          ? `Faizan changed the proposal before approving. Compare: ${JSON.stringify((a.payload as { after?: unknown }).after ?? null).slice(0, 600)}`
          : `Note: ${a.decision_note ?? 'none'}`
        await this.api.addLearning({ what_happened: what.slice(0, 500), lesson: lesson.slice(0, 2000), approval_id: a.id, run_id: this.runId })
        this.counts.learnings++
      }
    }
    this.cursor.learned_at = newest ?? this.now.toISOString()
  }

  // ---------- ingest ----------

  async ingestGsc() {
    const days = daysToPull(this.ctx.gsc.last_date, this.now, {
      lagDays: GSC_LAG_DAYS, firstRunDays: this.cfg.gsc.first_run_days, repullDays: this.cfg.gsc.repull_days, maxDays: this.cfg.gsc.max_days_per_run,
    })
    this.log(`Search Console: ${days.length} day(s)${days.length ? ` (${days[0]} to ${days[days.length - 1]})` : ''}`)
    for (const [i, day] of days.entries()) {
      const rows = (await this.google.gscDay(day))
        .filter((r) => r.query && /^https?:\/\//.test(r.page))
        .map((r) => ({ ...r, query: r.query.slice(0, 1000), page: r.page.slice(0, 2000), ctr: Math.min(1, r.ctr), position: Math.min(1000, r.position) }))
      this.counts.gsc_days++
      this.counts.gsc_rows += rows.length
      if (this.dry) {continue}
      const last = i === days.length - 1
      if (rows.length === 0) {
        await this.seo.ingestGsc(day, [], last)
        continue
      }
      for (let j = 0; j < rows.length; j += INGEST_CHUNK) {
        await this.seo.ingestGsc(day, rows.slice(j, j + INGEST_CHUNK), last && j + INGEST_CHUNK >= rows.length)
      }
    }
  }

  async ingestGa4() {
    const days = daysToPull(this.cursor.ga4_through ?? null, this.now, {
      lagDays: 1, firstRunDays: this.cfg.gsc.first_run_days, repullDays: this.cfg.gsc.repull_days, maxDays: this.cfg.gsc.max_days_per_run,
    })
    this.log(`GA4: ${days.length} day(s)`)
    for (const day of days) {
      const { rows, userTypeMissing } = await this.google.ga4Range(day, day)
      if (userTypeMissing) {this.counts.ga4_user_type_missing = true}
      this.counts.ga4_days++
      this.counts.ga4_rows += rows.length
      if (!this.dry) {
        for (let j = 0; j < rows.length; j += INGEST_CHUNK) {await this.seo.ingestGa4(day, rows.slice(j, j + INGEST_CHUNK))}
        if (rows.length === 0) {await this.seo.ingestGa4(day, [])}
      }
      this.cursor.ga4_through = day
    }
    if (this.counts.ga4_user_type_missing) {
      this.notes.push('GA4 has no user_type custom dimension yet: signups count as "other" until it is registered (Admin, Custom definitions, event parameter user_type).')
    }
  }

  // ---------- measurement ----------

  async measure() {
    const due = await this.seo.dueChanges()
    if (!due.measurements) {
      if ((due.changes ?? []).length) {this.notes.push('Applied changes are due for measuring: run supabase/seo_measurement_migration.sql first (the v4.1 verdicts need it).')}
      this.log('Measurement: skipped (schema before seo_measurement_migration.sql)')
      return
    }
    const list = due.measurements.slice(0, MEASURE_PER_RUN)
    this.log(`Measurement: ${list.length} change(s) due`)
    for (const m of list) {
      const url = urlForPath(m.path, this.cfg.site_url)
      const before = await this.google.gscPageTotals(url, m.before.from, m.before.to)
      const after = await this.google.gscPageTotals(url, m.after.from, m.after.to)
      const { verdict, note } = measureVerdict({
        before, after, signupsBefore: m.signups_before, signupsAfter: m.signups_after,
        overlaps: m.overlaps, missingDays: m.missing_days,
      })
      const dataThrough = m.gsc_last_date && m.gsc_last_date < m.after.to ? m.gsc_last_date : m.after.to
      this.log(`  ${m.path} (${m.kind}, round ${m.round}): ${verdict}, ${note}`)
      if (this.dry) {continue}
      await this.seo.measure(m.proposal_id, {
        round: m.round, before: { ...m.before, ...before }, after: { ...m.after, ...after }, verdict, note,
        data_through: dataThrough, annotations: m.overlaps, signups_before: m.signups_before, signups_after: m.signups_after,
      })
      this.counts.measured++
      ;(this.cursor.measured_unreported ??= []).push({ proposal_id: m.proposal_id, path: m.path, title: m.title, outcome: verdict, note, data_through: dataThrough, round: m.round })
    }

    // Monthly: one Approvals item with everything measured since the last one.
    const month = isoDay(this.now).slice(0, 7)
    const done = this.cursor.measured_unreported ?? []
    if (done.length && this.cursor.measure_report_month !== month) {
      const n = (v: string) => done.filter((d) => d.outcome === v).length
      const through = done.map((d) => d.data_through).filter((d): d is string => !!d).sort().pop() ?? null
      const scored = this.ctx.scored_down ?? []
      const details = [
        `Tier 1 changes measured: 28 days before vs 28 days after going live (Search Console, this page only; signups from users whose first landing page is the page).`,
        `Data through ${through ?? 'unknown'}. ${GSC_DATA_NOTE}`,
        `${n('keep')} keep, ${n('watch')} watch, ${n('rollback')} rollback, ${n('inconclusive')} inconclusive.`,
        '',
        ...done.map((d) => `- ${d.outcome.toUpperCase()}${d.round && d.round > 1 ? ' (second look)' : ''}: ${d.path}${d.title ? ` (${d.title})` : ''}: ${d.note}`),
        '',
        n('rollback') ? 'A rollback verdict is a candidate: you decide on SEO, Changes. Nothing is rolled back on its own.' : 'Nothing to roll back.',
        'Watch: kept, measured once more in 28 days. Inconclusive: something overlapped or data is missing; no claim either way.',
        ...(scored.length ? ['', 'Scored down (no new proposals of this kind until you review it):', ...scored.map((k) => `- ${k.kind}: ${k.reason}`)] : []),
      ].join('\n')
      const ok = await this.propose({
        tier: 0, kind: 'measurement', title: `SEO results for ${month}: ${n('keep')} keep, ${n('rollback')} rollback`,
        rationale: 'Monthly before / after check of approved Tier 1 changes.', details,
        evidence: { summary: `${done.length} changes measured`, window: '28 days before vs 28 after' }, dedupe_key: `measurement:${month}`,
      })
      if (ok && !this.dry) {
        this.cursor.measured_unreported = []
        this.cursor.measure_report_month = month
      }
    }
  }

  // ---------- Monday: findings, triage, proposals ----------

  async findCandidates(): Promise<{ candidates: Candidate[]; current: GscRow[]; previous: GscRow[] }> {
    const end = Date.now() - GSC_LAG_DAYS * DAY
    const current = await this.google.gscRange(isoDay(end - 27 * DAY), isoDay(end))
    const previous = await this.google.gscRange(isoDay(end - 55 * DAY), isoDay(end - 28 * DAY))
    const known = new Set(this.ctx.pages.map((p) => p.path))
    const pendingPaths = new Set(this.ctx.pending.filter((p) => p.path).map((p) => p.path as string))
    const candidates = detectCandidates(current, previous, {
      siteUrl: this.cfg.site_url,
      minImpressions: this.cfg.detect.min_impressions,
      decayShare: this.cfg.detect.decay_share,
      decayMinClicks: this.cfg.detect.decay_min_clicks,
      maxCandidates: this.cfg.detect.max_candidates,
      allowed: (p) => known.has(p) && !pendingPaths.has(p),
    })
    this.counts.candidates = candidates.length
    return { candidates, current, previous }
  }

  async mondayProposals(candidates: Candidate[], current: GscRow[]) {
    const tier1Slots = Math.max(0, TIER1_PER_WEEK - this.ctx.used.tier1_proposed_7d)
    const cooldown = new Set(this.ctx.cooldown.map((c) => c.path))
    // Pages being consolidated or competing (URL inventory): no Tier 1 edit, a refresh task at most.
    const consolidating = new Set(tier1BlockedPaths(this.ctx.inventory ?? []))
    if (!candidates.length) {return}
    // One batch at a time: a new one would replace the running one in the
    // cursor and its proposals would be lost.
    if (this.cursor.pending_batch) {
      this.notes.push(`Batch ${this.cursor.pending_batch.id} still running: no new proposals this run (npm run seo:collect posts it).`)
      return
    }
    if (!this.canSpend()) {
      this.log(`Triage skipped: ${this.counts.skipped_budget ?? 'no model (dry run)'}`)
      return
    }
    const model = this.model as SeoModel

    const list = candidates.map((c) => ({
      id: c.id, type: c.type, path: c.path, query: c.query, summary: c.summary,
      allowed: (cooldown.has(c.path) || consolidating.has(c.path) ? ['refresh', 'skip'] : [...tier1KindsFor(c.path), 'refresh', 'skip'])
        .filter((k) => !(this.ctx.scored_down ?? []).some((d) => d.kind === k)),
      has_override: this.ctx.overrides.some((o) => o.path === c.path),
    }))
    const rejected = this.ctx.rejected.map((r) => ({ kind: r.kind, path: r.path, note: r.note }))
    const triageUser = [
      `Monday triage. Pick an action for each finding: a Tier 1 kind from its "allowed" list, "refresh" (Tier 2, for decaying pages or thin content), or "skip".`,
      `At most ${tier1Slots} Tier 1 actions in total and at most ${REFRESH_PER_RUN} refreshes; one action per path. Prefer the biggest gains: striking distance queries and low CTR suit title / description; split queries suit internal_links on the weaker page; decaying pages suit refresh.`,
      `Skip anything like a rejected item below.`,
      '',
      `Findings:\n${JSON.stringify(list)}`,
      '',
      `Rejected in the last 60 days:\n${JSON.stringify(rejected)}`,
    ].join('\n')
    const triage = await this.paid('monday_triage', [this.estimate('classify', triageUser.length)], (mm) => mm.run('classify', triageSchema, triageUser))
    if (!triage) {
      this.log(`Triage skipped: ${this.counts.skipped_budget ?? 'no model'}`)
      return
    }

    const byId = new Map(candidates.map((c) => [c.id, c]))
    const usedPaths = new Set<string>()
    let t1 = 0
    let refresh = 0
    const picks: { c: Candidate; kind: string; reason: string }[] = []
    for (const it of triage.items) {
      const c = byId.get(it.id)
      if (!c || it.action === 'skip' || usedPaths.has(c.path)) {continue}
      const allowedKinds = list.find((l) => l.id === c.id)?.allowed ?? []
      if (!allowedKinds.includes(it.action)) {continue}
      if (it.action === 'refresh') {
        if (refresh >= REFRESH_PER_RUN) {continue}
        refresh++
      } else {
        if (t1 >= tier1Slots) {continue}
        t1++
      }
      usedPaths.add(c.path)
      picks.push({ c, kind: it.action, reason: it.reason })
    }
    this.log(`Triage: ${picks.length} pick(s) of ${candidates.length} finding(s)`)
    if (!picks.length) {return}

    const pageList = this.ctx.pages.map((p) => p.path)
    const metas: PendingMeta[] = []
    for (const [i, p] of picks.entries()) {
      const live = await ourPageMeta(p.c.path, this.cfg).catch(() => ({ title: null, description: null }))
      const override = this.ctx.overrides.find((o) => o.path === p.c.path)
      const before: Record<string, unknown> | null = p.kind === 'title' ? { title: live.title }
        : p.kind === 'description' ? { description: live.description }
        : p.kind === 'faq' ? { faq: override?.faq ?? null }
        : p.kind === 'internal_links' ? { internal_links: override?.internal_links ?? null }
        : null
      const queries = current
        .filter((r) => r.page && urlForPath(p.c.path, this.cfg.site_url).replace(/\/$/, '') === r.page.replace(/\/$/, ''))
        .sort((a, b) => b.impressions - a.impressions)
        .slice(0, 15)
        .map((r) => ({ query: r.query, clicks: r.clicks, impressions: r.impressions, ctr: Math.round(r.ctr * 1000) / 1000, position: Math.round(r.position * 10) / 10 }))
      const user = [
        `Write one ${p.kind === 'refresh' ? 'Tier 2 refresh plan' : `Tier 1 "${p.kind}" proposal`} for ${p.c.path}.`,
        `Finding: ${p.c.summary}. Triage note: ${p.reason}`,
        `Live page now: title "${live.title ?? ''}", description "${live.description ?? ''}".`,
        p.kind === 'faq' || p.kind === 'internal_links' ? `Current ${p.kind} block: ${JSON.stringify((override as Record<string, unknown> | undefined)?.[p.kind] ?? null)}` : '',
        `Top queries for this page (last 28 days): ${JSON.stringify(queries)}`,
        p.kind === 'internal_links' ? `Our pages (link only to these): ${JSON.stringify(pageList)}` : '',
        `Fill only the field for kind "${p.kind}" (details for refresh); every other value null.`,
      ].filter(Boolean).join('\n')
      metas.push({
        custom_id: `p${i + 1}`, kind: p.kind, path: p.c.path, query: p.c.query, before, user,
        evidence: { summary: p.c.summary, window: 'last 28 days (Search Console)', rows: [...p.c.evidence, ...queries.slice(0, 5)].slice(0, 20), finding: p.c.type },
      })
    }

    if (this.dry) {
      for (const m of metas) {this.log(`  [dry] would write ${m.kind} for ${m.path}`)}
      return
    }
    const requests: BatchRequest[] = metas.map((m) => ({ custom_id: m.custom_id, task: 'write', user: m.user }))
    // The batch's reservation stays open until its results are collected
    // (this run or a later one): until then it counts at its estimate.
    const res = await this.ledger.reserve('monday_batch', requests.map((q) => this.estimate('write', q.user.length, { batch: true })))
    if (!res.ok) {
      this.deferStep('monday_batch', res)
      return
    }
    let id: string
    try {
      id = await model.startBatch(requests, proposalSchema)
    } catch (err) {
      await this.ledger.settle(res.id, model.takeLines())
      throw err
    }
    this.counts.batch = id
    this.log(`Batch ${id}: ${requests.length} request(s), waiting up to ${this.cfg.batch_wait_minutes} min`)
    const ended = await model.waitBatch(id, this.cfg.batch_wait_minutes * 60_000)
    if (!ended) {
      this.cursor.pending_batch = { id, created_at: this.now.toISOString(), requests: metas as unknown as Record<string, unknown>[], reservation_id: res.id }
      this.notes.push(`Batch ${id} still running: the next run posts its proposals.`)
      return
    }
    await this.postBatch(id, metas, res.id)
  }

  /** Posts a Batch API job an earlier run left running (cursor.pending_batch). Returns what happened. */
  async collectPendingBatch(waitMs = 60_000): Promise<'none' | 'posted' | 'running' | 'dropped'> {
    const pb = this.cursor.pending_batch
    if (!pb || this.dry || !this.model) {return 'none'}
    this.log(`Pending batch ${pb.id} from ${pb.created_at}: ${pb.requests.length} request(s)`)
    const ended = await this.model.waitBatch(pb.id, waitMs)
    if (!ended) {
      // Batches end within 24 hours; older than that means it is gone.
      if (Date.now() - Date.parse(pb.created_at) > 30 * 3_600_000) {
        this.notes.push(`Batch ${pb.id} never finished; dropped.`)
        // Nothing came back to bill: the reservation closes at $0.
        await this.ledger.settle(pb.reservation_id ?? null, [])
        this.cursor.pending_batch = null
        return 'dropped'
      }
      this.log(`  still running: the next run collects it`)
      return 'running'
    }
    await this.postBatch(pb.id, pb.requests as unknown as PendingMeta[], pb.reservation_id ?? null)
    this.cursor.pending_batch = null
    this.counts.batch_collected = pb.id
    return 'posted'
  }

  async postBatch(id: string, metas: PendingMeta[], reservationId: string | null) {
    const model = this.model as SeoModel
    let results: Map<string, { ok: true; value: ProposalOut } | { ok: false; error: string }>
    try {
      results = await model.batchResults(id, proposalSchema)
    } catch (err) {
      // Read again by the next run (the cursor keeps the batch); drop the
      // partial lines so they don't land on another step's reservation.
      model.takeLines()
      throw err
    }
    // One line per billed request (batch id, custom_id), settled at once.
    await this.ledger.settle(reservationId, model.takeLines())
    for (const m of metas) {
      const r = results.get(m.custom_id)
      if (!r || !r.ok) {
        const reason = r && !r.ok ? r.error : 'missing result'
        this.refuse({ stage: 'batch_result', check: 'batch_result', tier: m.kind === 'refresh' ? 2 : 1, kind: m.kind, path: m.path, title: null, reason },
          `No proposal for ${m.path} (${m.kind}): ${reason}`)
        continue
      }
      await this.postProposal(m, r.value)
    }
  }

  async postProposal(m: PendingMeta, out: ProposalOut) {
    if (m.kind === 'refresh') {
      if (!out.details) {return}
      await this.propose({
        tier: 2, kind: 'refresh', path: m.path, query: m.query, title: clip(out.card_title, 300) ?? `Refresh ${m.path}`,
        rationale: clip(out.rationale, 5000), details: clip(out.details, 20_000), evidence: m.evidence, dedupe_key: `refresh:${m.path}:${this.week}`,
      })
      return
    }
    const pick = (o: ProposalOut) => ({ [m.kind]: (o as unknown as Record<string, unknown>)[m.kind] })
    let after = pick(out)
    let check = checkTier1Values(m.kind, after)
    // One fix attempt, synchronous, when the value breaks a rule.
    if (!check.ok) {
      const fixUser = `${m.user}\n\nYour last answer was refused: ${check.error}. Last answer: ${JSON.stringify(after)}. Fix it and answer again.`
      const fixed = await this.paid('tier1_fix', [this.estimate('write', fixUser.length)], (mm) => mm.run('write', proposalSchema, fixUser))
      if (fixed) {
        after = pick(fixed)
        check = checkTier1Values(m.kind, after)
        out = fixed
      }
    }
    if (!check.ok) {
      this.refuse({ stage: 'tier1_values', check: 'checkTier1Values', tier: 1, kind: m.kind, path: m.path, title: clip(out.card_title, 300), reason: check.error },
        `Dropped ${m.kind} for ${m.path}: ${check.error}`)
      return
    }
    await this.propose({
      tier: 1, kind: m.kind, path: m.path, query: m.query,
      title: clip(out.card_title, 300) ?? `New ${m.kind} for ${m.path}`, rationale: clip(out.rationale, 5000),
      details: null, evidence: m.evidence, before: m.before, after: check.values as Record<string, unknown>,
      dedupe_key: `t1:${m.path}:${m.kind}:${this.week}`,
    })
  }

  async weeklyReport(candidates: Candidate[]) {
    const g = this.ctx.gsc
    // Ends on Search Console's last day with data (the API's windows; older API: the same rule here).
    const win = g.windows ?? gscWeekWindows(g.last_date)
    const tw = g.this_week ?? { clicks: 0, impressions: 0 }
    const lw = g.last_week ?? { clicks: 0, impressions: 0 }
    const s = this.ctx.signups
    let ga4Lines: string[] = []
    try {
      const end = Date.now() - DAY
      const { rows, userTypeMissing } = await this.google.ga4Range(isoDay(end - 6 * DAY), isoDay(end))
      const byPage = new Map<string, { sessions: number; brand: number; creator: number; other: number }>()
      for (const r of rows) {
        const e = byPage.get(r.landing_page) ?? { sessions: 0, brand: 0, creator: 0, other: 0 }
        e.sessions += r.sessions
        e.brand += r.signups_brand
        e.creator += r.signups_creator
        e.other += r.signups_other
        byPage.set(r.landing_page, e)
      }
      const organic = rows.filter((r) => r.medium === 'organic').reduce((n, r) => n + r.sessions, 0)
      const top = Array.from(byPage.entries()).filter(([, e]) => e.brand + e.creator + e.other > 0)
        .sort((a, b) => (b[1].brand + b[1].creator + b[1].other) - (a[1].brand + a[1].creator + a[1].other)).slice(0, 5)
      ga4Lines = [
        `GA4 (visitors who accepted cookies), last 7 days: ${organic} organic sessions.`,
        ...(top.length ? ['Signups by landing page:', ...top.map(([p, e]) => `- ${p}: ${e.brand} brand, ${e.creator} creator${e.other ? `, ${e.other} other` : ''}`)] : ['No signups recorded in GA4.']),
        ...(userTypeMissing ? ['(GA4 has no user_type dimension yet, so brand / creator splits show as other.)'] : []),
      ]
    } catch (err) {
      ga4Lines = [`GA4 could not be read: ${(err as Error).message.slice(0, 200)}`]
    }
    const byType = (t: string) => candidates.filter((c) => c.type === t).length
    const seed = this.ctx.seed
    const details = [
      `Search Console, ${win.this_week.from} to ${win.this_week.to} vs ${win.last_week.from} to ${win.last_week.to}: ${tw.clicks} clicks (${pct(tw.clicks, lw.clicks)}), ${tw.impressions} impressions (${pct(tw.impressions, lw.impressions)}).`,
      `Data through ${this.ctx.gsc.last_date ?? 'no Search Console data yet'}. ${GSC_DATA_NOTE}`,
      `Signups (our users table): ${s.this_week.brand ?? 0} brands, ${s.this_week.creator ?? 0} creators this week; last week ${s.last_week.brand ?? 0} and ${s.last_week.creator ?? 0}.`,
      ...landingLines(this.ctx),
      ...ga4Lines,
      '',
      `Findings: ${byType('striking')} striking distance, ${byType('low_ctr')} low CTR, ${byType('cannibal')} split queries, ${byType('decay')} decaying pages.`,
      ...(this.ctx.mode === 'live' && this.ctx.away?.status === 'active' ? [`Away mode until ${this.ctx.away.end_at?.slice(0, 10) ?? 'its end date'}: proposals and briefs are saved on SEO, Shadow (${this.counts.shadow} this run); nothing is applied or published.`] : []),
      ...(this.ctx.mode === 'shadow' ? [`Shadow mode: proposals and briefs are saved on SEO, Shadow for scoring (${this.counts.shadow} this run); nothing reaches Approvals or the site.`] : []),
      `This run: ${this.counts.proposals} proposal(s) added, ${this.counts.refused} refused or dropped, ${this.counts.measured} change(s) measured.`,
      `Waiting in Approvals: ${this.ctx.pending.length + this.counts.proposals}.`,
      `Spend: SEO agent $${(this.ctx.used.seo_spent_usd + (this.model?.cost() ?? 0)).toFixed(2)} of $${this.cfg.budget.own_monthly_usd} this month; all agents ${Math.round(this.ctx.used.shared.pct)}% of $${this.ctx.used.shared.budget_usd}.`,
      seed ? `Research seed: version ${seed.version}${seed.stale ? ', SEO research due (older than 20 days)' : ''}.` : 'No active research seed.',
      ...(this.techLine ? [this.techLine] : []),
      ...(this.counts.skipped_budget ? [`Model work skipped: ${this.counts.skipped_budget}.`] : []),
      ...(this.notes.length ? ['', 'Notes:', ...this.notes.map((n) => `- ${n}`)] : []),
    ].join('\n')
    await this.propose({
      tier: 0, kind: 'report', title: `Weekly SEO report ${this.week}: ${tw.clicks} clicks (${pct(tw.clicks, lw.clicks)})`,
      rationale: 'Monday measure run.', details, evidence: { summary: 'Weekly numbers', window: '7 days' }, dedupe_key: `report:${this.week}`,
    })
  }

  async monday() {
    await this.ingestGsc()
    // The weekly totals were read before this run's Search Console pull (a
    // first run saw an empty table: 0 clicks). Read them again now.
    if (!this.dry) {
      try {
        this.ctx.gsc = (await this.seo.context()).gsc
      } catch (err) {
        this.notes.push(`Search Console totals not refreshed after the pull: ${(err as Error).message.slice(0, 120)}`)
      }
    }
    await this.ingestGa4()
    await this.measure()
    const { candidates, current } = await this.findCandidates()
    this.log(`Findings: ${candidates.length}`)
    for (const c of candidates.slice(0, this.dry ? 20 : 0)) {this.log(`  ${c.type} ${c.path}: ${c.summary}`)}
    await this.mondayProposals(candidates, current)
    await this.technical()
    await this.weeklyReport(candidates)
  }

  techLine: string | null = null

  // ---------- Technical checks (Tier 0, detection only) ----------

  async technical() {
    if (!this.cfg.technical.enabled) {return}
    let res: TechResult
    try {
      res = await runTechnicalCheck(this.cfg)
    } catch (err) {
      this.notes.push(`Technical check failed: ${(err as Error).message.slice(0, 200)}`)
      return
    }
    this.counts.tech_pages = res.pages_checked
    this.counts.tech_links = res.links_checked
    this.counts.tech_issues = res.issues.length
    res.notes.forEach((n) => this.notes.push(n))
    const byType = new Map<string, number>()
    for (const i of res.issues) {byType.set(i.type, (byType.get(i.type) ?? 0) + 1)}
    const found = [...byType].map(([t, n]) => `${n} ${t.replace(/_/g, ' ')}`).join(', ') || 'no issues'
    this.log(`Technical: ${res.pages_checked} pages, ${res.links_checked} extra links, ${found}`)
    if (this.dry) {
      for (const i of res.issues.slice(0, 40)) {this.log(`  ${i.type} ${i.url}: ${i.summary}`)}
      this.techLine = `Technical (dry run): ${res.pages_checked} pages, ${found}.`
      return
    }
    try {
      const { result } = await this.seo.issues({ run_id: this.runId, checked_types: res.checked_types, pages_checked: res.pages_checked, issues: res.issues })
      this.counts.tech_new = result.new
      this.counts.tech_resolved = result.resolved
      this.techLine = `Technical: ${res.pages_checked} pages checked, ${found}; ${result.new} new, ${result.reopened} reopened, ${result.resolved} resolved${result.shadow ? '' : `, ${result.tasks} task(s) added`}. Fixes are for a person; Tier 3 is never automatic.`
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {this.notes.push('Technical issues not saved: run supabase/seo_technical_migration.sql.')}
      else {throw err}
    }
  }

  // ---------- Thursday: competitors, trends, plan ----------

  async thursday() {
    const newPages: { competitor: SeoContext['competitors'][number]; url: string; title: string | null }[] = []
    for (const c of this.ctx.competitors) {
      try {
        const { pages, skipped } = await collectCompetitor(c, this.cfg)
        this.counts.competitors_checked++
        this.log(`Competitor ${c.domain}: ${pages.length} URL(s)${skipped.length ? `, skipped ${skipped.length}` : ''}`)
        if (this.dry) {continue}
        const r = await this.seo.ingestCompetitor({ competitor_id: c.id, pages, error: pages.length ? null : `No URLs (${skipped.slice(0, 3).join('; ') || 'empty sitemap'})` })
        // The first check is the baseline: everything is "new" then.
        if (c.last_checked_at) {
          for (const p of r.new) {if (contentLikeUrl(p.url)) {newPages.push({ competitor: c, url: p.url, title: p.title })}}
        }
      } catch (err) {
        this.counts.competitor_errors++
        const msg = (err as Error).message.slice(0, 300)
        this.log(`Competitor ${c.domain}: ${msg}`)
        if (!this.dry) {await this.seo.ingestCompetitor({ competitor_id: c.id, error: msg }).catch(() => undefined)}
      }
    }
    this.log(`New competitor pages: ${newPages.length}`)

    const clusters = Array.from(new Set(this.ctx.keywords.map((k) => k.cluster).filter(Boolean))).join(', ')
    const checks: { url: string; domain: string; summary: string }[] = []
    const searchLeft = webSearchesLeft(this.ctx.used.web_searches_month, WEB_SEARCH_PER_MONTH, this.cfg.web_search.per_run)
    const toClassify = newPages.slice(0, this.cfg.competitors.max_new_to_classify)
    let relevantPages: { url: string; cluster: string | null; reason: string }[] = []
    const relUser = toClassify.length ? [
      `New pages on competitors' sites since the last check. Mark a page relevant only when it targets one of our clusters (${clusters}) or a brand / creator search we should answer.`,
      externalBlock('competitor sitemaps', toClassify.map((p) => ({ url: p.url, title: p.title, competitor: p.competitor.name }))),
    ].join('\n') : ''
    const rel = relUser ? await this.paid('thursday_relevance', [this.estimate('classify', relUser.length)], (mm) => mm.run('classify', relevanceSchema, relUser)) : null
    if (rel) {
      relevantPages = rel.pages.filter((p) => p.relevant && toClassify.some((t) => t.url === p.url))
      this.log(`Relevant: ${relevantPages.length}; web searches left this run: ${searchLeft}`)
      for (const p of relevantPages) {
        if ((this.model?.webSearches ?? 0) >= searchLeft) {break}
        const page = toClassify.find((t) => t.url === p.url)
        if (!page) {continue}
        // One search: the prompt is the page URL, our clusters and a short instruction.
        const raw = await this.paid('web_search', [this.estimate('search', p.url.length + clusters.length + 600, { webSearches: 1 })],
          (mm) => mm.searchPage(p.url, page.competitor.domain, clusters))
        if (raw == null) {break}
        await this.seo.ingestCompetitor({ competitor_id: page.competitor.id, flag: [p.url] })
        // A web search summary is external text: cleaned before it is stored or reused.
        const summary = stripInstructions(raw)
        checks.push({ url: p.url, domain: page.competitor.domain, summary })
        await this.seo.ingestCompetitor({ competitor_id: page.competitor.id, checks: [{ url: p.url, summary }] })
      }
    }
    this.counts.web_searches = this.model?.webSearches ?? 0

    const trends = await techTrends(this.cfg)
    this.log(`Tech trends: ${trends.length}`)
    const gaps = this.ctx.keywords
      .filter((k) => k.gsc_position == null || k.gsc_position > 20)
      .sort((a, b) => a.priority - b.priority)
      .slice(0, 40)
      .map((k) => ({ keyword: k.keyword, cluster: k.cluster, audience: k.audience, country: k.country, position: k.gsc_position, impressions: k.gsc_impressions }))

    const briefSlots = Math.max(0, Math.min(BRIEFS_PER_RUN, BRIEFS_PER_RUN - this.ctx.used.briefs_7d))
    const pageSlots = Math.max(0, Math.min(PAGE_CANDIDATES_PER_RUN, NEW_PAGES_PER_WEEK - this.ctx.used.pages_proposed_7d))
    if (this.dry) {
      this.log(`[dry] plan inputs: ${gaps.length} keyword gaps, ${relevantPages.length} relevant competitor pages, ${trends.length} trends; slots: ${briefSlots} briefs, ${pageSlots} pages`)
      return
    }
    if (!this.canSpend()) {
      this.log(`Plan skipped: ${this.counts.skipped_budget}`)
      return
    }

    const verified = {
      total: this.ctx.creators.verified,
      by_country: Object.fromEntries(Object.entries(this.ctx.creators.by_country).map(([k, v]) => [k, v.verified])),
      by_niche: Object.fromEntries(Object.entries(this.ctx.creators.by_niche).map(([k, v]) => [k, v.verified])),
      by_country_niche: this.ctx.creators.by_country_niche.filter((r) => r.verified > 0).map((r) => ({ country: r.country, niche: r.niche, verified: r.verified })),
    }
    const planUser = [
      `Thursday plan. Write up to ${briefSlots} blog briefs (2 or 3 when you have good keywords), up to ${pageSlots} page candidates, up to ${TASKS_PER_RUN} Tier 4 tasks for Faizan and up to ${TIER3_PER_RUN} Tier 3 notes. Fewer is fine. Nothing that repeats a pending or rejected item.`,
      `A page candidate needs ${REAL_CREATOR_MIN} or more verified creators for its country / niche (counts below); below that, write a Tier 4 task to recruit creators instead.`,
      `First-party facts you may put in a brief: public creator profiles ${this.ctx.creators.public}, verified ${this.ctx.creators.verified} (Infoishai, today); signups this week ${JSON.stringify(this.ctx.signups.this_week)} (Infoishai users table). No other numbers.`,
      '',
      `Seed keywords where we rank past 20 or not at all:\n${JSON.stringify(gaps)}`,
      `Competitor pages checked this run:\n${externalBlock('web search summaries', checks)}`,
      `Other relevant new competitor pages:\n${externalBlock('competitor sitemaps', relevantPages.filter((p) => !checks.some((c) => c.url === p.url)).slice(0, 30))}`,
      `AI / tech trends now (Google Trending Now):\n${externalBlock('google trending now', trends.slice(0, 30))}`,
      `Verified creators:\n${JSON.stringify(verified)}`,
      `Our pages:\n${JSON.stringify(this.ctx.pages.map((p) => p.path))}`,
      `Clusters our kept pages already cover (no new brief for these: a Tier 2 refresh of that page instead):\n${JSON.stringify(coveredClusters(this.ctx.inventory ?? []))}`,
      `Pending:\n${JSON.stringify(this.ctx.pending.map((p) => ({ kind: p.kind, path: p.path, title: p.title })))}`,
      `Rejected (with notes):\n${JSON.stringify(this.ctx.rejected)}`,
    ].join('\n\n')
    const plan = await this.paid('thursday_plan', [this.estimate('plan', planUser.length)], (mm) => mm.run('plan', planSchema, planUser))
    if (!plan) {
      this.log(`Plan skipped: ${this.counts.skipped_budget}`)
      return
    }

    const known = new Set(this.ctx.pages.map((p) => p.path))
    for (const b of plan.briefs.slice(0, briefSlots)) {
      const s = slug(b.slug)
      const problems = textProblems(b.title, { pricingAllowed: true })
      if (!s || known.has(`/blog/${s}`) || problems.length || b.outline.length < 3) {
        const why = problems.join('; ') || (!s ? 'no usable slug' : b.outline.length < 3 ? 'outline under 3 sections' : 'slug exists')
        const checkName = problems.length ? 'textProblems' : !s ? 'slug_empty' : b.outline.length < 3 ? 'outline_min_3' : 'slug_exists'
        this.refuse({ stage: 'brief_check', check: checkName, tier: null, kind: 'brief', path: s ? `/blog/${s}` : null, title: b.title, reason: why },
          `Dropped brief "${b.title}": ${why}`)
        continue
      }
      const r = await this.seo.brief({
        slug: s, title: b.title.slice(0, 120), keyword: b.keyword.slice(0, 200), audience: b.audience,
        country: b.country && /^[A-Z]{2}$/.test(b.country) ? b.country : null,
        angle: b.angle.slice(0, 2000),
        outline: b.outline.slice(0, 12).map((o) => ({ heading: o.heading.slice(0, 200), points: o.points.slice(0, 10).map((p) => p.slice(0, 500)) })),
        sources: b.sources.filter((x) => x.url.startsWith('https://')).slice(0, 15).map((x) => ({ url: x.url.slice(0, 2000), note: x.note.slice(0, 300) })),
        facts: b.facts.slice(0, 15).map((f) => ({ fact: f.fact.slice(0, 500), source: f.source.slice(0, 300) })),
        internal_links: b.internal_links.filter((l) => isInternalPath(l.href)).slice(0, 10).map((l) => ({ href: l.href.slice(0, 300), label: l.label.slice(0, 100) })),
        rationale: b.rationale.slice(0, 3000), evidence: { gaps: gaps.filter((g) => g.keyword === b.keyword) }, run_id: this.runId,
      })
      if (r.ok) {
        if (!r.duplicate) {this.counts.briefs++}
        this.log(`  brief: /blog/${s}`)
      } else {
        this.refuse({ stage: 'api', check: r.code ?? `http_${r.status}`, tier: null, kind: 'brief', path: `/blog/${s}`, title: b.title, reason: r.error ?? 'refused' },
          `Brief /blog/${s} refused: ${r.error}`)
      }
    }

    for (const p of plan.page_candidates.slice(0, pageSlots)) {
      const country = p.country && /^[A-Z]{2}$/.test(p.country) ? p.country : null
      const v = verifiedFor(this.ctx.creators, country, p.niche)
      if (v < REAL_CREATOR_MIN) {
        await this.propose({
          tier: 4, kind: 'task', title: `Recruit creators before a page on ${p.keyword}`.slice(0, 300),
          rationale: `Only ${v} verified creators for ${[country, p.niche].filter(Boolean).join(' / ') || 'this page'}; a page needs ${REAL_CREATOR_MIN}.`,
          details: `Get ${REAL_CREATOR_MIN - v} more verified creator profiles${country ? ` in ${country}` : ''}${p.niche ? ` for ${p.niche}` : ''}, then the page "${p.title}" (${p.path}) qualifies.\n\n${p.details}`.slice(0, 20_000),
          dedupe_key: `recruit:${slug(`${country ?? ''}-${p.niche ?? ''}`)}:${this.week}`,
        })
        continue
      }
      await this.propose({
        tier: 2, kind: 'page', path: p.path.slice(0, 500), query: p.keyword, title: p.title.slice(0, 300), rationale: p.rationale.slice(0, 5000),
        details: p.details.slice(0, 20_000), country, niche: p.niche, evidence: { summary: `${v} verified creators` }, dedupe_key: `page:${slug(p.path)}`,
      })
    }
    for (const t of plan.tasks.slice(0, TASKS_PER_RUN)) {
      await this.propose({ tier: 4, kind: 'task', title: t.title.slice(0, 300), rationale: t.rationale.slice(0, 5000), details: t.details.slice(0, 20_000), dedupe_key: `task:${slug(t.title)}:${this.week}` })
    }
    for (const t of plan.tier3.slice(0, TIER3_PER_RUN)) {
      await this.propose({ tier: 3, kind: 'tier3', title: t.title.slice(0, 300), rationale: t.rationale.slice(0, 5000), details: t.details.slice(0, 20_000), dedupe_key: `tier3:${slug(t.title)}:${this.week}` })
    }
  }
}

async function technicalOnly(cfg: SeoConfig, dry: boolean) {
  const base = process.env.INFOISHAI_API_URL || 'http://localhost:3000'
  const key = requireEnv('SEO_AGENT_KEY')
  const api = new AdminApi(base, key)
  const seo = new SeoApi(base, key)
  const res = await runTechnicalCheck(cfg)
  console.log(`Technical: ${res.pages_checked} pages, ${res.links_checked} extra links, ${res.issues.length} issue(s)`)
  res.notes.forEach((n) => console.log(`  note: ${n}`))
  if (dry) {
    for (const i of res.issues.slice(0, 60)) {console.log(`  ${i.type} ${i.url}: ${i.summary}`)}
    return
  }
  const counts: Record<string, unknown> = { mode: 'technical', tech_pages: res.pages_checked, tech_links: res.links_checked, tech_issues: res.issues.length, budget_usd: cfg.budget.shared_monthly_usd }
  // /agent-runs/latest returns the newest ok run's cursor: carry the Monday /
  // Thursday cursor (pending batch, GA4 position) forward untouched.
  const prev = (await api.latestRun()).run?.cursor ?? {}
  const { run } = await api.startRun(true, counts)
  let error: string | null = null
  try {
    const { result } = await seo.issues({ run_id: run.id, checked_types: res.checked_types, pages_checked: res.pages_checked, issues: res.issues })
    Object.assign(counts, { tech_new: result.new, tech_reopened: result.reopened, tech_resolved: result.resolved, tech_tasks: result.tasks, tech_alerts: result.alerts })
    console.log(`Saved: ${JSON.stringify(result)}`)
  } catch (err) {
    error = (err as Error).message.slice(0, 1000)
    console.error(`Technical check not saved: ${error}`)
  }
  await api.finishRun(run.id, { status: error ? 'error' : 'ok', counts, cursor: prev as Record<string, unknown>, cost_usd: 0, error })
  if (error) {process.exitCode = 1}
}

async function main() {
  loadEnv()
  const args = new Set(process.argv.slice(2))
  const dry = args.has('--dry-run')
  const cfg = loadSeoConfig()
  if (!cfg.enabled) {
    console.log('seo/config.yaml: enabled is false. Nothing to do.')
    return
  }
  // After a deploy: the technical checks alone (no Google, no model, $0).
  // Recorded with counts.mode 'technical', so it never counts as a Monday
  // or Thursday run for the shadow gate.
  if (args.has('--technical')) {
    await technicalOnly(cfg, dry)
    return
  }
  // --collect: post a Batch API job an earlier run left running, now, not at
  // the next Monday / Thursday run. Waits up to --wait=<minutes> (default 10).
  const collect = args.has('--collect')
  const mode = collect ? 'collect' : pickMode(new Date(), { measure: args.has('--measure'), plan: args.has('--plan') })
  if (!mode) {
    console.log('No SEO run today (Monday = measure, Thursday = plan). Use --measure or --plan to run now.')
    return
  }

  const base = process.env.INFOISHAI_API_URL || 'http://localhost:3000'
  const key = requireEnv('SEO_AGENT_KEY')
  const api = new AdminApi(base, key)
  const seo = new SeoApi(base, key)
  const google = new Google(googleCredsFromEnv(process.env), requireEnv('GSC_PROPERTY'), requireEnv('GA4_PROPERTY_ID'))

  const [ctx, seed] = await Promise.all([seo.context(), seo.seed()])
  const prompt = readFileSync(join(AGENTS_DIR, 'seo', 'prompt.md'), 'utf8')
  const adminMap = readFileSync(join(REPO_DIR, 'docs', 'agent-admin-map.md'), 'utf8')
  const system = `${prompt}\n\n---\n\n# Active research seed (version ${seed.seed.version})\n\n${seed.seed.content}\n\n---\n\n# docs/agent-admin-map.md\n\n${adminMap}`
  const model = dry ? null : new SeoModel(cfg, system, requireEnv('ANTHROPIC_API_KEY'))

  const latest = dry ? { run: null } : await api.latestRun()
  const cursor = (latest.run?.cursor ?? {}) as SeoCursor
  if (collect && !cursor.pending_batch) {
    console.log(dry ? 'Collect needs a real run (no --dry-run): the pending batch is read from the last run.' : 'No pending batch: nothing to collect.')
    return
  }
  const run = new Run(mode, dry, cfg, api, seo, google, model, ctx, cursor)
  console.log(`SEO ${mode}${dry ? ' (dry run: no writes, no model calls)' : ''}; seed v${seed.seed.version}${seed.seed.stale ? ' (research due)' : ''}`)

  if (!dry) {
    const { run: row } = await api.startRun(true, run.counts)
    run.runId = row.id
  }
  let error: string | null = null
  try {
    if (mode === 'collect') {
      const minutes = Math.min(60, Math.max(1, Number([...args].find((a) => a.startsWith('--wait='))?.slice(7)) || 10))
      const outcome = await run.collectPendingBatch(minutes * 60_000)
      console.log(`Collect: ${outcome}${outcome === 'running' ? `, still running after ${minutes} min; run --collect again later` : ''}`)
    } else {
      await run.learn()
      await run.collectPendingBatch()
      if (mode === 'measure') {await run.monday()}
      else {await run.thursday()}
    }
  } catch (err) {
    error = (err as Error).message.slice(0, 1000)
    console.error(`Run failed: ${error}`)
  }
  run.counts.google_requests = google.requests
  run.counts.google_auth = google.authMode
  run.counts.web_searches = model?.webSearches ?? 0
  if (model) {run.counts.tokens = model.tokens as unknown as Record<string, unknown>}
  run.counts.ledger_reserved = run.ledger.reserved
  run.counts.ledger_deferred = run.ledger.deferred
  run.counts.ledger_settle_errors = run.ledger.settleErrors
  const cost = model?.cost() ?? 0
  console.log(`Done: ${JSON.stringify({ ...run.counts, tokens: undefined })}, cost $${cost.toFixed(4)}`)
  if (run.runId) {
    // An error still saves the cursor (status partial): a running batch or
    // the GA4 position must not be lost.
    await api.finishRun(run.runId, { status: error ? 'partial' : 'ok', counts: run.counts, cursor: run.cursor as Record<string, unknown>, cost_usd: cost, error })
  }
  if (error) {process.exitCode = 1}
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
