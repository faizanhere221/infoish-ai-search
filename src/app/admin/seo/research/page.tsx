'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { AlertTriangle, ClipboardPaste, RefreshCw, ShieldCheck, Undo2 } from 'lucide-react'
import { ReasonDialog } from '@/components/admin/ReasonDialog'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { Card, buttonClass, ghostButtonClass, inputClass } from '@/components/admin/outreach/ui'
import { daysBetween, SEED_STALE_DAYS } from '@/lib/seo/limits'
import { repairLogLines, type RepairLogEntry } from '@/lib/seo/seed-repair'

interface SeedListItem {
  id: string
  version: number
  status: 'proposed' | 'active' | 'superseded' | 'rejected'
  source: string
  note: string | null
  approval_id: string | null
  created_at: string
  activated_at: string | null
}

interface SeedsResponse {
  ready: boolean
  active: { id: string; version: number; activated_at: string; content: string } | null
  seeds: SeedListItem[]
  counts?: { competitors: number; keywords: number }
  error?: string
}

const STATUS_STYLE: Record<SeedListItem['status'], string> = {
  active: 'bg-emerald-500/15 text-emerald-300',
  proposed: 'bg-amber-500/15 text-amber-300',
  superseded: 'bg-slate-800 text-slate-400',
  rejected: 'bg-red-500/10 text-red-300',
}

