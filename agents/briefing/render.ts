import type { BriefingConfig } from '../lib/config.ts'
import type { BriefingAlert, BriefingFacts } from './types.ts'
import { budgetLines, type LaneStatus } from '../../src/lib/costs/budget.ts'
import { queueLines } from '../../src/lib/queue/rules.ts'
import { awayLines } from '../../src/lib/away/rules.ts'

// Pure rendering for Agent 7: every number, list and link comes from the
// facts; the model adds only the headline and the notable-reply lines.

const PKT_MS = 5 * 3_600_000
const TYPE_LABELS: Record<string, string> = {
  reply: 'reply draft', question: 'question', status_change: 'status change', database_update: 'Database update',
  partner_link: 'partner', opt_out: 'opt-out', dm: 'DM to send', post: 'post', shortlist: 'shortlist', report: 'report', rule_change: 'rule change',
  seo_proposal: 'SEO change', brief: 'blog brief', task: 'task for you',
}

const weekChange = (now: number, before: number) => (before > 0 ? ` (${now >= before ? '+' : ''}${Math.round(((now - before) / before) * 100)}%)` : '')

/** The one SEO line: Search Console week over week, items waiting, research due. */
/** Top brands to contact: counts and the best 3 with their reasons. */
export function topBrandsLine(t: NonNullable<BriefingFacts['top_brands']>, base: string): string {
  const best = t.top.slice(0, 3).map((b) => `${displayCompany(b.company, b.lead_id)} (${b.lead_id}, ${b.score}: ${b.reason})`).join('; ')
  return `- Top brands to contact: ${t.ready} ready, ${t.needs_contacts} need contacts.${best ? ` Best: ${best}.` : ''} ${base}/admin/outreach/brands/top`
}

/** Cuto's discovery: the Check queue, today's checks and suggestions, open creator requests. */
export function discoveryLine(d: NonNullable<BriefingFacts['discovery']>, base: string): string {
  const checked = d.passed + d.failed ? ` Checked today: ${d.passed} passed, ${d.failed} failed.` : ''
  const requests = d.open_requests ? ` ${plural(d.open_requests, 'open creator request')}.` : ''
  return `- Cuto found: ${plural(d.suggested.creator, 'creator')}, ${plural(d.suggested.brand, 'brand')}. ${plural(d.pending_checks, 'creator')} waiting in the Check queue.${checked}${requests} ${base}/admin/outreach/discovery`
}

export function seoLine(s: NonNullable<BriefingFacts['seo']>, base: string): string {
  const waiting = [s.waiting ? plural(s.waiting, 'SEO item') : '', s.drafts_waiting ? plural(s.drafts_waiting, 'blog draft') : ''].filter(Boolean).join(' and ')
  const research = s.seed?.stale ? ` SEO research due: the seed is ${s.seed.age_days} days old. ${base}/admin/seo/research` : s.seed ? '' : ` No research seed yet. ${base}/admin/seo/research`
  return `- SEO, 7 days to ${pktDate(s.window_end).replace(/^\w+ /, '')}: ${s.clicks.this_week} clicks${weekChange(s.clicks.this_week, s.clicks.last_week)}, ${s.impressions.this_week} impressions${weekChange(s.impressions.this_week, s.impressions.last_week)}. ${waiting ? `Waiting: ${waiting}.` : 'Nothing waiting.'}${research}${technicalText(s.technical, base)}`
}

// Technical issues: counts and the top 5 groups (critical ones were emailed at once).
function technicalText(t: NonNullable<BriefingFacts['seo']>['technical'], base: string): string {
  if (!t || t.open === 0) {return ''}
  const sev = (['critical', 'high', 'medium', 'low'] as const).filter((k) => t.by_severity[k] > 0).map((k) => `${t.by_severity[k]} ${k}`).join(', ')
  const top = t.top.slice(0, 5).map((x) => `${x.label} on ${x.path}${x.pages > 1 ? ` (${x.pages} pages)` : ''}`).join('; ')
  return ` Technical: ${plural(t.open, 'open issue')} (${sev}). Top: ${top}. ${base}/admin/seo/technical`
}
const STATUS_LABELS: Record<string, string> = { replied: 'replied', call_booked: 'call booked', won: 'won' }

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export function pktDate(day: string): string {
  const d = new Date(`${day}T00:00:00Z`)
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

function pktShort(iso: string): string {
  const d = new Date(new Date(iso).getTime() + PKT_MS)
  return `${d.getUTCDate()} ${d.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' })} ${d.toISOString().slice(11, 16)} PKT`
}

function ageText(iso: string, now: Date): string {
  const h = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 3_600_000))
  return h < 48 ? plural(h, 'hour') : plural(Math.round(h / 24), 'day')
}

