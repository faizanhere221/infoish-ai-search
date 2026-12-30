import { createHash } from 'node:crypto'
import { createServerSupabase } from '@/lib/db'
import { loadBriefingFacts, type BriefingFacts } from '@/lib/outreach/briefing'
import {
  CUTO_DEADLINE_PKT, CUTO_DEALS_MAX, CUTO_DOCS, CUTO_SCHEMA_VERSION, CUTO_TIMEZONE, CUTO_TOP_N, CUTO_WINDOW,
  cutoDelivery, cutoRunRows, cutoSenderSection, estMinutes, freshnessSources, isQuietDay, money, orderDeals, packetFreshness, plannedRuns, priorityScore,
  safeName, scrubPersonal, uniqueBy, type CutoDelivery, type CutoDigest,
} from '@/lib/outreach/cuto-rules'
import { addDays } from '@/lib/outreach/rules'
import { fetchAllRows } from '@/lib/outreach/server'
import { cutoPostsSection, mondayOf, type CutoPostRow, type CutoPostsSection } from '@/lib/posts/rules'
import { postingSchemaVersion, readPostingSettings } from '@/lib/posts/server'
import { captureError } from '@/lib/error-tracking'
import { outreachFeatures } from '@/lib/outreach/schema'
import { shortlistVersion, type ShortlistRow, type ShortlistTotals } from '@/lib/outreach/shortlist'
import { sendingStatus } from '@/lib/outreach/sending-server'
import { loadDiscoverySection } from '@/lib/outreach/discovery-server'
import { NICHES } from '@/utils/constants'

type Supabase = ReturnType<typeof createServerSupabase>

// Builds Cuto's daily briefing (GET /api/admin/outreach/briefing/cuto) from
// the same facts the backend briefing uses (loadBriefingFacts()), plus every
// pending decision with its rank, and the digest the backend keeps to
// compare Cuto's briefing against (compareCutoBriefing()).

const DAY = 86_400_000
// Agents expected to run at least this often (mirror agents/briefing/config.yaml expected_every_hours).
const EXPECTED_EVERY_HOURS: Record<string, number> = { outreach: 6, seo: 96 }

const ACTION_TAKEN: Record<string, string> = {
  reply: 'Reply drafted, waiting for your approval',
  question: 'Reply drafted with an open point for you',
  status_change: 'Status change queued for your approval',
  database_update: 'Database update queued for your approval',
  partner_link: 'Partner link queued for your approval',
  opt_out: 'Opt-out queued: they go on the do-not-contact list when you approve',
}

const leadLink = (base: string, type: string | null, id: string | null) =>
  type && id ? `${base}/admin/outreach/${type === 'creator' ? 'creators' : type === 'partner' ? 'partners' : 'brands'}?owner=&q=${encodeURIComponent(id)}` : null

/** One notable reply per sender per day: reply:<lead id>, else reply:x<hash of the sender> (never the address). */
const replyId = (leadId: string | null, from: string | null) =>
  leadId ? `reply:${leadId}` : `reply:x${createHash('sha256').update((from ?? '').toLowerCase()).digest('hex').slice(0, 12)}`

const TYPE_LABELS: Record<string, string> = {
  reply: 'Replies to approve', question: 'Replies with an open point', status_change: 'Status changes', database_update: 'Database updates',
  partner_link: 'Partner links', opt_out: 'Opt-outs', seo_proposal: 'SEO proposals', brief: 'Blog briefs', rule_change: 'Rule changes',
  task: 'Tasks', report: 'Reports', post_draft: 'Post drafts', blog_draft: 'Blog drafts',
}

/**
 * Agent 1's post drafts for Cuto (schema 1.2, information only). null before
 * the posting migration or when the read fails: the rest of the packet never
 * waits on it.
 */
async function loadPosts(supabase: Supabase, date: string, base: string): Promise<CutoPostsSection | null> {
  try {
    if ((await postingSchemaVersion(supabase)) < 1) {return null}
    const [settings, rows] = await Promise.all([
      readPostingSettings(supabase),
      supabase.from('post_drafts').select('id, channel, slot, status, suggested_at, week_of')
        .gte('week_of', addDays(mondayOf(date), -28)).in('status', ['pending', 'redo', 'approved', 'posted'])
        .order('suggested_at', { ascending: true }).limit(500),
    ])
    if (rows.error) {throw rows.error}
    return cutoPostsSection((rows.data ?? []) as CutoPostRow[], date, settings.launch_date, base)
  } catch (err) {
    captureError(err instanceof Error ? err : new Error(String(err)), { context: 'cuto_posts' })
    return null
  }
}

