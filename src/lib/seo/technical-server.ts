import { createHash } from 'node:crypto'
import { createServerSupabase } from '@/lib/db'
import { loadSeoModeState } from '@/lib/seo/shadow-server'
import {
  fingerprintInput, groupKey, issuePath, SEVERITY_ORDER, TECH_BRIEFING_TOP, TECH_ISSUE_TYPES, templateOf,
  type TechIssueType, type TechSeverity,
} from '@/lib/seo/technical'

type Supabase = ReturnType<typeof createServerSupabase>

export const SITE_ORIGIN = (process.env.NEXT_PUBLIC_APP_URL || 'https://infoishai.com').replace(/\/+$/, '')

export interface IssueInput {
  type: TechIssueType
  url: string
  key?: string
  summary: string
  affected_urls?: string[]
  evidence?: Record<string, unknown>
}

const EVIDENCE_MAX = 4000

function cleanEvidence(e: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!e) {return {}}
  const text = JSON.stringify(e)
  return text.length <= EVIDENCE_MAX ? e : { truncated: true, excerpt: text.slice(0, EVIDENCE_MAX) }
}

/** The rows seo_report_issues() takes: tier and severity come from the type, never from the runner. */
export function issueRows(issues: IssueInput[]) {
  const byFp = new Map<string, ReturnType<typeof row>>()
  function row(i: IssueInput) {
    const path = issuePath(i.url, SITE_ORIGIN)
    const t = TECH_ISSUE_TYPES[i.type]
    return {
      fingerprint: createHash('sha256').update(fingerprintInput(i.type, path, i.key)).digest('hex'),
      type: i.type,
      severity: t.severity as TechSeverity,
      recommended_tier: t.tier,
      page_url: path,
      group_key: groupKey(i.type, path),
      summary: i.summary.slice(0, 500),
      affected_urls: (i.affected_urls ?? []).map((u) => issuePath(u, SITE_ORIGIN)).slice(0, 50),
      evidence: cleanEvidence(i.evidence),
    }
  }
  for (const i of issues) {
    const r = row(i)
    const had = byFp.get(r.fingerprint)
    // The same issue twice in one report: one row, affected URLs merged.
    if (had) {had.affected_urls = Array.from(new Set([...had.affected_urls, ...r.affected_urls])).slice(0, 50)}
    else {byFp.set(r.fingerprint, r)}
  }
  return [...byFp.values()]
}

export interface ReportResult {
  new: number
  seen: number
  reopened: number
  resolved: number
  tasks: number
  alerts: number
  shadow: boolean
}

/**
 * Saves one runner report. New or reopened critical / high issues become
 * one task per group (type + template) in Approvals in live mode; in
 * shadow mode they wait on SEO, Technical. Critical ones also reach Agent
 * 7's instant alerts (loadTechAlerts()) in both modes.
 */
export async function reportIssues(
  supabase: Supabase,
  input: { run_id?: string | null; checked_types: TechIssueType[]; issues: IssueInput[] },
  ctx: { version: number; keyId: string | null },
): Promise<ReportResult> {
  const rows = issueRows(input.issues)
  const { data, error } = await supabase.rpc('seo_report_issues', {
    p_run_id: input.run_id ?? null, p_checked: input.checked_types, p_issues: rows,
  })
  if (error) {throw error}
  const res = data as { new: number; seen: number; reopened: number; resolved: number; changed: { id: string; fingerprint: string; kind: string }[] }
  const byFp = new Map(rows.map((r) => [r.fingerprint, r]))
  const changed = (res.changed ?? []).map((c) => ({ ...c, row: byFp.get(c.fingerprint) })).filter((c) => c.row)

  const mode = await loadSeoModeState(supabase, ctx.version)
  let tasks = 0
  if (mode.mode === 'live') {
    const groups = new Map<string, typeof changed>()
    for (const c of changed) {
      if (c.row && SEVERITY_ORDER[c.row.severity] <= SEVERITY_ORDER.high) {groups.set(c.row.group_key, [...(groups.get(c.row.group_key) ?? []), c])}
    }
    for (const [group, items] of groups) {
      const first = items[0].row as NonNullable<(typeof items)[number]['row']>
      const t = TECH_ISSUE_TYPES[first.type]
      const paths = items.map((i) => i.row?.page_url as string)
      const title = `${t.label}: ${templateOf(first.page_url)}${paths.length > 1 ? ` (${paths.length} pages)` : ''}`
      const { data: approval, error: aErr } = await supabase.from('approvals').insert({
        type: 'task',
        agent: 'seo',
        priority: first.severity === 'critical' ? 'urgent' : 'normal',
        subject: title.slice(0, 300),
        note: `${first.summary} Fix: ${t.fix}. Tier ${t.tier}: a person makes the change, nothing is applied automatically.`.slice(0, 2000),
        payload: { title, issue_ids: items.map((i) => i.id), group_key: group, type: first.type, tier: t.tier, paths: paths.slice(0, 50) },
        run_id: input.run_id ?? null,
        key_id: ctx.keyId,
        dedupe_key: `seo_issue:${items[0].id}`,
      }).select('id').single()
      // A duplicate dedupe key means the task already exists: nothing to add.
      if (aErr) {
        if (aErr.code === '23505') {continue}
        throw aErr
      }
      await supabase.from('seo_technical_issues').update({ approval_id: approval.id }).in('id', items.map((i) => i.id))
      tasks++
    }
  }
  const alerts = changed.filter((c) => c.row?.severity === 'critical').length
  return { new: res.new, seen: res.seen, reopened: res.reopened, resolved: res.resolved, tasks, alerts, shadow: mode.mode !== 'live' }
}

