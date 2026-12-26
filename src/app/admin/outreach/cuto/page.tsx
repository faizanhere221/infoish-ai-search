'use client'

import { useCallback, useEffect, useState } from 'react'
import { Check, RefreshCw, X } from 'lucide-react'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { readJson, useOutreach } from '@/components/admin/outreach/OutreachContext'
import { buttonClass, Card, ghostButtonClass, inputClass } from '@/components/admin/outreach/ui'

interface Day {
  date: string
  fetched_at: string | null
  fetch_ok: boolean | null
  reported_at: string | null
  delivery: { status: string; confirmed: boolean; in_window: boolean; delivered_at: string | null; channel: string | null; detail: string }
  checks_pass: boolean | null
  pass: boolean | null
  quiet: boolean | null
  checks: { key: string; ok: boolean; detail: string }[]
  suggested_reorder: { ids: string[]; reason: string } | null
}

interface StatusResponse {
  today: string
  days: Day[]
  streak: number
  streak_dates: string[]
  quiet_skipped: string[]
  streak_needed: number
  deadline_pkt: string
  window: { fetch_from: string; deliver_from: string; deliver_by: string }
  can_hand_over: boolean
  handover: { on: boolean; at: string | null; by: string | null }
  today_fetch: Day | null
}

const CHECK_LABELS: Record<string, string> = {
  accuracy: 'Accuracy', omissions: 'Nothing left out', ranking: 'Ranking', stale_data: 'Stale data', delivery: 'On time',
}

const DELIVERY_LABELS: Record<string, string> = {
  confirmed: 'Confirmed', no_report: 'Not confirmed', no_fetch: 'Report without a fetch', fetch_failed: 'Fetch failed', stale: 'Stale packet', late: 'After 21:15',
}

const pkt = (iso: string | null) => iso
  ? new Date(Date.parse(iso) + 5 * 3_600_000).toISOString().slice(11, 16) + ' PKT'
  : 'none'