// Schema 1.4, information only: pending shortlists built from a brand
// brief, with their content version, for Cuto's review note and cover email
// (POST .../briefing/cuto/shortlist-review). null before schema 27.
export const CUTO_SHORTLISTS_MAX = 5
async function loadShortlists(supabase: Supabase, base: string) {
  try {
    if (!(await outreachFeatures(supabase)).briefs) {return null}
    const { data, error, count } = await supabase.from('approvals').select('id, lead_id, created_at, context, payload', { count: 'exact' })
      .eq('type', 'shortlist').eq('agent', 'shortlist').eq('status', 'pending').order('created_at', { ascending: true }).limit(CUTO_SHORTLISTS_MAX)
    if (error) {throw error}
    const items = data ?? []
    const briefIds = items.map((i) => (i.context as Record<string, unknown> | null)?.brief_id).filter((x): x is string => typeof x === 'string')
    const leadIds = items.map((i) => i.lead_id as string).filter(Boolean)
    const [briefs, brands] = await Promise.all([
      briefIds.length ? supabase.from('brand_briefs').select('*').in('id', briefIds) : Promise.resolve({ data: [], error: null }),
      leadIds.length ? supabase.from('outreach_brands').select('lead_id, company').in('lead_id', leadIds) : Promise.resolve({ data: [], error: null }),
    ])
    if (briefs.error) {throw briefs.error}
    if (brands.error) {throw brands.error}
    const briefBy = new Map((briefs.data ?? []).map((b) => [b.id as string, b]))
    const brandBy = new Map((brands.data ?? []).map((b) => [b.lead_id as string, b.company as string | null]))
    return {
      pending: count ?? items.length,
      items: items.map((i) => {
        const ctx = (i.context ?? {}) as Record<string, unknown>
        const payload = (i.payload ?? {}) as Record<string, unknown>
        const b = briefBy.get(String(ctx.brief_id)) as Record<string, unknown> | undefined
        const rows = (Array.isArray(payload.rows) ? payload.rows : []) as ShortlistRow[]
        const review = (ctx.cuto_review ?? null) as { shortlist_version?: string; at?: string } | null
        return {
          approval_id: i.id as string,
          shortlist_version: shortlistVersion(payload),
          brand: scrubPersonal(brandBy.get(i.lead_id as string) ?? null, 120),
          lead_id: i.lead_id as string,
          created_at: i.created_at as string,
          brief: b ? {
            niches: b.niches, countries: b.countries, platforms: b.platforms, formats: b.formats, creators_wanted: b.creators_wanted,
            timeline_start: b.timeline_start, timeline_end: b.timeline_end,
            budget_max: b.budget_max === null ? null : Number(b.budget_max), budget_currency: String(b.budget_currency ?? 'USD').trim(),
            budget_basis: b.budget_basis === 'total' ? 'total' : 'per_creator',
            deliverables: scrubPersonal(b.deliverables as string | null, 300),
          } : null,
          rows: rows.map((r) => ({ name: scrubPersonal(r.name, 120), link: r.link, platform: r.platform, format: r.format, price: r.price, fee: r.fee, currency: r.currency, why: r.why, verified_on: r.verified_on })),
          totals: (payload.totals ?? null) as ShortlistTotals | null,
          left_out: Array.isArray(payload.left_out) ? payload.left_out.length : 0,
          reviewed_version: review?.shortlist_version ?? null,
          admin_link: `${base}/admin/outreach/approvals#approval-${i.id as string}`,
        }
      }),
    }
  } catch (err) {
    captureError(err instanceof Error ? err : new Error(String(err)), { context: 'cuto_shortlists' })
    return null
  }
}

// Schema 1.5, information only: the email sender's state for Cuto to watch.
// null before schema 29 or when it fails to load (never fails the packet).
async function loadSender(supabase: Supabase, base: string, now: Date) {
  try {
    if (!(await outreachFeatures(supabase)).sending) {return null}
    return cutoSenderSection(await sendingStatus(supabase, now), base, now)
  } catch (err) {
    captureError(err instanceof Error ? err : new Error(String(err)), { context: 'cuto_sender' })
    return null
  }
}

// Schema 1.6, information only: last week's suggestions with their outcome,
// the open creator requests, the Check queue and today's room for this key.
// null before schema 30 or when it fails to load (never fails the packet).
async function loadDiscovery(supabase: Supabase, keyId: string | null, base: string) {
  try {
    if (!(await outreachFeatures(supabase)).discovery) {return null}
    const d = await loadDiscoverySection(supabase, keyId, base)
    return {
      ...d,
      requests: d.requests.map((r) => ({ ...r, company: scrubPersonal(r.company, 120), note: scrubPersonal(r.note, 300) })),
      admin_link: `${base}/admin/outreach/discovery`,
      niches: NICHES,
    }
  } catch (err) {
    captureError(err instanceof Error ? err : new Error(String(err)), { context: 'cuto_discovery' })
    return null
  }
}

const pktTime = (iso: string) => new Date(Date.parse(iso) + 5 * 3_600_000).toISOString().slice(11, 16)

