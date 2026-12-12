import type { BriefingConfig } from '../lib/config.ts'
import type { BriefingAlert, BriefingFacts } from './types.ts'

// Pure rendering for Agent 7: every number, list and link comes from the
// facts; the model adds only the headline and the notable-reply lines.

const PKT_MS = 5 * 3_600_000
const TYPE_LABELS: Record<string, string> = {
  reply: 'reply draft', question: 'question', status_change: 'status change', database_update: 'Database update',
  partner_link: 'partner', opt_out: 'opt-out', dm: 'DM to send', post: 'post', shortlist: 'shortlist', report: 'report', rule_change: 'rule change',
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
  const y = f.youtube_due
  if (y.creators + y.brands > 0) {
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
  ])

  // 4. Notable replies
  section('Notable replies', lines.notable.slice(0, 5).map((l) => `- ${noDashes(l)}`))

  // 5. Problems
  const problems: string[] = []
  if (t.bounces > 0) {problems.push(`- ${plural(t.bounces, 'bounce')} today.`)}
  for (const r of f.runs) {
    if (r.status === 'error' || r.status === 'partial') {problems.push(`- ${agentName(r.agent)} run at ${pktShort(r.started_at)} ended ${r.status}${r.error ? `: ${r.error}` : ''}${r.errors ? ` (${plural(r.errors, 'error')})` : ''}.`)}
    for (const m of r.mailbox_errors) {problems.push(`- ${agentName(r.agent)} could not read ${m}`)}
  }
  for (const [agent, hours] of Object.entries(cfg.expected_every_hours)) {
    const last = f.last_run[agent]
    if (!last) {problems.push(`- ${agentName(agent)} has never run.`); continue}
    const gap = (now.getTime() - new Date(last).getTime()) / 3_600_000
    if (gap > hours + 1) {problems.push(`- ${agentName(agent)} has not run for ${ageText(last, now)} (expected every ${hours} hours).`)}
  }
  section('Problems', [...new Set(problems)])

  // 6. Tomorrow
  const due = f.followups_due_tomorrow
  section('Tomorrow', [
    ...Object.values(cfg.tomorrow).map((s) => `- ${s}`),
    `- Follow-ups due: ${plural(due.creators, 'creator')}, ${plural(due.brands, 'brand')} (sent by people).`,
  ])

  const c = f.cost
  out.push('', `API cost this month: $${c.spent_usd.toFixed(2)} of $${c.budget_usd} (${c.pct}%)${c.paused_non_urgent ? '. Non-urgent agent work is paused.' : '.'}`)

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
  const subject = a.kind === 'opt_out' ? `[Infoishai] Opt-out: ${name}` : `[Infoishai] Brand replied: ${name}`
  const link = leadUrl(base.replace(/\/+$/, ''), a.lead_type, a.lead_id)
  const text = [
    a.kind === 'opt_out' ? `${name} asked us to stop emailing.` : `${name} replied${a.lead_id ? ` (${a.lead_id})` : ' (not in the CRM yet)'}.`,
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
  const optOuts = groups.length - brands
  const subject = `[Infoishai] ${[brands ? plural(brands, 'brand reply', 'brand replies') : '', optOuts ? plural(optOuts, 'opt-out') : ''].filter(Boolean).join(', ')}`
  const lines = groups.map((g) => {
    const a = g[0]
    return `- ${a.kind === 'opt_out' ? 'Opt-out' : 'Brand replied'}: ${a.name ?? a.from ?? 'unknown sender'}${a.lead_id ? ` (${a.lead_id})` : ''}${a.note ? `. ${a.note.slice(0, 160)}` : ''}`
  })
  return { subject, text: noDashes([...lines, '', `Approvals: ${base.replace(/\/+$/, '')}/admin/outreach/approvals`].join('\n')) + '\n' }
}

// The retention job's dry run (briefing:dry --retention only, never emailed).
export interface RetentionPreview {
  counts?: {
    dry_run: boolean
    creators: { youtube_cleared: number; youtube_deleted: number; stale_deleted: number; soft_deleted_deleted: number }
    brands: { youtube_cleared: number; stale_deleted: number; soft_deleted_deleted: number; contacts_stale_deleted: number; contacts_removed_deleted: number }
    partners?: { stale_deleted: number; soft_deleted_deleted: number }
    activity_unlinked?: number
    key_hashes_expired?: number
    dnc_entries_kept: number
  }
  live?: boolean
  youtube_fields?: { creators: readonly string[]; creators_never_contacted_also: readonly string[]; brands: readonly string[]; deleted_whole: string }
  error?: string
}

export function renderRetention(f: BriefingFacts, r: RetentionPreview | undefined): string {
  const y = f.youtube_due
  const out = [
    '',
    '──── RETENTION (dry run, nothing changed; not part of the email) ────',
    `YouTube API data not cleared yet:`,
    `  past 28 days:            ${y.overdue_creators} creators, ${y.overdue_brands} brands`,
    `  due within the next 2:   ${y.creators - y.overdue_creators} creators, ${y.brands - y.overdue_brands} brands`,
  ]
  if (!r || r.error || !r.counts) {
    out.push(`Retention job dry run: ${r?.error ?? 'not returned'}`)
    return out.join('\n')
  }
  const c = r.counts
  out.push(
    `Retention job today (${r.live ? 'LIVE: the daily cron applies this' : 'off: the daily cron only counts, OUTREACH_RETENTION_LIVE is not 1'}), if it ran now:`,
    `  Creators: YouTube data cleared ${c.creators.youtube_cleared}; deleted whole (YouTube data, never contacted, nothing typed) ${c.creators.youtube_deleted};`,
    `            deleted after 12 months without contact ${c.creators.stale_deleted}; deleted 30+ days after a soft delete ${c.creators.soft_deleted_deleted}`,
    `  Brands:   YouTube data cleared ${c.brands.youtube_cleared}; deleted after 12 months without contact ${c.brands.stale_deleted}; deleted after soft delete ${c.brands.soft_deleted_deleted}`,
    `            contacts deleted: no contact 12 months ${c.brands.contacts_stale_deleted}, removed 30+ days ${c.brands.contacts_removed_deleted}`,
    ...(c.partners ? [`  Partners: deleted after 12 months without contact ${c.partners.stale_deleted}; deleted after soft delete ${c.partners.soft_deleted_deleted}`] : []),
    `  Activity rows unlinked (kept for stats): ${c.activity_unlinked ?? 0}. Key hashes expired: ${c.key_hashes_expired ?? 0}. Do-not-contact entries kept: ${c.dnc_entries_kept}.`,
  )
  if (r.youtube_fields) {
    const fl = r.youtube_fields
    out.push(
      'Fields the YouTube clear empties (a field a person typed is kept):',
      `  Creators: ${fl.creators.join(', ')}`,
      `  Creators never contacted also lose: ${fl.creators_never_contacted_also.join(', ')}`,
      `  Brands: ${fl.brands.join(', ')}`,
      `  Deleted whole: ${fl.deleted_whole}`,
    )
  }
  return out.join('\n')
}
