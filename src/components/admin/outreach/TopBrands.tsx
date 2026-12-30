'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { Loader2, Upload } from 'lucide-react'
import { SIGNAL_LISTS, SIGNALS_PER_REQUEST, TOP_DEFAULT, type SignalReason, type TopView } from '@/lib/outreach/brand-signals'
import { parseCsv } from '@/lib/outreach/rules'
import { readJson, useOutreach } from '@/components/admin/outreach/OutreachContext'
import { buttonClass, Card, ExternalLink, ghostButtonClass, inputClass, selectClass } from '@/components/admin/outreach/ui'
import { cn } from '@/lib/utils'

interface TopRow {
  lead_id: string
  company: string | null
  domain: string | null
  list: string | null
  country: string | null
  owner_name: string | null
  score: number
  latest_on: string
  work_contacts: number
  personal_contacts: number
  reasons: SignalReason[]
  added_by_cuto?: boolean
}

interface TopData { ready_total: number; needs_contacts_total: number; items: TopRow[] }

const VIEWS: { id: TopView; label: string }[] = [
  { id: 'ready', label: 'Ready' },
  { id: 'needs_contacts', label: 'Needs contacts' },
  { id: 'all', label: 'All' },
]

// Columns the signals paste reads. lead_id or domain finds the brand; the
// detail columns apply to their kind only.
const PASTE_COLUMNS = ['lead_id', 'domain', 'kind', 'source_url', 'seen_on', 'event_on', 'evidence', 'round', 'amount', 'product', 'batch', 'category', 'competitor_of'] as const
const DETAIL_COLUMNS = ['round', 'amount', 'product', 'batch', 'category', 'competitor_of']