interface Decision {
  rank: number
  id: string
  type: string
  agent: string
  priority: string
  summary: string | null
  concerns: { lead_type: string | null; lead_id: string | null; name: string | null }
  admin_link: string
  created_at: string
  age_hours: number
  deadline: string | null
  value: { amount: number; currency: string } | null
  priority_score: number
  blocker: string | null
  est_minutes: number
}

interface Problem {
  key: string
  severity: 'critical' | 'high' | 'medium' | 'low'
  source: string
  summary: string
  first_seen: string | null
  last_seen: string | null
  // mailbox: the outreach_mailboxes id (never an address); mailbox_label: the part before the @, as "ali mailbox".
  affected: { mailbox?: string; mailbox_label?: string; platform?: string; run_id?: string; agent?: string }
  admin_link: string
}

async function brandValues(supabase: Supabase, ids: string[]): Promise<Map<string, { amount: number; currency: string }>> {
  const out = new Map<string, { amount: number; currency: string }>()
  if (!ids.length) {return out}
  const { data, error } = await supabase.from('outreach_brand_db').select('lead_id, budget_min, budget_max, budget_currency')
    .in('lead_id', ids.slice(0, 500)).is('removed_at', null)
  if (error) {throw error}
  for (const r of data ?? []) {
    const amount = Number(r.budget_max ?? r.budget_min)
    if (amount > 0) {out.set(r.lead_id as string, { amount: money(amount), currency: (r.budget_currency as string) || 'USD' })}
  }
  return out
}

async function loadDecisions(supabase: Supabase, now: Date, base: string): Promise<Decision[]> {
  // Every pending decision is ranked; the packet carries the top 5 in detail and counts the rest by type.
  const rows = await fetchAllRows<{ id: string; type: string; priority: string; agent: string; lead_type: string | null; lead_id: string | null; note: string | null; subject: string | null; context: Record<string, unknown> | null; created_at: string }>(
    (from, to) => supabase.from('approvals').select('id, type, priority, agent, lead_type, lead_id, note, subject, context, created_at')
      .eq('status', 'pending').order('created_at', { ascending: true }).range(from, to),
    5000,
  )
  const values = await brandValues(supabase, Array.from(new Set(rows.filter((r) => r.lead_type === 'brand' && r.lead_id).map((r) => r.lead_id as string))))
  const scored = rows.map((r) => {
    const value = r.lead_type === 'brand' && r.lead_id ? values.get(r.lead_id) ?? null : null
    const ctx = r.context ?? {}
    // Deadlines arrive with the queue rules (approvals.deadline_at); until then, none.
    const deadline = typeof ctx.deadline_at === 'string' ? ctx.deadline_at : null
    return {
      r, value, deadline,
      score: priorityScore({ priority: r.priority, created_at: r.created_at, deadline, value_usd: value && value.currency === 'USD' ? value.amount : null }, now),
    }
  })
  scored.sort((a, b) => b.score - a.score || a.r.created_at.localeCompare(b.r.created_at))
  return scored.map(({ r, value, deadline, score }, i) => {
    const ctx = r.context ?? {}
    return {
      rank: i + 1,
      id: r.id,
      type: r.type,
      agent: r.agent,
      priority: r.priority,
      summary: scrubPersonal(r.subject && r.agent !== 'outreach' ? r.subject : r.note),
      concerns: { lead_type: r.lead_type, lead_id: r.lead_id, name: safeName(typeof ctx.lead_name === 'string' ? ctx.lead_name : null) },
      admin_link: `${base}/admin/outreach/approvals#approval-${r.id}`,
      created_at: r.created_at,
      age_hours: Math.round(((now.getTime() - Date.parse(r.created_at)) / 3_600_000) * 10) / 10,
      deadline,
      value,
      priority_score: score,
      // The open point a person must answer (a question's note), else none.
      blocker: r.type === 'question' ? scrubPersonal(r.note) : null,
      est_minutes: estMinutes(r.type),
    }
  })
}

