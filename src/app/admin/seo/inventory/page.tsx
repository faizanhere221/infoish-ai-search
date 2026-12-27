'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { CheckCheck, Plus, RefreshCw, Save } from 'lucide-react'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { Card, ghostButtonClass, inputClass } from '@/components/admin/outreach/ui'
import {
  INVENTORY_INTENTS, INVENTORY_STATUS_LABELS, INVENTORY_STATUSES, NEEDS_DECISION,
  type InventoryIntent, type InventoryRow, type InventoryStatus, type InventorySummary,
} from '@/lib/seo/inventory'

type Row = InventoryRow & { first_seen_at: string; last_seen_at: string }

const SOURCE_LABELS: Record<string, string> = {
  static_page: 'Page', blog_post: 'Post', draft: 'Draft', old_draft: 'Old draft (quarantined)', brief: 'Brief', manual: 'Planned',
}

function RowEditor({ row, onSaved }: { row: Row; onSaved: (msg: string) => void }) {
  const [intent, setIntent] = useState<InventoryIntent>(row.intent)
  const [cluster, setCluster] = useState(row.cluster ?? '')
  const [status, setStatus] = useState<InventoryStatus>(row.status)
  const [primary, setPrimary] = useState(row.is_primary)
  const [competing, setCompeting] = useState(row.competing_path ?? '')
  const [decision, setDecision] = useState<'' | 'approved' | 'declined'>(row.decision ?? '')
  const [target, setTarget] = useState(row.target_path ?? '')
  const needsDecision = (NEEDS_DECISION as readonly string[]).includes(status)
  const [indexable, setIndexable] = useState(row.indexable)
  const [note, setNote] = useState(row.note ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const save = async () => {
    setBusy(true)
    setError(null)
    const res = await fetch('/api/admin/seo/inventory', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path: row.path, intent, cluster: cluster.trim() || null, status, is_primary: primary,
        competing_path: competing.trim() || null, indexable, note: note.trim() || null,
        decision: needsDecision ? decision || null : null, target_path: needsDecision ? target.trim() || null : null,
      }),
    })
    const body = (await res.json().catch(() => ({}))) as { message?: string; error?: string }
    setBusy(false)
    if (!res.ok) {
      setError(body.error ?? 'Could not save')
      return
    }
    onSaved(body.message ?? 'Saved')
  }

  return (
    <tr className={`align-top ${row.missing ? 'opacity-50' : ''}`}>
      <td className="py-2 pr-2">
        <Link href={row.path} target="_blank" className="font-mono text-xs text-violet-300 hover:underline">{row.path}</Link>
        <span className="block text-xs text-slate-500">{SOURCE_LABELS[row.source] ?? row.source}{row.missing ? ' · gone from its source' : ''}{row.title ? ` · ${row.title}` : ''}</span>
        {error && <span className="block text-xs text-red-300">{error}</span>}
      </td>
      <td className="py-2 pr-2">
        <select value={intent} onChange={(e) => setIntent(e.target.value as InventoryIntent)} className={inputClass}>
          {INVENTORY_INTENTS.map((i) => <option key={i} value={i}>{i}</option>)}
        </select>
      </td>
      <td className="py-2 pr-2"><input value={cluster} maxLength={500} onChange={(e) => setCluster(e.target.value)} className={`${inputClass} w-40`} placeholder="cluster" /></td>
      <td className="py-2 pr-2">
        <select value={status} onChange={(e) => setStatus(e.target.value as InventoryStatus)} className={inputClass}>
          {INVENTORY_STATUSES.map((s) => <option key={s} value={s}>{INVENTORY_STATUS_LABELS[s]}</option>)}
        </select>
        {needsDecision && (
          <span className="mt-1 block space-y-1">
            <select value={decision} onChange={(e) => setDecision(e.target.value as '' | 'approved' | 'declined')} className={`${inputClass} ${decision ? '' : 'border-amber-500/60'}`} aria-label="Decision">
              <option value="">Not decided</option>
              <option value="approved">Approved</option>
              <option value="declined">Declined (page stays)</option>
            </select>
            <input value={target} maxLength={300} onChange={(e) => setTarget(e.target.value)} className={`${inputClass} w-40`} placeholder="into /blog/other" aria-label="Into" />
          </span>
        )}
      </td>
      <td className="py-2 pr-2 text-center"><input type="checkbox" checked={primary} onChange={(e) => setPrimary(e.target.checked)} aria-label="Primary" /></td>
      <td className="py-2 pr-2 text-center"><input type="checkbox" checked={indexable} onChange={(e) => setIndexable(e.target.checked)} aria-label="Indexable" /></td>
      <td className="py-2 pr-2"><input value={competing} maxLength={300} onChange={(e) => setCompeting(e.target.value)} className={`${inputClass} w-36`} placeholder="/blog/other" /></td>
      <td className="py-2 pr-2"><input value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} className={`${inputClass} w-40`} /></td>
      <td className="py-2">
        <button disabled={busy} onClick={() => void save()} className={ghostButtonClass} aria-label={`Save ${row.path}`}><Save className="h-4 w-4" /></button>
        {row.last_reviewed_at && <span className="block text-[10px] text-slate-500">{new Date(row.last_reviewed_at).toLocaleDateString()}</span>}
      </td>
    </tr>
  )
}