// A company stored as a URL (tracking links included) shows as its bare
// domain: https://www.getastra.com/x?utm_source=y -> getastra.com. Data is unchanged.
export function displayCompany(company: string | null, fallback: string): string {
  const c = (company ?? '').trim()
  if (!c) {return fallback}
  if (/^https?:\/\//i.test(c) || /^www\./i.test(c)) {
    try {return new URL(/^https?:/i.test(c) ? c : `https://${c}`).hostname.replace(/^www\./i, '').toLowerCase()} catch {return c}
  }
  return c
}

export function leadUrl(base: string, leadType: string | null, leadId: string | null): string | null {
  if (!leadId || (leadType !== 'creator' && leadType !== 'brand')) {return null}
  return `${base}/admin/outreach/${leadType === 'creator' ? 'creators' : 'brands'}?owner=&q=${encodeURIComponent(leadId)}`
}

export interface ModelLines {
  headline: string | null
  notable: string[]
}

// No em or en dashes in anything we send (playbook).
export function noDashes(s: string): string {
  return s.replace(/\s*[—–]\s*/g, ', ')
}

// Notable replies without the model (dry runs with --no-llm, or a model failure).
export function fallbackNotable(f: BriefingFacts): string[] {
  return [...f.notable]
    .sort((a, b) => Number(b.urgent) - Number(a.urgent))
    .slice(0, 5)
    .map((n) => {
      const who = [n.name ?? n.from ?? 'Unknown sender', n.lead_id ? `(${n.lead_id})` : ''].filter(Boolean).join(' ')
      const did = [...new Set(n.items)].map((t) => TYPE_LABELS[t] ?? t).join(', ')
      return `${who}: ${n.summary ?? n.categories.join(', ')}. Agent queued: ${did}.`
    })
}

