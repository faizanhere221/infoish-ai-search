'use client'

import { useCallback, useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, GitCommit, RefreshCw } from 'lucide-react'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { Card, buttonClass, ghostButtonClass, inputClass } from '@/components/admin/outreach/ui'
import { pktTime } from '@/components/admin/posts/PostDraftDetails'
import { addDays, CHANNEL_LABELS, currentWeekOf, SLOT_LABELS, type PostChannel, type PostSlot } from '@/lib/posts/rules'

interface Notes { wins: string | null; lessons: string | null; events: string | null; opinion_topic: string | null }
interface Shipped {
  id: string; source: 'github' | 'manual'; commit_sha: string | null; commit_subject: string | null; committed_at: string | null
  is_public: boolean; public_text: string | null; first_used_week: string | null; created_at: string
}
interface Context {
  week_of: string; notes_week_of: string; enabled: boolean; pending: number; cap: number; room: number
  facts: { id: string; kind: string; text: string; source: string }[]
  plan: { slot: PostSlot; channel: PostChannel; suggested_at: string }[]
  slots: { slot: PostSlot; channel: PostChannel }[]
}

const EMPTY: Notes = { wins: '', lessons: '', events: '', opinion_topic: '' }

const NOTE_FIELDS: { key: keyof Notes; label: string; hint: string }[] = [
  { key: 'wins', label: 'Wins', hint: 'Deals closed, creators who joined, numbers which moved. Only what is true.' },
  { key: 'lessons', label: 'Lessons', hint: 'What running creator campaigns taught you this week.' },
  { key: 'events', label: 'Events', hint: 'Calls, launches, talks, anything else from the week.' },
  { key: 'opinion_topic', label: 'Opinion or news topic (optional)', hint: 'Fill this and the agent drafts an opinion post; leave it empty and it skips one.' },
]