async function loadProblems(supabase: Supabase, facts: BriefingFacts, now: Date, base: string): Promise<Problem[]> {
  const problems: Problem[] = []
  const team = `${base}/admin/outreach/team`
  const { data: week, error } = await supabase.from('agent_runs').select('id, agent, status, error, counts, started_at')
    .gte('started_at', new Date(now.getTime() - 7 * DAY).toISOString()).neq('agent', 'cuto')
    .order('started_at', { ascending: true }).limit(2000)
  if (error) {throw error}
  const runs = (week ?? []).filter((r) => (r.counts as Record<string, unknown> | null)?.dry_run !== true)

  // Failed or partial runs, grouped by agent and error; reported while seen in the last 24 hours.
  const groups = new Map<string, { agent: string; status: string; error: string | null; first: string; last: string; run_id: string }>()
  for (const r of runs) {
    if (r.status !== 'error' && r.status !== 'partial') {continue}
    const errText = scrubPersonal(r.error as string | null, 120)
    const key = `run:${r.agent}:${r.status}:${errText ?? ''}`
    const g = groups.get(key)
    if (g) {
      g.last = r.started_at as string
      g.run_id = r.id as string
    } else {groups.set(key, { agent: r.agent as string, status: r.status as string, error: errText, first: r.started_at as string, last: r.started_at as string, run_id: r.id as string })}
  }
  for (const [key, g] of groups) {
    if (Date.parse(g.last) < now.getTime() - DAY) {continue}
    problems.push({
      key, severity: g.status === 'error' ? 'high' : 'medium', source: `agent:${g.agent}`,
      summary: `${g.agent} run ended ${g.status}${g.error ? `: ${g.error}` : ''}`,
      first_seen: g.first, last_seen: g.last, affected: { agent: g.agent, run_id: g.run_id }, admin_link: team,
    })
  }

  // Mailboxes a run could not read, from the last 24 hours (first seen within the week).
  const boxSeen = new Map<string, { first: string; last: string; run_id: string; error: string | null }>()
  for (const r of runs) {
    const boxes = ((r.counts as Record<string, unknown> | null)?.mailboxes ?? {}) as Record<string, { error?: string }>
    for (const [box, v] of Object.entries(boxes)) {
      if (!v?.error) {continue}
      const s = boxSeen.get(box)
      if (s) {
        s.last = r.started_at as string
        s.run_id = r.id as string
      } else {boxSeen.set(box, { first: r.started_at as string, last: r.started_at as string, run_id: r.id as string, error: scrubPersonal(v.error, 120) })}
    }
  }
  const recent = [...boxSeen].filter(([, s]) => Date.parse(s.last) >= now.getTime() - DAY)
  const boxIds = new Map<string, string>()
  if (recent.length) {
    const { data: boxes, error: boxErr } = await supabase.from('outreach_mailboxes').select('id, address').limit(500)
    if (boxErr) {throw boxErr}
    for (const b of boxes ?? []) {boxIds.set(String(b.address).toLowerCase(), b.id as string)}
  }
  for (const [box, s] of recent) {
    // Never the address: the mailbox id, and the part before the @ as a label.
    const id = boxIds.get(box.toLowerCase()) ?? null
    const label = `${(box.includes('@') ? box.split('@')[0] : box).slice(0, 40)} mailbox`
    const ref = id ?? `unknown-${createHash('sha256').update(box.toLowerCase()).digest('hex').slice(0, 10)}`
    problems.push({
      key: `mailbox:${ref}`, severity: 'high', source: 'agent:outreach', summary: `Could not read the ${label}${s.error ? `: ${s.error}` : ''}`,
      first_seen: s.first, last_seen: s.last, affected: { mailbox: ref, mailbox_label: label, run_id: s.run_id }, admin_link: `${base}/admin/outreach/mailboxes`,
    })
  }

  // Agents that have not run when expected.
  for (const [agent, hours] of Object.entries(EXPECTED_EVERY_HOURS)) {
    const last = facts.last_run[agent]
    if (!last) {continue}
    const gapH = (now.getTime() - Date.parse(last)) / 3_600_000
    if (gapH > hours + 1) {
      problems.push({
        key: `schedule:${agent}`, severity: 'high', source: 'schedule', summary: `${agent} has not run for ${Math.round(gapH)} hours (expected every ${hours})`,
        first_seen: new Date(Date.parse(last) + hours * 3_600_000).toISOString(), last_seen: now.toISOString(), affected: { agent }, admin_link: team,
      })
    }
  }

  if (facts.today.bounces > 0) {
    problems.push({
      key: 'outreach:bounces', severity: 'medium', source: 'outreach', summary: `${facts.today.bounces} bounce(s) today`,
      first_seen: facts.day_start, last_seen: now.toISOString(), affected: { platform: 'email' }, admin_link: `${base}/admin/outreach`,
    })
  }

  const ret = facts.retention
  if (ret?.last_run?.paused) {
    problems.push({
      key: 'retention:paused', severity: 'high', source: 'retention', summary: `Retention paused, needs review: ${ret.last_run.pause_reasons.join('; ')}`,
      first_seen: ret.last_run.started_at, last_seen: ret.last_run.started_at, affected: { run_id: ret.last_run.id }, admin_link: team,
    })
  }
  if (ret?.last_run?.error) {
    problems.push({
      key: 'retention:error', severity: 'high', source: 'retention', summary: `Retention run failed: ${scrubPersonal(ret.last_run.error, 160)}`,
      first_seen: ret.last_run.started_at, last_seen: ret.last_run.started_at, affected: { run_id: ret.last_run.id }, admin_link: team,
    })
  }
  if (ret && ret.youtube.failing_creators + ret.youtube.failing_brands > 0) {
    problems.push({
      key: 'youtube:failing', severity: 'high', source: 'youtube_refresh',
      summary: `YouTube refresh failing: ${ret.youtube.failing_creators + ret.youtube.failing_brands} lead(s) with no good refresh in ${ret.youtube.failing_days}+ days; check key / quota`,
      first_seen: null, last_seen: now.toISOString(), affected: { platform: 'youtube' }, admin_link: `${base}/admin/outreach/creators?owner=&yt_failing=1`,
    })
  }
  if (ret && ret.youtube.refresh_failing > 0) {
    problems.push({
      key: 'youtube:api_errors', severity: 'low', source: 'youtube_refresh', summary: `${ret.youtube.refresh_failing} lead(s) failed the last YouTube check (retried tomorrow)`,
      first_seen: null, last_seen: ret.last_run?.started_at ?? null, affected: { platform: 'youtube' }, admin_link: team,
    })
  }
  if (facts.seo?.seed?.stale) {
    problems.push({
      key: 'seo:seed_stale', severity: 'low', source: 'seo', summary: `SEO research due: the seed is ${facts.seo.seed.age_days} days old`,
      first_seen: null, last_seen: now.toISOString(), affected: { agent: 'seo_research' }, admin_link: `${base}/admin/seo/research`,
    })
  }
  for (const t of facts.seo?.technical?.top ?? []) {
    problems.push({
      key: `seo_issue:${t.group_key}`, severity: t.severity, source: 'seo_technical',
      summary: `${t.label} on ${t.path}${t.pages > 1 ? ` (${t.pages} pages)` : ''}. Fix is Tier ${t.recommended_tier}, by a person.`,
      first_seen: t.first_seen_at, last_seen: t.last_seen_at, affected: { agent: 'seo' }, admin_link: `${base}/admin/seo/technical`,
    })
  }
  const order = { critical: 0, high: 1, medium: 2, low: 3 }
  // Keys are unique within a packet.
  return uniqueBy(problems.sort((a, b) => order[a.severity] - order[b.severity]), (p) => p.key)
}