export function renderBriefing(f: BriefingFacts, cfg: BriefingConfig, lines: ModelLines, now = new Date()): { subject: string; text: string } {
  const base = cfg.admin_base_url.replace(/\/+$/, '')
  const approvalsUrl = `${base}/admin/outreach/approvals`
  const out: string[] = []
  const section = (title: string, rows: string[]) => {
    out.push('', title.toUpperCase(), ...(rows.length ? rows : ['- None.']))
  }

  out.push(`Infoishai briefing, ${pktDate(f.date)}`)
  if (lines.headline) {out.push(lines.headline)}
  // Away mode: what is paused, or the triage list after the return (src/lib/away/rules.ts).
  const away = awayLines(f.away)
  if (away.length) {out.push('', ...away)}

  // 1. Needs you now
  const a = f.approvals
  const need: string[] = []
  if (a.pending > 0) {
    const pri = [a.by_priority.opt_out ? plural(a.by_priority.opt_out, 'opt-out') : '', a.by_priority.urgent ? `${a.by_priority.urgent} urgent` : ''].filter(Boolean).join(', ')
    const types = Object.entries(a.by_type).sort((x, y) => y[1] - x[1]).map(([t, n]) => `${n} ${TYPE_LABELS[t] ?? t}`).join(', ')
    need.push(`- ${plural(a.pending, 'approval')} waiting${pri ? ` (${pri})` : ''}: ${types}.${a.oldest_pending_at ? ` Oldest: ${ageText(a.oldest_pending_at, now)}.` : ''} ${approvalsUrl}`)
    for (const i of a.items.filter((x) => x.priority !== 'normal').slice(0, 5)) {
      const who = [i.name, i.lead_id ? `(${i.lead_id})` : ''].filter(Boolean).join(' ') || 'Unknown sender'
      need.push(`  - [${i.priority === 'opt_out' ? 'OPT-OUT' : 'URGENT'}] ${TYPE_LABELS[i.type] ?? i.type}, ${who}${i.note ? `: ${i.note.slice(0, 160)}` : ''}`)
    }
  }
  if (a.open_questions > 0) {need.push(`- ${plural(a.open_questions, 'open question')} from agents (in the approvals above).`)}
  if (f.learnings_new > 0) {need.push(`- ${plural(f.learnings_new, 'lesson')} from your decisions waiting for a yes or no.`)}
  const sv = f.shortlist_vetting
  if (sv && sv.creators > 0) {need.push(`- ${plural(sv.creators, 'creator')} on ${plural(sv.shortlists, 'open shortlist')} with no green or amber vetting check from the last 90 days. Add a check or take them off before approving. ${approvalsUrl}`)}
  const ret = f.retention
  if (ret?.last_run?.paused) {
    need.push(ret.carry_over
      ? `- Retention paused, needs review: ${ret.last_run.pause_reasons.join('; ')}. The 24-month soft deletes are on hold; YouTube clears and the deleted leads backlog ran as usual. ${base}/admin/outreach/team`
      : `- Retention paused, needs review: ${ret.last_run.pause_reasons.join('; ')}. Nothing was changed. ${base}/admin/outreach/team`)
  }
  if (ret && ret.youtube.failing_creators + ret.youtube.failing_brands > 0) {
    const yh = ret.youtube
    need.push(`- YouTube refresh failing: check key / quota. ${plural(yh.failing_creators + yh.failing_brands, 'lead')} with no good refresh in ${yh.failing_days}+ days (${plural(yh.failing_creators, 'creator')}, ${plural(yh.failing_brands, 'brand')}); their YouTube API fields are cleared at 30 days. ${base}/admin/outreach/creators?owner=&yt_failing=1${yh.failing_brands ? ` and ${base}/admin/outreach/brands?owner=&yt_failing=1` : ''}`)
  }
  if (ret && ret.due_soon.creators + ret.due_soon.brands > 0) {
    const ds = ret.due_soon
    need.push(`- ${plural(ds.creators + ds.brands, 'lead')} reach 24 months without contact in ${ds.days} days (${plural(ds.creators, 'creator')}, ${plural(ds.brands, 'brand')}); contact the ones to keep. ${base}/admin/outreach/creators?owner=&retention_due=1${ds.brands ? ` and ${base}/admin/outreach/brands?owner=&retention_due=1` : ''}`)
  }
  if (ret && (ret.due_soon.partners ?? 0) > 0) {
    const n = ret.due_soon.partners ?? 0
    need.push(`- ${plural(n, 'partner')} reach 24 months without contact in ${ret.due_soon.days} days (removed then unless active or paused); contact the ones to keep or mark them active. ${base}/admin/outreach/partners?retention_due=1`)
  }
  const y = f.youtube_due
  if (!ret && y.creators + y.brands > 0) {
    const soonC = y.creators - y.overdue_creators
    const soonB = y.brands - y.overdue_brands
    need.push(`- YouTube API data not cleared: past 28 days ${plural(y.overdue_creators, 'creator')}, ${plural(y.overdue_brands, 'brand')}; reaching 28 days within 2 days ${plural(soonC, 'creator')}, ${plural(soonB, 'brand')}. ${base}/admin/outreach/creators?owner=&yt_due=1${y.brands ? ` and ${base}/admin/outreach/brands?owner=&yt_due=1` : ''}`)
  }
  for (const d of f.deals.filter((x) => !x.follow_up_date)) {
    need.push(`- ${displayCompany(d.company, d.lead_id)} (${d.lead_id}): no next step set. ${leadUrl(base, 'brand', d.lead_id)}`)
  }
  need.push('- Deadlines in the next 48 hours: not tracked yet (no contracts or campaign dates in the CRM).')
  section('Needs you now', need)

  // 2. Deals
  section('Deals', f.deals.map((d) => {
    const next = d.follow_up_date ? `next follow-up ${pktDate(d.follow_up_date).replace(/^\w+ /, '')}` : 'no next date set'
    return `- ${displayCompany(d.company, d.lead_id)} (${d.lead_id}), ${STATUS_LABELS[d.status] ?? d.status}${d.contact ? `, contact ${d.contact}` : ''}. Owner: ${d.owner ?? 'unassigned'}, ${next}. ${leadUrl(base, 'brand', d.lead_id)}`
  }))

  // 3. Today's numbers
  const t = f.today
  const rate = f.reply_rate_7d
  section("Today's numbers", [
    `- Found: ${plural(t.creators_added, 'creator')}, ${plural(t.brands_added, 'brand')}`,
    `- Sent: ${t.sent} (emails and DMs logged). Replies: ${t.replies}.`,
    `- Reply rate, last 7 days: ${rate.pct === null ? 'no sends yet' : `${rate.pct}% (${rate.replies} of ${rate.sent})`}`,
    `- Opt-outs: ${t.opt_outs}. Bounces: ${t.bounces}. Not interested: ${t.not_interested}.`,
    `- Creator Database: ${t.database_creators_added} new, ${t.database_creators_with_rates} with rates`,
    ...(f.seo ? [seoLine(f.seo, base)] : []),
    ...(f.top_brands ? [topBrandsLine(f.top_brands, base)] : []),
    ...(f.discovery ? [discoveryLine(f.discovery, base)] : []),
  ])

  // 4. Notable replies
  section('Notable replies', lines.notable.slice(0, 5).map((l) => `- ${noDashes(l)}`))

  // 5. Problems
  const problems: string[] = []
  if (t.bounces > 0) {problems.push(`- ${plural(t.bounces, 'bounce')} today.`)}
  for (const r of f.runs) {
    if (r.status === 'error' || r.status === 'partial') {problems.push(`- ${agentName(r.agent)} run at ${pktShort(r.started_at)} ended ${r.status}${r.error ? `: ${r.error}` : ''}${r.errors ? ` (${plural(r.errors, 'error')}${causeList(r.error_causes)})` : ''}.`)}
    if (r.stuck_skipped) {problems.push(`- ${agentName(r.agent)} moved past ${plural(r.stuck_skipped, 'message')} that failed 3 runs in a row: read them on Approvals.`)}
    for (const m of r.mailbox_errors) {problems.push(`- ${agentName(r.agent)} could not read ${m}`)}
  }
  for (const [agent, hours] of Object.entries(cfg.expected_every_hours)) {
    const last = f.last_run[agent]
    if (!last) {problems.push(`- ${agentName(agent)} has never run.`); continue}
    const gap = (now.getTime() - new Date(last).getTime()) / 3_600_000
    if (gap > hours + 1) {problems.push(`- ${agentName(agent)} has not run for ${ageText(last, now)} (expected every ${hours} hours).`)}
  }
  if (ret?.last_run) {
    const lr = ret.last_run
    if (lr.error) {problems.push(`- Retention run at ${pktShort(lr.started_at)} failed: ${lr.error}`)}
    if (lr.youtube_stopped) {problems.push(`- YouTube refresh stopped early: ${lr.youtube_stopped}. The rest is tried tomorrow.`)}
    if (lr.live && lr.youtube_skipped === 'no_key') {problems.push('- YouTube refresh is off: YOUTUBE_API_KEY is not set on the server.')}
  }
  if (ret && ret.youtube.refresh_failing > 0) {problems.push(`- YouTube refresh: ${plural(ret.youtube.refresh_failing, 'lead')} failed the last check (API error; tried again tomorrow, never cleared for it).`)}
  if (ret && ret.youtube.not_found_pending > 0) {problems.push(`- YouTube: ${plural(ret.youtube.not_found_pending, 'channel or video', 'channels or videos')} not found on 1 or 2 days (cleared after 3 separate days).`)}
  if (ret && ret.youtube.unresolvable > 0) {problems.push(`- The YouTube refresh can't check ${plural(ret.youtube.unresolvable, 'lead')} (custom /c/ URL or no example video): their YouTube API fields are cleared at 30 days.`)}
  section('Problems', [...new Set(problems)])

  // 6. Tomorrow
  const due = f.followups_due_tomorrow
  section('Tomorrow', [
    ...Object.values(cfg.tomorrow).map((s) => `- ${s}`),
    `- Follow-ups due: ${plural(due.creators, 'creator')}, ${plural(due.brands, 'brand')} (sent by people).`,
  ])

  if (ret) {
    const lr = ret.last_run
    const last = lr
      ? ` Last run ${pktShort(lr.started_at)}: refreshed ${lr.refreshed ?? 0}, cleared ${lr.cleared}, soft-deleted ${lr.soft_deleted}, hard-deleted ${lr.hard_deleted}, YouTube quota ${lr.quota_used ?? 0} units${lr.live ? '' : ' (counted, not applied)'}.`
      : ' No run yet.'
    out.push('', `Retention: ${ret.mode}.${last}`)
    const dl = deletedBacklogLine(ret)
    if (dl) {out.push(dl)}
  }
  const c = f.cost
  out.push('', `API cost this month: $${c.spent_usd.toFixed(2)} of $${c.budget_usd} (${c.pct}%)${c.paused_non_urgent ? '. Non-urgent agent work is paused.' : '.'}`)
  // Cost ledger: one line per lane (and the shared cap) at 70% or more.
  out.push(...budgetLines((c.lanes ?? []) as LaneStatus[]))
  // Queue caps: full queues, and what expired, deferred or closed as stale (no silent carry-over).
  if (f.queue) {
    const ql = queueLines(f.queue)
    if (ql.length) {out.push('', ...ql)}
  }

  const subjectBits = [a.pending ? plural(a.pending, 'approval') : '', a.by_priority.urgent ? `${a.by_priority.urgent} urgent` : '', `${t.replies} replies`]
  return { subject: `[Infoishai] Briefing ${pktDate(f.date)}: ${subjectBits.filter(Boolean).join(', ')}`, text: noDashes(out.join('\n')) + '\n' }
}

