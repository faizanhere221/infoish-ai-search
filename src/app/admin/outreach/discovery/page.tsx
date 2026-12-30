'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { AlertTriangle, Check, Plus, RefreshCw, Star, Trash2, X } from 'lucide-react'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { readJson, useOutreach } from '@/components/admin/outreach/OutreachContext'
import { buttonClass, Card, ExternalLink, ghostButtonClass, inputClass, selectClass } from '@/components/admin/outreach/ui'
import {
  BACKUP_THRESHOLD, CANDIDATE_EMAIL_SOURCE_LABELS, CHECK_CLAIM_MINUTES, CHECK_EMAIL_SOURCES, FAIL_REASON_LABELS, FAIL_REASONS,
  SIGHTINGS_PER_CHECK, SKIP_REASON_LABELS, type FailReason, type SkipReason,
} from '@/lib/outreach/discovery'
import { EVIDENCE_LABELS, EVIDENCE_TYPES, type EvidenceType } from '@/lib/outreach/brand-signals'
import { karachiToday } from '@/lib/outreach/rules'

// The Check queue: Cuto's creator candidates wait here until a person opens
// the platform page and checks it (Cuto never opens YouTube, Instagram,
// TikTok, X or LinkedIn). Pass makes a Found creator lead; fail records why.

type View = 'pending' | 'passed' | 'failed' | 'skipped' | 'brands'
const VIEWS: { id: View; label: string }[] = [
  { id: 'pending', label: 'To check' },
  { id: 'passed', label: 'Passed' },
  { id: 'failed', label: 'Failed' },
  { id: 'skipped', label: 'Skipped' },
  { id: 'brands', label: 'Brands from Cuto' },
]

const EMAIL_SOURCE_LABELS: Record<string, string> = {
  ...CANDIDATE_EMAIL_SOURCE_LABELS,
  about_page: 'About page',
  website: 'Website',
}

interface Item {
  id: string
  kind: 'creator' | 'brand'
  status: string
  skip_reason: string | null
  why_fits: string
  source_url: string
  channel_url: string | null
  platform: string | null
  name: string | null
  niche: string | null
  email: string | null
  email_found_on: string | null
  email_found_url: string | null
  flags: string | null
  big_creator: boolean
  creator_lead_id: string | null
  checked_at: string | null
  fail_reason: string | null
  fail_note: string | null
  company: string | null
  domain: string | null
  signal: { kind?: string } | null
  brand_lead_id: string | null
  submitted_on: string
  claimed: boolean
  claim_mine: boolean
  claimed_by_name: string | null
  checked_by_name: string | null
  claim_expires_at: string | null
  for_brand: { lead_id: string; company: string | null } | null
  request: { id: string; needed: number; found: number; status: string } | null
}

interface QueueResponse { items: Item[]; total: number; pending: number; backup_threshold: number }

interface SightingForm { brand_name: string; brand_domain: string; content_url: string; evidence_type: EvidenceType; note: string }

const STATUS_TEXT: Record<string, string> = {
  pending_check: 'To check', passed: 'Passed', failed: 'Failed', skipped: 'Skipped', added: 'Added', signal_added: 'Signal added',
}