function numbers(today: BriefingFacts, yesterday: BriefingFacts, pending: number) {
  // Periods are ISO dates (Karachi days); values are numbers (integer or float) or null; comparison is null when there is none.
  const day = { from: today.date, to: today.date, label: `${today.date} (PKT day)` }
  const prev = { from: yesterday.date, to: yesterday.date, label: `${yesterday.date} (PKT day)` }
  type Period = { from: string; to: string; label: string }
  type Num = { key: string; label: string; value: number | null; unit: string; definition: string; period: Period; comparison: { label: string; value: number | null; period: Period } | null }
  const n = (key: string, label: string, definition: string, value: number | null, before: number | null): Num =>
    ({ key, label, value, unit: 'count', definition, period: day, comparison: { label: 'Day before', value: before, period: prev } })
  const list: Num[] = [
    { key: 'decisions_pending', label: 'Decisions waiting', value: pending, unit: 'count', definition: 'Approvals items with status pending, every agent, right now', period: day, comparison: null },
    n('sent_today', 'Sent', 'Emails and DMs logged as contacted or followed up (outreach_activity, not undone)', today.today.sent, yesterday.today.sent),
    n('replies_today', 'Replies', 'Leads logged as replied', today.today.replies, yesterday.today.replies),
    n('opt_outs_today', 'Opt-outs', 'Leads logged as opted out', today.today.opt_outs, yesterday.today.opt_outs),
    n('bounces_today', 'Bounces', 'Leads logged as bounced', today.today.bounces, yesterday.today.bounces),
    n('not_interested_today', 'Not interested', 'Leads logged as not interested', today.today.not_interested, yesterday.today.not_interested),
    n('creators_added_today', 'Creator leads added', 'New creator leads (not deleted)', today.today.creators_added, yesterday.today.creators_added),
    n('brands_added_today', 'Brand leads added', 'New brand leads (not deleted)', today.today.brands_added, yesterday.today.brands_added),
    n('database_creators_added_today', 'Creators added to the Database', 'New Creator Database entries', today.today.database_creators_added, yesterday.today.database_creators_added),
    {
      key: 'reply_rate_7d', label: 'Reply rate, 7 days', value: today.reply_rate_7d.pct, unit: 'percent',
      definition: 'Replies / sends over the 7 PKT days ending today, in percent, one decimal; null when there were no sends (denominator 0)',
      period: { from: addDays(today.date, -6), to: today.date, label: '7 days to today' },
      comparison: { label: '7 days to the day before', value: yesterday.reply_rate_7d.pct, period: { from: addDays(yesterday.date, -6), to: yesterday.date, label: '7 days to the day before' } },
    },
    {
      key: 'followups_due_tomorrow', label: 'Follow-ups due tomorrow', value: today.followups_due_tomorrow.creators + today.followups_due_tomorrow.brands, unit: 'count',
      definition: 'Creator and brand leads with follow_up_date = tomorrow (PKT)',
      period: { from: addDays(today.date, 1), to: addDays(today.date, 1), label: 'Tomorrow' },
      comparison: { label: 'Due today', value: yesterday.followups_due_tomorrow.creators + yesterday.followups_due_tomorrow.brands, period: { from: today.date, to: today.date, label: 'Today' } },
    },
    {
      key: 'cost_month_usd', label: 'Agent model spend this month', value: money(today.cost.spent_usd), unit: 'USD',
      definition: 'Sum of agent_runs.cost_usd this UTC month, every agent, dry runs included, in USD (major units)',
      period: { from: `${today.cost.month}-01`, to: today.date, label: `${today.cost.month} (UTC month)` },
      comparison: { label: 'Monthly budget', value: money(today.cost.budget_usd), period: { from: `${today.cost.month}-01`, to: today.date, label: 'Budget' } },
    },
  ]
  if (today.seo) {
    list.push({
      key: 'seo_clicks_7d', label: 'Search clicks, 7 days', value: today.seo.clicks.this_week, unit: 'count',
      definition: `Search Console clicks for the 7 days to ${today.seo.window_end} (data lags about 3 days)`,
      period: { from: addDays(today.seo.window_end, -6), to: today.seo.window_end, label: '7 days' },
      comparison: { label: 'The 7 days before', value: today.seo.clicks.last_week, period: { from: addDays(today.seo.window_end, -13), to: addDays(today.seo.window_end, -7), label: 'Previous 7 days' } },
    })
  }
  return list
}