export function agentName(agent: string): string {
  return { outreach: 'Agent 5', briefing: 'Agent 7', creator_discovery: 'Agent 3', brand_discovery: 'Agent 4', shortlists: 'Agent 6', posting: 'Agent 1', seo: 'Agent 2' }[agent] ?? agent
}

// One alert per sender: a brand reply often queues two items (status change
// and reply). More than `max` senders become one summary email.
export function groupAlerts(alerts: BriefingAlert[]): BriefingAlert[][] {
  const groups = new Map<string, BriefingAlert[]>()
  for (const a of alerts) {
    const key = `${a.kind}|${a.lead_id ?? a.from ?? a.id}`
    groups.set(key, [...(groups.get(key) ?? []), a])
  }
  return [...groups.values()]
}

export function renderAlert(group: BriefingAlert[], base: string): { subject: string; text: string } {
  const a = group[0]
  const name = a.name ?? a.from ?? a.lead_id ?? 'unknown sender'
  if (a.kind === 'budget') {
    return {
      subject: `[Infoishai] Budget ${a.category}%: ${name}`,
      text: noDashes([
        `${a.note ?? name}.`,
        a.category === '100'
          ? 'Its paid model steps have stopped until next month. Opt-outs, bounces, alerts and logging keep running.'
          : 'At 100% its paid model steps stop until next month. Opt-outs, bounces, alerts and logging keep running.',
        `Spend: ${base.replace(/\/+$/, '')}/admin/outreach/approvals`,
      ].join('\n')) + '\n',
    }
  }
  if (a.kind === 'anthropic') {
    return {
      subject: '[Infoishai] Anthropic credit/API problem',
      text: noDashes([
        `${agentName(a.name ?? '')} failed on ${a.category === 'key' ? 'a refused Anthropic API key' : 'used-up Anthropic credit'}.`,
        a.note ?? '',
        'Nothing is lost: failed messages stay in the mailbox and are read again on the next run. Opt-outs still go through the keyword check.',
        `Runs: ${base.replace(/\/+$/, '')}/admin/outreach/approvals`,
      ].filter(Boolean).join('\n')) + '\n',
    }
  }
  if (a.kind === 'seed_refused') {
    const errors = (a.note ?? '').split(' | ').filter(Boolean)
    return {
      subject: '[Infoishai] SEO seed refused: nothing proposed',
      text: noDashes([
        `The SEO research job could not get the new seed past the checks${a.category ? ` after ${a.category} repair round${a.category === '1' ? '' : 's'}` : ''}, so it proposed nothing. The active seed stays as it is.`,
        'Errors:',
        ...errors.map((e) => `- ${e}`),
        'Fix the seed with Claude (docs/seo-research-prompt.md), check it on SEO, Research, then paste it.',
        `Research: ${base.replace(/\/+$/, '')}/admin/seo/research`,
      ].join('\n')) + '\n',
    }
  }
  if (a.kind === 'seo_issue') {
    const where = a.note ?? ''
    return {
      subject: `[Infoishai] SEO critical: ${name}`,
      text: noDashes([
        `Agent 2 found a critical technical SEO issue: ${name}.`,
        where ? `Where: ${where}` : '',
        'Nothing was changed on the site. The fix is for you (with Claude Code); pricing copy changes need your approval.',
        `Issues: ${base.replace(/\/+$/, '')}/admin/seo/technical`,
      ].filter(Boolean).join('\n')) + '\n',
    }
  }
  const subject = a.kind === 'opt_out' ? `[Infoishai] Opt-out: ${name}`
    : a.kind === 'unclassified' ? `[Infoishai] Check for an opt-out: ${name}` : `[Infoishai] Brand replied: ${name}`
  const link = leadUrl(base.replace(/\/+$/, ''), a.lead_type, a.lead_id)
  const text = [
    a.kind === 'opt_out' ? `${name} asked us to stop emailing.`
      : a.kind === 'unclassified' ? `${name} replied and the reply was not classified (the API budget is used up). The keyword check found no opt-out: read it in Approvals.`
      : `${name} replied${a.lead_id ? ` (${a.lead_id})` : ' (not in the CRM yet)'}.`,
    a.from ? `From: ${a.from}` : '',
    a.mailbox ? `To: ${a.mailbox}` : '',
    a.note ? `Summary: ${a.note}` : '',
    `Waiting in Approvals: ${group.length} item${group.length === 1 ? '' : 's'}. ${base.replace(/\/+$/, '')}/admin/outreach/approvals`,
    link ? `Lead: ${link}` : '',
  ].filter(Boolean).join('\n')
  return { subject, text: noDashes(text) + '\n' }
}

