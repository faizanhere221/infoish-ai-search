'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { Check, ClipboardList, ListChecks, Loader2, X } from 'lucide-react'
import { NICHES } from '@/utils/constants'
import { countryName, CURRENCIES, DB_PLATFORM_LABELS, DB_PLATFORMS, formatMoney, RATE_FORMAT_LABELS, RATE_FORMATS } from '@/lib/outreach/database'
import {
  BRIEF_CLOSE_LABELS, BRIEF_CLOSE_REASONS, BRIEF_REQUIRED, BRIEF_REQUIRED_LABELS, BUDGET_BASES, BUDGET_BASIS_LABELS, feeLineLabel, SHORTLIST_DEFAULT_SIZE, SHORTLIST_MAX_SIZE,
  type BudgetBasis,
  validateBrief, type BriefRow, type LeftOut, type ShortlistRow, type ShortlistTotals,
} from '@/lib/outreach/shortlist'
import { readJson, useOutreach } from '@/components/admin/outreach/OutreachContext'
import { buttonClass, ghostButtonClass, inputClass, selectClass } from '@/components/admin/outreach/ui'
import { ChipToggle, Field, ListInput } from '@/components/admin/outreach/database/shared'
import { CreatorRequestControl } from '@/components/admin/outreach/CreatorRequestControl'

interface BriefView extends BriefRow {
  missing: string[]
  qualified: boolean
  working_days_since_confirmed: number
  stale: boolean
}

interface Preview {
  brief: BriefView
  rows: ShortlistRow[]
  totals: ShortlistTotals
  more: ShortlistRow[]
  left_out: LeftOut[]
  candidates: number
  fee_minimum: number | null
  active_shortlists: number
  max_active: number
}

const EMPTY_FORM = {
  budget_min: '', budget_max: '', budget_currency: 'USD', budget_basis: 'per_creator' as BudgetBasis, countries: [] as string[], niches: [] as string[], platforms: [] as string[],
  formats: [] as string[], creators_wanted: '', timeline_start: '', timeline_end: '', deliverables: '', source: '', notes: '',
}
type Form = typeof EMPTY_FORM

function toForm(b: BriefView | null): Form {
  if (!b) {return { ...EMPTY_FORM }}
  return {
    budget_min: b.budget_min === null ? '' : String(b.budget_min), budget_max: b.budget_max === null ? '' : String(b.budget_max),
    budget_currency: b.budget_currency, budget_basis: b.budget_basis ?? 'per_creator', countries: b.countries.map((c) => countryName(c)), niches: b.niches, platforms: b.platforms, formats: b.formats,
    creators_wanted: b.creators_wanted === null ? '' : String(b.creators_wanted), timeline_start: b.timeline_start ?? '', timeline_end: b.timeline_end ?? '',
    deliverables: b.deliverables ?? '', source: b.source ?? '', notes: b.notes ?? '',
  }
}

