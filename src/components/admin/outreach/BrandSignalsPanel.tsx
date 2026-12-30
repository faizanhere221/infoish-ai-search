'use client'

import { useCallback, useEffect, useState } from 'react'
import { Loader2, Plus, Radar, Trash2 } from 'lucide-react'
import {
  EVIDENCE_LABELS, EVIDENCE_MAX, EVIDENCE_TYPES, FIT_CATEGORIES, FIT_CATEGORY_LABELS, MANUAL_SIGNAL_KINDS, SIGNAL_KIND_LABELS,
  validateSighting, validateSignal, type SignalReason, type SignalRow,
} from '@/lib/outreach/brand-signals'
import { karachiToday } from '@/lib/outreach/rules'
import { readJson, useOutreach } from '@/components/admin/outreach/OutreachContext'
import { buttonClass, ExternalLink, ghostButtonClass, inputClass, selectClass } from '@/components/admin/outreach/ui'

interface Sighting {
  id: string
  creator_lead_id: string
  creator_name: string | null
  content_url: string
  seen_on: string
  evidence_type: keyof typeof EVIDENCE_LABELS
  evidence_note: string | null
  verified_via: 'person' | 'cuto'
}

interface Evidence {
  signals: SignalRow[]
  sightings: Sighting[]
  score: number
  reasons: SignalReason[]
  added_by_cuto?: boolean
}

const VIA: Record<string, string> = { person: 'by a person', cuto: 'by Cuto', backfill: 'from the import', agent: 'by an agent' }