export function renderAlertDigest(groups: BriefingAlert[][], base: string): { subject: string; text: string } {
  const brands = groups.filter((g) => g[0].kind === 'brand_reply').length
  const optOuts = groups.filter((g) => g[0].kind === 'opt_out').length
  const unclassified = groups.filter((g) => g[0].kind === 'unclassified').length
  const seo = groups.filter((g) => g[0].kind === 'seo_issue').length
  const budget = groups.filter((g) => g[0].kind === 'budget').length
  const seeds = groups.filter((g) => g[0].kind === 'seed_refused').length
  const anthropic = groups.filter((g) => g[0].kind === 'anthropic').length
  const subject = `[Infoishai] ${[brands ? plural(brands, 'brand reply', 'brand replies') : '', optOuts ? plural(optOuts, 'opt-out') : '', unclassified ? plural(unclassified, 'reply to check for an opt-out', 'replies to check for an opt-out') : '', seo ? plural(seo, 'critical SEO issue') : '', budget ? plural(budget, 'budget alert') : '', seeds ? plural(seeds, 'SEO seed refused', 'SEO seeds refused') : '', anthropic ? 'Anthropic credit/API problem' : ''].filter(Boolean).join(', ')}`
  const lines = groups.map((g) => {
    const a = g[0]
    return `- ${a.kind === 'opt_out' ? 'Opt-out' : a.kind === 'unclassified' ? 'Check for an opt-out' : a.kind === 'seo_issue' ? 'SEO critical' : a.kind === 'budget' ? 'Budget' : a.kind === 'seed_refused' ? 'SEO seed refused' : a.kind === 'anthropic' ? 'Anthropic credit/API problem' : 'Brand replied'}: ${a.kind === 'anthropic' ? agentName(a.name ?? '') : a.name ?? a.from ?? 'unknown sender'}${a.lead_id ? ` (${a.lead_id})` : ''}${a.note ? `. ${a.note.slice(0, 160)}` : ''}`
  })
  return { subject, text: noDashes([...lines, '', `Approvals: ${base.replace(/\/+$/, '')}/admin/outreach/approvals`].join('\n')) + '\n' }
}