// /admin/seo/research (admins): the twice-monthly research handoff. Paste
// the updated seo-agent-seed.md; it goes to Approvals as a rule_change with
// the diff against the active seed. Approving makes it active and re-syncs
// competitors and keywords. Agent 2 reads only the active seed.
export default function SeoResearchPage() {
  useDocumentTitle('SEO research')
  const [data, setData] = useState<SeedsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [content, setContent] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string; errors?: string[]; warnings?: string[] } | null>(null)
  const [reactivate, setReactivate] = useState<SeedListItem | null>(null)
  const [showActive, setShowActive] = useState(false)
  // Repairs from the last check of this text, or pasted with the seed (JSON from POST /seed/validate).
  const [repairLog, setRepairLog] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetch('/api/admin/seo/seeds')
    const body = (await res.json().catch(() => ({}))) as SeedsResponse
    setLoading(false)
    if (!res.ok) {
      setMessage({ kind: 'error', text: body.error ?? 'Could not load the seeds' })
      return
    }
    setData(body)
  }, [])

  useEffect(() => { void load() }, [load])

  let parsedLog: RepairLogEntry[] | null = null
  let logProblem: string | null = null
  if (repairLog.trim()) {
    try {
      const v = JSON.parse(repairLog) as unknown
      const list = Array.isArray(v) ? v : (v && typeof v === 'object' && Array.isArray((v as { repair_log?: unknown }).repair_log) ? (v as { repair_log: unknown[] }).repair_log : null)
      if (list) {parsedLog = list as RepairLogEntry[]} else {logProblem = 'The repair log is a JSON list (repair_log from the check)'}
    } catch {
      logProblem = 'The repair log is not valid JSON'
    }
  }

  const submit = async () => {
    setBusy(true)
    setMessage(null)
    const res = await fetch('/api/admin/seo/seeds', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content, note: note.trim() || null, ...(parsedLog ? { repair_log: parsedLog } : {}) }),
    })
    const body = (await res.json().catch(() => ({}))) as { message?: string; error?: string; errors?: string[]; warnings?: string[]; fields?: Record<string, string[]> }
    setBusy(false)
    if (!res.ok) {
      setMessage({ kind: 'error', text: body.fields?.content?.[0] ?? body.error ?? 'Could not save the seed', errors: body.errors, warnings: body.warnings })
      return
    }
    setMessage({ kind: 'ok', text: body.message ?? 'Saved', warnings: body.warnings })
    setContent('')
    setNote('')
    setRepairLog('')
    void load()
  }

  // The dry run: the same checks as sending, links fetched, nothing saved.
  // A fixed-rule repair (the Sources table tidy) comes back in the text box.
  const validate = async () => {
    setBusy(true)
    setMessage(null)
    const res = await fetch('/api/admin/seo/seed/validate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content }),
    })
    const body = (await res.json().catch(() => ({}))) as {
      ok?: boolean; error?: string; errors?: string[]; warnings?: string[]; fields?: Record<string, string[]>; content?: string
      repair_log?: RepairLogEntry[]; sources?: { id: string; url: string; status: number | null; problem: string }[]
    }
    setBusy(false)
    if (!res.ok) {
      setMessage({ kind: 'error', text: body.fields?.content?.[0] ?? body.error ?? 'Could not check the seed' })
      return
    }
    const bad = (body.sources ?? []).filter((x) => x.problem !== 'ok').map((x) => `${x.id} ${x.problem.replace('_', ' ')}${x.status ? ` (HTTP ${x.status})` : ''}: ${x.url}`)
    const fixed = repairLogLines(body.repair_log ?? [])
    if (body.content && fixed.length) {
      setContent(body.content)
      // Keep what the check fixed with what was pasted, so the card lists every repair.
      setRepairLog(JSON.stringify([...(parsedLog ?? []), ...(body.repair_log ?? [])], null, 1))
    }
    setMessage({
      kind: body.ok ? 'ok' : 'error',
      text: `${body.ok ? 'All checks passed. Nothing was saved.' : 'The seed would be refused. Nothing was saved.'}${fixed.length ? ` Fixed in the text box: ${fixed.join('; ')}.` : ''}`,
      errors: body.errors, warnings: [...(body.warnings ?? []), ...bad],
    })
  }

  const doReactivate = async (reason: string) => {
    if (!reactivate) {return}
    const res = await fetch(`/api/admin/seo/seeds/${encodeURIComponent(reactivate.id)}/reactivate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason }),
    })
    const body = (await res.json().catch(() => ({}))) as { message?: string; error?: string }
    if (!res.ok) {throw new Error(body.error ?? 'Could not make it active')}
    setMessage({ kind: 'ok', text: body.message ?? 'Done' })
    setReactivate(null)
    void load()
  }

  const age = data?.active ? daysBetween(data.active.activated_at, new Date()) : null
  const due = age === null || age > SEED_STALE_DAYS

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">SEO research</h1>
          <p className="text-sm text-slate-400">Paste the updated seed twice a month. Agent 2 reads only the active seed.</p>
        </div>
        <button onClick={() => void load()} className={ghostButtonClass} disabled={loading}><RefreshCw className="h-4 w-4" /> Refresh</button>
      </div>

      {data && !data.ready && (
        <p className="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
          <AlertTriangle className="h-4 w-4" /> Run supabase/seo_agent_migration.sql in the Supabase SQL Editor first.
        </p>
      )}

      {data?.ready && (
        <Card title="Active seed">
          {data.active ? (
            <div className="space-y-2 text-sm text-slate-300">
              <p>
                Version {data.active.version}, active since {new Date(data.active.activated_at).toLocaleDateString()} ({age} days).
                {' '}{data.counts?.competitors ?? 0} competitors and {data.counts?.keywords ?? 0} keywords synced.
              </p>
              {due && (
                <p className="flex items-center gap-2 text-amber-300"><AlertTriangle className="h-4 w-4" /> SEO research due: the seed is older than {SEED_STALE_DAYS} days.</p>
              )}
              <button onClick={() => setShowActive(!showActive)} className="text-xs text-violet-300 hover:underline">{showActive ? 'Hide' : 'Show'} the active seed</button>
              {showActive && <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs text-slate-300">{data.active.content}</pre>}
            </div>
          ) : (
            <p className="text-sm text-slate-400">No active seed yet.</p>
          )}
        </Card>
      )}

      {data?.ready && (
        <Card title="Paste an updated seed">
          <div className="space-y-3">
            <textarea value={content} onChange={(e) => setContent(e.target.value)} rows={16} placeholder="# SEO agent seed (Agent 2) ..." className={`${inputClass} font-mono text-xs`} />
            <details open={repairLog.trim() !== ''}>
              <summary className="cursor-pointer text-xs text-slate-400">Repairs made before pasting (optional: the repair_log JSON from the check)</summary>
              <textarea value={repairLog} onChange={(e) => setRepairLog(e.target.value)} rows={4} placeholder='[{"action": "replaced", "id": "S3", "old_url": "https://...", "new_url": "https://...", "reason": "gone (HTTP 404)"}]' className={`${inputClass} mt-1 font-mono text-xs`} />
              {logProblem && <p className="text-xs text-red-300">{logProblem}</p>}
              <p className="text-xs text-slate-500">They are listed on the Approvals card, so you see what changed before you approve.</p>
            </details>
            <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional): what changed in this research" className={inputClass} maxLength={500} />
            <div className="flex items-center justify-between gap-3">
              <p className="text-xs text-slate-500">Seed format 2 (docs/seo-seed-format.md): every cluster with its intent, page type and sources. The checks run before it goes to Approvals with a diff; nothing changes until you approve it there.</p>
              <div className="flex shrink-0 gap-2">
              <button onClick={() => void validate()} disabled={busy || content.trim().length < 200} className={ghostButtonClass}>
                <ShieldCheck className="h-4 w-4" /> Check only
              </button>
              <button onClick={() => void submit()} disabled={busy || content.trim().length < 200 || logProblem !== null} className={buttonClass}>
                <ClipboardPaste className="h-4 w-4" /> Send to Approvals
              </button>
              </div>
            </div>
            {message && (
              <p className={message.kind === 'ok' ? 'text-sm text-emerald-300' : 'text-sm text-red-300'}>
                {message.text}
                {message.kind === 'ok' && !message.text.includes('Nothing was saved') && <> · <Link href="/admin/outreach/approvals" className="underline">Open Approvals</Link></>}
              </p>
            )}
            {message?.errors && message.errors.length > 0 && (
              <ul className="list-disc space-y-0.5 pl-5 text-xs text-red-300">{message.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
            )}
            {message?.warnings && message.warnings.length > 0 && (
              <ul className="list-disc space-y-0.5 pl-5 text-xs text-amber-300">{message.warnings.map((e, i) => <li key={i}>{e}</li>)}</ul>
            )}
          </div>
        </Card>
      )}

      {data?.ready && data.seeds.length > 0 && (
        <Card title="History">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-slate-500">
              <tr><th className="py-1">Version</th><th className="py-1">Status</th><th className="py-1">Saved</th><th className="py-1">Active since</th><th className="py-1">Note</th><th className="py-1" /></tr>
            </thead>
            <tbody className="text-slate-300">
              {data.seeds.map((s) => (
                <tr key={s.id} className="border-t border-slate-800">
                  <td className="py-2">{s.version}</td>
                  <td className="py-2"><span className={`rounded px-1.5 py-0.5 text-xs ${STATUS_STYLE[s.status]}`}>{s.status}</span></td>
                  <td className="py-2">{new Date(s.created_at).toLocaleDateString()}</td>
                  <td className="py-2">{s.activated_at ? new Date(s.activated_at).toLocaleDateString() : ''}</td>
                  <td className="py-2 text-slate-400">{s.note}</td>
                  <td className="py-2 text-right">
                    {s.status === 'superseded' && s.activated_at && (
                      <button onClick={() => setReactivate(s)} className={ghostButtonClass}><Undo2 className="h-4 w-4" /> Make active again</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {reactivate && (
        <ReasonDialog
          title={`Make seed version ${reactivate.version} active again?`}
          description="Agent 2 reads this version from its next run, and its competitors and keywords are synced again. The current version becomes superseded."
          confirmLabel="Make active"
          onConfirm={doReactivate}
          onClose={() => setReactivate(null)}
        />
      )}
    </div>
  )
}