// The brand's brief (schema 27): budget, market, niche and timeline make it
// qualified, and only a qualified brief confirmed in the last 5 working days
// starts a shortlist. Staff who reach the lead record and edit it; admins
// build the shortlist, which goes to Approvals. Nothing is sent.
export function BriefPanel({ leadId }: { leadId: string }) {
  const { me, toast, bump } = useOutreach()
  const isAdmin = !!me?.is_admin
  const [data, setData] = useState<{ briefs: BriefView[]; active_shortlists: number; max_active: number } | null>(null)
  const [missing, setMissing] = useState(false)
  const [editing, setEditing] = useState(false)
  const [building, setBuilding] = useState(false)
  const [busy, setBusy] = useState(false)
  const [closeReason, setCloseReason] = useState('')
  const base = `/api/admin/outreach/leads/brands/${encodeURIComponent(leadId)}/briefs`

  const load = useCallback(async () => {
    const res = await fetch(base)
    if (res.status === 409) {setMissing(true); return}
    if (!res.ok) {return}
    setData(await readJson<{ briefs: BriefView[]; active_shortlists: number; max_active: number }>(res))
  }, [base])
  useEffect(() => { void load() }, [load])

  if (missing) {return null}
  if (!data) {return <p className="text-xs text-slate-500">Loading brief…</p>}
  const open = data.briefs.find((b) => b.status !== 'closed') ?? null
  const closed = data.briefs.filter((b) => b.status === 'closed')

  const patch = async (body: Record<string, unknown>) => {
    if (!open) {return}
    setBusy(true)
    const res = await fetch(`/api/admin/outreach/briefs/${encodeURIComponent(open.id)}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: open.version, ...body }),
    })
    const d = await readJson<{ message?: string }>(res)
    setBusy(false)
    if (!res.ok) {toast('error', d.error ?? 'Not saved'); await load(); return}
    toast('success', d.message ?? 'Saved')
    setCloseReason('')
    await load()
    bump()
  }

  return (
    <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/40 p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 font-medium text-white">
          <ClipboardList className="h-4 w-4 text-violet-400" /> Brief
          {open && <span className="text-xs font-normal text-slate-500">v{open.version}{open.status === 'shortlisting' ? ' · shortlist active' : ''}</span>}
        </p>
        {!editing && (
          <div className="flex gap-2">
            <button onClick={() => setEditing(true)} className={ghostButtonClass + ' px-2 py-1 text-xs'}>{open ? 'Edit brief' : 'Record a brief'}</button>
            {open && isAdmin && (
              <button onClick={() => setBuilding(true)} disabled={!open.qualified || open.stale} className={buttonClass + ' px-2 py-1 text-xs'}
                title={!open.qualified ? 'Qualify the brief first' : open.stale ? 'Reconfirm the brief first' : undefined}>
                <ListChecks className="h-3.5 w-3.5" /> Build shortlist
              </button>
            )}
          </div>
        )}
      </div>

      {editing && <BriefForm leadId={leadId} brief={open} onDone={async () => { setEditing(false); await load(); bump() }} onCancel={() => setEditing(false)} />}

      {!editing && !open && <p className="text-xs text-slate-500">No open brief. A shortlist starts only from a brief with a budget, a market, a niche and a timeline.</p>}

      {!editing && open && (
        <>
          <ul className="flex flex-wrap gap-1.5">
            {BRIEF_REQUIRED.map((r) => {
              const ok = !open.missing.includes(r)
              return (
                <li key={r} className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] ${ok ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300'}`}>
                  {ok ? <Check className="h-3 w-3" /> : <X className="h-3 w-3" />} {BRIEF_REQUIRED_LABELS[r]}
                </li>
              )
            })}
          </ul>
          <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-xs text-slate-300 sm:grid-cols-2">
            <div><dt className="inline text-slate-500">Budget: </dt><dd className="inline">{open.budget_min === null && open.budget_max === null ? 'not set' : `${open.budget_min !== null ? formatMoney(open.budget_min, open.budget_currency) : ''}${open.budget_min !== null && open.budget_max !== null ? ' to ' : ''}${open.budget_max !== null ? formatMoney(open.budget_max, open.budget_currency) : ''}, ${BUDGET_BASIS_LABELS[open.budget_basis ?? 'per_creator'].toLowerCase()}`}</dd></div>
            <div><dt className="inline text-slate-500">Market: </dt><dd className="inline">{open.countries.map((c) => countryName(c)).join(', ') || 'not set'}</dd></div>
            <div><dt className="inline text-slate-500">Niche: </dt><dd className="inline">{open.niches.join(', ') || 'not set'}</dd></div>
            <div><dt className="inline text-slate-500">Timeline: </dt><dd className="inline">{open.timeline_start || open.timeline_end ? `${open.timeline_start ?? '…'} to ${open.timeline_end ?? '…'}` : 'not set'}</dd></div>
            {open.platforms.length > 0 && <div><dt className="inline text-slate-500">Platforms: </dt><dd className="inline">{open.platforms.map((p) => DB_PLATFORM_LABELS[p as keyof typeof DB_PLATFORM_LABELS] ?? p).join(', ')}</dd></div>}
            {open.formats.length > 0 && <div><dt className="inline text-slate-500">Formats: </dt><dd className="inline">{open.formats.map((f) => RATE_FORMAT_LABELS[f as keyof typeof RATE_FORMAT_LABELS] ?? f).join(', ')}</dd></div>}
            {open.creators_wanted !== null && <div><dt className="inline text-slate-500">Creators wanted: </dt><dd className="inline">{open.creators_wanted}</dd></div>}
            {open.deliverables && <div className="sm:col-span-2"><dt className="inline text-slate-500">Deliverables: </dt><dd className="inline">{open.deliverables}</dd></div>}
            {open.source && <div className="sm:col-span-2"><dt className="inline text-slate-500">Source: </dt><dd className="inline">{open.source}</dd></div>}
          </dl>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span>Confirmed {open.working_days_since_confirmed === 0 ? 'today' : `${open.working_days_since_confirmed} working day${open.working_days_since_confirmed === 1 ? '' : 's'} ago`}.</span>
            {open.stale && <span className="text-amber-300">Older than 5 working days: confirm it with the brand before a shortlist.</span>}
            <button disabled={busy} onClick={() => void patch({ action: 'reconfirm' })} className={ghostButtonClass + ' px-2 py-0.5 text-xs'}>Reconfirmed today</button>
            <span className="ml-auto flex items-center gap-1">
              <select value={closeReason} onChange={(e) => setCloseReason(e.target.value)} className={selectClass + ' py-0.5 text-xs'} aria-label="Why the brief is closed">
                <option value="">Close brief…</option>
                {BRIEF_CLOSE_REASONS.map((r) => <option key={r} value={r}>{BRIEF_CLOSE_LABELS[r]}</option>)}
              </select>
              {closeReason && <button disabled={busy} onClick={() => void patch({ action: 'close', close_reason: closeReason })} className={ghostButtonClass + ' px-2 py-0.5 text-xs'}>Close</button>}
            </span>
          </div>
          <p className="text-xs text-slate-500">Active shortlists: {data.active_shortlists} of {data.max_active}.</p>
          <CreatorRequestControl leadId={leadId} briefId={open.id} />
        </>
      )}

      {closed.length > 0 && !editing && (
        <p className="text-xs text-slate-500">Closed briefs: {closed.map((b) => `${b.created_at.slice(0, 10)} (${BRIEF_CLOSE_LABELS[b.close_reason as keyof typeof BRIEF_CLOSE_LABELS] ?? b.close_reason})`).join(', ')}</p>
      )}

      {building && open && <ShortlistBuilder brief={open} onClose={() => setBuilding(false)} onQueued={async () => { setBuilding(false); await load(); bump() }} />}
    </div>
  )
}