// The retention job's dry run (briefing:dry --retention only, never emailed).
// Schema 17 shape (outreach_field_sources_migration.sql).
export interface RetentionPreview {
  counts?: {
    dry_run: boolean
    paused: boolean
    pause_reasons: string[]
    caps: { clear: number; delete: number }
    cleared: { creators: number; brands: number; not_found?: number; stale_30_days?: number }
    clear_total?: number
    soft_deleted: { creators: number; brands: number; partners?: number }
    soft_delete_total?: number
    hard_deleted: { creators: number; brands: number; contacts: number; partners: number }
    hard_delete_total: number
    kept_needs_review: { creators_in_database: number; creators_partner_linked: number; brands_in_database: number }
    key_hashes_expired: number
    dnc_entries_kept: number
    backlog?: {
      creators: { total: number; never_contacted: number; deleted_from: string | null; deleted_to: string | null }
      brands: { total: number; never_contacted: number; deleted_from: string | null; deleted_to: string | null }
      contacts: number
      partners: number
      creators_by_list: Record<string, number>
      creators_by_status: Record<string, number>
      brands_by_list: Record<string, number>
      deleted_by: Record<string, number>
      clears?: { by_reason: Record<string, number>; fields: Record<string, number>; raw_videos: number }
    }
  }
  youtube?: {
    skipped?: string
    due_creators?: number
    due_brands?: number
    checked?: number
    refreshed?: number
    not_found?: number
    errors?: number
    unresolvable?: number
    left_for_tomorrow?: number
    quota_used?: number
    stopped?: string
    quota_used_today?: number
    daily_cap?: number
    paid_promotion?: {
      videos: number; flag_returned: number; flagged: number
      creators: number; creators_sponsoring: number; creators_by_flag: number
    }
  }
  mode?: string
  live?: boolean
  legacy?: boolean
  youtube_fields?: { creators: readonly string[]; brands: readonly string[]; refetched?: string; kept_at_30_days?: string; never_touched: string }
  error?: string
}

const listText = (o: Record<string, number> | undefined) =>
  Object.entries(o ?? {}).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'