export interface TechTop { id: string; type: string; label: string; severity: TechSeverity; path: string; group_key: string; pages: number; summary: string; first_seen_at: string; last_seen_at: string; recommended_tier: number }

/** Open and acknowledged issues: counts and the top 5 groups by severity and pages affected. */
export async function loadTechFacts(supabase: Supabase): Promise<{ open: number; by_severity: Record<TechSeverity, number>; top: TechTop[] }> {
  const { data, error } = await supabase.from('seo_technical_issues')
    .select('id, type, severity, page_url, group_key, summary, first_seen_at, last_seen_at, recommended_tier, affected_urls')
    .in('status', ['open', 'acknowledged']).order('last_seen_at', { ascending: false }).limit(2000)
  if (error) {throw error}
  const rows = data ?? []
  const by: Record<TechSeverity, number> = { critical: 0, high: 0, medium: 0, low: 0 }
  const groups = new Map<string, { row: (typeof rows)[number]; pages: Set<string> }>()
  for (const r of rows) {
    by[r.severity as TechSeverity]++
    const g = groups.get(r.group_key as string)
    const pages = [r.page_url as string, ...((r.affected_urls as string[] | null) ?? [])]
    if (g) {pages.forEach((p) => g.pages.add(p))}
    else {groups.set(r.group_key as string, { row: r, pages: new Set(pages) })}
  }
  const top = [...groups.values()]
    .sort((a, b) => SEVERITY_ORDER[a.row.severity as TechSeverity] - SEVERITY_ORDER[b.row.severity as TechSeverity] || b.pages.size - a.pages.size)
    .slice(0, TECH_BRIEFING_TOP)
    .map(({ row, pages }) => ({
      id: row.id as string, type: row.type as string, label: TECH_ISSUE_TYPES[row.type as TechIssueType]?.label ?? String(row.type),
      severity: row.severity as TechSeverity, path: templateOf(row.page_url as string), group_key: row.group_key as string, pages: pages.size,
      summary: row.summary as string, first_seen_at: row.first_seen_at as string, last_seen_at: row.last_seen_at as string,
      recommended_tier: Number(row.recommended_tier),
    }))
  return { open: rows.length, by_severity: by, top }
}

/** Critical issues first seen or reopened after `since`: Agent 7 emails them at once. */
export async function loadTechAlerts(supabase: Supabase, since: string, limit = 20) {
  const { data, error } = await supabase.from('seo_technical_issues')
    .select('id, type, page_url, summary, first_seen_at, reopened_at, status')
    .eq('severity', 'critical').in('status', ['open', 'acknowledged'])
    .or(`first_seen_at.gt.${since},reopened_at.gt.${since}`)
    .order('first_seen_at', { ascending: true }).limit(limit)
  if (error) {throw error}
  return (data ?? []).map((r) => ({
    id: r.id as string,
    type: r.type as string,
    label: TECH_ISSUE_TYPES[r.type as TechIssueType]?.label ?? String(r.type),
    path: r.page_url as string,
    summary: r.summary as string,
    at: ((r.reopened_at as string | null) && (r.reopened_at as string) > since ? r.reopened_at : r.first_seen_at) as string,
  }))
}