function BriefForm({ leadId, brief, onDone, onCancel }: { leadId: string; brief: BriefView | null; onDone: () => void; onCancel: () => void }) {
  const { toast } = useOutreach()
  const [form, setForm] = useState<Form>(() => toForm(brief))
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }))

  const save = async () => {
    const body = { ...form, creators_wanted: form.creators_wanted === '' ? null : Number(form.creators_wanted) }
    const local = validateBrief(body)
    if (!local.values) {setErrors(local.errors); return}
    setSaving(true)
    const res = brief
      ? await fetch(`/api/admin/outreach/briefs/${encodeURIComponent(brief.id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: brief.version, action: 'edit', brief: body }) })
      : await fetch(`/api/admin/outreach/leads/brands/${encodeURIComponent(leadId)}/briefs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const d = await readJson<{ message?: string; fields?: Record<string, string | string[]> }>(res)
    setSaving(false)
    if (!res.ok) {
      const f = d.fields ?? {}
      setErrors(Object.fromEntries(Object.entries(f).map(([k, v]) => [k, Array.isArray(v) ? v.join(' ') : String(v)])))
      toast('error', d.error ?? 'Not saved')
      return
    }
    toast('success', d.message ?? 'Brief saved')
    onDone()
  }

  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
      <Field
        label={form.budget_basis === 'per_creator' ? 'Budget per creator (their rate plus our 10%)' : 'Budget (total for the deal, our fee included)'}
        error={errors.budget_max ?? errors.budget_min ?? errors.budget_currency ?? errors.budget_basis} className="md:col-span-2"
      >
        <div className="flex gap-2">
          <select className={selectClass} value={form.budget_basis} onChange={(e) => set('budget_basis', e.target.value as BudgetBasis)} aria-label="Budget basis">
            {BUDGET_BASES.map((b) => <option key={b} value={b}>{BUDGET_BASIS_LABELS[b]}</option>)}
          </select>
          <input className={inputClass} inputMode="decimal" placeholder="Min" value={form.budget_min} onChange={(e) => set('budget_min', e.target.value)} aria-label="Minimum budget" />
          <input className={inputClass} inputMode="decimal" placeholder="Max" value={form.budget_max} onChange={(e) => set('budget_max', e.target.value)} aria-label="Maximum budget" />
          <select className={selectClass} value={form.budget_currency} onChange={(e) => set('budget_currency', e.target.value)} aria-label="Budget currency">
            {[...new Set([...CURRENCIES, form.budget_currency])].map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>
      </Field>
      <Field label="Creators wanted" error={errors.creators_wanted}>
        <input className={inputClass} inputMode="numeric" placeholder={`1 to ${SHORTLIST_MAX_SIZE}`} value={form.creators_wanted} onChange={(e) => set('creators_wanted', e.target.value)} />
      </Field>
      <Field label="Market (countries)" hint="Comma separated" error={errors.countries}>
        <ListInput value={form.countries} onChange={(v) => set('countries', v)} placeholder="USA, UK" />
      </Field>
      <Field label="Start" error={errors.timeline_start}>
        <input type="date" className={inputClass} value={form.timeline_start} onChange={(e) => set('timeline_start', e.target.value)} />
      </Field>
      <Field label="Deadline" error={errors.timeline_end}>
        <input type="date" className={inputClass} value={form.timeline_end} onChange={(e) => set('timeline_end', e.target.value)} />
      </Field>
      <Field label="Niches" error={errors.niches} className="md:col-span-3">
        <ChipToggle options={NICHES} value={form.niches} onChange={(v) => set('niches', v)} />
      </Field>
      <Field label="Platforms (optional)" error={errors.platforms}>
        <ChipToggle options={DB_PLATFORMS} labels={DB_PLATFORM_LABELS} value={form.platforms} onChange={(v) => set('platforms', v)} />
      </Field>
      <Field label="Formats (optional)" error={errors.formats} className="md:col-span-2">
        <ChipToggle options={RATE_FORMATS} labels={RATE_FORMAT_LABELS} value={form.formats} onChange={(v) => set('formats', v)} />
      </Field>
      <Field label="Deliverables" error={errors.deliverables} className="md:col-span-3">
        <input className={inputClass} value={form.deliverables} onChange={(e) => set('deliverables', e.target.value)} placeholder="2 integrations, 1 short" />
      </Field>
      <Field label="Where the brief came from" error={errors.source} className="md:col-span-3">
        <input className={inputClass} value={form.source} onChange={(e) => set('source', e.target.value)} placeholder="Call on 30 Dec, email reply" />
      </Field>
      <Field label="Notes" error={errors.notes} className="md:col-span-3">
        <textarea className={inputClass + ' min-h-[70px]'} value={form.notes} onChange={(e) => set('notes', e.target.value)} />
      </Field>
      <div className="flex gap-2 md:col-span-3">
        <button onClick={() => void save()} disabled={saving} className={buttonClass}>{saving && <Loader2 className="h-4 w-4 animate-spin" />} Save brief</button>
        <button onClick={onCancel} className={ghostButtonClass}>Cancel</button>
      </div>
      <p className="text-xs text-slate-500 md:col-span-3">Budgets are internal. A brief may be saved before it is complete; the shortlist waits until it has a budget, a market, a niche and a timeline.</p>
    </div>
  )
}

