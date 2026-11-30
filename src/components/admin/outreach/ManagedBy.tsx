'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { AlertTriangle, Loader2, X } from 'lucide-react'
import { PARTNER_TYPE_LABELS, type PartnerType } from '@/lib/outreach/rules'
import type { CreatorManager, OutreachLeadRow, OutreachPartnerRow } from '@/lib/outreach/types'
import { readJson, useOutreach } from '@/components/admin/outreach/OutreachContext'
import { inputClass } from '@/components/admin/outreach/ui'

// Search box that lists matching rows as you type (debounced) and hands back
// the one picked. Used for partners (from a creator) and creators (from a
// partner). The server scopes results: members only see their own.
export function SearchPicker<T>({ placeholder, search, label, onPick, disabled }: {
  placeholder: string
  search: (q: string) => Promise<T[]>
  label: (row: T) => { id: string; text: string }
  onPick: (row: T) => void | Promise<void>
  disabled?: boolean
}) {
  const [q, setQ] = useState('')
  const [rows, setRows] = useState<T[]>([])
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (q.trim().length < 2) {
      setRows([])
      return
    }
    const t = setTimeout(async () => {
      setBusy(true)
      setRows(await search(q.trim()))
      setBusy(false)
    }, 300)
    return () => clearTimeout(t)
  }, [q, search])
  return (
    <div className="relative">
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} disabled={disabled} className={inputClass} />
      {busy && <Loader2 className="absolute right-2 top-2.5 h-4 w-4 animate-spin text-slate-500" />}
      {rows.length > 0 && (
        <ul className="absolute z-10 mt-1 max-h-56 w-full overflow-y-auto rounded-lg border border-slate-700 bg-slate-800 py-1 text-sm shadow-xl">
          {rows.map((r) => {
            const { id, text } = label(r)
            return (
              <li key={id}>
                <button type="button" className="w-full px-3 py-1.5 text-left text-slate-200 hover:bg-slate-700"
                  onClick={async () => { await onPick(r); setQ(''); setRows([]) }}>
                  <span className="font-mono text-xs text-slate-500">{id}</span> {text}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

export async function searchPartners(q: string): Promise<OutreachPartnerRow[]> {
  const res = await fetch(`/api/admin/outreach/partners?q=${encodeURIComponent(q)}&limit=10`)
  const data = await readJson<{ partners: OutreachPartnerRow[] }>(res)
  return res.ok ? data.partners : []
}

export async function searchCreators(q: string): Promise<OutreachLeadRow[]> {
  const res = await fetch(`/api/admin/outreach/leads/creators?q=${encodeURIComponent(q)}&limit=10`)
  const data = await readJson<{ leads: OutreachLeadRow[] }>(res)
  return res.ok ? data.leads : []
}

// "Managed by" on a creator lead: the partners linked to it. A member sees
// a partner they don't own by name and owner only, with a note to check
// with that owner before contacting. Link / unlink partners you can reach.
export function ManagedBy({ leadId }: { leadId: string }) {
  const { toast, bump } = useOutreach()
  const [state, setState] = useState<{ managers: CreatorManager[]; note: string | null; available: boolean } | null>(null)

  const load = useCallback(async () => {
    const res = await fetch(`/api/admin/outreach/leads/creators/${encodeURIComponent(leadId)}/managers`)
    const data = await readJson<{ managers: CreatorManager[]; note: string | null; available: boolean }>(res)
    if (res.ok) {setState(data)}
  }, [leadId])
  useEffect(() => { void load() }, [load])

  const setLink = async (partnerId: string, link: boolean) => {
    const res = await fetch(`/api/admin/outreach/partners/${encodeURIComponent(partnerId)}/creators`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lead_id: leadId, link }),
    })
    const data = await readJson<{ message: string }>(res)
    if (!res.ok) {
      toast('error', data.error ?? 'Failed to update')
      return
    }
    toast('success', data.message)
    await load()
    bump()
  }

  if (!state?.available) {return null}
  return (
    <div className="rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-3">
      <h3 className="mb-2 text-sm font-semibold text-white">Managed by</h3>
      {state.note && (
        <div className="mb-2 flex items-start gap-2 rounded-lg border border-amber-800 bg-amber-950/50 px-3 py-2 text-sm text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
          <span>{state.note}</span>
        </div>
      )}
      {state.managers.length === 0 ? (
        <p className="mb-2 text-xs text-slate-500">No partner set. Link the agency or manager who represents this creator.</p>
      ) : (
        <ul className="mb-2 space-y-1 text-sm">
          {state.managers.map((m) => (
            <li key={m.partner_id} className="flex items-center gap-2">
              {m.owned_by_me ? (
                <Link href={`/admin/outreach/partners?q=${encodeURIComponent(m.partner_id)}&open=${encodeURIComponent(m.partner_id)}`} className="text-violet-300 hover:underline">
                  {m.name}{m.company ? ` (${m.company})` : ''}
                </Link>
              ) : (
                <span className="text-slate-200">{m.name}</span>
              )}
              <span className="text-xs text-slate-500">
                {PARTNER_TYPE_LABELS[m.type as PartnerType] ?? m.type}{m.owner_name ? ` · owner ${m.owner_name}` : ''}
              </span>
              {m.owned_by_me && (
                <button type="button" onClick={() => void setLink(m.partner_id, false)} className="ml-auto text-slate-500 hover:text-red-300" title="Remove link" aria-label={`Remove ${m.name}`}>
                  <X className="h-4 w-4" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <SearchPicker<OutreachPartnerRow>
        placeholder="Set manager: search your partners by name, company or P-id"
        search={searchPartners}
        label={(p) => ({ id: p.partner_id, text: `${p.name}${p.company ? ` (${p.company})` : ''}` })}
        onPick={(p) => setLink(p.partner_id, true)}
      />
    </div>
  )
}