// /admin/posts/inputs (admins): what Agent 1 may write from. Your weekly
// notes, the shipped features you tick public (GitHub feature commits, or
// typed by hand) and a preview of every fact and slot the next run sees.
export default function PostsInputsPage() {
  useDocumentTitle('Post inputs')
  const [week, setWeek] = useState(() => currentWeekOf(new Date()))
  const [notes, setNotes] = useState<Notes>(EMPTY)
  const [warnings, setWarnings] = useState<string[]>([])
  const [items, setItems] = useState<Shipped[]>([])
  const [github, setGithub] = useState(false)
  const [ctx, setCtx] = useState<Context | null>(null)
  const [edits, setEdits] = useState<Record<string, string>>({})
  const [manual, setManual] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const loadNotes = useCallback(async () => {
    const res = await fetch(`/api/admin/posts/notes?week=${week}`)
    const body = (await res.json().catch(() => ({}))) as { notes?: Notes | null; warnings?: string[]; error?: string }
    if (!res.ok) {setError(body.error ?? 'Loading the notes failed'); return}
    setNotes({ ...EMPTY, ...(body.notes ?? {}) })
    setWarnings(body.warnings ?? [])
  }, [week])

  const loadShipped = useCallback(async () => {
    const res = await fetch('/api/admin/posts/shipped')
    const body = (await res.json().catch(() => ({}))) as { items?: Shipped[]; github_configured?: boolean; error?: string }
    if (!res.ok) {setError(body.error ?? 'Loading the features failed'); return}
    setItems(body.items ?? [])
    setGithub(!!body.github_configured)
  }, [])

  const loadContext = useCallback(async () => {
    const res = await fetch('/api/admin/posts/context')
    const body = (await res.json().catch(() => ({}))) as { context?: Context; error?: string }
    if (res.ok && body.context) {setCtx(body.context)}
  }, [])

  useEffect(() => { void loadNotes() }, [loadNotes])
  useEffect(() => { void loadShipped(); void loadContext() }, [loadShipped, loadContext])

  const call = async (url: string, method: string, payload?: unknown): Promise<Record<string, unknown> | null> => {
    setBusy(true)
    setError(null)
    setMessage(null)
    const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) })
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>
    setBusy(false)
    if (!res.ok) {setError(String(body.error ?? 'Saving failed')); return null}
    if (typeof body.message === 'string') {setMessage(body.message)}
    return body
  }

  const saveNotes = async () => {
    const body = await call('/api/admin/posts/notes', 'PUT', { week_of: week, ...notes })
    if (body) {setWarnings((body.warnings as string[]) ?? []); void loadContext()}
  }

  const setPublic = async (it: Shipped, isPublic: boolean) => {
    const text = edits[it.id] ?? it.public_text ?? ''
    const body = await call(`/api/admin/posts/shipped/${encodeURIComponent(it.id)}`, 'PATCH', { is_public: isPublic, public_text: text || null })
    if (body) {
      const w = (body.warnings as string[]) ?? []
      if (w.length) {setError(`Saved, but: ${w.join('; ')}`)}
      void loadShipped(); void loadContext()
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-lg font-semibold text-white">Post inputs</h1>
        <p className="text-sm text-slate-400">The agent writes only from these facts. It never invents stats, results, testimonials or names.</p>
      </div>
      {error && <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">{error}</p>}
      {message && <p className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200">{message}</p>}

      <Card title={`Notes for the week of ${week}`} actions={
        <div className="flex items-center gap-1">
          <button onClick={() => setWeek(addDays(week, -7))} className={ghostButtonClass} aria-label="Previous week"><ChevronLeft className="h-4 w-4" /></button>
          <button onClick={() => setWeek(addDays(week, 7))} className={ghostButtonClass} aria-label="Next week"><ChevronRight className="h-4 w-4" /></button>
        </div>
      }>
        <div className="space-y-3">
          <p className="text-xs text-slate-500">Sunday&apos;s run reads this week&apos;s notes to draft next week&apos;s posts.</p>
          {NOTE_FIELDS.map((f) => (
            <label key={f.key} className="block space-y-1">
              <span className="text-sm text-slate-300">{f.label}</span>
              <textarea value={notes[f.key] ?? ''} onChange={(e) => setNotes({ ...notes, [f.key]: e.target.value })} rows={3} className={inputClass} />
              <span className="text-xs text-slate-500">{f.hint}</span>
            </label>
          ))}
          {warnings.length > 0 && (
            <ul className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              {warnings.map((w) => <li key={w}>{w}. Approve the name on Posts, Names, or a draft using it is refused.</li>)}
            </ul>
          )}
          <button disabled={busy} onClick={() => void saveNotes()} className={buttonClass}>Save notes</button>
        </div>
      </Card>

      <Card title="Shipped features" actions={
        <button disabled={busy || !github} onClick={() => void call('/api/admin/posts/shipped/sync', 'POST').then((b) => { if (b) {void loadShipped()} })} className={ghostButtonClass}
          title={github ? '' : 'Set POSTING_GITHUB_TOKEN and POSTING_GITHUB_REPO on Vercel first'}>
          <RefreshCw className="h-4 w-4" /> Read from GitHub
        </button>
      }>
        <div className="space-y-3">
          <p className="text-xs text-slate-500">Only features you tick public, with your public wording, reach the agent. Commit messages never do. Each one is used in one post.</p>
          {!github && <p className="text-xs text-amber-300">GitHub is not connected yet: type features by hand below.</p>}
          <div className="flex gap-2">
            <input value={manual} onChange={(e) => setManual(e.target.value)} placeholder="Public wording, e.g. Brands now filter creators by country and niche at once." className={inputClass} />
            <button disabled={busy || manual.trim().length < 3} onClick={() => void call('/api/admin/posts/shipped', 'POST', { public_text: manual }).then((b) => { if (b) {setManual(''); void loadShipped(); void loadContext()} })} className={ghostButtonClass}>Add</button>
          </div>
          {items.length === 0 ? <p className="text-sm text-slate-500">Nothing yet.</p> : (
            <ul className="space-y-3">
              {items.map((it) => (
                <li key={it.id} className="space-y-1 border-b border-slate-800 pb-3 last:border-0">
                  {it.source === 'github' && (
                    <p className="flex items-center gap-1 text-xs text-slate-500"><GitCommit className="h-3.5 w-3.5" /> {it.commit_subject} · {it.commit_sha?.slice(0, 7)} · {it.committed_at?.slice(0, 10)}</p>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <input value={edits[it.id] ?? it.public_text ?? ''} onChange={(e) => setEdits({ ...edits, [it.id]: e.target.value })}
                      placeholder="Public wording (needed to tick it public)" className={`${inputClass} min-w-[16rem] flex-1`} />
                    {it.is_public
                      ? <button disabled={busy} onClick={() => void setPublic(it, false)} className={ghostButtonClass}>Untick</button>
                      : <button disabled={busy || !(edits[it.id] ?? it.public_text ?? '').trim()} onClick={() => void setPublic(it, true)} className={ghostButtonClass}>Tick public</button>}
                    {it.is_public && edits[it.id] !== undefined && edits[it.id] !== it.public_text && (
                      <button disabled={busy} onClick={() => void setPublic(it, true)} className={ghostButtonClass}>Save wording</button>
                    )}
                  </div>
                  <p className="text-xs text-slate-500">{it.is_public ? 'Public' : 'Not public'}{it.first_used_week ? ` · used in the week of ${it.first_used_week}` : ''}</p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Card>

      <Card title="What the next run sees" actions={<button onClick={() => void loadContext()} className={ghostButtonClass} aria-label="Refresh"><RefreshCw className="h-4 w-4" /></button>}>
        {!ctx ? <p className="text-sm text-slate-500">Loading…</p> : (
          <div className="space-y-4 text-sm">
            <p className="text-slate-300">
              Drafting the week of {ctx.week_of} from the notes of {ctx.notes_week_of}. {ctx.pending} of {ctx.cap} post drafts waiting:{' '}
              {ctx.room === 0 ? 'the queue is full, so the run skips.' : `room for ${ctx.room}.`}{!ctx.enabled && ' Posting is switched off.'}
            </p>
            <div>
              <p className="mb-1 text-xs uppercase tracking-wide text-slate-500">Planned posts</p>
              <ul className="space-y-1">
                {ctx.plan.map((p) => (
                  <li key={`${p.channel}:${p.slot}`} className="text-slate-300">
                    {pktTime(p.suggested_at)} · {CHANNEL_LABELS[p.channel]} · {SLOT_LABELS[p.slot]}
                    {!ctx.slots.some((s) => s.slot === p.slot && s.channel === p.channel) && <span className="text-slate-500"> (drafted already or no room)</span>}
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <p className="mb-1 text-xs uppercase tracking-wide text-slate-500">Facts</p>
              <ul className="space-y-1">
                {ctx.facts.map((f) => <li key={f.id} className="text-slate-300"><span className="font-mono text-xs text-slate-500">{f.id}</span> {f.text}</li>)}
              </ul>
            </div>
          </div>
        )}
      </Card>
    </div>
  )
}