function ShortlistBuilder({ brief, onClose, onQueued }: { brief: BriefView; onClose: () => void; onQueued: () => void }) {
  const { me, toast } = useOutreach()
  const [preview, setPreview] = useState<Preview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [size, setSize] = useState(String(brief.creators_wanted ?? ''))
  const [exclude, setExclude] = useState<string[]>([])
  const [override, setOverride] = useState(false)
  const [busy, setBusy] = useState(false)

  const call = useCallback(async (commit: boolean) => {
    setBusy(true)
    setError(null)
    const res = await fetch(`/api/admin/outreach/briefs/${encodeURIComponent(brief.id)}/shortlist`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: brief.version, commit, size: size ? Number(size) : null, exclude, override }),
    })
    const d = await readJson<{ preview?: Preview; message?: string; approval_id?: string }>(res)
    setBusy(false)
    if (!res.ok) {setError(d.error ?? 'Failed'); if (d.preview) {setPreview(d.preview)}; return}
    if (commit) {toast('success', d.message ?? 'Added to Approvals'); onQueued(); return}
    setPreview(d.preview ?? null)
  }, [brief.id, brief.version, size, exclude, override, toast, onQueued])

  useEffect(() => { void call(false) }, [exclude]) // eslint-disable-line react-hooks/exhaustive-deps

  const full = preview ? preview.active_shortlists >= preview.max_active && brief.status !== 'shortlisting' : false
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-4xl space-y-3 rounded-xl border border-slate-700 bg-slate-900 p-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-white">Shortlist from brief v{brief.version}</h3>
          <button onClick={onClose} className="text-slate-400 hover:text-white" aria-label="Close"><X className="h-4 w-4" /></button>
        </div>
        <div className="flex flex-wrap items-end gap-2 text-xs">
          <label className="text-slate-400">Size
            <input className={inputClass + ' ml-1 w-20 py-1'} inputMode="numeric" value={size} onChange={(e) => setSize(e.target.value)} placeholder={String(SHORTLIST_DEFAULT_SIZE)} />
          </label>
          <button onClick={() => void call(false)} disabled={busy} className={ghostButtonClass + ' px-2 py-1 text-xs'}>Rebuild</button>
          {exclude.length > 0 && <button onClick={() => setExclude([])} className={ghostButtonClass + ' px-2 py-1 text-xs'}>Put back {exclude.length} taken off</button>}
          {busy && <Loader2 className="h-4 w-4 animate-spin text-slate-400" />}
        </div>
        {error && <p className="rounded bg-red-500/10 px-2 py-1 text-xs text-red-300">{error}</p>}
        {preview && (
          <>
            <p className="text-xs text-slate-400">{preview.candidates} Database entr{preview.candidates === 1 ? 'y' : 'ies'} match the niche and market. Ranked by vetting, audience in the market, niche, availability; cheaper first on a tie. {preview.brief.budget_basis === 'total' ? 'Taken in order while the total stays within the budget.' : 'Each creator\'s rate plus our 10% is within the per creator budget; no cut across rows.'}</p>
            {preview.fee_minimum === null && <p className="rounded bg-amber-500/10 px-2 py-1 text-xs text-amber-300">No Infoishai fee minimum is set for {preview.brief.budget_currency}. A super admin sets it on the Team page before this shortlist goes to Approvals.</p>}
            <ShortlistTable rows={preview.rows} totals={preview.totals} onRemove={(id) => setExclude((x) => [...x, id])} />
            {preview.rows.length < (Number(size) || brief.creators_wanted || SHORTLIST_DEFAULT_SIZE) && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-amber-300">
                <span>{preview.rows.length} of {Number(size) || brief.creators_wanted || SHORTLIST_DEFAULT_SIZE} creators fit.</span>
                <CreatorRequestControl leadId={brief.lead_id} briefId={brief.id} missing={(Number(size) || brief.creators_wanted || SHORTLIST_DEFAULT_SIZE) - preview.rows.length} compact />
              </div>
            )}
            {preview.more.length > 0 && (
              <details className="text-xs text-slate-400">
                <summary className="cursor-pointer">Next {preview.more.length} that fit (not taken)</summary>
                <ul className="mt-1 space-y-0.5">{preview.more.map((r) => <li key={r.lead_id}>{r.lead_id} {r.name}: {formatMoney(r.price, r.currency)} ({r.why.join(', ')})</li>)}</ul>
              </details>
            )}
            {preview.left_out.length > 0 && (
              <details className="text-xs text-slate-400">
                <summary className="cursor-pointer">Left out: {preview.left_out.length}</summary>
                <ul className="mt-1 space-y-0.5">{preview.left_out.map((l) => <li key={l.lead_id}><Link href={`/admin/outreach/database/creators/${encodeURIComponent(l.lead_id)}`} className="hover:underline">{l.lead_id} {l.name}</Link>: {l.reason}</li>)}</ul>
              </details>
            )}
            {full && (
              <p className="text-xs text-amber-300">
                {preview.active_shortlists} of {preview.max_active} shortlists are active. Close a brief first
                {me?.is_super_admin ? (<>, or <label className="inline-flex items-center gap-1"><input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} /> start this one anyway</label></>) : '.'}
              </p>
            )}
            <div className="flex gap-2">
              <button onClick={() => void call(true)} disabled={busy || preview.rows.length === 0 || preview.fee_minimum === null || (full && !override)} className={buttonClass}>Add to Approvals</button>
              <button onClick={onClose} className={ghostButtonClass}>Cancel</button>
            </div>
            <p className="text-xs text-slate-500">Nothing is sent. The shortlist waits on Approvals; approve it, then copy the text or download the CSV.</p>
          </>
        )}
      </div>
    </div>
  )
}