export async function buildCutoBriefing(supabase: Supabase, date: string, base: string, now = new Date(), keyId: string | null = null) {
  const [facts, yesterday, decisions, posts, shortlists, sender, discovery] = await Promise.all([
    loadBriefingFacts(supabase, date),
    loadBriefingFacts(supabase, addDays(date, -1)),
    loadDecisions(supabase, now, base),
    loadPosts(supabase, date, base),
    loadShortlists(supabase, base),
    loadSender(supabase, base, now),
    loadDiscovery(supabase, keyId, base),
  ])
  const problems = await loadProblems(supabase, facts, now, base)
  const dealValues = await brandValues(supabase, facts.deals.map((d) => d.lead_id))
  const tomorrow = addDays(date, 1)

  // Deals: open brand deals, due date first, then value; at most 20.
  const allDeals = orderDeals(uniqueBy(facts.deals, (d) => d.lead_id).map((d) => ({
    lead_id: d.lead_id,
    brand: scrubPersonal(d.company, 120),
    stage: d.status,
    next_step: d.status === 'call_booked' ? 'Hold the call, then record the result' : d.follow_up_date ? `Follow up by ${d.follow_up_date}` : 'Set a follow-up date',
    owner: d.owner,
    due_date: d.follow_up_date,
    value: dealValues.get(d.lead_id) ?? null,
    last_activity_at: d.last_activity_at,
    admin_link: leadLink(base, 'brand', d.lead_id) as string,
  })))
  const dealItems = allDeals.slice(0, CUTO_DEALS_MAX)
  const stageCount = (stage: string) => allDeals.filter((d) => d.stage === stage).length

  const notable = uniqueBy(facts.notable.map((n) => ({
    reply_id: replyId(n.lead_id, n.from),
    summary: scrubPersonal(n.summary) ?? `${n.categories.join(', ') || 'Reply'} from a ${n.lead_type ?? 'new'} contact`,
    concerns: { lead_type: n.lead_type, lead_id: n.lead_id, name: safeName(n.name) },
    action_taken: Array.from(new Set(n.items.map((t) => ACTION_TAKEN[t] ?? `${t} queued`))).join('; '),
    urgent: n.urgent,
    admin_link: leadLink(base, n.lead_type, n.lead_id) ?? `${base}/admin/outreach/approvals`,
  })), (n) => n.reply_id)

  const nums = numbers(facts, yesterday, decisions.length)
  const top = decisions.slice(0, CUTO_TOP_N)
  const others = decisions.slice(CUTO_TOP_N)
  const othersByType: Record<string, number> = {}
  for (const d of others) {othersByType[d.type] = (othersByType[d.type] ?? 0) + 1}
  const byType: Record<string, number> = {}
  for (const d of decisions) {byType[d.type] = (byType[d.type] ?? 0) + 1}
  const highProblems = problems.filter((p) => p.severity === 'critical' || p.severity === 'high')

  const sources = freshnessSources(now.toISOString(), facts.seo?.window_end ?? null)
  const fresh = packetFreshness(sources, now)
  const quiet = isQuietDay({ decisions: decisions.length, notable: notable.length, high_problems: highProblems.length })

  const briefing = {
    schema_version: CUTO_SCHEMA_VERSION,
    generated_at: now.toISOString(),
    // The CRM is read live; staleness comes from each source's as_of, never from the fetch time.
    data_as_of: fresh.data_as_of,
    freshness: {
      status: fresh.status,
      stale_at: fresh.stale_at,
      sources: fresh.sources.map(({ name, as_of, stale_after_minutes, affects_packet, age_minutes, is_stale, note }) =>
        ({ name, as_of, stale_after_minutes, affects_packet, age_minutes, is_stale, note })),
      notes: fresh.notes,
    },
    timezone: CUTO_TIMEZONE,
    briefing_date: date,
    deadline: `${date}T${CUTO_DEADLINE_PKT}:00+05:00`,
    window: {
      fetch_from: `${date}T${CUTO_WINDOW.fetch_from}:00+05:00`,
      deliver_from: `${date}T${CUTO_WINDOW.deliver_from}:00+05:00`,
      deliver_by: `${date}T${CUTO_WINDOW.deliver_by}:00+05:00`,
    },
    quiet_day: quiet,
    totals: {
      decisions_pending: decisions.length,
      decisions_by_type: byType,
      est_minutes_top: top.reduce((n, d) => n + d.est_minutes, 0),
      est_minutes_total: decisions.reduce((n, d) => n + d.est_minutes, 0),
      oldest_pending_at: decisions.reduce<string | null>((m, d) => (!m || d.created_at < m ? d.created_at : m), null),
      deals_open: allDeals.length,
      notable_replies: notable.length,
      problems: problems.length,
      problems_by_severity: problems.reduce<Record<string, number>>((m, p) => ({ ...m, [p.severity]: (m[p.severity] ?? 0) + 1 }), {}),
    },
    // Display contract: the top 5 in detail, in this order; every other decision as a count by type.
    decisions: {
      total: decisions.length,
      top_ids: top.map((d) => d.id),
      top,
      others: {
        total: others.length,
        by_type: Object.entries(othersByType).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([type, count]) => ({
          type, label: TYPE_LABELS[type] ?? type, count,
          admin_link: `${base}/admin/outreach/approvals`,
        })),
      },
    },
    deals: {
      total: allDeals.length,
      truncated: allDeals.length > dealItems.length,
      order: 'due_date ascending (none last), then value descending',
      stages: [
        { stage: 'replied', label: 'Replied, talking', count: stageCount('replied') },
        { stage: 'call_booked', label: 'Call booked', count: stageCount('call_booked') },
      ],
      items: dealItems,
    },
    numbers: nums,
    notable_replies: notable,
    problems,
    tomorrow: {
      date: tomorrow,
      planned_runs: plannedRuns(tomorrow),
      tasks: [
        { label: 'Creator follow-ups due', count: facts.followups_due_tomorrow.creators, admin_link: `${base}/admin/outreach` },
        { label: 'Brand follow-ups due', count: facts.followups_due_tomorrow.brands, admin_link: `${base}/admin/outreach` },
        { label: 'Deals with a follow-up due', count: allDeals.filter((d) => d.due_date === tomorrow).length, admin_link: `${base}/admin/outreach/brands?owner=&status=replied` },
        ...(new Date(`${tomorrow}T12:00:00+05:00`).getUTCDay() === 1 ? [{ label: 'Monday SEO session (11:00 PKT): shadow sample and SEO items', count: facts.seo?.waiting ?? 0, admin_link: `${base}/admin/seo/shadow` }] : []),
      ].filter((t) => t.count > 0 || t.label.startsWith('Monday')),
    },
    // Schema 1.2, information only: never in the digest or the report comparison.
    posts,
    // Schema 1.3, information only: never in the digest or the report comparison.
    top_brands: facts.top_brands
      ? {
          ready: facts.top_brands.ready,
          needs_contacts: facts.top_brands.needs_contacts,
          top: facts.top_brands.top.map((b) => ({ ...b, admin_link: `${base}/admin/outreach/brands?owner=&q=${encodeURIComponent(b.lead_id)}` })),
          admin_link: `${base}/admin/outreach/brands/top`,
        }
      : null,
    // Schema 1.4, information only: never in the digest or the report comparison.
    shortlists,
    // Schema 1.5, information only: never in the digest or the report comparison.
    sender,
    // Schema 1.6, information only: never in the digest or the report comparison.
    discovery,
    docs: CUTO_DOCS,
  }

  const digest: CutoDigest = {
    schema_version: CUTO_SCHEMA_VERSION,
    briefing_date: date,
    generated_at: briefing.generated_at,
    top_ids: top.map((d) => d.id),
    decision_total: decisions.length,
    others_by_type: othersByType,
    numbers: Object.fromEntries(nums.map((x) => [x.key, x.value])),
    // Deals due by tomorrow among the ones in the packet.
    due_deals: dealItems.filter((d) => d.due_date && d.due_date <= tomorrow).map((d) => d.lead_id),
    urgent_replies: notable.filter((x) => x.urgent).map((x) => x.reply_id),
    high_problems: highProblems.map((p) => p.key),
    sources,
    quiet,
  }
  return { briefing, digest, summary: `Decisions ${decisions.length}, deals ${allDeals.length}, problems ${problems.length}, ${fresh.status}${quiet ? ', quiet day' : ''}, at ${pktTime(briefing.generated_at)} PKT` }
}

