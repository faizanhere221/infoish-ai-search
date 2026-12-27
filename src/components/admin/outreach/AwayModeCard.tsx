'use client'

import { useCallback, useEffect, useState } from 'react'
import { Loader2, Plane } from 'lucide-react'
import { FIRST_TOUCH_MAX_DAYS, pktLabel, type AwaySetting, type AwayStatus, type AwayTriage } from '@/lib/away/rules'
import { readJson, useOutreach } from '@/components/admin/outreach/OutreachContext'
import { buttonClass, Card, ghostButtonClass, inputClass, selectClass } from '@/components/admin/outreach/ui'

interface AwayResponse {
  status: AwayStatus
  away: AwaySetting | null
  first_touch_allowed: boolean
  pauses: string[]
  continues: string[]
  sql_guard: boolean
  triage: AwayTriage | null
}

// Away mode on the Approvals page (src/lib/away). Admins see the status;
// super admins set a period, end it early or remove one not started yet.
export function AwayModeCard() {
  const { me, toast } = useOutreach()
  const [data, setData] = useState<AwayResponse | null>(null)
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [firstTouch, setFirstTouch] = useState(0)
  const [note, setNote] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/outreach/away')
    const body = await readJson<AwayResponse>(res)
    if (res.ok) {setData(body)}
  }, [])
  useEffect(() => { void load() }, [load])

  const post = async (body: Record<string, unknown>) => {
    setBusy(true)
    setErrors({})
    const res = await fetch('/api/admin/outreach/away', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const out = await readJson<{ message: string; fields?: Record<string, string> }>(res)
    setBusy(false)
    if (!res.ok) {
      if (out.fields) {setErrors(out.fields)}
      toast('error', out.error ?? 'Failed')
      return
    }
    toast('success', out.message)
    await load()
  }

  if (!data) {return null}
  const s = data.away
  const superAdmin = !!me?.is_super_admin
  const toIso = (v: string) => (v ? new Date(v).toISOString() : '')

  return (
    <Card title={<span className="inline-flex items-center gap-2"><Plane className="h-4 w-4" /> Away mode</span>}>
      <div className="space-y-3 text-sm text-slate-300">
        {data.status === 'active' && s && (
          <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-amber-200">
            On until {pktLabel(s.end_at)} PKT{s.note ? ` (${s.note})` : ''}. Paused: {data.pauses.join(', ')}.
            {' '}First-touch sending {data.first_touch_allowed ? `runs for the first ${s.first_touch_days} day${s.first_touch_days === 1 ? '' : 's'}` : 'is paused'}.
          </p>
        )}
        {data.status === 'scheduled' && s && <p>Starts {pktLabel(s.start_at)} PKT, ends {pktLabel(s.end_at)} PKT{s.note ? ` (${s.note})` : ''}.</p>}
        {data.status === 'returned' && s && (
          <div className="space-y-1">
            <p>Back from away mode ({pktLabel(s.start_at)} to {pktLabel(s.end_at)} PKT). Work runs inside the normal caps; nothing catches up in a burst.</p>
            {data.triage && (
              <p className="text-slate-400">
                {data.triage.pending} waiting, {data.triage.added_while_away} added while away, {data.triage.expired_while_away} closed by rule
                {data.triage.shadow_while_away ? `, ${data.triage.shadow_while_away} SEO items saved as shadow` : ''}.
                {data.triage.by_type.length ? ` By type: ${data.triage.by_type.slice(0, 6).map((b) => `${b.type.replace(/_/g, ' ')} ${b.count}`).join(', ')}.` : ''}
              </p>
            )}
          </div>
        )}
        {data.status === 'off' && <p className="text-slate-400">Off. While away, agents keep reading mail, logging opt-outs and sending alerts; publishing, Tier 1 changes and new seeds wait for you.</p>}
        <p className="text-xs text-slate-500">Still running while away: {data.continues.join(', ')}.{data.sql_guard ? '' : ' The database guard comes with supabase/seo_away_mode_migration.sql; the app checks it already.'}</p>

        {superAdmin && data.status === 'active' && (
          <button onClick={() => void post({ action: 'end' })} disabled={busy} className={ghostButtonClass}>{busy && <Loader2 className="h-4 w-4 animate-spin" />} End now</button>
        )}
        {superAdmin && data.status === 'scheduled' && (
          <button onClick={() => void post({ action: 'cancel' })} disabled={busy} className={ghostButtonClass}>Remove this period</button>
        )}
        {superAdmin && data.status !== 'active' && data.status !== 'scheduled' && (
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="space-y-1"><span className="text-xs text-slate-400">Start (your time)</span>
              <input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} className={inputClass} />
              {errors.start_at && <span className="text-xs text-red-400">{errors.start_at}</span>}
            </label>
            <label className="space-y-1"><span className="text-xs text-slate-400">End (your time)</span>
              <input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} className={inputClass} />
              {errors.end_at && <span className="text-xs text-red-400">{errors.end_at}</span>}
            </label>
            <label className="space-y-1"><span className="text-xs text-slate-400">First-touch sending while away</span>
              <select value={firstTouch} onChange={(e) => setFirstTouch(Number(e.target.value))} className={`${selectClass} w-full`}>
                <option value={0}>Pause from the start</option>
                {Array.from({ length: FIRST_TOUCH_MAX_DAYS }, (_, i) => i + 1).map((d) => <option key={d} value={d}>Run for the first {d} day{d === 1 ? '' : 's'}</option>)}
              </select>
            </label>
            <label className="space-y-1"><span className="text-xs text-slate-400">Note (optional)</span>
              <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} className={inputClass} placeholder="Travel, holiday..." />
            </label>
            <div className="sm:col-span-2">
              <button onClick={() => void post({ action: 'set', start_at: toIso(start), end_at: toIso(end), first_touch_days: firstTouch, note: note || null })}
                disabled={busy || !start || !end} className={buttonClass}>
                {busy && <Loader2 className="h-4 w-4 animate-spin" />} Set away mode
              </button>
            </div>
          </div>
        )}
      </div>
    </Card>
  )
}