// Expected time to refresh everything due now, from this run's own numbers:
// units per lead and leads per run (an hourly run gets about the same time
// as this dry run). The daily cap or the hourly runs, whichever is slower.
// "Deleted leads backlog: N waiting, X removed today." (schema 20): rows
// soft-deleted 30+ days ago go 100 a run, oldest first; the rest wait.
// Nothing waiting and nothing removed today: no line.
export function deletedBacklogLine(ret: NonNullable<BriefingFacts['retention']>): string | null {
  const b = ret.deleted_backlog
  if (!ret.carry_over || !b || (b.waiting === 0 && b.removed_today === 0)) {return null}
  return `Deleted leads backlog: ${b.waiting} waiting, ${b.removed_today} removed today.`
}

export function sumValues(o: Record<string, number | undefined> | undefined): number {
  return Object.values(o ?? {}).reduce<number>((a, v) => a + (Number(v) || 0), 0)
}

export function refreshEta(y: NonNullable<RetentionPreview['youtube']>): string | null {
  const due = (y.due_creators ?? 0) + (y.due_brands ?? 0)
  const checked = y.checked ?? 0
  if (!due || !checked || !y.quota_used) {return null}
  const unitsPerLead = y.quota_used / checked
  const perDay = Math.min(Math.floor((y.daily_cap ?? 2000) / unitsPerLead), checked * 24)
  const runs = Math.ceil(due / checked)
  const days = Math.ceil(due / Math.max(1, perDay))
  return `${unitsPerLead.toFixed(1)} units and about ${checked} leads per run, up to ${perDay} leads a day; ${due} due = about ${runs} runs, ${days} day${days === 1 ? '' : 's'}`
}