// Signals and sightings of one brand lead (schema 25): what makes it worth
// emailing, each with its source. Admins add and remove; members read.
export function BrandSignalsPanel({ leadId, company }: { leadId: string; company: string | null }) {
  const { me, toast, bump } = useOutreach()
  const isAdmin = !!me?.is_admin
  const [data, setData] = useState<Evidence | null>(null)
  const [missing, setMissing] = useState(false)
  const [mode, setMode] = useState<'none' | 'signal' | 'sighting'>('none')
  const base = `/api/admin/outreach/leads/brands/${encodeURIComponent(leadId)}/signals`

  const load = useCallback(async () => {
    const res = await fetch(base)
    if (res.status === 409) {setMissing(true); return}
    if (!res.ok) {return}
    setData(await readJson<Evidence>(res))
  }, [base])
  useEffect(() => { void load() }, [load])

  if (missing) {return null}
  if (!data) {return <p className="text-xs text-slate-500">Loading signals…</p>}

  const remove = async (url: string, label: string) => {
    const res = await fetch(url, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) })
    const d = await readJson<{ message?: string }>(res)
    if (!res.ok) {toast('error', d.error ?? 'Remove failed'); return}
    toast('success', d.message ?? `${label} removed`)
    await load()
    bump()
  }

  const done = async () => {
    setMode('none')
    await load()
    bump()
  }

  const nonSighting = data.signals.filter((s) => s.kind !== 'sponsors_creators')
  return (
    <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/40 p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 font-medium text-white"><Radar className="h-4 w-4 text-violet-400" /> Signals: score {data.score}
          {data.added_by_cuto && <span className="rounded bg-violet-500/15 px-1.5 py-0.5 text-[11px] font-normal text-violet-300" title="Cuto added this brand from a sighting it checked">Added by Cuto</span>}
        </p>
        {isAdmin && mode === 'none' && (
          <div className="flex gap-2">
            <button onClick={() => setMode('signal')} className={ghostButtonClass + ' px-2 py-1 text-xs'}><Plus className="h-3.5 w-3.5" /> Signal</button>
            <button onClick={() => setMode('sighting')} className={ghostButtonClass + ' px-2 py-1 text-xs'}><Plus className="h-3.5 w-3.5" /> Sighting</button>
          </div>
        )}
      </div>
      {data.reasons.length === 0 && <p className="text-xs text-slate-500">No signals yet. Each one needs a public source and the date you read it.</p>}
      {data.reasons.length > 0 && (
        <ul className="space-y-1 text-xs text-slate-300">
          {data.reasons.map((r) => (
            <li key={r.kind}>
              <span className={r.points > 0 ? 'text-emerald-300' : 'text-slate-500'}>+{r.points}</span> {r.text}{' '}
              <ExternalLink href={r.source_url} className="text-violet-300 hover:underline">source</ExternalLink>
            </li>
          ))}
        </ul>
      )}

      {nonSighting.length > 0 && (
        <details className="text-xs text-slate-400">
          <summary className="cursor-pointer">{nonSighting.length} signal{nonSighting.length === 1 ? '' : 's'}</summary>
          <ul className="mt-1 space-y-1">
            {nonSighting.map((s) => (
              <li key={s.id} className="flex items-start justify-between gap-2">
                <span>
                  {SIGNAL_KIND_LABELS[s.kind]}: {s.evidence} ({s.event_on ? `${s.event_on}, ` : ''}read {s.seen_on} {VIA[s.added_via] ?? ''}){' '}
                  <ExternalLink href={s.source_url} className="text-violet-300 hover:underline">source</ExternalLink>
                </span>
                {isAdmin && (
                  <button onClick={() => void remove(`${base}/${encodeURIComponent(s.id)}`, 'Signal')} className="text-slate-500 hover:text-red-300" aria-label="Remove signal">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}

      {data.sightings.length > 0 && (
        <details className="text-xs text-slate-400">
          <summary className="cursor-pointer">{data.sightings.length} sighting{data.sightings.length === 1 ? '' : 's'} (internal: never name these creators to another brand)</summary>
          <ul className="mt-1 space-y-1">
            {data.sightings.map((s) => (
              <li key={s.id} className="flex items-start justify-between gap-2">
                <span>
                  {s.creator_name ?? s.creator_lead_id} ({s.creator_lead_id}), {EVIDENCE_LABELS[s.evidence_type] ?? s.evidence_type}, seen {s.seen_on} {VIA[s.verified_via] ?? ''}{s.evidence_note ? `. ${s.evidence_note}` : ''}{' '}
                  <ExternalLink href={s.content_url} className="text-violet-300 hover:underline">page</ExternalLink>
                </span>
                {isAdmin && (
                  <button onClick={() => void remove(`/api/admin/outreach/sightings/${encodeURIComponent(s.id)}`, 'Sighting')} className="text-slate-500 hover:text-red-300" aria-label="Remove sighting">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}

      {mode === 'signal' && <SignalForm url={base} onDone={done} onCancel={() => setMode('none')} />}
      {mode === 'sighting' && <SightingForm leadId={leadId} company={company} onDone={done} onCancel={() => setMode('none')} />}
    </div>
  )
}

function FormButtons({ busy, label, onCancel }: { busy: boolean; label: string; onCancel: () => void }) {
  return (
    <div className="flex gap-2">
      <button type="submit" disabled={busy} className={buttonClass}>{busy && <Loader2 className="h-4 w-4 animate-spin" />} {label}</button>
      <button type="button" onClick={onCancel} className={ghostButtonClass}>Cancel</button>
    </div>
  )
}

function SignalForm({ url, onDone, onCancel }: { url: string; onDone: () => Promise<void>; onCancel: () => void }) {
  const { toast } = useOutreach()
  const [kind, setKind] = useState<string>('funding')
  const [source, setSource] = useState('')
  const [seen, setSeen] = useState(karachiToday())
  const [event, setEvent] = useState('')
  const [evidence, setEvidence] = useState('')
  const [detail, setDetail] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    const body = { kind, source_url: source.trim(), seen_on: seen, event_on: event || null, evidence: evidence.trim(), detail }
    const { errors } = validateSignal(body, karachiToday())
    const first = Object.values(errors)[0]
    if (first) {setError(first); return}
    setBusy(true)
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const d = await readJson<{ message?: string }>(res)
    setBusy(false)
    if (!res.ok) {setError(d.error ?? 'Save failed'); return}
    toast('success', d.message ?? 'Saved')
    await onDone()
  }

  const field = (key: string, label: string, placeholder = '') => (
    <label className="text-xs text-slate-400">{label}
      <input value={detail[key] ?? ''} onChange={(e) => setDetail({ ...detail, [key]: e.target.value })} placeholder={placeholder} className={inputClass + ' mt-1'} />
    </label>
  )

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-2 border-t border-slate-800 pt-2">
      <p className="text-xs text-slate-400">Only facts a public page states. Never guess a signal.</p>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="text-xs text-slate-400">Signal
          <select value={kind} onChange={(e) => { setKind(e.target.value); setDetail({}) }} className={selectClass + ' mt-1 w-full'}>
            {MANUAL_SIGNAL_KINDS.map((k) => <option key={k} value={k}>{SIGNAL_KIND_LABELS[k]}</option>)}
          </select>
        </label>
        <label className="text-xs text-slate-400">Read on
          <input type="date" value={seen} max={karachiToday()} onChange={(e) => setSeen(e.target.value)} className={inputClass + ' mt-1'} />
        </label>
      </div>
      <label className="block text-xs text-slate-400">Source page (https)
        <input value={source} onChange={(e) => setSource(e.target.value)} placeholder={kind === 'yc' ? 'https://www.ycombinator.com/companies/...' : 'https://...'} className={inputClass + ' mt-1'} />
      </label>
      {(kind === 'funding' || kind === 'launch') && (
        <label className="block text-xs text-slate-400">{kind === 'funding' ? 'Announced on (as the page says)' : 'Launched on (as the page says)'}
          <input type="date" value={event} max={seen} onChange={(e) => setEvent(e.target.value)} className={inputClass + ' mt-1'} />
        </label>
      )}
      {kind === 'funding' && <div className="grid gap-2 sm:grid-cols-2">{field('round', 'Round (optional)', 'Seed, Series A')}{field('amount', 'Amount (optional)', '$4M')}</div>}
      {kind === 'launch' && field('product', 'Product (optional)')}
      {kind === 'yc' && field('batch', 'Batch (optional)', 'W24')}
      {kind === 'competitor_of' && field('competitor_of', 'Brand we work with (lead id)', 'B-0123')}
      {kind === 'ai_saas_fit' && (
        <label className="text-xs text-slate-400">The product is
          <select value={detail.category ?? ''} onChange={(e) => setDetail({ category: e.target.value })} className={selectClass + ' mt-1 w-full'}>
            <option value="">Pick one</option>
            {FIT_CATEGORIES.map((c) => <option key={c} value={c}>{FIT_CATEGORY_LABELS[c]}</option>)}
          </select>
        </label>
      )}
      <label className="block text-xs text-slate-400">What the page says
        <textarea value={evidence} onChange={(e) => setEvidence(e.target.value)} maxLength={EVIDENCE_MAX} rows={2} className={inputClass + ' mt-1'} />
      </label>
      {error && <p className="text-xs text-red-300">{error}</p>}
      <FormButtons busy={busy} label="Add signal" onCancel={onCancel} />
    </form>
  )
}

function SightingForm({ leadId, company, onDone, onCancel }: { leadId: string; company: string | null; onDone: () => Promise<void>; onCancel: () => void }) {
  const { toast } = useOutreach()
  const [creator, setCreator] = useState('')
  const [url, setUrl] = useState('')
  const [seen, setSeen] = useState(karachiToday())
  const [type, setType] = useState<string>('yt_paid_label')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    const row = { brand_lead_id: leadId, brand_name: company ?? '', creator_lead_id: creator.trim().toUpperCase(), content_url: url.trim(), seen_on: seen, evidence_type: type, note: note.trim() || null }
    const { errors } = validateSighting(row, karachiToday())
    const first = Object.values(errors)[0]
    if (first) {setError(first); return}
    setBusy(true)
    const res = await fetch('/api/admin/outreach/sightings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sightings: [row] }) })
    const d = await readJson<{ message?: string; results?: { ok: boolean; error?: string }[] }>(res)
    setBusy(false)
    const r = d.results?.[0]
    if (!res.ok || !r?.ok) {setError(r?.error ?? d.error ?? 'Save failed'); return}
    toast('success', d.message ?? 'Saved')
    await onDone()
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-2 border-t border-slate-800 pt-2">
      <p className="text-xs text-slate-400">Record it only from the public video or post itself. YouTube API data only points to videos worth opening.</p>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="text-xs text-slate-400">Creator lead
          <input value={creator} onChange={(e) => setCreator(e.target.value)} placeholder="C-0123" className={inputClass + ' mt-1'} />
        </label>
        <label className="text-xs text-slate-400">Checked on
          <input type="date" value={seen} max={karachiToday()} onChange={(e) => setSeen(e.target.value)} className={inputClass + ' mt-1'} />
        </label>
      </div>
      <label className="block text-xs text-slate-400">Video or post (https)
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://www.youtube.com/watch?v=..." className={inputClass + ' mt-1'} />
      </label>
      <label className="block text-xs text-slate-400">What the page shows
        <select value={type} onChange={(e) => setType(e.target.value)} className={selectClass + ' mt-1 w-full'}>
          {EVIDENCE_TYPES.map((t) => <option key={t} value={t}>{EVIDENCE_LABELS[t]}</option>)}
        </select>
      </label>
      <label className="block text-xs text-slate-400">Note (optional)
        <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={EVIDENCE_MAX} className={inputClass + ' mt-1'} />
      </label>
      {error && <p className="text-xs text-red-300">{error}</p>}
      <FormButtons busy={busy} label="Add sighting" onCancel={onCancel} />
    </form>
  )
}