// ── Fetch / report rows (agent_runs, agent 'cuto') and the handover ─────────

export const CUTO_AGENT = 'cuto'
export const CUTO_BASE_URL = (process.env.NEXT_PUBLIC_APP_URL || 'https://infoishai.com').replace(/\/+$/, '')

export async function recordCutoRun(supabase: Supabase, row: { keyId: string | null; status: 'ok' | 'error'; counts: Record<string, unknown>; error?: string | null }): Promise<string | null> {
  const now = new Date().toISOString()
  const { data, error } = await supabase.from('agent_runs').insert({
    agent: CUTO_AGENT, key_id: row.keyId, status: row.status, started_at: now, finished_at: now, draft_only: true,
    counts: row.counts, error: row.error ?? null,
  }).select('id').single()
  if (error) {throw error}
  return data?.id ?? null
}

export interface CutoDay {
  date: string
  fetched_at: string | null
  fetch_ok: boolean | null
  reported_at: string | null
  delivery: CutoDelivery
  /** The latest live report's five checks passed. */
  checks_pass: boolean | null
  /** Checks passed AND delivery confirmed AND inside the 20:55 to 21:15 PKT window (fetch 20:50+). */
  pass: boolean | null
  /** Fewer than 3 decisions, no notable reply, no high / critical problem (from the reported fetch): never counts for the streak. */
  quiet: boolean | null
  checks: { key: string; ok: boolean; detail: string }[]
  /** Cuto's optional order suggestion, for review only. */
  suggested_reorder: { ids: string[]; reason: string } | null
}

