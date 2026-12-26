import { createServerSupabase } from '@/lib/db'
import { loadBriefingFacts, type BriefingFacts } from '@/lib/outreach/briefing'
import {
  CUTO_DEADLINE_PKT, CUTO_DOCS, CUTO_MAX_DECISIONS, CUTO_SCHEMA_VERSION, CUTO_STALE_AFTER_MINUTES, CUTO_TIMEZONE, CUTO_TOP_N,
  cutoDelivery, cutoRunRows, estMinutes, plannedRuns, priorityScore, safeName, scrubPersonal, type CutoDelivery, type CutoDigest,
} from '@/lib/outreach/cuto-rules'
import { addDays } from '@/lib/outreach/rules'
import { fetchAllRows } from '@/lib/outreach/server'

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
  affected: { mailbox?: string; platform?: string; run_id?: string; agent?: string }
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
    if (amount > 0) {out.set(r.lead_id as string, { amount, currency: (r.budget_currency as string) || 'USD' })}
  }
  return out
}

async function loadDecisions(supabase: Supabase, now: Date, base: string): Promise<Decision[]> {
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
  for (const [box, s] of boxSeen) {
    if (Date.parse(s.last) < now.getTime() - DAY) {continue}
    // The mailbox address is ours, not a contact's: shown as its domain-free label.
    const label = box.includes('@') ? `${box.split('@')[0]} mailbox` : box
    problems.push({
      key: `mailbox:${label}`, severity: 'high', source: 'agent:outreach', summary: `Could not read the ${label}${s.error ? `: ${s.error}` : ''}`,
      first_seen: s.first, last_seen: s.last, affected: { mailbox: label, run_id: s.run_id }, admin_link: `${base}/admin/outreach/mailboxes`,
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
  return problems.sort((a, b) => order[a.severity] - order[b.severity])
}

function numbers(today: BriefingFacts, yesterday: BriefingFacts, pending: number) {
  const day = { from: today.day_start, to: today.day_end, label: `${today.date} (PKT day)` }
  const prev = { from: yesterday.day_start, to: yesterday.day_end, label: `${yesterday.date} (PKT day)` }
  const n = (key: string, label: string, definition: string, value: number | null, before: number | null, period = day, cmp = prev) =>
    ({ key, label, value, definition, period, comparison: { label: 'Day before', value: before, period: cmp } })
  const list = [
    n('decisions_pending', 'Decisions waiting', 'Approvals items with status pending, every agent', pending, null),
    n('sent_today', 'Sent', 'Emails and DMs logged as contacted or followed up (outreach_activity, not undone)', today.today.sent, yesterday.today.sent),
    n('replies_today', 'Replies', 'Leads logged as replied', today.today.replies, yesterday.today.replies),
    n('opt_outs_today', 'Opt-outs', 'Leads logged as opted out', today.today.opt_outs, yesterday.today.opt_outs),
    n('bounces_today', 'Bounces', 'Leads logged as bounced', today.today.bounces, yesterday.today.bounces),
    n('not_interested_today', 'Not interested', 'Leads logged as not interested', today.today.not_interested, yesterday.today.not_interested),
    n('creators_added_today', 'Creator leads added', 'New creator leads (not deleted)', today.today.creators_added, yesterday.today.creators_added),
    n('brands_added_today', 'Brand leads added', 'New brand leads (not deleted)', today.today.brands_added, yesterday.today.brands_added),
    n('database_creators_added_today', 'Creators added to the Database', 'New Creator Database entries', today.today.database_creators_added, yesterday.today.database_creators_added),
    {
      key: 'reply_rate_7d', label: 'Reply rate, 7 days', value: today.reply_rate_7d.pct,
      definition: 'Replies / sends over the 7 PKT days ending today, in percent (null with no sends)',
      period: { from: addDays(today.date, -6), to: today.date, label: '7 days to today' },
      comparison: { label: '7 days to the day before', value: yesterday.reply_rate_7d.pct, period: { from: addDays(yesterday.date, -6), to: yesterday.date, label: '7 days to the day before' } },
    },
    {
      key: 'followups_due_tomorrow', label: 'Follow-ups due tomorrow', value: today.followups_due_tomorrow.creators + today.followups_due_tomorrow.brands,
      definition: 'Creator and brand leads with follow_up_date = tomorrow (PKT)',
      period: { from: addDays(today.date, 1), to: addDays(today.date, 1), label: 'Tomorrow' },
      comparison: { label: 'Due today', value: yesterday.followups_due_tomorrow.creators + yesterday.followups_due_tomorrow.brands, period: { from: today.date, to: today.date, label: 'Today' } },
    },
    {
      key: 'cost_month_usd', label: 'Agent model spend this month', value: today.cost.spent_usd,
      definition: 'Sum of agent_runs.cost_usd this UTC month, every agent, dry runs included',
      period: { from: `${today.cost.month}-01`, to: today.date, label: `${today.cost.month} (UTC month)` },
      comparison: { label: 'Monthly budget', value: today.cost.budget_usd, period: { from: `${today.cost.month}-01`, to: today.date, label: 'Budget' } },
    },
  ]
  if (today.seo) {
    list.push({
      key: 'seo_clicks_7d', label: 'Search clicks, 7 days', value: today.seo.clicks.this_week,
      definition: `Search Console clicks for the 7 days to ${today.seo.window_end} (data lags about 3 days)`,
      period: { from: addDays(today.seo.window_end, -6), to: today.seo.window_end, label: '7 days' },
      comparison: { label: 'The 7 days before', value: today.seo.clicks.last_week, period: { from: addDays(today.seo.window_end, -13), to: addDays(today.seo.window_end, -7), label: 'Previous 7 days' } },
    })
  }
  return list
}

export async function buildCutoBriefing(supabase: Supabase, date: string, base: string, now = new Date()) {
  const [facts, yesterday, decisions] = await Promise.all([
    loadBriefingFacts(supabase, date),
    loadBriefingFacts(supabase, addDays(date, -1)),
    loadDecisions(supabase, now, base),
  ])
  const problems = await loadProblems(supabase, facts, now, base)
  const dealValues = await brandValues(supabase, facts.deals.map((d) => d.lead_id))
  const tomorrow = addDays(date, 1)

  const deals = facts.deals.map((d) => ({
    lead_id: d.lead_id,
    brand: scrubPersonal(d.company, 120),
    stage: d.status,
    next_step: d.status === 'call_booked' ? 'Hold the call, then record the result' : d.follow_up_date ? `Follow up by ${d.follow_up_date}` : 'Set a follow-up date',
    owner: d.owner,
    due_date: d.follow_up_date,
    value: dealValues.get(d.lead_id) ?? null,
    last_activity_at: d.last_activity_at,
    admin_link: leadLink(base, 'brand', d.lead_id) as string,
  }))

  const notable = facts.notable.map((n) => ({
    summary: scrubPersonal(n.summary) ?? `${n.categories.join(', ') || 'Reply'} from a ${n.lead_type ?? 'new'} contact`,
    concerns: { lead_type: n.lead_type, lead_id: n.lead_id, name: safeName(n.name) },
    action_taken: Array.from(new Set(n.items.map((t) => ACTION_TAKEN[t] ?? `${t} queued`))).join('; '),
    urgent: n.urgent,
    admin_link: leadLink(base, n.lead_type, n.lead_id) ?? `${base}/admin/outreach/approvals`,
  }))

  const nums = numbers(facts, yesterday, decisions.length)
  const top = decisions.slice(0, CUTO_TOP_N)
  const byType: Record<string, number> = {}
  for (const d of decisions) {byType[d.type] = (byType[d.type] ?? 0) + 1}

  const briefing = {
    schema_version: CUTO_SCHEMA_VERSION,
    generated_at: now.toISOString(),
    // CRM counts are read live; Search Console lags (data through the window end).
    data_as_of: now.toISOString(),
    freshness: {
      stale_after_minutes: CUTO_STALE_AFTER_MINUTES,
      sources: [
        { name: 'crm', as_of: now.toISOString() },
        ...(facts.seo ? [{ name: 'search_console', as_of: `${facts.seo.window_end}T23:59:59+05:00` }] : []),
      ],
    },
    timezone: CUTO_TIMEZONE,
    briefing_date: date,
    deadline: `${date}T${CUTO_DEADLINE_PKT}:00+05:00`,
    totals: {
      decisions_pending: decisions.length,
      decisions_by_type: byType,
      decisions_shown_as_top: top.length,
      decisions_beyond_top: Math.max(0, decisions.length - top.length),
      est_minutes_total: decisions.reduce((n, d) => n + d.est_minutes, 0),
      est_minutes_top: top.reduce((n, d) => n + d.est_minutes, 0),
      oldest_pending_at: decisions.reduce<string | null>((m, d) => (!m || d.created_at < m ? d.created_at : m), null),
      deals_open: deals.length,
      notable_replies: notable.length,
      problems: problems.length,
      problems_by_severity: problems.reduce<Record<string, number>>((m, p) => ({ ...m, [p.severity]: (m[p.severity] ?? 0) + 1 }), {}),
    },
    decisions: {
      top_ids: top.map((d) => d.id),
      truncated: decisions.length > CUTO_MAX_DECISIONS,
      items: decisions.slice(0, CUTO_MAX_DECISIONS),
    },
    deals,
    numbers: nums,
    notable_replies: notable,
    problems,
    tomorrow: {
      date: tomorrow,
      planned_runs: plannedRuns(tomorrow),
      tasks: [
        { label: 'Creator follow-ups due', count: facts.followups_due_tomorrow.creators, admin_link: `${base}/admin/outreach` },
        { label: 'Brand follow-ups due', count: facts.followups_due_tomorrow.brands, admin_link: `${base}/admin/outreach` },
        { label: 'Deals with a follow-up due', count: deals.filter((d) => d.due_date === tomorrow).length, admin_link: `${base}/admin/outreach/brands?owner=&status=replied` },
        ...(new Date(`${tomorrow}T12:00:00+05:00`).getUTCDay() === 1 ? [{ label: 'Monday SEO session (11:00 PKT): shadow sample and SEO items', count: facts.seo?.waiting ?? 0, admin_link: `${base}/admin/seo/shadow` }] : []),
      ].filter((t) => t.count > 0 || t.label.startsWith('Monday')),
    },
    docs: CUTO_DOCS,
  }

  const due = deals.filter((d) => d.due_date && d.due_date <= tomorrow).map((d) => d.lead_id)
  const digest: CutoDigest = {
    briefing_date: date,
    generated_at: briefing.generated_at,
    top_ids: top.map((d) => d.id),
    decision_total: decisions.length,
    numbers: Object.fromEntries(nums.map((x) => [x.key, x.value])),
    due_deals: due,
    urgent_notable: notable.filter((x) => x.urgent && x.concerns.lead_id).map((x) => x.concerns.lead_id as string),
    high_problems: problems.filter((p) => p.severity === 'critical' || p.severity === 'high').map((p) => p.key),
  }
  return { briefing, digest, summary: `Decisions ${decisions.length}, deals ${deals.length}, problems ${problems.length}, at ${pktTime(briefing.generated_at)} PKT` }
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
  /** The latest report's five checks passed. */
  checks_pass: boolean | null
  /** Counts for the streak: checks passed AND delivery confirmed by 21:15 PKT. */
  pass: boolean | null
  checks: { key: string; ok: boolean; detail: string }[]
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
    const rep = rows.filter((r) => {
      const c = (r.counts ?? {}) as Record<string, unknown>
      return c.kind === 'briefing_report' && c.briefing_date === date
    }).pop()
    const cmp = ((rep?.counts as Record<string, unknown> | undefined)?.comparison ?? null) as { pass?: boolean; checks?: CutoDay['checks'] } | null
    const delivery = cutoDelivery(date, fetches, reports)
    const checksPass = rep ? !!cmp?.pass : null
    out.push({
      date,
      fetched_at: lastFetch?.started_at ?? null,
      fetch_ok: lastFetch ? lastFetch.status === 'ok' : null,
      reported_at: (rep?.started_at as string | undefined) ?? null,
      delivery,
      checks_pass: checksPass,
      pass: checksPass === null ? null : checksPass && delivery.confirmed,
      checks: cmp?.checks ?? [],
    })
  }
  return out
}

export interface HandoverState { on: boolean; at: string | null; by: string | null }

export async function loadHandover(supabase: Supabase): Promise<HandoverState> {
  const { data, error } = await supabase.from('outreach_settings').select('value').eq('key', 'briefing_handover').maybeSingle()
  if (error) {throw error}
  const v = (data?.value ?? {}) as Partial<HandoverState>
  return { on: v.on === true, at: typeof v.at === 'string' ? v.at : null, by: typeof v.by === 'string' ? v.by : null }
}