export default function DiscoveryQueuePage() {
  useDocumentTitle('Check queue')
  const { toast } = useOutreach()
  const [view, setView] = useState<View>('pending')
  const [data, setData] = useState<QueueResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetch(`/api/admin/outreach/discovery/queue?view=${view}&limit=100`)
    const body = await readJson<QueueResponse>(res)
    setLoading(false)
    if (!res.ok) {setError(body.error ?? 'Could not load the queue'); return}
    setError(null)
    setData(body)
  }, [view])

  useEffect(() => {void load()}, [load])

  async function claim(item: Item) {
    const res = await fetch(`/api/admin/outreach/discovery/candidates/${item.id}/claim`, { method: 'POST' })
    const body = await readJson<{ message: string }>(res)
    if (!res.ok) {toast('error', body.error ?? 'Could not claim it'); void load(); return}
    setOpen(item.id)
    void load()
  }

  async function release(item: Item) {
    const res = await fetch(`/api/admin/outreach/discovery/candidates/${item.id}/release`, { method: 'POST' })
    const body = await readJson<{ message: string }>(res)
    if (!res.ok) {toast('error', body.error ?? 'Could not release it')}
    setOpen(null)
    void load()
  }

  const pending = data?.pending ?? 0
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold text-white">Check queue</h1>
          <p className="mt-1 text-sm text-slate-400">
            Creators Cuto suggested. Open the channel, check it, then pass or fail it. A check is yours for {CHECK_CLAIM_MINUTES} minutes.
          </p>
        </div>
        <button type="button" className={ghostButtonClass} onClick={() => void load()} disabled={loading}>
          <RefreshCw className="h-4 w-4" /> Reload
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {VIEWS.map((v) => (
          <button
            key={v.id}
            type="button"
            onClick={() => {setView(v.id); setOpen(null)}}
            className={view === v.id ? 'rounded-lg bg-violet-600 px-3 py-1.5 text-sm text-white' : 'rounded-lg border border-slate-700 px-3 py-1.5 text-sm text-slate-300 hover:bg-slate-800'}
          >
            {v.label}{v.id === 'pending' && data ? ` (${pending})` : ''}
          </button>
        ))}
        {data && pending < BACKUP_THRESHOLD && (
          <span className="text-xs text-slate-400">Under {BACKUP_THRESHOLD} to check: the YouTube backup job is allowed to run.</span>
        )}
      </div>

      {error && <p className="rounded-lg border border-red-900 bg-red-950/40 p-3 text-sm text-red-300">{error}</p>}
      {loading && !data && <p className="text-sm text-slate-400">Loading...</p>}
      {data && data.items.length === 0 && <p className="text-sm text-slate-400">Nothing here.</p>}

      <div className="space-y-3">
        {data?.items.map((item) => item.kind === 'brand'
          ? <BrandRow key={item.id} item={item} />
          : (
            <CreatorRow
              key={item.id}
              item={item}
              view={view}
              open={open === item.id && item.claim_mine}
              onCheck={() => item.claim_mine ? setOpen(item.id) : void claim(item)}
              onRelease={() => void release(item)}
              onDone={() => {setOpen(null); void load()}}
            />
          ))}
      </div>
      {data && data.total > data.items.length && (
        <p className="text-xs text-slate-500">Showing {data.items.length} of {data.total}.</p>
      )}
    </div>
  )
}

function ForLine({ item }: { item: Item }) {
  if (!item.for_brand && !item.request) {return null}
  return (
    <p className="text-xs text-violet-300">
      For {item.for_brand?.company ?? item.for_brand?.lead_id ?? 'a brief'}
      {item.request ? ` · request ${item.request.found} of ${item.request.needed} found${item.request.status !== 'open' ? ` (${item.request.status})` : ''}` : ''}
    </p>
  )
}

