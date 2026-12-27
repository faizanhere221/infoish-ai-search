'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { Plus, RefreshCw, ShieldCheck, Trash2, Undo2 } from 'lucide-react'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { ReasonDialog } from '@/components/admin/ReasonDialog'
import { Card, ghostButtonClass, inputClass } from '@/components/admin/outreach/ui'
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
  measure: { round?: number; before?: MeasureWindow; after?: MeasureWindow; note?: string | null; signups_before?: number | null; signups_after?: number | null } | null
  outcome: string | null
  data_through: string | null
  annotations: string[]
  verify: { ok: boolean; state: string; checked_at: string; checks: { field: string; ok: boolean; detail: string }[]; error: string | null } | null
  fields: Field[]
}

interface SiteNote { id: string; from: string; to: string; note: string }

// v4.1 verdicts (measureVerdict() in src/lib/seo/measure.ts). Old values
// (win / loss / neutral) are mapped by seo_measurement_migration.sql.
const OUTCOME_STYLE: Record<string, string> = {
  keep: 'bg-emerald-500/15 text-emerald-300',
  watch: 'bg-amber-500/15 text-amber-300',
  rollback: 'bg-red-500/15 text-red-300',
  inconclusive: 'bg-slate-800 text-slate-300',
}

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
  const [notes, setNotes] = useState<SiteNote[] | null>(null)
  const [noteForm, setNoteForm] = useState({ from: '', to: '', note: '' })
  const [noteError, setNoteError] = useState<string | null>(null)

  const loadNotes = useCallback(async () => {
    const res = await fetch('/api/admin/seo/site-notes')
    const body = (await res.json().catch(() => ({}))) as { notes?: SiteNote[] }
    if (res.ok) {setNotes(body.notes ?? [])}
  }, [])

  useEffect(() => { void loadNotes() }, [loadNotes])

  const addNote = async () => {
    setNoteError(null)
    const res = await fetch('/api/admin/seo/site-notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: noteForm.from, to: noteForm.to || noteForm.from, note: noteForm.note }),
    })
    const body = (await res.json().catch(() => ({}))) as { error?: string }
    if (!res.ok) {
      setNoteError(body.error ?? 'Could not save the note')
      return
    }
    setNoteForm({ from: '', to: '', note: '' })
    void loadNotes()
  }

  const removeNote = async (id: string) => {
    await fetch(`/api/admin/seo/site-notes?id=${encodeURIComponent(id)}`, { method: 'DELETE' })
    void loadNotes()
  }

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
    const id = rollback.proposal_id
    setRollback(null)
    void load()
    // The cache refresh takes effect after the rollback request: check the page now.
    void verify(id)
  }

  const [verifying, setVerifying] = useState<string | null>(null)
  const verify = async (proposalId: string) => {
    setVerifying(proposalId)
    for (let round = 0; round < 2; round++) {
      const res = await fetch('/api/admin/seo/changes/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ proposal_id: proposalId }),
      })
      const body = (await res.json().catch(() => ({}))) as { message?: string; error?: string; rolled_back?: boolean }
      if (!res.ok) {
        setError(body.error ?? 'Could not check the live page')
        break
      }
      setMessage(body.message ?? 'Checked')
      if (!body.rolled_back) {break}
    }
    setVerifying(null)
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
      <Card title="Site notes">
        <div className="space-y-3 text-sm">
          <p className="text-xs text-slate-400">Add releases, outages, campaigns or tracking breaks. A change whose 28-day windows overlap a note is measured inconclusive unless the effect is large and consistent.</p>
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-xs text-slate-400">From<input type="date" value={noteForm.from} onChange={(e) => setNoteForm({ ...noteForm, from: e.target.value })} className={`${inputClass} mt-1 block`} /></label>
            <label className="text-xs text-slate-400">To<input type="date" value={noteForm.to} onChange={(e) => setNoteForm({ ...noteForm, to: e.target.value })} className={`${inputClass} mt-1 block`} /></label>
            <label className="min-w-[16rem] flex-1 text-xs text-slate-400">Note<input value={noteForm.note} maxLength={300} onChange={(e) => setNoteForm({ ...noteForm, note: e.target.value })} className={`${inputClass} mt-1 block w-full`} placeholder="Homepage redesign shipped" /></label>
            <button onClick={() => void addNote()} disabled={!noteForm.from || noteForm.note.trim().length < 3} className={ghostButtonClass}><Plus className="h-4 w-4" /> Add</button>
          </div>
          {noteError && <p className="text-xs text-red-300">{noteError}</p>}
          {(notes ?? []).map((n) => (
            <div key={n.id} className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 px-2 py-1.5">
              <span className="text-slate-300"><span className="font-mono text-xs text-slate-500">{n.from === n.to ? n.from : `${n.from} to ${n.to}`}</span> {n.note}</span>
              <button onClick={() => void removeNote(n.id)} className="text-slate-500 hover:text-red-300" aria-label="Remove note"><Trash2 className="h-4 w-4" /></button>
            </div>
          ))}
        </div>
      </Card>
      {changes && changes.length === 0 && <Card><p className="text-sm text-slate-400">No changes applied yet. Approve Tier 1 proposals in Outreach, Approvals.</p></Card>}
      {(changes ?? []).map((c) => (
        <Card key={c.proposal_id ?? c.fields[0]?.id} title={
          <span className="flex flex-wrap items-center gap-2">
            <Link href={c.path} target="_blank" className="font-mono text-violet-300 hover:underline">{c.path}</Link>
            <span className="text-sm font-normal text-slate-400">{c.title}</span>
            {c.rolled_back_at && <span className="rounded bg-slate-800 px-1.5 py-0.5 text-xs text-slate-400">rolled back</span>}
            {c.outcome && <span className={`rounded px-1.5 py-0.5 text-xs ${OUTCOME_STYLE[c.outcome] ?? OUTCOME_STYLE.inconclusive}`}>{c.outcome}{c.measure?.round && c.measure.round > 1 ? ' (second look)' : ''}</span>}
          </span>
        } actions={c.proposal_id ? (
          <span className="flex gap-2">
            <button disabled={verifying === c.proposal_id} onClick={() => void verify(c.proposal_id as string)} className={ghostButtonClass}><ShieldCheck className="h-4 w-4" /> {verifying === c.proposal_id ? 'Checking...' : 'Verify live page'}</button>
            {!c.rolled_back_at && <button onClick={() => setRollback(c)} className={ghostButtonClass}><Undo2 className="h-4 w-4" /> Roll back</button>}
          </span>
        ) : undefined}>
          <div className="space-y-3 text-sm">
            <p className="text-xs text-slate-500">Applied {new Date(c.applied_at).toLocaleString()}{c.query ? ` · query "${c.query}"` : ''}{c.rolled_back_at ? ` · rolled back ${new Date(c.rolled_back_at).toLocaleString()}` : ''}</p>
            {c.verify ? (
              <p className={`text-xs ${c.verify.ok ? 'text-emerald-300' : 'text-red-300'}`}>
                Live page {c.verify.ok ? 'checked' : 'check failed'} {new Date(c.verify.checked_at).toLocaleString()} ({c.verify.state.replace('_', ' ')}):{' '}
                {c.verify.checks.length ? c.verify.checks.map((k) => `${k.field} ${k.detail}`).join('; ') : c.verify.error ?? 'page did not load'}
              </p>
            ) : <p className="text-xs text-amber-300">Live page not checked yet.</p>}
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
                <p>28 days before: {windowText(c.measure.before)}{typeof c.measure.signups_before === 'number' ? `, ${c.measure.signups_before} signups from the page` : ''}</p>
                <p>28 days after: {windowText(c.measure.after)}{typeof c.measure.signups_after === 'number' ? `, ${c.measure.signups_after} signups from the page` : ''}</p>
                {c.measure.note && <p className="mt-1 text-slate-500">{c.measure.note}</p>}
                {c.data_through && <p className="mt-1 text-slate-500">Data through {c.data_through}. Search Console leaves out anonymised queries and revises the last days.</p>}
                {c.annotations.length > 0 && <p className="mt-1 text-amber-300/80">Overlaps: {c.annotations.join('; ')}</p>}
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
