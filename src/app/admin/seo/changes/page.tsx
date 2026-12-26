'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { RefreshCw, Undo2 } from 'lucide-react'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { ReasonDialog } from '@/components/admin/ReasonDialog'
import { Card, ghostButtonClass } from '@/components/admin/outreach/ui'
import { PAGE_COOLDOWN_DAYS } from '@/lib/seo/limits'

interface Field {
  id: string
  field: string
  old_value: unknown
  new_value: unknown
  code_value: unknown
  rolled_back_at: string | null
}

interface MeasureWindow { clicks: number; impressions: number; ctr: number; position: number | null }

interface Change {
  proposal_id: string | null
  path: string
  title: string | null
  kind: string | null
  query: string | null
  applied_at: string
  rolled_back_at: string | null
  measured_at: string | null
  measure: { before?: MeasureWindow; after?: MeasureWindow; note?: string | null } | null
  outcome: 'win' | 'loss' | 'neutral' | null
  fields: Field[]
}

const OUTCOME_STYLE = { win: 'bg-emerald-500/15 text-emerald-300', loss: 'bg-red-500/15 text-red-300', neutral: 'bg-slate-800 text-slate-300' }

function show(v: unknown): string {
  if (v === null || v === undefined) {return '(value in code)'}
  if (typeof v === 'string') {return v}
  if (Array.isArray(v)) {
    return v.map((x) => (x && typeof x === 'object' ? ('q' in x ? `${String((x as { q: unknown }).q)}` : `${String((x as { label?: unknown }).label)} → ${String((x as { href?: unknown }).href)}`) : String(x))).join(' · ')
  }
  return JSON.stringify(v)
}

function windowText(w?: MeasureWindow): string {
  if (!w) {return ''}
  return `${w.clicks} clicks, ${w.impressions} impressions, CTR ${(w.ctr * 100).toFixed(1)}%${w.position !== null ? `, position ${w.position.toFixed(1)}` : ''}`
}

// /admin/seo/changes (admins): every applied Tier 1 change, with the old and
// new value, the 28-day before / after measurement once it is in, and
// one-click rollback.
export default function SeoChangesPage() {
  useDocumentTitle('SEO changes')
  const [changes, setChanges] = useState<Change[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [rollback, setRollback] = useState<Change | null>(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/seo/changes')
    const body = (await res.json().catch(() => ({}))) as { changes?: Change[]; error?: string }
    if (!res.ok) {
      setError(body.error ?? 'Could not load the changes')
      return
    }
    setError(null)
    setChanges(body.changes ?? [])
  }, [])

  useEffect(() => { void load() }, [load])

  const doRollback = async (reason: string) => {
    if (!rollback?.proposal_id) {return}
    const res = await fetch('/api/admin/seo/changes/rollback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ proposal_id: rollback.proposal_id, reason }),
    })
    const body = (await res.json().catch(() => ({}))) as { message?: string; error?: string }
    if (!res.ok) {throw new Error(body.error ?? 'Could not roll back')}
    setMessage(body.message ?? 'Rolled back')
    setRollback(null)
    void load()
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">SEO changes</h1>
          <p className="text-sm text-slate-400">Tier 1 changes you approved. A page changes at most once every {PAGE_COOLDOWN_DAYS} days.</p>
        </div>
        <button onClick={() => void load()} className={ghostButtonClass}><RefreshCw className="h-4 w-4" /> Refresh</button>
      </div>
      {error && <p className="text-sm text-red-300">{error}</p>}
      {message && <p className="text-sm text-emerald-300">{message}</p>}
      {changes && changes.length === 0 && <Card><p className="text-sm text-slate-400">No changes applied yet. Approve Tier 1 proposals in Outreach, Approvals.</p></Card>}
      {(changes ?? []).map((c) => (
        <Card key={c.proposal_id ?? c.fields[0]?.id} title={
          <span className="flex flex-wrap items-center gap-2">
            <Link href={c.path} target="_blank" className="font-mono text-violet-300 hover:underline">{c.path}</Link>
            <span className="text-sm font-normal text-slate-400">{c.title}</span>
            {c.rolled_back_at && <span className="rounded bg-slate-800 px-1.5 py-0.5 text-xs text-slate-400">rolled back</span>}
            {c.outcome && <span className={`rounded px-1.5 py-0.5 text-xs ${OUTCOME_STYLE[c.outcome]}`}>{c.outcome}</span>}
          </span>
        } actions={!c.rolled_back_at && c.proposal_id ? (
          <button onClick={() => setRollback(c)} className={ghostButtonClass}><Undo2 className="h-4 w-4" /> Roll back</button>
        ) : undefined}>
          <div className="space-y-3 text-sm">
            <p className="text-xs text-slate-500">Applied {new Date(c.applied_at).toLocaleString()}{c.query ? ` · query "${c.query}"` : ''}{c.rolled_back_at ? ` · rolled back ${new Date(c.rolled_back_at).toLocaleString()}` : ''}</p>
            {c.fields.map((f) => (
              <div key={f.id} className="grid gap-2 md:grid-cols-2">
                <div className="rounded-lg border border-slate-800 p-2">
                  <p className="text-xs uppercase tracking-wide text-slate-500">{f.field.replace('_', ' ')} before</p>
                  <p className="text-slate-300">{show(f.old_value ?? f.code_value)}</p>
                </div>
                <div className="rounded-lg border border-emerald-500/20 p-2">
                  <p className="text-xs uppercase tracking-wide text-emerald-400">{f.field.replace('_', ' ')} after</p>
                  <p className="text-slate-200">{show(f.new_value)}</p>
                </div>
              </div>
            ))}
            {c.measure?.before && (
              <div className="rounded-lg border border-slate-800 p-2 text-xs text-slate-400">
                <p>28 days before: {windowText(c.measure.before)}</p>
                <p>28 days after: {windowText(c.measure.after)}</p>
                {c.measure.note && <p className="mt-1 text-slate-500">{c.measure.note}</p>}
              </div>
            )}
          </div>
        </Card>
      ))}
      {rollback && (
        <ReasonDialog
          title={`Roll back ${rollback.path}?`}
          description="Each changed field goes back to its earlier value. The page refreshes at once. The 28-day limit for this page stays."
          confirmLabel="Roll back"
          danger
          onConfirm={doRollback}
          onClose={() => setRollback(null)}
        />
      )}
    </div>
  )
}