function CreatorRow({ item, view, open, onCheck, onRelease, onDone }: {
  item: Item; view: View; open: boolean; onCheck: () => void; onRelease: () => void; onDone: () => void
}) {
  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <ExternalLink href={item.channel_url} className="font-medium text-white">{item.name || item.channel_url}</ExternalLink>
            {item.platform && <span className="rounded bg-slate-800 px-1.5 py-0.5 text-xs text-slate-300">{item.platform}</span>}
            {item.niche && <span className="rounded bg-slate-800 px-1.5 py-0.5 text-xs text-slate-300">{item.niche}</span>}
            {item.big_creator && (
              <span className="inline-flex items-center gap-1 rounded bg-amber-900/50 px-1.5 py-0.5 text-xs text-amber-200"><Star className="h-3 w-3" /> Big creator</span>
            )}
            {view !== 'pending' && <span className="text-xs text-slate-400">{STATUS_TEXT[item.status] ?? item.status}</span>}
          </div>
          <ForLine item={item} />
          <p className="text-sm text-slate-300">{item.why_fits}</p>
          <p className="text-xs text-slate-400">
            Source: <ExternalLink href={item.source_url} className="text-slate-300">{hostOf(item.source_url)}</ExternalLink> · suggested {item.submitted_on}
          </p>
          {item.email && (
            <p className="text-xs text-slate-400">
              Email {item.email} · {EMAIL_SOURCE_LABELS[item.email_found_on ?? ''] ?? item.email_found_on} ·{' '}
              <ExternalLink href={item.email_found_url} className="text-slate-300">where</ExternalLink>
            </p>
          )}
          {item.flags && (
            <p className="flex items-start gap-1 text-xs text-amber-300"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" /> Cuto saw: {item.flags}</p>
          )}
          {item.skip_reason && <p className="text-xs text-slate-400">Skipped: {SKIP_REASON_LABELS[item.skip_reason as SkipReason] ?? item.skip_reason}</p>}
          {item.fail_reason && (
            <p className="text-xs text-red-300">
              Failed: {FAIL_REASON_LABELS[item.fail_reason as FailReason] ?? item.fail_reason}{item.fail_note ? ` · ${item.fail_note}` : ''}
              {item.checked_by_name ? ` · by ${item.checked_by_name}` : ''}
            </p>
          )}
          {item.creator_lead_id && (
            <p className="text-xs text-emerald-300">
              Lead{' '}
              <Link href={`/admin/outreach/creators?owner=&q=${encodeURIComponent(item.creator_lead_id)}`} className="underline">{item.creator_lead_id}</Link>
              {item.checked_by_name ? ` · checked by ${item.checked_by_name}` : ''}
            </p>
          )}
        </div>
        {view === 'pending' && (
          <div className="flex shrink-0 items-center gap-2">
            {item.claimed && !item.claim_mine ? (
              <span className="text-xs text-slate-400">{item.claimed_by_name} is checking it</span>
            ) : (
              <>
                {!open && <button type="button" className={buttonClass} onClick={onCheck}>{item.claim_mine ? 'Continue check' : 'Check'}</button>}
                {item.claim_mine && <button type="button" className={ghostButtonClass} onClick={onRelease}>Release</button>}
              </>
            )}
          </div>
        )}
      </div>
      {open && <CheckForm item={item} onDone={onDone} />}
    </Card>
  )
}

function BrandRow({ item }: { item: Item }) {
  return (
    <Card>
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-white">{item.company ?? item.domain}</span>
          <span className="text-xs text-slate-400">{item.domain}</span>
          <span className="text-xs text-slate-400">{STATUS_TEXT[item.status] ?? item.status}</span>
          {item.signal?.kind && <span className="rounded bg-slate-800 px-1.5 py-0.5 text-xs text-slate-300">{item.signal.kind}</span>}
        </div>
        <p className="text-sm text-slate-300">{item.why_fits}</p>
        <p className="text-xs text-slate-400">
          Source: <ExternalLink href={item.source_url} className="text-slate-300">{hostOf(item.source_url)}</ExternalLink> · suggested {item.submitted_on}
          {item.brand_lead_id && (
            <>
              {' · '}
              <Link href={`/admin/outreach/brands?owner=&q=${encodeURIComponent(item.brand_lead_id)}`} className="text-violet-300 underline">{item.brand_lead_id}</Link>
            </>
          )}
        </p>
        {item.skip_reason && <p className="text-xs text-slate-400">Skipped: {SKIP_REASON_LABELS[item.skip_reason as SkipReason] ?? item.skip_reason}</p>}
      </div>
    </Card>
  )
}

