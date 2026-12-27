'use client'

import { useState } from 'react'
import { Check, Loader2, Plus, Trash2, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { countryCode, countryName } from '@/lib/outreach/database'
import { karachiToday } from '@/lib/outreach/rules'
import {
  VETTING_PERIOD_LABELS, VETTING_PERIODS, VETTING_SOURCE_LABELS, VETTING_SOURCES, VETTING_STATUS_LABELS, VETTING_VALID_DAYS,
  isVettingValid, targetShareFromCountries, vettingReasons, vettingVerdict, type VettingRow, type VettingStatus, type VettingSummary,
} from '@/lib/outreach/vetting'
import { readJson, useOutreach } from '@/components/admin/outreach/OutreachContext'
import { buttonClass, Card, ghostButtonClass, inputClass, safeHref, selectClass } from '@/components/admin/outreach/ui'
import { dbApi, Field, fieldErrors } from '@/components/admin/outreach/database/shared'

const STATUS_STYLE: Record<VettingStatus, string> = {
  green: 'bg-emerald-900/50 text-emerald-300',
  amber: 'bg-amber-900/40 text-amber-300',
  red: 'bg-red-950/60 text-red-300',
  expired: 'bg-slate-800 text-slate-400',
  none: 'bg-slate-800 text-slate-500',
}

export function VettingBadge({ status, title }: { status: VettingStatus; title?: string }) {
  return (
    <span title={title} className={cn('whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium', STATUS_STYLE[status])}>
      {VETTING_STATUS_LABELS[status]}
    </span>
  )
}

// One line for tables: the badge, the date, and the reason for amber / red.
export function VettingCell({ summary }: { summary: VettingSummary | undefined }) {
  if (!summary) {return <span className="text-slate-600">–</span>}
  const reason = summary.status === 'amber' || summary.status === 'red' ? summary.reasons.join(', ') : ''
  return (
    <div>
      <VettingBadge status={summary.status} title={reason || undefined} />
      {summary.checked_at && <div className="mt-0.5 whitespace-nowrap text-[11px] text-slate-500">{summary.checked_at}</div>}
      {reason && <div className="text-[11px] text-amber-200/80">{reason}</div>}
    </div>
  )
}

interface Draft {
  checked_at: string
  source: string
  period: string
  ads_share_pct: string
  target_country_share_pct: string
  countries: { country: string; pct: string }[]
  presenter_real: '' | 'yes' | 'no'
  notes: string
  attachments: { label: string; url: string }[]
}

const emptyDraft = (): Draft => ({
  checked_at: karachiToday(), source: 'studio_screenshot', period: '28d', ads_share_pct: '', target_country_share_pct: '',
  countries: [{ country: '', pct: '' }], presenter_real: '', notes: '', attachments: [],
})

const pct = (v: number | string) => `${Number(v)}%`

// The Vetting panel on a Creator Database entry. Numbers are shown as the
// creator's analytics give them: no ratios or scores, nothing from the
// YouTube API. The verdict comes from the fixed rules (vetting.ts).
export function VettingPanel({ leadId, vetting }: { leadId: string; vetting: { checks: VettingRow[]; summary: VettingSummary } | undefined }) {
  const { me, ownerName, toast, bump } = useOutreach()
  const isAdmin = !!me?.is_admin
  const today = karachiToday()
  const [draft, setDraft] = useState<Draft | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const base = `${dbApi('creator')}/${encodeURIComponent(leadId)}/vetting`

  if (!vetting) {
    return (
      <Card title="Vetting">
        <p className="text-sm text-slate-500">Run supabase/outreach_vetting_migration.sql in the Supabase SQL Editor to record vetting checks.</p>
      </Card>
    )
  }
  const { checks, summary } = vetting
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => draft && setDraft({ ...draft, [k]: v })

  const countryRows = draft?.countries.filter((c) => c.country.trim() || c.pct.trim()) ?? []
  const computedTarget = draft && countryRows.length
    ? targetShareFromCountries(countryRows.map((c) => ({ country: countryCode(c.country) ?? c.country.trim(), pct: Number(c.pct) || 0 })))
    : null

  const save = async () => {
    if (!draft) {return}
    setBusy(true)
    setErrors({})
    const res = await fetch(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        checked_at: draft.checked_at,
        source: draft.source,
        period: draft.period,
        ads_share_pct: draft.ads_share_pct,
        target_country_share_pct: draft.target_country_share_pct.trim() || null,
        top_countries: countryRows.map((c) => ({ country: c.country.trim(), pct: c.pct })),
        presenter_real: draft.presenter_real === '' ? null : draft.presenter_real === 'yes',
        notes: draft.notes.trim() || null,
        attachments: draft.attachments.filter((a) => a.label.trim() || a.url.trim()).map((a) => ({ label: a.label.trim() || a.url.trim(), url: a.url.trim() || null })),
      }),
    })
    const d = await readJson<{ message: string; fields?: Record<string, string[]> }>(res)
    setBusy(false)
    if (!res.ok) {
      setErrors(fieldErrors(d))
      toast('error', d.error ?? 'Save failed')
      return
    }
    toast('success', d.message)
    setDraft(null)
    bump()
  }

  const remove = async (id: string) => {
    if (!window.confirm('Delete this vetting check? Use this only for a mistaken entry.')) {return}
    const res = await fetch(`${base}/${encodeURIComponent(id)}`, { method: 'DELETE' })
    const d = await readJson<{ message: string }>(res)
    if (!res.ok) {
      toast('error', d.error ?? 'Delete failed')
      return
    }
    toast('success', d.message)
    bump()
  }

  return (
    <Card
      title="Vetting"
      actions={!draft && <button onClick={() => { setDraft(emptyDraft()); setErrors({}) }} className={ghostButtonClass}><Plus className="h-4 w-4" /> Add check</button>}
    >
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <VettingBadge status={summary.status} />
        {summary.status === 'none' && <span className="text-slate-400">No check yet. Shortlists leave this creator out until a green or amber check is on file.</span>}
        {summary.status === 'expired' && <span className="text-slate-400">Last check {summary.checked_at} is older than {VETTING_VALID_DAYS} days. Shortlists leave this creator out until a new check.</span>}
        {(summary.status === 'green' || summary.status === 'amber' || summary.status === 'red') && (
          <span className="text-slate-400">Checked {summary.checked_at}, valid until {summary.expires_on}.</span>
        )}
        {(summary.status === 'amber' || summary.status === 'red') && <span className="text-amber-200">{summary.reasons.join(', ')}</span>}
        {summary.status === 'red' && <span className="text-red-300">Left out of shortlists.</span>}
      </div>

      {draft && (
        <div className="mb-4 rounded-lg border border-slate-800 p-3">
          <div className="grid gap-3 md:grid-cols-4">
            <Field label="Date of the numbers" error={errors.checked_at}>
              <input type="date" max={today} className={inputClass} value={draft.checked_at} onChange={(e) => set('checked_at', e.target.value)} />
            </Field>
            <Field label="Source" error={errors.source}>
              <select className={cn(selectClass, 'w-full')} value={draft.source} onChange={(e) => set('source', e.target.value)}>
                {VETTING_SOURCES.map((s) => <option key={s} value={s}>{VETTING_SOURCE_LABELS[s]}</option>)}
              </select>
            </Field>
            <Field label="Period" error={errors.period}>
              <select className={cn(selectClass, 'w-full')} value={draft.period} onChange={(e) => set('period', e.target.value)}>
                {VETTING_PERIODS.map((p) => <option key={p} value={p}>{VETTING_PERIOD_LABELS[p]}</option>)}
              </select>
            </Field>
            <Field label="Real presenter on camera" error={errors.presenter_real}>
              <select className={cn(selectClass, 'w-full')} value={draft.presenter_real} onChange={(e) => set('presenter_real', e.target.value as Draft['presenter_real'])}>
                <option value="">Not checked</option>
                <option value="yes">Yes</option>
                <option value="no">No</option>
              </select>
            </Field>
            <Field label="YouTube advertising traffic %" hint="Traffic source: YouTube advertising" error={errors.ads_share_pct}>
              <input className={inputClass} inputMode="decimal" placeholder="8" value={draft.ads_share_pct} onChange={(e) => set('ads_share_pct', e.target.value)} />
            </Field>
            <Field label="US + UK + CA + EU + AU %" hint={computedTarget !== null ? `Empty: ${computedTarget}% from the countries below` : 'Or fill the countries below'} error={errors.target_country_share_pct}>
              <input className={inputClass} inputMode="decimal" placeholder={computedTarget !== null ? String(computedTarget) : '65'} value={draft.target_country_share_pct} onChange={(e) => set('target_country_share_pct', e.target.value)} />
            </Field>
            <div className="md:col-span-2">
              <span className="mb-1 block text-xs font-medium text-slate-400">Top countries, as shown</span>
              {draft.countries.map((c, i) => (
                <div key={i} className="mb-1 flex gap-2">
                  <input className={inputClass} placeholder="United States" value={c.country}
                    onChange={(e) => set('countries', draft.countries.map((x, j) => (j === i ? { ...x, country: e.target.value } : x)))} aria-label="Country" />
                  <input className={cn(inputClass, 'w-24')} inputMode="decimal" placeholder="%" value={c.pct}
                    onChange={(e) => set('countries', draft.countries.map((x, j) => (j === i ? { ...x, pct: e.target.value } : x)))} aria-label="Share %" />
                  <button onClick={() => set('countries', draft.countries.filter((_, j) => j !== i))} className="rounded p-1 text-slate-500 hover:text-red-400" aria-label="Remove country"><X className="h-4 w-4" /></button>
                </div>
              ))}
              {draft.countries.length < 15 && (
                <button onClick={() => set('countries', [...draft.countries, { country: '', pct: '' }])} className="text-xs text-violet-300 hover:text-white">+ Country</button>
              )}
              {errors.top_countries && <span className="mt-1 block text-xs text-red-300">{errors.top_countries}</span>}
            </div>
            <div className="md:col-span-2">
              <span className="mb-1 block text-xs font-medium text-slate-400">Attachments (name, https link optional)</span>
              {draft.attachments.map((a, i) => (
                <div key={i} className="mb-1 flex gap-2">
                  <input className={inputClass} placeholder="studio-28d.png" value={a.label}
                    onChange={(e) => set('attachments', draft.attachments.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} aria-label="Attachment name" />
                  <input className={inputClass} placeholder="https://drive.google.com/..." value={a.url}
                    onChange={(e) => set('attachments', draft.attachments.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)))} aria-label="Attachment link" />
                  <button onClick={() => set('attachments', draft.attachments.filter((_, j) => j !== i))} className="rounded p-1 text-slate-500 hover:text-red-400" aria-label="Remove attachment"><X className="h-4 w-4" /></button>
                </div>
              ))}
              {draft.attachments.length < 10 && (
                <button onClick={() => set('attachments', [...draft.attachments, { label: '', url: '' }])} className="text-xs text-violet-300 hover:text-white">+ Attachment</button>
              )}
              {errors.attachments && <span className="mt-1 block text-xs text-red-300">{errors.attachments}</span>}
            </div>
            <Field label="Notes" error={errors.notes} className="md:col-span-4">
              <textarea className={cn(inputClass, 'min-h-[60px]')} value={draft.notes} onChange={(e) => set('notes', e.target.value)} />
            </Field>
          </div>
          <div className="mt-2 flex gap-2">
            <button disabled={busy} onClick={() => void save()} className={buttonClass}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Save check
            </button>
            <button onClick={() => { setDraft(null); setErrors({}) }} className={ghostButtonClass}>Cancel</button>
          </div>
        </div>
      )}

      {checks.length > 0 && (
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="py-1.5 pr-3 font-medium">Date</th>
                <th className="py-1.5 pr-3 font-medium">Verdict</th>
                <th className="py-1.5 pr-3 text-right font-medium">Ads traffic</th>
                <th className="py-1.5 pr-3 text-right font-medium">Target countries</th>
                <th className="py-1.5 pr-3 font-medium">Top countries</th>
                <th className="py-1.5 pr-3 font-medium">Presenter</th>
                <th className="py-1.5 pr-3 font-medium">Source</th>
                <th className="py-1.5 pr-3 font-medium">By</th>
                <th />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {checks.map((c) => {
                const valid = isVettingValid(c, today)
                // The rules in code, so a row reads the same before and after the presenter migration.
                const verdict = vettingVerdict(Number(c.ads_share_pct), Number(c.target_country_share_pct), c.presenter_real)
                const reasons = vettingReasons(Number(c.ads_share_pct), Number(c.target_country_share_pct), c.presenter_real)
                return (
                  <tr key={c.id} className={cn('align-top text-slate-300', !valid && 'opacity-60')}>
                    <td className="whitespace-nowrap py-2 pr-3">
                      {c.checked_at}
                      <div className="text-[11px] text-slate-500">{VETTING_PERIOD_LABELS[c.period]}{valid ? `, valid until ${c.expires_on}` : ', expired'}</div>
                    </td>
                    <td className="py-2 pr-3">
                      <VettingBadge status={verdict} />
                      {reasons.length > 0 && <div className="mt-0.5 text-[11px] text-amber-200/80">{reasons.join(', ')}</div>}
                    </td>
                    <td className="py-2 pr-3 text-right">{pct(c.ads_share_pct)}</td>
                    <td className="py-2 pr-3 text-right">{pct(c.target_country_share_pct)}</td>
                    <td className="py-2 pr-3 text-xs">{c.top_countries.length ? c.top_countries.map((t) => `${countryName(t.country)} ${t.pct}%`).join(', ') : '–'}</td>
                    <td className="py-2 pr-3 text-xs">{c.presenter_real === null ? 'Not checked' : c.presenter_real ? 'Real' : 'Not real'}</td>
                    <td className="py-2 pr-3 text-xs">
                      {VETTING_SOURCE_LABELS[c.source]}
                      {c.attachments.map((a, i) => {
                        const href = safeHref(a.url)
                        return <div key={i}>{href ? <a href={href} target="_blank" rel="noopener noreferrer" className="text-violet-300 hover:underline">{a.label}</a> : <span className="text-slate-400">{a.label}</span>}</div>
                      })}
                      {c.approval_id && <div className="text-slate-500">from an Agent 5 proposal</div>}
                      {c.notes && <div className="mt-1 whitespace-pre-wrap text-slate-400">{c.notes}</div>}
                    </td>
                    <td className="whitespace-nowrap py-2 pr-3 text-xs">{ownerName(c.checked_by)}</td>
                    <td className="py-2 text-right">
                      {isAdmin && (
                        <button onClick={() => void remove(c.id)} className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-red-400" aria-label="Delete check"><Trash2 className="h-3.5 w-3.5" /></button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-3 text-xs text-slate-500">
        Numbers come from the creator&apos;s own analytics, as shown. No score or ratio is built from YouTube API data. Red: presenter not real, ads traffic over 20% or target countries under 40%. Amber: ads 10 to 20% or target 40 to 60%. A check counts for {VETTING_VALID_DAYS} days. Brands only ever see &quot;Audience and traffic verified on &lt;date&gt;&quot;.
      </p>
    </Card>
  )
}
