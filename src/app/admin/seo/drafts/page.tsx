'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { Archive, ExternalLink, LifeBuoy, RefreshCw, Rocket, Save, Undo2 } from 'lucide-react'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { useAdminSession } from '@/components/admin/AdminSession'
import { ReasonDialog } from '@/components/admin/ReasonDialog'
import { Card, buttonClass, ghostButtonClass, inputClass, selectClass } from '@/components/admin/outreach/ui'
import BlogBlocks from '@/components/blog/BlogBlocks'
import { BlogMigrationCard } from '@/components/admin/seo/BlogMigrationCard'
import { blockSchema, draftProblems, type Block } from '@/lib/seo/blocks'

interface DraftRow {
  id: string
  slug: string
  title: string
  description: string
  category: string | null
  status: 'pending_review' | 'published' | 'archived' | 'quarantined'
  keyword: string | null
  /** From schema 13: writer, old_task (the retired daily task) or import. */
  origin?: string
  origin_note?: string | null
  origin_date?: string | null
  salvaged_at?: string | null
  review_note: string | null
  updated_at: string
  published_at: string | null
}

interface DraftFull extends DraftRow {
  brief_id: string | null
  /** From schema 12: publish sends it, so a draft changed since you opened it is not published. */
  version?: number
  meta_title: string | null
  excerpt: string | null
  body: Block[]
}

interface Brief {
  keyword: string
  audience: string
  country: string | null
  angle: string | null
  facts: { fact: string; source: string }[]
  sources: { url: string; note?: string }[]
}

const STATUS_LABEL: Record<DraftRow['status'], string> = { pending_review: 'Waiting for review', published: 'Live', archived: 'Archived', quarantined: 'Quarantined' }
const ORIGIN_LABEL: Record<string, string> = { old_task: 'old daily task', import: 'imported' }
const STATUS_STYLE: Record<DraftRow['status'], string> = {
  pending_review: 'bg-amber-500/15 text-amber-300',
  published: 'bg-emerald-500/15 text-emerald-300',
  archived: 'bg-slate-800 text-slate-400',
  quarantined: 'bg-red-500/15 text-red-300',
}