function CheckForm({ item, onDone }: { item: Item; onDone: () => void }) {
  const { toast } = useOutreach()
  const [presenter, setPresenter] = useState(false)
  const [engagement, setEngagement] = useState(false)
  const [nicheFit, setNicheFit] = useState(false)
  const [lastUpload, setLastUpload] = useState('')
  const [videoUrl, setVideoUrl] = useState('')
  const [videoTitle, setVideoTitle] = useState('')
  const [name, setName] = useState(item.name ?? '')
  const [firstName, setFirstName] = useState('')
  const [country, setCountry] = useState('')
  const [email, setEmail] = useState(item.email ?? '')
  const [emailOn, setEmailOn] = useState(item.email_found_on ?? '')
  const [emailUrl, setEmailUrl] = useState(item.email_found_url ?? '')
  const [note, setNote] = useState('')
  const [sightings, setSightings] = useState<SightingForm[]>([])
  const [failReason, setFailReason] = useState<FailReason | ''>('')
  const [fields, setFields] = useState<Record<string, string[]>>({})
  const [busy, setBusy] = useState(false)

  function fieldError(k: string) {
    const e = fields[k]?.[0]
    return e ? <p className="mt-1 text-xs text-red-300">{e}</p> : null
  }

  async function pass() {
    setBusy(true)
    const today = karachiToday()
    const res = await fetch(`/api/admin/outreach/discovery/candidates/${item.id}/pass`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        check: {
          presenter_real: presenter, fake_engagement: !engagement, niche_fit: nicheFit, last_upload_on: lastUpload,
          noted_video_url: videoUrl, noted_video_title: videoTitle, name, first_name: firstName, country,
          email, email_found_on: emailOn, email_found_url: emailUrl, note,
          sightings: sightings.map((s) => ({ ...s, seen_on: today })),
        },
      }),
    })
    const body = await readJson<{ message: string; fields?: Record<string, string[]> }>(res)
    setBusy(false)
    if (!res.ok) {setFields(body.fields ?? {}); toast('error', body.error ?? 'Could not pass it'); return}
    toast('success', body.message)
    onDone()
  }

  async function fail() {
    if (!failReason) {setFields({ reason: ['Pick why it failed.'] }); return}
    setBusy(true)
    const res = await fetch(`/api/admin/outreach/discovery/candidates/${item.id}/fail`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: failReason, note }),
    })
    const body = await readJson<{ message: string; fields?: Record<string, string[]> }>(res)
    setBusy(false)
    if (!res.ok) {setFields(body.fields ?? {}); toast('error', body.error ?? 'Could not fail it'); return}
    toast('success', body.message)
    onDone()
  }

  const allChecked = presenter && engagement && nicheFit
  return (
    <div className="mt-4 space-y-4 border-t border-slate-800 pt-4">
      <p className="text-xs text-slate-400">
        Open the channel and one recent video. Tick a box only for what you saw on the page.
      </p>
      <div className="grid gap-2 sm:grid-cols-3">
        <Tick label="A real person presents" checked={presenter} onChange={setPresenter} error={fieldError('presenter_real')} />
        <Tick label="Views and comments look real" checked={engagement} onChange={setEngagement} error={fieldError('fake_engagement')} />
        <Tick label={`Fits the niche${item.niche ? ` (${item.niche})` : ''}`} checked={nicheFit} onChange={setNicheFit} error={fieldError('niche_fit')} />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Last upload date">
          <input type="date" className={inputClass} value={lastUpload} max={karachiToday()} onChange={(e) => setLastUpload(e.target.value)} />
          {fieldError('last_upload_on')}
        </Field>
        <Field label="Recent video you watched (link)">
          <input className={inputClass} value={videoUrl} placeholder="https://" onChange={(e) => setVideoUrl(e.target.value)} />
          {fieldError('noted_video_url')}
        </Field>
        <Field label="Its title, as the page shows it">
          <input className={inputClass} value={videoTitle} maxLength={150} onChange={(e) => setVideoTitle(e.target.value)} />
          {fieldError('noted_video_title')}
        </Field>
        <Field label="Channel name">
          <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} />
          {fieldError('name')}
        </Field>
        <Field label="Presenter's first name">
          <input className={inputClass} value={firstName} maxLength={60} onChange={(e) => setFirstName(e.target.value)} />
          {fieldError('first_name')}
        </Field>
        <Field label="Country (if the page says)">
          <input className={inputClass} value={country} onChange={(e) => setCountry(e.target.value)} />
          {fieldError('country')}
        </Field>
        <Field label="Business email (optional)">
          <input className={inputClass} value={email} onChange={(e) => setEmail(e.target.value)} />
          {fieldError('email')}
        </Field>
        {email.trim() && (
          <>
            <Field label="Found on">
              <select className={`${selectClass} w-full`} value={emailOn} onChange={(e) => setEmailOn(e.target.value)}>
                <option value="">Pick one</option>
                {CHECK_EMAIL_SOURCES.map((s) => <option key={s} value={s}>{EMAIL_SOURCE_LABELS[s]}</option>)}
              </select>
              {fieldError('email_found_on')}
            </Field>
            <Field label="Page that shows the email">
              <input className={inputClass} value={emailUrl} placeholder="https://" onChange={(e) => setEmailUrl(e.target.value)} />
              {fieldError('email_found_url')}
            </Field>
          </>
        )}
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <p className="text-sm text-slate-300">Brands this creator was paid by (seen on the video or post)</p>
          {sightings.length < SIGHTINGS_PER_CHECK && (
            <button
              type="button"
              className={ghostButtonClass}
              onClick={() => setSightings([...sightings, { brand_name: '', brand_domain: '', content_url: '', evidence_type: EVIDENCE_TYPES[0], note: '' }])}
            >
              <Plus className="h-4 w-4" /> Add sighting
            </button>
          )}
        </div>
        {fieldError('sightings')}
        {sightings.map((s, i) => {
          const set = (patch: Partial<SightingForm>) => setSightings(sightings.map((x, j) => (j === i ? { ...x, ...patch } : x)))
          return (
            <div key={i} className="grid gap-2 rounded-lg border border-slate-800 p-2 sm:grid-cols-[1fr_1fr_2fr_1fr_auto]">
              <div><input className={inputClass} placeholder="Brand" value={s.brand_name} onChange={(e) => set({ brand_name: e.target.value })} />{fieldError(`sightings.${i}.brand_name`)}</div>
              <div><input className={inputClass} placeholder="example.com" value={s.brand_domain} onChange={(e) => set({ brand_domain: e.target.value })} />{fieldError(`sightings.${i}.brand_domain`)}</div>
              <div><input className={inputClass} placeholder="Video or post link" value={s.content_url} onChange={(e) => set({ content_url: e.target.value })} />{fieldError(`sightings.${i}.content_url`)}</div>
              <select className={selectClass} value={s.evidence_type} onChange={(e) => set({ evidence_type: e.target.value as EvidenceType })}>
                {EVIDENCE_TYPES.map((t) => <option key={t} value={t}>{EVIDENCE_LABELS[t]}</option>)}
              </select>
              <button type="button" className={ghostButtonClass} aria-label="Remove sighting" onClick={() => setSightings(sightings.filter((_, j) => j !== i))}>
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          )
        })}
      </div>

      <Field label="Note (optional; needed for a fail as Other)">
        <textarea className={inputClass} rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        {fieldError('note')}
      </Field>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <button type="button" className={buttonClass} disabled={busy || !allChecked} onClick={() => void pass()}>
          <Check className="h-4 w-4" /> Pass{item.big_creator ? ' (goes to the big creator owner)' : ''}
        </button>
        <div className="flex flex-wrap items-center gap-2">
          <select className={selectClass} value={failReason} onChange={(e) => setFailReason(e.target.value as FailReason | '')}>
            <option value="">Fail reason</option>
            {FAIL_REASONS.map((r) => <option key={r} value={r}>{FAIL_REASON_LABELS[r]}</option>)}
          </select>
          <button type="button" className={ghostButtonClass} disabled={busy} onClick={() => void fail()}>
            <X className="h-4 w-4" /> Fail
          </button>
        </div>
      </div>
      {fieldError('reason')}
    </div>
  )
}

function Tick({ label, checked, onChange, error }: { label: string; checked: boolean; onChange: (v: boolean) => void; error: React.ReactNode }) {
  return (
    <label className="block rounded-lg border border-slate-800 p-2 text-sm text-slate-200">
      <span className="flex items-center gap-2">
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="rounded border-slate-600 bg-slate-800" />
        {label}
      </span>
      {error}
    </label>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block text-slate-400">{label}</span>
      {children}
    </label>
  )
}

function hostOf(url: string): string {
  try {return new URL(url).hostname.replace(/^www\./, '')} catch {return url}
}
