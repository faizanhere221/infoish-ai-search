'use client'

import { useCallback, useEffect, useState } from 'react'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { useAdminSession } from '@/components/admin/AdminSession'
import { ReasonDialog } from '@/components/admin/ReasonDialog'
import { Card, buttonClass, ghostButtonClass, inputClass, selectClass } from '@/components/admin/outreach/ui'

interface NameRow {
  id: string; kind: string; name: string; aliases: string[]; scope_note: string | null
  approved_at: string; revoked_at: string | null
}

const KINDS = [
  { id: 'creator', label: 'Creator' }, { id: 'brand', label: 'Brand' }, { id: 'partner', label: 'Partner' },
  { id: 'person', label: 'Person' }, { id: 'other', label: 'Other' },
]

// /admin/posts/names (admins read, super admins change): who may be named
// in a post. Every draft is checked against every creator, brand, partner
// and contact we hold; a name not here (or revoked) is refused.
export default function PostNamesPage() {
  useDocumentTitle('Approved names')
  const { isSuperAdmin } = useAdminSession()
  const [rows, setRows] = useState<NameRow[]>([])
  const [form, setForm] = useState({ kind: 'creator', name: '', aliases: '', scope_note: '' })
  const [revoke, setRevoke] = useState<NameRow | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/posts/names')
    const body = (await res.json().catch(() => ({}))) as { names?: NameRow[]; error?: string }
    if (!res.ok) {setError(body.error ?? 'Loading the list failed'); return}
    setRows(body.names ?? [])
  }, [])

  useEffect(() => { void load() }, [load])

  const add = async () => {
    setBusy(true)
    setError(null)
    const res = await fetch('/api/admin/posts/names', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: form.kind, name: form.name, scope_note: form.scope_note || null,
        aliases: form.aliases.split(',').map((a) => a.trim()).filter((a) => a.length >= 2),
      }),
    })
    const body = (await res.json().catch(() => ({}))) as { message?: string; error?: string }
    setBusy(false)
    if (!res.ok) {setError(body.error ?? 'Saving failed'); return}
    setMessage(body.message ?? 'Saved')
    setForm({ kind: form.kind, name: '', aliases: '', scope_note: '' })
    void load()
  }

  const doRevoke = async (reason: string): Promise<void> => {
    if (!revoke) {return}
    const res = await fetch(`/api/admin/posts/names/${encodeURIComponent(revoke.id)}`, {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason }),
    })
    const body = (await res.json().catch(() => ({}))) as { message?: string; error?: string }
    if (!res.ok) {setError(body.error ?? 'Revoking failed'); return}
    setMessage(body.message ?? 'Revoked')
    setRevoke(null)
    void load()
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-lg font-semibold text-white">Approved to name</h1>
        <p className="text-sm text-slate-400">Add someone only after they agreed to be named. A post naming anyone else is refused, even when the name is in your notes.</p>
      </div>
      {error && <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">{error}</p>}
      {message && <p className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200">{message}</p>}

      {isSuperAdmin && (
        <Card title="Add a name">
          <div className="grid gap-3 md:grid-cols-2">
            <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })} className={selectClass} aria-label="Kind">
              {KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
            </select>
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Name as written in posts" className={inputClass} />
            <input value={form.aliases} onChange={(e) => setForm({ ...form, aliases: e.target.value })} placeholder="Other forms, comma separated (short name, domain)" className={inputClass} />
            <input value={form.scope_note} onChange={(e) => setForm({ ...form, scope_note: e.target.value })} placeholder="What they agreed to (e.g. the campaign, not the rate)" className={inputClass} />
          </div>
          <button disabled={busy || form.name.trim().length < 2} onClick={() => void add()} className={`${buttonClass} mt-3`}>Approve name</button>
        </Card>
      )}

      <Card title={`${rows.filter((r) => !r.revoked_at).length} approved`}>
        {rows.length === 0 ? <p className="text-sm text-slate-500">Nobody yet. Until someone is added, posts name no creator or brand.</p> : (
          <ul className="space-y-2">
            {rows.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2 text-sm last:border-0">
                <div className={r.revoked_at ? 'text-slate-500 line-through' : 'text-slate-200'}>
                  <span className="font-medium">{r.name}</span>
                  <span className="ml-2 text-xs text-slate-500">{r.kind}{r.aliases.length ? ` · also ${r.aliases.join(', ')}` : ''}{r.scope_note ? ` · ${r.scope_note}` : ''} · {r.approved_at.slice(0, 10)}</span>
                  {r.revoked_at && <span className="ml-2 text-xs no-underline">revoked {r.revoked_at.slice(0, 10)}</span>}
                </div>
                {isSuperAdmin && !r.revoked_at && <button onClick={() => setRevoke(r)} className={ghostButtonClass}>Revoke</button>}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {revoke && (
        <ReasonDialog
          title={`Revoke ${revoke.name}?`}
          description="Drafts naming them are refused from now on. Posts already live stay: remove those on LinkedIn yourself."
          confirmLabel="Revoke"
          danger
          onConfirm={(reason) => doRevoke(reason)}
          onClose={() => setRevoke(null)}
        />
      )}
    </div>
  )
}