// /admin/seo/drafts (admins): blog posts the writing task saved from an
// approved brief. Read, edit, send back with a note, archive. Publish is
// super admin only and the only way a draft goes live (3 a week at most).
export default function SeoDraftsPage() {
  useDocumentTitle('SEO drafts')
  const { isSuperAdmin } = useAdminSession()
  const [status, setStatus] = useState('pending_review')
  const [rows, setRows] = useState<DraftRow[] | null>(null)
  const [week, setWeek] = useState<{ published: number; limit: number }>({ published: 0, limit: 3 })
  const [open, setOpen] = useState<{ draft: DraftFull; brief: Brief | null } | null>(null)
  const [edit, setEdit] = useState<{ title: string; meta_title: string; description: string; excerpt: string; body: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [problems, setProblems] = useState<string[]>([])
  const [message, setMessage] = useState<string | null>(null)
  const [dialog, setDialog] = useState<'send_back' | 'archive' | null>(null)
  const [confirmPublish, setConfirmPublish] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch(`/api/admin/seo/drafts${status ? `?status=${status}` : ''}`)
    const body = (await res.json().catch(() => ({}))) as { drafts?: DraftRow[]; published_7d?: number; publish_limit?: number; error?: string }
    if (!res.ok) {
      setError(body.error ?? 'Could not load the drafts')
      return
    }
    setError(null)
    setRows(body.drafts ?? [])
    setWeek({ published: body.published_7d ?? 0, limit: body.publish_limit ?? 3 })
  }, [status])

  const salvage = async () => {
    if (!open) {return}
    setBusy(true)
    const res = await fetch(`/api/admin/seo/drafts/${encodeURIComponent(open.draft.id)}/salvage`, { method: 'POST' })
    setBusy(false)
    const r = (await res.json().catch(() => ({}))) as { message?: string; error?: string }
    if (!res.ok) {
      setProblems([r.error ?? 'Could not salvage'])
      return
    }
    setMessage(r.message ?? 'Salvaged')
    setOpen(null)
    void load()
  }

  useEffect(() => { void load() }, [load])

  const openDraft = async (id: string) => {
    setMessage(null)
    setProblems([])
    setConfirmPublish(false)
    const res = await fetch(`/api/admin/seo/drafts/${encodeURIComponent(id)}`)
    const body = (await res.json().catch(() => ({}))) as { draft?: DraftFull; brief?: Brief | null; problems?: string[]; error?: string }
    if (!res.ok || !body.draft) {
      setError(body.error ?? 'Could not open the draft')
      return
    }
    setOpen({ draft: body.draft, brief: body.brief ?? null })
    setProblems(body.problems ?? [])
    setEdit({
      title: body.draft.title, meta_title: body.draft.meta_title ?? '', description: body.draft.description,
      excerpt: body.draft.excerpt ?? '', body: JSON.stringify(body.draft.body, null, 2),
    })
  }

  const parsedBody = (): Block[] | null => {
    if (!edit) {return null}
    try {
      const raw = JSON.parse(edit.body) as unknown
      const r = blockSchema.array().safeParse(raw)
      return r.success ? r.data : null
    } catch {
      return null
    }
  }

  const save = async () => {
    if (!open || !edit) {return}
    const body = parsedBody()
    if (!body) {
      setProblems(['body: not valid blocks JSON'])
      return
    }
    const local = draftProblems({ title: edit.title, description: edit.description, meta_title: edit.meta_title || null, excerpt: edit.excerpt || null, body })
    if (local.length) {
      setProblems(local)
      return
    }
    setBusy(true)
    const res = await fetch(`/api/admin/seo/drafts/${encodeURIComponent(open.draft.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'edit', changes: { title: edit.title, meta_title: edit.meta_title || null, description: edit.description, excerpt: edit.excerpt || null, body } }),
    })
    setBusy(false)
    const r = (await res.json().catch(() => ({}))) as { message?: string; error?: string; problems?: string[] }
    if (!res.ok) {
      setProblems(r.problems ?? [r.error ?? 'Could not save'])
      return
    }
    setMessage('Saved')
    void openDraft(open.draft.id)
    void load()
  }

  const act = async (action: 'send_back' | 'archive', note: string) => {
    if (!open) {return}
    const res = await fetch(`/api/admin/seo/drafts/${encodeURIComponent(open.draft.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, note }),
    })
    const r = (await res.json().catch(() => ({}))) as { message?: string; error?: string }
    if (!res.ok) {throw new Error(r.error ?? 'Could not do that')}
    setDialog(null)
    setMessage(r.message ?? 'Done')
    setOpen(null)
    void load()
  }

  const publish = async () => {
    if (!open) {return}
    setBusy(true)
    const res = await fetch(`/api/admin/seo/drafts/${encodeURIComponent(open.draft.id)}/publish`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(open.draft.version ? { version: open.draft.version } : {}),
    })
    setBusy(false)
    setConfirmPublish(false)
    const r = (await res.json().catch(() => ({}))) as { message?: string; url?: string; error?: string; problems?: string[] }
    if (!res.ok) {
      setProblems(r.problems ?? [r.error ?? 'Could not publish'])
      return
    }
    setMessage(`${r.message ?? 'Published'}: ${r.url ?? ''}`)
    setOpen(null)
    void load()
  }

  const preview = parsedBody()

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white">Blog drafts</h1>
          <p className="text-sm text-slate-400">Posts the writing task saved from approved briefs. {week.published} of {week.limit} published in the last 7 days.</p>
        </div>
        <div className="flex items-center gap-2">
          <select value={status} onChange={(e) => setStatus(e.target.value)} className={selectClass}>
            <option value="pending_review">Waiting for review</option>
            <option value="published">Live</option>
            <option value="archived">Archived</option>
            <option value="quarantined">Quarantined (old drafts)</option>
            <option value="">All</option>
          </select>
          <button onClick={() => void load()} className={ghostButtonClass}><RefreshCw className="h-4 w-4" /> Refresh</button>
        </div>
      </div>
      {error && <p className="text-sm text-red-300">{error}</p>}
      {message && <p className="text-sm text-emerald-300">{message}</p>}

      {!open && <BlogMigrationCard isSuperAdmin={isSuperAdmin} onChanged={() => void load()} />}

      {!open && (
        <Card>
          {rows && rows.length === 0 && <p className="text-sm text-slate-400">Nothing here. Drafts show up after you approve a brief in Outreach, Approvals and the writing task runs.</p>}
          <ul className="divide-y divide-slate-800">
            {(rows ?? []).map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <button onClick={() => void openDraft(r.id)} className="text-left">
                  <p className="font-medium text-slate-100 hover:underline">{r.title}</p>
                  <p className="text-xs text-slate-500">/blog/{r.slug}{r.keyword ? ` · ${r.keyword}` : ''} · updated {new Date(r.updated_at).toLocaleString()}</p>
                  {r.origin && ORIGIN_LABEL[r.origin] && (
                    <p className="text-xs text-slate-500">Old draft ({ORIGIN_LABEL[r.origin]}{r.origin_date ? `, ${r.origin_date}` : ''}{r.origin_note ? `, ${r.origin_note}` : ''}){r.salvaged_at ? `, salvaged ${new Date(r.salvaged_at).toLocaleDateString()}` : ''}</p>
                  )}
                  {r.review_note && <p className="mt-1 text-xs text-amber-300">Your note: {r.review_note}</p>}
                </button>
                <span className={`rounded px-2 py-0.5 text-xs ${STATUS_STYLE[r.status]}`}>{STATUS_LABEL[r.status]}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {open && edit && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button onClick={() => setOpen(null)} className={ghostButtonClass}><Undo2 className="h-4 w-4" /> Back to the list</button>
            <div className="flex flex-wrap items-center gap-2">
              {open.draft.status === 'published' && (
                <Link href={`/blog/${open.draft.slug}`} target="_blank" className={ghostButtonClass}><ExternalLink className="h-4 w-4" /> Open live post</Link>
              )}
              {(open.draft.status !== 'published' || isSuperAdmin) && (
                <button onClick={() => void save()} disabled={busy} className={ghostButtonClass}><Save className="h-4 w-4" /> Save edits</button>
              )}
              {open.draft.status === 'quarantined' && (
                <>
                  <button onClick={() => setDialog('archive')} className={ghostButtonClass}><Archive className="h-4 w-4" /> Archive</button>
                  {isSuperAdmin && (
                    <button onClick={() => void salvage()} disabled={busy} className={buttonClass}><LifeBuoy className="h-4 w-4" /> Salvage for review</button>
                  )}
                </>
              )}
              {open.draft.status === 'pending_review' && (
                <>
                  {open.draft.brief_id && <button onClick={() => setDialog('send_back')} className={ghostButtonClass}><Undo2 className="h-4 w-4" /> Send back</button>}
                  <button onClick={() => setDialog('archive')} className={ghostButtonClass}><Archive className="h-4 w-4" /> Archive</button>
                  {isSuperAdmin && !confirmPublish && (
                    <button onClick={() => setConfirmPublish(true)} disabled={busy || problems.length > 0} className={buttonClass}><Rocket className="h-4 w-4" /> Publish</button>
                  )}
                  {isSuperAdmin && confirmPublish && (
                    <button onClick={() => void publish()} disabled={busy} className={buttonClass}>Confirm: publish /blog/{open.draft.slug}</button>
                  )}
                </>
              )}
            </div>
          </div>
          {problems.length > 0 && (
            <Card title="Fix these first">
              <ul className="list-disc space-y-1 pl-5 text-sm text-red-300">{problems.map((p, i) => <li key={i}>{p}</li>)}</ul>
            </Card>
          )}
          {open.brief && (
            <Card title={`Brief: ${open.brief.keyword} (${open.brief.audience}${open.brief.country ? `, ${open.brief.country}` : ''})`}>
              <div className="space-y-2 text-sm text-slate-300">
                {open.brief.angle && <p>{open.brief.angle}</p>}
                {open.brief.facts.length > 0 && (
                  <div>
                    <p className="text-xs uppercase tracking-wide text-slate-500">Facts you confirmed by approving the brief (the only numbers the post may use)</p>
                    <ul className="list-disc pl-5">{open.brief.facts.map((f, i) => <li key={i}>{f.fact} ({f.source})</li>)}</ul>
                  </div>
                )}
              </div>
            </Card>
          )}
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Edit">
              <div className="space-y-3 text-sm">
                <label className="block">
                  <span className="text-xs text-slate-400">Title (the page H1)</span>
                  <input value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} className={inputClass} />
                </label>
                <label className="block">
                  <span className="text-xs text-slate-400">Meta title (optional, up to 70)</span>
                  <input value={edit.meta_title} onChange={(e) => setEdit({ ...edit, meta_title: e.target.value })} className={inputClass} />
                </label>
                <label className="block">
                  <span className="text-xs text-slate-400">Meta description (50 to 160): {edit.description.length}</span>
                  <textarea value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} rows={3} className={inputClass} />
                </label>
                <label className="block">
                  <span className="text-xs text-slate-400">Excerpt (optional, shown under the title)</span>
                  <textarea value={edit.excerpt} onChange={(e) => setEdit({ ...edit, excerpt: e.target.value })} rows={2} className={inputClass} />
                </label>
                <label className="block">
                  <span className="text-xs text-slate-400">Body (blocks JSON: h2, h3, p, ul, ol, quote, callout, table, faq)</span>
                  <textarea value={edit.body} onChange={(e) => setEdit({ ...edit, body: e.target.value })} rows={24} spellCheck={false} className={`${inputClass} font-mono text-xs`} />
                </label>
              </div>
            </Card>
            <div className="rounded-xl bg-white p-6 text-gray-900">
              <p className="mb-2 text-xs uppercase tracking-wide text-gray-400">Preview</p>
              <h1 className="mb-4 text-3xl font-bold">{edit.title}</h1>
              <p className="mb-6 text-lg text-gray-600">{edit.excerpt || edit.description}</p>
              {preview ? <BlogBlocks blocks={preview} /> : <p className="text-sm text-red-600">The body is not valid blocks JSON.</p>}
            </div>
          </div>
        </div>
      )}

      {dialog && open && (
        <ReasonDialog
          title={dialog === 'send_back' ? 'Send back to the writing task?' : 'Archive this draft?'}
          description={dialog === 'send_back'
            ? 'Write what to change. The brief shows up for the writing task again, and its next draft replaces this one.'
            : 'The draft is kept but never published. Its brief is closed.'}
          confirmLabel={dialog === 'send_back' ? 'Send back' : 'Archive'}
          danger={dialog === 'archive'}
          onConfirm={(note) => act(dialog, note)}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  )
}
