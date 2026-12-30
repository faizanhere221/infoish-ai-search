'use client'

import { useCallback, useEffect, useState } from 'react'
import { Search } from 'lucide-react'
import { readJson, useOutreach } from '@/components/admin/outreach/OutreachContext'
import { ghostButtonClass } from '@/components/admin/outreach/ui'

interface RequestRow { id: string; brief_id: string | null; needed: number; found: number; status: string }

// The brief's creator request (schema 30): what Cuto looks for, shown in its
// packet. Admins open one from the brief (its platforms, niches and markets);
// it fills by itself when enough candidates pass the check.
export function CreatorRequestControl({ leadId, briefId, missing, compact }: { leadId: string; briefId: string; missing?: number; compact?: boolean }) {
  const { me, toast } = useOutreach()
  const [req, setReq] = useState<RequestRow | null | undefined>(undefined)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch(`/api/admin/outreach/discovery/requests?status=all&brand=${encodeURIComponent(leadId)}`)
    if (!res.ok) {setReq(undefined); return}
    const d = await readJson<{ requests: RequestRow[] }>(res)
    setReq((d.requests ?? []).find((r) => r.brief_id === briefId && r.status !== 'closed') ?? null)
  }, [leadId, briefId])
  useEffect(() => { void load() }, [load])

  if (req === undefined) {return null}
  if (req) {
    return (
      <p className="text-xs text-slate-400">
        <Search className="mr-1 inline h-3 w-3" />
        Creator request: {req.found} of {req.needed} found{req.status === 'filled' ? ' (filled)' : ', Cuto is looking'}.
      </p>
    )
  }
  if (!me?.is_admin) {return null}
  const ask = async () => {
    setBusy(true)
    const res = await fetch('/api/admin/outreach/discovery/requests', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ brand_lead_id: leadId, brief_id: briefId, from_brief: true, missing }),
    })
    const d = await readJson<{ message?: string }>(res)
    setBusy(false)
    if (!res.ok) {toast('error', d.error ?? 'Not saved'); return}
    toast('success', d.message ?? 'Saved')
    await load()
  }
  return (
    <button onClick={() => void ask()} disabled={busy} className={ghostButtonClass + (compact ? ' px-2 py-0.5 text-xs' : ' px-2 py-1 text-xs')}
      title="Cuto gets the brief's platforms, niches and markets in its packet and suggests creators for the Check queue.">
      <Search className="h-3.5 w-3.5" /> Ask Cuto for {missing ? `${missing} more creator${missing === 1 ? '' : 's'}` : 'creators'}
    </button>
  )
}