// /admin/seo/inventory (admins): every URL we have or plan, what it is
// for and whether it stays (v4.1 sections 4 and 6). Sync adds pages,
// posts, drafts and briefs; you classify each one. One primary page per
// intent + cluster. Agent 2 reads it: no new brief for a covered cluster,
// no Tier 1 edit on a page being merged or competing. The go-live gate
// needs every row reviewed.
export default function SeoInventoryPage() {
  useDocumentTitle('SEO URL inventory')
  const [rows, setRows] = useState<Row[] | null>(null)
  const [summary, setSummary] = useState<InventorySummary | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [filter, setFilter] = useState<'all' | InventoryStatus>('unreviewed')
  const [q, setQ] = useState('')
  const [newPath, setNewPath] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/seo/inventory')
    const body = (await res.json().catch(() => ({}))) as { inventory?: Row[]; summary?: InventorySummary; error?: string }
    if (!res.ok) {
      setError(body.error ?? 'Could not load the inventory')
      return
    }
    setError(null)
    setRows(body.inventory ?? [])
    setSummary(body.summary ?? null)
  }, [])

  useEffect(() => { void load() }, [load])

  const post = async (body: Record<string, unknown>) => {
    setBusy(true)
    const res = await fetch('/api/admin/seo/inventory', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const out = (await res.json().catch(() => ({}))) as { message?: string; error?: string }
    setBusy(false)
    if (!res.ok) {setError(out.error ?? 'Failed')}
    else {
      setError(null)
      setMessage(out.message ?? 'Done')
      if (body.action === 'add') {setNewPath('')}
    }
    void load()
  }

  const shown = useMemo(() => (rows ?? []).filter((r) =>
    (filter === 'all' || r.status === filter) && (!q || r.path.includes(q.toLowerCase()) || (r.cluster ?? '').toLowerCase().includes(q.toLowerCase())),
  ), [rows, filter, q])

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">SEO URL inventory</h1>
          <p className="text-sm text-slate-400">Every URL we have or plan, what it is for, and whether it stays. One primary page per intent and cluster.</p>
        </div>
        <div className="flex gap-2">
          <button disabled={busy} onClick={() => void post({ action: 'sync' })} className={ghostButtonClass}><RefreshCw className="h-4 w-4" /> Sync</button>
        </div>
      </div>
      {error && <p className="text-sm text-red-300">{error}</p>}
      {message && <p className="text-sm text-emerald-300">{message}</p>}

      {summary && (
        <Card title={`Reviewed ${summary.reviewed} of ${summary.total}`}>
          <div className="space-y-2 text-sm">
            {summary.total === 0 && <p className="text-slate-400">Empty. Press Sync to add every page, post, draft and brief.</p>}
            {summary.unreviewed > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-slate-300">{summary.unreviewed} not reviewed yet. They don't block go-live unless they compete with another page.</p>
                <button disabled={busy} onClick={() => {
                  if (window.confirm('Mark every unreviewed row that competes with nothing as Keep? Rows sharing an intent and cluster with another page stay unreviewed.')) {
                    void post({ action: 'keep_unreviewed', confirm: 'KEEP' })
                  }
                }} className={ghostButtonClass}><CheckCheck className="h-4 w-4" /> Mark all unreviewed, non-competing rows as keep</button>
              </div>
            )}
            {summary.undecided.length > 0 && <p className="text-amber-300">Merge or redirect without a decision (blocks go-live): {summary.undecided.join(', ')}</p>}
            {summary.competing.length > 0 && (
              <div>
                <p className="text-amber-300">Clusters with competing pages and no primary (pick one, mark the others merge or refresh):</p>
                <ul className="mt-1 space-y-0.5 text-xs text-slate-300">
                  {summary.competing.map((c) => <li key={`${c.intent}|${c.cluster}`}>{c.cluster} ({c.intent}): {c.paths.join(', ')}</li>)}
                </ul>
              </div>
            )}
            {summary.total > 0 && summary.undecided.length === 0 && summary.competing.length === 0 && <p className="text-emerald-300">Ready for go-live: no competing pages, every merge and redirect decided.</p>}
          </div>
        </Card>
      )}

      <Card title="Add a planned URL">
        <div className="flex flex-wrap items-center gap-2">
          <input value={newPath} onChange={(e) => setNewPath(e.target.value)} placeholder="/blog/planned-slug" className={`${inputClass} min-w-[18rem]`} />
          <button disabled={busy || !newPath.trim().startsWith('/')} onClick={() => void post({ action: 'add', path: newPath.trim() })} className={ghostButtonClass}><Plus className="h-4 w-4" /> Add</button>
          <span className="text-xs text-slate-500">For topics from the old 60-post plan you still want. Adding one is not a promise to write it.</span>
        </div>
      </Card>

      {rows && (
        <Card title={`${shown.length} shown`} actions={
          <div className="flex gap-2">
            <select value={filter} onChange={(e) => setFilter(e.target.value as 'all' | InventoryStatus)} className={inputClass}>
              <option value="all">All</option>
              {INVENTORY_STATUSES.map((s) => <option key={s} value={s}>{INVENTORY_STATUS_LABELS[s]}</option>)}
            </select>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search path or cluster" className={inputClass} />
          </div>
        }>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-slate-500">
                <tr>
                  <th className="py-1 pr-2">URL</th><th className="py-1 pr-2">Intent</th><th className="py-1 pr-2">Cluster</th><th className="py-1 pr-2">Status</th>
                  <th className="py-1 pr-2">Primary</th><th className="py-1 pr-2">Indexable</th><th className="py-1 pr-2">Competes with</th><th className="py-1 pr-2">Note</th><th className="py-1" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {shown.map((r) => <RowEditor key={`${r.path}|${r.last_reviewed_at ?? ''}`} row={r} onSaved={(m) => { setMessage(m); void load() }} />)}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  )
}