export function renderRetention(f: BriefingFacts, r: RetentionPreview | undefined): string {
  const out = ['', '──── RETENTION (dry run, nothing changed; not part of the email) ────']
  if (!r || r.error || !r.counts || r.legacy) {
    out.push(`Retention dry run: ${r?.error ?? 'not returned'}`)
    return out.join('\n')
  }
  const c = r.counts
  const y = r.youtube ?? {}
  const ret = f.retention
  out.push(`Mode: ${r.mode ?? ret?.mode ?? 'unknown'}${r.live ? ' (the daily cron applies the rules)' : ' (the daily cron only counts)'}.`)
  if (y.skipped) {
    const why = y.skipped === 'no_key' ? 'YOUTUBE_API_KEY is not set on the server'
      : y.skipped === 'daily_cap' ? `the day's ${y.daily_cap ?? 2000} quota units are used (${y.quota_used_today ?? 0} so far)` : y.skipped
    out.push(`YouTube refresh: not called (${why}). Due now: ${y.due_creators ?? 0} creators, ${y.due_brands ?? 0} brands.`)
  } else {
    out.push(
      `YouTube refresh (API asked, nothing written): due ${y.due_creators ?? 0} creators, ${y.due_brands ?? 0} brands; checked ${y.checked ?? 0}.`,
      `  would refresh ${y.refreshed ?? 0}; not found today ${y.not_found ?? 0} (cleared only after 3 separate days); API errors ${y.errors ?? 0} (skipped, never cleared); can't check ${y.unresolvable ?? 0}; left for tomorrow ${y.left_for_tomorrow ?? 0}.`,
      `  quota used: ${y.quota_used ?? 0} units${y.quota_used_today !== undefined ? ` (${y.quota_used_today} used earlier today, cap ${y.daily_cap ?? 2000} a day)` : ''}${y.stopped ? `; stopped early: ${y.stopped}` : ''}.`,
    )
    const p = y.paid_promotion
    if (p) {
      out.push(
        `  Paid promotion: ${p.videos} videos read; YouTube returned the flag on ${p.flag_returned}, flagged ${p.flagged} (YouTube's paid-promotion flag only).`,
        `  Creators: ${p.creators} read, ${p.creators_sponsoring} marked as doing sponsorships (a flagged video).`,
      )
    }
    const eta = refreshEta(y)
    if (eta) {out.push(`  At this pace (hourly runs, ${y.daily_cap ?? 2000} units a day): ${eta}.`)}
  }
  if (ret) {
    out.push(`Refresh failing (no good refresh in ${ret.youtube.failing_days}+ days, fields cleared at 30): ${ret.youtube.failing_creators} creators, ${ret.youtube.failing_brands} brands.`)
    out.push(`Reaching 24 months without contact within ${ret.due_soon.days} days: ${ret.due_soon.creators} creators, ${ret.due_soon.brands} brands, ${ret.due_soon.partners ?? 0} partners.`)
  }
  out.push(
    ret?.carry_over
      ? `If the job ran now (up to ${c.caps.clear} YouTube field clears and ${c.caps.delete} hard deletes per run, oldest first, the rest the next day, never paused; over ${c.caps.delete} 24-month soft deletes the cron holds those back for review):`
      : `If the job ran now (up to ${c.caps.clear} YouTube field clears per run, oldest first, never paused; ${c.caps.delete} soft deletes and ${c.caps.delete} hard deletes per run, over either the cron pauses):`,
    `  YouTube API fields cleared: ${c.cleared.creators} creators, ${c.cleared.brands} brands (3 not-found days ${c.cleared.not_found ?? 0}, fetched 30+ days ago ${c.cleared.stale_30_days ?? 0})`,
    `  Soft-deleted at 24 months without contact: ${c.soft_deleted.creators} creators, ${c.soft_deleted.brands} brands, ${c.soft_deleted.partners ?? 0} partners (not active / paused)`,
    `  Hard-deleted (soft-deleted 30+ days ago): ${c.hard_deleted.creators} creators, ${c.hard_deleted.brands} brands, ${c.hard_deleted.contacts} removed contacts, ${c.hard_deleted.partners} partners (total ${c.hard_delete_total})`,
    `  Kept for review (soft-deleted 30+ days, but has manual data): ${c.kept_needs_review.creators_in_database} creators in the Creator Database, ${c.kept_needs_review.creators_partner_linked} creators linked to a partner, ${c.kept_needs_review.brands_in_database} brands in the Client Database`,
    ...(ret?.carry_over && c.hard_delete_total > sumValues(c.hard_deleted) ? [`  Deleted leads backlog: ${c.hard_delete_total - sumValues(c.hard_deleted)} more wait for the next runs (${c.caps.delete} a day).`] : []),
    `  ${!c.paused ? 'Within the caps: the daily cron would apply it.' : ret?.carry_over
      ? `The daily cron would hold back the 24-month soft deletes for review: ${c.pause_reasons.join('; ')}. YouTube clears and hard deletes still apply.`
      : `The daily cron would PAUSE and change nothing: ${c.pause_reasons.join('; ')}.`}`,
    `  Key hashes expired: ${c.key_hashes_expired}. Do-not-contact entries kept: ${c.dnc_entries_kept}.`,
  )
  const b = c.backlog
  if (b?.clears && (c.clear_total ?? 0) > 0) {
    out.push(
      'YouTube clear backlog (leads per field; typed and web values are never in it):',
      `  by reason: ${listText(b.clears.by_reason)}`,
      `  fields: ${listText(b.clears.fields)}`,
      `  stored raw videos older than 30 days: ${b.clears.raw_videos}`,
    )
  }
  if (b && c.hard_delete_total > 0) {
    out.push(
      'Hard-delete backlog (for your one-time review):',
      `  Creators ${b.creators.total} (never contacted ${b.creators.never_contacted}), soft-deleted ${b.creators.deleted_from?.slice(0, 10) ?? '?'} to ${b.creators.deleted_to?.slice(0, 10) ?? '?'}`,
      `    by list: ${listText(b.creators_by_list)}`,
      `    by status: ${listText(b.creators_by_status)}`,
      `  Brands ${b.brands.total} (never contacted ${b.brands.never_contacted})${b.brands.total ? `, by list: ${listText(b.brands_by_list)}` : ''}`,
      `  Removed contacts ${b.contacts}. Partners ${b.partners}.`,
      `  Deleted by (user id, or retention): ${listText(b.deleted_by)}`,
    )
  }
  if (r.youtube_fields) {
    out.push(
      'A clear empties only these, only when tagged youtube_api and not typed:',
      `  Creators: ${r.youtube_fields.creators.join(', ')}`,
      `  Brands: ${r.youtube_fields.brands.join(', ')}`,
      ...(r.youtube_fields.refetched ? [`  Re-fetched by a good refresh: ${r.youtube_fields.refetched}`] : []),
      ...(r.youtube_fields.kept_at_30_days ? [`  Kept at 30 days: ${r.youtube_fields.kept_at_30_days}`] : []),
      `  Never touched: ${r.youtube_fields.never_touched}`,
    )
  }
  return out.join('\n')
}

/** ": grammar too large 13, network 1", largest first; '' when none. */
export function causeList(causes: Record<string, number> | undefined): string {
  const e = Object.entries(causes ?? {}).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1])
  return e.length ? `: ${e.map(([k, n]) => `${k} ${n}`).join(', ')}` : ''
}
