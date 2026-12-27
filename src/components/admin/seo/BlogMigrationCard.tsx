'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { Upload } from 'lucide-react'
import { Card, buttonClass, ghostButtonClass, inputClass, selectClass } from '@/components/admin/outreach/ui'
import { BLOG_CATEGORIES } from '@/lib/seo/blocks'

interface Migration {
  cutover: string | null
  passed: boolean
  old: number
  unclassified: number
  quarantined: number
  salvaged_7d: number
  salvage_limit: number
}

// The blog migration (schema 13) on SEO, Drafts: the cutover date (the day
// the old daily blog task stopped), old posts and drafts still to classify
// on SEO, Inventory, the quarantine count, and an import form for old
// drafts kept outside the database. Hidden until the migration has run.
export function BlogMigrationCard({ isSuperAdmin, onChanged }: { isSuperAdmin: boolean; onChanged: () => void }) {
  const [m, setM] = useState<Migration | null>(null)
  const [missing, setMissing] = useState(false)
  const [date, setDate] = useState('')
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showImport, setShowImport] = useState(false)
  const [form, setForm] = useState({ slug: '', title: '', description: '', category: 'Guide', text: '', origin_note: '', origin_date: '' })
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/seo/blog-migration')
    if (res.status === 409) {
      setMissing(true)
      return
    }
    const body = (await res.json().catch(() => ({}))) as { migration?: Migration; error?: string }
    if (!res.ok || !body.migration) {
      setError(body.error ?? 'Could not load the blog migration')
      return
    }
    setM(body.migration)
    setDate(body.migration.cutover ? body.migration.cutover.slice(0, 10) : '')
  }, [])

  useEffect(() => { void load() }, [load])

  if (missing) {return null}

  const saveCutover = async (clear: boolean) => {
    setBusy(true)
    setError(null)
    const res = await fetch('/api/admin/seo/blog-migration', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      // Midnight Karachi time on the chosen day.
      body: JSON.stringify({ action: 'set_cutover', cutover_at: clear || !date ? null : `${date}T00:00:00+05:00` }),
    })
    setBusy(false)
    const body = (await res.json().catch(() => ({}))) as { migration?: Migration; error?: string }
    if (!res.ok) {
      setError(body.error ?? 'Could not save')
      return
    }
    if (body.migration) {setM(body.migration)}
    setMessage(clear ? 'Cutover date removed' : 'Cutover date saved')
  }

  const importDraft = async () => {
    setBusy(true)
    setError(null)
    const res = await fetch('/api/admin/seo/drafts/import', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: form.slug.trim(), title: form.title.trim(), description: form.description.trim(), category: form.category, text: form.text,
        ...(form.origin_note.trim() ? { origin_note: form.origin_note.trim() } : {}),
        ...(form.origin_date ? { origin_date: form.origin_date } : {}),
      }),
    })
    setBusy(false)
    const body = (await res.json().catch(() => ({}))) as { message?: string; error?: string; details?: Record<string, string[]> }
    if (!res.ok) {
      const fields = body.details ? Object.keys(body.details).join(', ') : ''
      setError(`${body.error ?? 'Could not import'}${fields ? `: check ${fields}` : ''}`)
      return
    }
    setMessage(body.message ?? 'Imported into quarantine')
    setForm({ slug: '', title: '', description: '', category: 'Guide', text: '', origin_note: '', origin_date: '' })
    setShowImport(false)
    void load()
    onChanged()
  }

  return (
    <Card title="Blog migration" actions={<button onClick={() => setShowImport((v) => !v)} className={ghostButtonClass}><Upload className="h-4 w-4" /> Import an old draft</button>}>
      {error && <p className="mb-2 text-sm text-red-300">{error}</p>}
      {message && <p className="mb-2 text-sm text-emerald-300">{message}</p>}
      {m && (
        <div className="space-y-3 text-sm text-slate-300">
          <ul className="space-y-1">
            <li>
              Cutover: {m.cutover ? `${new Date(m.cutover).toLocaleDateString()} (${m.passed ? 'passed' : 'not yet'})` : 'not set'}. Old drafts are salvaged only after it.
            </li>
            <li>
              Old blog pages and drafts: {m.old}, {m.unclassified === 0 ? 'all classified' : <><span className="text-amber-300">{m.unclassified} not classified</span> on <Link href="/admin/seo/inventory" className="underline">SEO, Inventory</Link></>}.
            </li>
            <li>In quarantine: {m.quarantined}. Salvaged in the last 7 days: {m.salvaged_7d} of {m.salvage_limit} (they count in the 3 posts a week).</li>
          </ul>
          {isSuperAdmin && (
            <div className="flex flex-wrap items-end gap-2">
              <label className="block">
                <span className="text-xs text-slate-400">The day the old daily blog task stopped</span>
                <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputClass} />
              </label>
              <button onClick={() => void saveCutover(false)} disabled={busy || !date} className={buttonClass}>Save cutover</button>
              {m.cutover && <button onClick={() => void saveCutover(true)} disabled={busy} className={ghostButtonClass}>Remove</button>}
            </div>
          )}
        </div>
      )}
      {showImport && (
        <div className="mt-4 space-y-3 border-t border-slate-800 pt-4 text-sm">
          <p className="text-xs text-slate-400">Paste an old draft as plain text or simple Markdown (## headings, - bullets). It goes into quarantine and is never published from here.</p>
          <div className="grid gap-3 md:grid-cols-2">
            <label className="block"><span className="text-xs text-slate-400">Slug (lowercase-with-dashes)</span><input value={form.slug} onChange={(e) => setForm({ ...form, slug: e.target.value })} className={inputClass} /></label>
            <label className="block"><span className="text-xs text-slate-400">Title</span><input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} className={inputClass} /></label>
            <label className="block"><span className="text-xs text-slate-400">Meta description (optional now)</span><input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} className={inputClass} /></label>
            <label className="block">
              <span className="text-xs text-slate-400">Category</span>
              <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} className={selectClass}>
                {BLOG_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
            <label className="block"><span className="text-xs text-slate-400">Where it came from (optional)</span><input value={form.origin_note} onChange={(e) => setForm({ ...form, origin_note: e.target.value })} className={inputClass} /></label>
            <label className="block"><span className="text-xs text-slate-400">Written on (optional)</span><input type="date" value={form.origin_date} onChange={(e) => setForm({ ...form, origin_date: e.target.value })} className={inputClass} /></label>
          </div>
          <textarea value={form.text} onChange={(e) => setForm({ ...form, text: e.target.value })} rows={10} className={`${inputClass} font-mono text-xs`} placeholder="## First heading&#10;&#10;Paragraph text..." />
          <button onClick={() => void importDraft()} disabled={busy || !form.slug || !form.title || !form.text} className={buttonClass}>Import into quarantine</button>
        </div>
      )}
    </Card>
  )
}