/** The shortlist rows and totals (the preview and the Approvals card). */
export function ShortlistTable({ rows, totals, onRemove }: { rows: ShortlistRow[]; totals: ShortlistTotals; onRemove?: (leadId: string) => void }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="text-slate-500">
          <tr><th className="px-2 py-1">#</th><th className="px-2 py-1">Creator</th><th className="px-2 py-1">Rate</th><th className="px-2 py-1 text-right">Creator fee</th><th className="px-2 py-1 text-right">10%</th><th className="px-2 py-1">Why</th>{onRemove && <th />}</tr>
        </thead>
        <tbody className="divide-y divide-slate-800 text-slate-300">
          {rows.map((r, i) => (
            <tr key={r.lead_id}>
              <td className="px-2 py-1 text-slate-500">{i + 1}</td>
              <td className="px-2 py-1"><Link href={`/admin/outreach/database/creators/${encodeURIComponent(r.lead_id)}`} className="text-white hover:underline">{r.name}</Link> <span className="text-slate-500">{r.lead_id}</span></td>
              <td className="px-2 py-1">{DB_PLATFORM_LABELS[r.platform as keyof typeof DB_PLATFORM_LABELS] ?? r.platform}, {RATE_FORMAT_LABELS[r.format as keyof typeof RATE_FORMAT_LABELS] ?? r.format}</td>
              <td className="px-2 py-1 text-right">{formatMoney(r.price, r.currency)}</td>
              <td className="px-2 py-1 text-right">{formatMoney(r.fee, r.currency)}</td>
              <td className="px-2 py-1 text-slate-400">{r.why.join(', ')}</td>
              {onRemove && <td className="px-2 py-1"><button onClick={() => onRemove(r.lead_id)} className="text-slate-500 hover:text-red-300" aria-label={`Take ${r.name} off`}><X className="h-3.5 w-3.5" /></button></td>}
            </tr>
          ))}
          {rows.length === 0 && <tr><td colSpan={7} className="px-2 py-2 text-slate-500">No creator fits yet. See who was left out and why.</td></tr>}
        </tbody>
        <tfoot className="text-slate-300">
          <tr><td /><td className="px-2 py-1" colSpan={2}>Creator fees</td><td className="px-2 py-1 text-right">{formatMoney(totals.creators_subtotal, totals.currency)}</td><td colSpan={3} /></tr>
          <tr><td /><td className="px-2 py-1" colSpan={2}>{feeLineLabel(totals)}</td><td className="px-2 py-1 text-right">{formatMoney(totals.infoishai_fee, totals.currency)}</td><td colSpan={3} /></tr>
          <tr className="font-semibold text-white"><td /><td className="px-2 py-1" colSpan={2}>Total{totals.budget_max !== null ? ` (budget ${formatMoney(totals.budget_max, totals.currency)}${totals.budget_basis === 'per_creator' ? ' per creator' : ''})` : ''}</td><td className="px-2 py-1 text-right">{formatMoney(totals.total, totals.currency)}</td><td colSpan={3} /></tr>
        </tfoot>
      </table>
    </div>
  )
}