export function TopBrands() {
  const { me, toast, version, bump } = useOutreach()
  const [view, setView] = useState<TopView>('ready')
  const [list, setList] = useState('')
  const [limit, setLimit] = useState(TOP_DEFAULT)
  const [data, setData] = useState<TopData | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setError(null)
    const qs = new URLSearchParams({ view, limit: String(limit), ...(list ? { list } : {}) })
    const res = await fetch(`/api/admin/outreach/brands/top?${qs}`)
    const d = await readJson<TopData>(res)
    if (!res.ok) {setError(d.error ?? 'Could not load'); setData(null); return}
    setData(d)
  }, [view, list, limit])
  useEffect(() => { void load() }, [load, version])

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {VIEWS.map((v) => (
          <button key={v.id} onClick={() => setView(v.id)}
            className={cn('rounded-lg px-3 py-1.5 text-sm', view === v.id ? 'bg-violet-600 text-white' : 'border border-slate-700 text-slate-300 hover:bg-slate-800')}>
            {v.label}{data && v.id === 'ready' ? ` (${data.ready_total})` : data && v.id === 'needs_contacts' ? ` (${data.needs_contacts_total})` : ''}
          </button>
        ))}
        <select value={list} onChange={(e) => setList(e.target.value)} className={selectClass} aria-label="List">
          <option value="">Every list</option>
          {SIGNAL_LISTS.map((l) => <option key={l} value={l}>{l}</option>)}
        </select>
        <select value={limit} onChange={(e) => setLimit(Number(e.target.value))} className={selectClass} aria-label="How many">
          {[30, 50, 100].map((n) => <option key={n} value={n}>Top {n}</option>)}
        </select>
      </div>
      <p className="text-xs text-slate-500">
        Brands still at Found, scored only from signals with a public source: sponsors creators (a recorded sighting) 40, competitor of a brand we work with 25, recent funding 20, AI / SaaS fit 15, YC 10.
        Ready = at least one Found contact with a work email. Personal email domains never count.
      </p>
      {error && <p className="text-sm text-red-300">{error}</p>}
      {!data && !error && <p className="text-sm text-slate-500">Loading…</p>}
      {data && data.items.length === 0 && <p className="text-sm text-slate-500">No brands here yet. Add signals with their sources on a brand, or paste them below.</p>}
      {data && data.items.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-slate-800">
          <table className="w-full text-sm">
            <thead className="bg-slate-900 text-left text-xs text-slate-400">
              <tr>
                <th className="px-3 py-2">#</th><th className="px-3 py-2">Brand</th><th className="px-3 py-2">Score</th>
                <th className="px-3 py-2">Why (with sources)</th><th className="px-3 py-2">Contacts</th><th className="px-3 py-2">Owner</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {data.items.map((b, i) => (
                <tr key={b.lead_id} className="align-top">
                  <td className="px-3 py-2 text-slate-500">{i + 1}</td>
                  <td className="px-3 py-2">
                    <Link href={`/admin/outreach/brands?owner=&q=${encodeURIComponent(b.lead_id)}`} className="font-medium text-white hover:underline">{b.company ?? b.domain ?? b.lead_id}</Link>
                    {b.added_by_cuto && <span className="ml-1.5 rounded bg-violet-500/15 px-1.5 py-0.5 text-[11px] text-violet-300" title="Cuto added this brand from a sighting it checked">Added by Cuto</span>}
                    <div className="text-xs text-slate-500">{b.lead_id}{b.domain ? ` · ${b.domain}` : ''}{b.list ? ` · ${b.list}` : ''}</div>
                  </td>
                  <td className="px-3 py-2 font-semibold text-emerald-300">{b.score}</td>
                  <td className="px-3 py-2">
                    <ul className="space-y-0.5 text-xs text-slate-300">
                      {b.reasons.filter((r) => r.points > 0).map((r) => (
                        <li key={r.kind}>{r.text} <ExternalLink href={r.source_url} className="text-violet-300 hover:underline">source</ExternalLink></li>
                      ))}
                    </ul>
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-400">
                    {b.work_contacts} work{b.personal_contacts > 0 ? `, ${b.personal_contacts} personal (skipped)` : ''}
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-400">{b.owner_name ?? 'Unassigned'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {me?.is_admin && <SignalsPaste onDone={() => { void load(); bump() }} toast={toast} />}
    </div>
  )
}

function SignalsPaste({ onDone, toast }: { onDone: () => void; toast: (kind: 'success' | 'error' | 'warn', message: string) => void }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [report, setReport] = useState<string[]>([])

  const submit = async () => {
    const rows = parseCsv(text.trim())
    if (rows.length < 2) {toast('error', 'Paste a header line and at least one row'); return}
    const header = rows[0].map((h) => h.trim().toLowerCase())
    if (!header.includes('kind') || !header.includes('source_url') || (!header.includes('lead_id') && !header.includes('domain'))) {
      toast('error', 'The header needs kind, source_url and lead_id or domain'); return
    }
    const signals = rows.slice(1).filter((r) => r.some((c) => c.trim())).map((r) => {
      const get = (c: string) => (header.indexOf(c) >= 0 ? (r[header.indexOf(c)] ?? '').trim() : '')
      const detail = Object.fromEntries(DETAIL_COLUMNS.map((c) => [c, get(c)]).filter(([, v]) => v))
      return {
        lead_id: get('lead_id') || undefined, domain: get('domain') || undefined, kind: get('kind'), source_url: get('source_url'),
        seen_on: get('seen_on'), event_on: get('event_on') || null, evidence: get('evidence'), detail,
      }
    })
    setBusy(true)
    const lines: string[] = []
    let added = 0
    for (let i = 0; i < signals.length; i += SIGNALS_PER_REQUEST) {
      const res = await fetch('/api/admin/outreach/signals', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ signals: signals.slice(i, i + SIGNALS_PER_REQUEST) }),
      })
      const d = await readJson<{ results?: { row: number; ok: boolean; duplicate?: boolean; error?: string }[] }>(res)
      if (!res.ok) {lines.push(`Rows ${i + 2} on: ${d.error ?? 'failed'}`); break}
      for (const r of d.results ?? []) {
        if (r.ok && !r.duplicate) {added += 1}
        else if (!r.ok) {lines.push(`Row ${i + r.row + 2}: ${r.error ?? 'skipped'}`)}
      }
    }
    setBusy(false)
    setReport(lines)
    toast(lines.length ? 'warn' : 'success', `${added} signals added${lines.length ? `, ${lines.length} skipped` : ''}`)
    onDone()
  }

  return (
    <Card title="Paste signals (admins)">
      <p className="mb-2 text-xs text-slate-400">
        CSV with a header: {PASTE_COLUMNS.join(', ')}. Every row needs a public https source and the date you read it. Brands not in the CRM are skipped.
        Sponsors creators comes only from a sighting, added on the brand.
      </p>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={5} className={inputClass + ' font-mono text-xs'}
        placeholder={'domain,kind,source_url,seen_on,evidence,batch\nexample.com,yc,https://www.ycombinator.com/companies/example,2026-12-30,Listed in the YC directory,W24'} />
      <div className="mt-2 flex gap-2">
        <button onClick={() => void submit()} disabled={busy || !text.trim()} className={buttonClass}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />} Add signals
        </button>
        {report.length > 0 && <button onClick={() => setReport([])} className={ghostButtonClass}>Clear report</button>}
      </div>
      {report.length > 0 && <ul className="mt-2 max-h-48 space-y-0.5 overflow-y-auto text-xs text-amber-300">{report.map((l) => <li key={l}>{l}</li>)}</ul>}
    </Card>
  )
}