/** The last `days` Karachi days: Cuto's fetches, delivery and the latest comparison per day. */
export async function loadCutoDays(supabase: Supabase, today: string, days = 14): Promise<CutoDay[]> {
  const from = new Date(Date.parse(`${addDays(today, -(days - 1))}T00:00:00+05:00`) - DAY).toISOString()
  const { data, error } = await supabase.from('agent_runs').select('id, status, started_at, counts')
    .eq('agent', CUTO_AGENT).gte('started_at', from).order('started_at', { ascending: true }).limit(2000)
  if (error) {throw error}
  const rows = data ?? []
  const { fetches, reports } = cutoRunRows(rows)
  const out: CutoDay[] = []
  for (let i = 0; i < days; i++) {
    const date = addDays(today, -i)
    const mine = fetches.filter((f) => f.briefing_date === date)
    const good = mine.filter((f) => f.status === 'ok').pop()
    const lastFetch = good ?? mine[mine.length - 1]
    // The latest report of the day carries the comparison.
    // The latest live report of the day carries the comparison (test reports never count).
    const rep = rows.filter((r) => {
      const c = (r.counts ?? {}) as Record<string, unknown>
      return c.kind === 'briefing_report' && c.briefing_date === date && c.mode !== 'test'
    }).pop()
    const repCounts = (rep?.counts ?? {}) as Record<string, unknown>
    const cmp = (repCounts.comparison ?? null) as { pass?: boolean; checks?: CutoDay['checks'] } | null
    const delivery = cutoDelivery(date, fetches, reports)
    const checksPass = rep ? !!cmp?.pass : null
    // Quiet comes from the digest of the fetch the report used.
    const fetchRow = rows.find((r) => r.id === repCounts.fetch_run_id)
    const digest = ((fetchRow?.counts as Record<string, unknown> | undefined)?.digest ?? null) as CutoDigest | null
    const reorder = repCounts.suggested_reorder as CutoDay['suggested_reorder'] | undefined
    out.push({
      date,
      fetched_at: lastFetch?.started_at ?? null,
      fetch_ok: lastFetch ? lastFetch.status === 'ok' : null,
      reported_at: (rep?.started_at as string | undefined) ?? null,
      delivery,
      checks_pass: checksPass,
      pass: checksPass === null ? null : checksPass && delivery.confirmed && delivery.in_window,
      quiet: typeof digest?.quiet === 'boolean' ? digest.quiet : null,
      checks: cmp?.checks ?? [],
      suggested_reorder: reorder && Array.isArray(reorder.ids) ? reorder : null,
    })
  }
  return out
}

export interface HandoverState { on: boolean; at: string | null; by: string | null; read_confirmed_days?: string[] }

export async function loadHandover(supabase: Supabase): Promise<HandoverState> {
  const { data, error } = await supabase.from('outreach_settings').select('value').eq('key', 'briefing_handover').maybeSingle()
  if (error) {throw error}
  const v = (data?.value ?? {}) as Partial<HandoverState>
  return { on: v.on === true, at: typeof v.at === 'string' ? v.at : null, by: typeof v.by === 'string' ? v.by : null }
}
