'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { Card, ghostButtonClass, selectClass } from '@/components/admin/outreach/ui'
import { SEVERITY_ORDER, TECH_ISSUE_TYPES, templateOf, type TechIssueType, type TechSeverity } from '@/lib/seo/technical'

interface Issue {
  id: string
  type: TechIssueType
  severity: TechSeverity
  recommended_tier: number
  page_url: string
  group_key: string
  summary: string
  affected_urls: string[]
  evidence: Record<string, unknown>
  status: 'open' | 'acknowledged' | 'resolved' | 'ignored'
  first_seen_at: string
  last_seen_at: string
  reopened_at: string | null
  times_seen: number
  approval_id: string | null
}

const SEVERITY_CLASS: Record<TechSeverity, string> = {
  critical: 'bg-red-500/15 text-red-300', high: 'bg-amber-500/15 text-amber-300', medium: 'bg-sky-500/15 text-sky-300', low: 'bg-slate-700 text-slate-300',
}

const day = (iso: string) => iso.slice(0, 10)

// /admin/seo/technical (admins): what Agent 2's technical checks found on
// our site, one card per group (type + page template). Detection only:
// fixing is a person's job; Tier 3 (noindex, robots, canonical, pricing
// copy) is never automatic.
export default function TechnicalPage() {
  useDocumentTitle('SEO technical issues')
  const [status, setStatus] = useState('')
  const [issues, setIssues] = useState<Issue[]>([])
  const [ready, setReady] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetch(`/api/admin/seo/issues?limit=500${status ? `&status=${status}` : ''}`)
    const body = (await res.json().catch(() => ({}))) as { ready?: boolean; issues?: Issue[]; error?: string }
    setLoading(false)
    if (!res.ok) {
      setError(body.error ?? 'Could not load the issues')
      return
    }
    setError(body.ready === false ? body.error ?? 'Run supabase/seo_technical_migration.sql first.' : null)
    setReady(body.ready !== false)
    setIssues(body.issues ?? [])
  }, [status])

  useEffect(() => { void load() }, [load])

  const groups = useMemo(() => {
    const m = new Map<string, Issue[]>()
    for (const i of issues) {m.set(i.group_key, [...(m.get(i.group_key) ?? []), i])}
    return [...m.values()].sort((a, b) => SEVERITY_ORDER[a[0].severity] - SEVERITY_ORDER[b[0].severity] || b.length - a.length)
  }, [issues])

  const setIssueStatus = async (ids: string[], next: Issue['status']) => {
    setBusy(ids[0])
    for (const id of ids) {
      const res = await fetch(`/api/admin/seo/issues/${encodeURIComponent(id)}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: next }),
      })
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string }
        setError(body.error ?? 'Could not change the status')
        break
      }
    }
    setBusy(null)
    void load()
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-white">Technical SEO issues</h1>
          <p className="text-sm text-slate-400">Found by Agent 2 each Monday and after a deploy. Nothing here changes the site: you or Claude Code make the fix.</p>
        </div>
        <div className="flex items-center gap-2">
          <select value={status} onChange={(e) => setStatus(e.target.value)} className={selectClass} aria-label="Status">
            <option value="">Open and acknowledged</option>
            <option value="open">Open</option>
            <option value="acknowledged">Acknowledged</option>
            <option value="resolved">Resolved</option>
            <option value="ignored">Ignored</option>
            <option value="all">All</option>
          </select>
          <button onClick={() => void load()} className={ghostButtonClass} aria-label="Refresh"><RefreshCw className="h-4 w-4" /></button>
        </div>
      </div>

      {error && <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">{error}</p>}
      {loading && !issues.length ? <p className="text-sm text-slate-500">Loading…</p>
        : ready && !groups.length ? <p className="rounded-xl border border-slate-800 bg-slate-900 px-4 py-10 text-center text-sm text-slate-500">No issues.</p>
          : groups.map((g) => {
            const first = g[0]
            const t = TECH_ISSUE_TYPES[first.type]
            const pages = Array.from(new Set(g.flatMap((i) => [i.page_url, ...(i.affected_urls ?? [])])))
            const openIds = g.filter((i) => i.status === 'open' || i.status === 'acknowledged').map((i) => i.id)
            return (
              <Card key={first.group_key} title={
                <span className="flex flex-wrap items-center gap-2">
                  <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${SEVERITY_CLASS[first.severity]}`}>{first.severity}</span>
                  <span>{t?.label ?? first.type}: {templateOf(first.page_url)}</span>
                  <span className="text-xs font-normal text-slate-500">Fix: Tier {first.recommended_tier}{first.recommended_tier === 3 ? ', never automatic' : ''}</span>
                </span>
              }>
                <div className="space-y-2 text-sm text-slate-300">
                  <p>{first.summary}</p>
                  <p className="text-xs text-slate-400">{t?.fix}</p>
                  <p className="text-xs text-slate-500">
                    {pages.length} page{pages.length === 1 ? '' : 's'} · first seen {day(first.first_seen_at)} · last seen {day(first.last_seen_at)}
                    {first.reopened_at ? ` · came back ${day(first.reopened_at)}` : ''} · {g.map((i) => i.status).filter((v, i, a) => a.indexOf(v) === i).join(', ')}
                    {first.approval_id ? ' · task in Approvals' : ''}
                  </p>
                  <details>
                    <summary className="cursor-pointer text-xs text-slate-400">Pages and evidence</summary>
                    <ul className="mt-2 space-y-1 text-xs">
                      {g.slice(0, 50).map((i) => (
                        <li key={i.id} className="break-all">
                          <span className="text-slate-300">{i.page_url}</span>
                          <span className="text-slate-500">: {i.summary}</span>
                          {Object.keys(i.evidence ?? {}).length > 0 && <code className="block text-[11px] text-slate-500">{JSON.stringify(i.evidence).slice(0, 400)}</code>}
                        </li>
                      ))}
                    </ul>
                  </details>
                  {openIds.length > 0 && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button disabled={busy !== null} onClick={() => void setIssueStatus(openIds, 'acknowledged')} className={ghostButtonClass}>Acknowledge</button>
                      <button disabled={busy !== null} onClick={() => void setIssueStatus(openIds, 'resolved')} className={ghostButtonClass}>Mark fixed</button>
                      <button disabled={busy !== null} onClick={() => void setIssueStatus(openIds, 'ignored')} className={ghostButtonClass}>Ignore</button>
                    </div>
                  )}
                </div>
              </Card>
            )
          })}
    </div>
  )
}