// /admin/outreach/cuto (admins; the handover button is super admins only).
// Cuto's daily briefing next to the backend's facts: one row per day, the
// five checks, the streak, and the switch that hands the briefing over.
export default function CutoPage() {
  useDocumentTitle('Cuto briefing')
  const { me, toast } = useOutreach()
  const [data, setData] = useState<StatusResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [readConfirmed, setReadConfirmed] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetch('/api/admin/outreach/briefing/cuto/status')
    const body = await readJson<StatusResponse>(res)
    setLoading(false)
    if (!res.ok) {
      toast('error', body.error ?? 'Failed to load the Cuto status')
      return
    }
    setData(body)
  }, [toast])

  useEffect(() => { if (me?.is_admin) {void load()} }, [load, me])

  if (me && !me.is_admin) {return <p className="text-sm text-slate-400">Only admins see the Cuto briefing.</p>}

  const switchHandover = async (on: boolean) => {
    setSaving(true)
    const res = await fetch('/api/admin/outreach/briefing/handover', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(on ? { on, reason, read_confirmed: readConfirmed } : { on, reason }),
    })
    const body = await readJson<{ message?: string }>(res)
    setSaving(false)
    if (!res.ok) {
      toast('error', body.error ?? 'Could not change the handover')
      return
    }
    toast('success', body.message ?? 'Saved')
    setReason('')
    setReadConfirmed(false)
    void load()
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold text-white">Cuto briefing</h1>
        <button onClick={() => void load()} className={ghostButtonClass} aria-label="Refresh">
          <RefreshCw className="h-4 w-4" />
        </button>
      </div>

      {loading && !data ? <p className="text-sm text-slate-500">Loading…</p> : data && (
        <>
          <Card title="Handover">
            <div className="space-y-3 text-sm text-slate-300">
              <p>
                {data.handover.on
                  ? `Cuto sends the daily briefing since ${data.handover.at?.slice(0, 10) ?? 'a past date'}. The backend sends alerts, and the full briefing by email when Cuto has not confirmed delivery by ${data.deadline_pkt} PKT.`
                  : `The backend sends the daily briefing. Cuto takes over after ${data.streak_needed} matching days in a row and a super admin clicks the button below. A day matches when the checks pass, Cuto fetched at ${data.window.fetch_from} or later and posted the briefing between ${data.window.deliver_from} and ${data.window.deliver_by} PKT, and the day is not quiet.`}
              </p>
              <p>
                Streak: <span className="font-semibold text-white">{data.streak}</span> of {data.streak_needed} days{data.streak_dates.length ? ` (${data.streak_dates.join(', ')})` : ''}.
                {data.quiet_skipped.length > 0 && ` Quiet days skipped: ${data.quiet_skipped.join(', ')}.`}
                {' '}Today&apos;s fetch: {data.today_fetch?.fetched_at ? `${pkt(data.today_fetch.fetched_at)}${data.today_fetch.fetch_ok ? '' : ' (failed)'}` : 'none yet'}.
                {' '}Delivery: {data.today_fetch ? (DELIVERY_LABELS[data.today_fetch.delivery.status] ?? data.today_fetch.delivery.status) : 'not confirmed'}.
              </p>
              {me?.is_super_admin && !data.handover.on && data.can_hand_over && (
                <label className="flex items-start gap-2 text-sm text-slate-300">
                  <input type="checkbox" checked={readConfirmed} onChange={(e) => setReadConfirmed(e.target.checked)} className="mt-0.5" />
                  <span>I have read Cuto&apos;s actual briefing text in Muse for {data.streak_dates.join(', ')}.</span>
                </label>
              )}
              {me?.is_super_admin && (
                <div className="flex flex-wrap items-center gap-2">
                  <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason" className={`${inputClass} max-w-sm`} aria-label="Reason" />
                  {data.handover.on ? (
                    <button disabled={saving || reason.trim().length < 3} onClick={() => void switchHandover(false)} className={ghostButtonClass}>
                      Give the briefing back to the backend
                    </button>
                  ) : (
                    <button disabled={saving || !data.can_hand_over || !readConfirmed || reason.trim().length < 3} onClick={() => void switchHandover(true)} className={buttonClass}>
                      Hand the briefing to Cuto
                    </button>
                  )}
                  {!data.handover.on && !data.can_hand_over && <span className="text-xs text-slate-500">Needs {data.streak_needed} matching days in a row.</span>}
                </div>
              )}
            </div>
          </Card>

          <Card title="Last 14 days">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs uppercase text-slate-500">
                  <tr>
                    <th className="py-2 pr-4">Day</th>
                    <th className="py-2 pr-4">Fetched</th>
                    <th className="py-2 pr-4">Delivery</th>
                    <th className="py-2 pr-4">Result</th>
                    <th className="py-2">Checks</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800 text-slate-300">
                  {data.days.map((d) => (
                    <tr key={d.date}>
                      <td className="py-2 pr-4 whitespace-nowrap">{d.date}</td>
                      <td className="py-2 pr-4 whitespace-nowrap">{d.fetched_at ? `${pkt(d.fetched_at)}${d.fetch_ok ? '' : ' (failed)'}` : 'none'}</td>
                      <td className="py-2 pr-4">
                        <span className={d.delivery.confirmed ? 'text-emerald-400' : 'text-amber-400'}>{DELIVERY_LABELS[d.delivery.status] ?? d.delivery.status}</span>
                        <span className="block text-xs text-slate-500">{d.delivery.detail}</span>
                      </td>
                      <td className="py-2 pr-4">
                        {d.pass === null ? <span className="text-slate-500">No report</span>
                          : d.pass && d.quiet ? <span className="text-slate-400">Quiet day (not counted)</span>
                            : d.pass ? <span className="text-emerald-400">Matches</span>
                              : d.checks_pass && d.delivery.confirmed ? <span className="text-amber-400">Checks pass, outside the window</span>
                                : d.checks_pass ? <span className="text-amber-400">Checks pass, delivery not confirmed</span>
                                  : <span className="text-red-400">Does not match</span>}
                        {d.suggested_reorder && (
                          <span className="mt-1 block text-xs text-slate-400">
                            Cuto suggests: {d.suggested_reorder.ids.join(', ')}. {d.suggested_reorder.reason}
                          </span>
                        )}
                      </td>
                      <td className="py-2">
                        <ul className="space-y-0.5">
                          {d.checks.map((c) => (
                            <li key={c.key} className="flex items-start gap-1.5 text-xs">
                              {c.ok ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" /> : <X className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-400" />}
                              <span><span className="text-slate-400">{CHECK_LABELS[c.key] ?? c.key}:</span> {c.detail}</span>
                            </li>
                          ))}
                        </ul>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}
    </div>
  )
}
