'use client'

import { Suspense, useCallback, useEffect, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Plus } from 'lucide-react'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { COUNTRIES, NICHES, PLATFORMS } from '@/utils/constants'
import {
  PARTNER_STATUS_LABELS, PARTNER_STATUSES, PARTNER_TYPE_LABELS, PARTNER_TYPES, type PartnerStatus,
} from '@/lib/outreach/rules'
import type { OutreachPartnerRow } from '@/lib/outreach/types'
import { readJson, useOutreach } from '@/components/admin/outreach/OutreachContext'
import { PartnerPanel } from '@/components/admin/outreach/PartnerPanel'
import { buttonClass, Card, DncBadge, ghostButtonClass, inputClass, selectClass } from '@/components/admin/outreach/ui'
import { countryCode, countryName } from '@/lib/outreach/database'

const PAGE = 50

const STATUS_CLASS: Record<PartnerStatus, string> = {
  new: 'bg-slate-700/60 text-slate-300',
  in_contact: 'bg-sky-900/50 text-sky-300',
  active: 'bg-emerald-900/50 text-emerald-300',
  paused: 'bg-amber-900/40 text-amber-300',
  not_a_fit: 'bg-slate-800 text-slate-400',
}

function PartnersContent() {
  const { me, team, ownerName, toast, version } = useOutreach()
  const router = useRouter()
  const sp = useSearchParams()
  const [q, setQ] = useState(sp.get('q') ?? '')
  const [country, setCountry] = useState(countryCode(sp.get('country')) ?? sp.get('country') ?? '')
  const [who, setWho] = useState(sp.get('who') === '1')
  const [platform, setPlatform] = useState('')
  const [niche, setNiche] = useState('')
  const [type, setType] = useState('')
  const [status, setStatus] = useState('')
  const [owner, setOwner] = useState('')
  const [deleted, setDeleted] = useState(false)
  // Briefing link: partners reaching 12 months without contact within 30 days.
  const [retentionDue, setRetentionDue] = useState(sp.get('retention_due') === '1')
  const [offset, setOffset] = useState(0)
  const [rows, setRows] = useState<OutreachPartnerRow[] | null>(null)
  const [total, setTotal] = useState(0)
  const [panel, setPanel] = useState<string | 'new' | null>(sp.get('open'))

  const load = useCallback(async () => {
    const qs = new URLSearchParams({ limit: String(PAGE), offset: String(offset) })
    if (q.trim()) {qs.set('q', q.trim())}
    if (country) {qs.set('country', country)}
    if (who && country) {qs.set('who', '1')}
    if (platform) {qs.set('platform', platform)}
    if (niche) {qs.set('niche', niche)}
    if (type) {qs.set('type', type)}
    if (status) {qs.set('status', status)}
    if (owner) {qs.set('owner', owner)}
    if (deleted) {qs.set('deleted', '1')}
    if (retentionDue) {qs.set('retention_due', '1')}
    const res = await fetch(`/api/admin/outreach/partners?${qs}`)
    const data = await readJson<{ partners: OutreachPartnerRow[]; total: number }>(res)
    if (!res.ok) {
      toast('error', data.error ?? 'Failed to load partners')
      setRows([])
      return
    }
    setRows(data.partners)
    setTotal(data.total)
  }, [q, country, who, platform, niche, type, status, owner, deleted, retentionDue, offset, toast])

  useEffect(() => {
    const t = setTimeout(() => void load(), 250)
    return () => clearTimeout(t)
  }, [load, version])

  const closePanel = () => {
    setPanel(null)
    if (sp.get('open')) {router.replace('/admin/outreach/partners')}
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-white">Partners</h1>
          <p className="text-sm text-slate-400">Agencies, talent managers and connectors who get us creators in a country or niche.</p>
        </div>
        <button onClick={() => setPanel('new')} className={buttonClass}><Plus className="h-4 w-4" /> Add partner</button>
      </div>

      <Card>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-slate-300">Who can get me creators in</span>
          <select value={who ? country : ''} onChange={(e) => { setCountry(e.target.value); setWho(!!e.target.value); setOffset(0) }} className={selectClass}>
            <option value="">Pick a country</option>
            {COUNTRIES.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
          </select>
          {who && country && (
            <button onClick={() => { setWho(false); setOffset(0) }} className={ghostButtonClass}>Show all partners</button>
          )}
          <span className="text-xs text-slate-500">
            {who && country ? `Partners covering ${countryName(country)}, most linked creators in ${countryName(country)} first.` : 'Sorted by the next follow-up.'}
            {me && !me.is_admin ? ' You see your own partners.' : ''}
          </span>
        </div>
      </Card>

      <div className="flex flex-wrap items-center gap-2">
        <input value={q} onChange={(e) => { setQ(e.target.value); setOffset(0) }} placeholder="Search name, company, email, P-id" className={`${inputClass} max-w-xs`} />
        {!who && (
          <select value={country} onChange={(e) => { setCountry(e.target.value); setOffset(0) }} className={selectClass} aria-label="Country">
            <option value="">All countries</option>
            {COUNTRIES.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
          </select>
        )}
        <select value={platform} onChange={(e) => { setPlatform(e.target.value); setOffset(0) }} className={selectClass} aria-label="Platform">
          <option value="">All platforms</option>
          {PLATFORMS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <select value={niche} onChange={(e) => { setNiche(e.target.value); setOffset(0) }} className={selectClass} aria-label="Niche">
          <option value="">All niches</option>
          {NICHES.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
        <select value={type} onChange={(e) => { setType(e.target.value); setOffset(0) }} className={selectClass} aria-label="Type">
          <option value="">All types</option>
          {PARTNER_TYPES.map((t) => <option key={t} value={t}>{PARTNER_TYPE_LABELS[t]}</option>)}
        </select>
        <select value={status} onChange={(e) => { setStatus(e.target.value); setOffset(0) }} className={selectClass} aria-label="Status">
          <option value="">All statuses</option>
          {PARTNER_STATUSES.map((s) => <option key={s} value={s}>{PARTNER_STATUS_LABELS[s]}</option>)}
        </select>
        {me?.is_admin && (
          <select value={owner} onChange={(e) => { setOwner(e.target.value); setOffset(0) }} className={selectClass} aria-label="Owner">
            <option value="">Everyone</option>
            <option value="me">Mine</option>
            <option value="none">Unassigned</option>
            {team.map((t) => <option key={t.user_id} value={t.user_id}>{t.display_name}</option>)}
          </select>
        )}
        <label className="flex items-center gap-1.5 text-sm text-slate-400" title="No contact for almost 12 months: retention removes them in 30 days unless active or paused">
          <input type="checkbox" checked={retentionDue} onChange={(e) => { setRetentionDue(e.target.checked); setOffset(0) }} /> 12 months soon
        </label>
        {me?.is_super_admin && (
          <label className="flex items-center gap-1.5 text-sm text-slate-400">
            <input type="checkbox" checked={deleted} onChange={(e) => { setDeleted(e.target.checked); setOffset(0) }} /> Deleted
          </label>
        )}
      </div>

      <Card>
        {!rows ? (
          <p className="text-sm text-slate-500">Loading…</p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-slate-500">{who && country ? `No partners cover ${countryName(country)} yet.` : 'No partners match these filters.'}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-slate-800 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-2 py-2">Id</th>
                  <th className="px-2 py-2">Name</th>
                  <th className="px-2 py-2">Type</th>
                  <th className="px-2 py-2">Countries</th>
                  <th className="px-2 py-2">Platforms</th>
                  <th className="px-2 py-2">Creators</th>
                  <th className="px-2 py-2">Status</th>
                  <th className="px-2 py-2">Owner</th>
                  <th className="px-2 py-2">Follow-up</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {rows.map((p) => (
                  <tr key={p.partner_id} onClick={() => setPanel(p.partner_id)} className="cursor-pointer hover:bg-slate-800/40">
                    <td className="px-2 py-2 font-mono text-xs text-slate-500">{p.partner_id}</td>
                    <td className="px-2 py-2">
                      <div className="flex items-center gap-2 text-slate-200">{p.name}{p.dnc && <DncBadge />}</div>
                      {p.company && <div className="text-xs text-slate-500">{p.company}</div>}
                    </td>
                    <td className="px-2 py-2 text-xs text-slate-400">{PARTNER_TYPE_LABELS[p.type]}</td>
                    <td className="max-w-[180px] truncate px-2 py-2 text-xs text-slate-400" title={p.countries.map(countryName).join(', ')}>{p.countries.map(countryName).join(', ')}</td>
                    <td className="px-2 py-2 text-xs text-slate-400">{p.platforms.map((id) => PLATFORMS.find((x) => x.id === id)?.name ?? id).join(', ')}</td>
                    <td className="px-2 py-2 text-xs text-slate-300">
                      {p.linked_creators}
                      {who && country ? <span className="text-slate-500"> ({p.linked_in_country ?? 0} in {countryName(country)})</span> : null}
                    </td>
                    <td className="px-2 py-2">
                      <span className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_CLASS[p.status]}`}>{PARTNER_STATUS_LABELS[p.status]}</span>
                    </td>
                    <td className="px-2 py-2 text-xs text-slate-400">{ownerName(p.owner_user_id)}</td>
                    <td className="px-2 py-2 text-xs text-slate-400">{p.follow_up_date ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {total > PAGE && (
          <div className="mt-3 flex items-center justify-end gap-2 text-sm text-slate-400">
            <span>{offset + 1}–{Math.min(offset + PAGE, total)} of {total.toLocaleString()}</span>
            <button disabled={offset === 0} onClick={() => setOffset(offset - PAGE)} className={ghostButtonClass}>Prev</button>
            <button disabled={offset + PAGE >= total} onClick={() => setOffset(offset + PAGE)} className={ghostButtonClass}>Next</button>
          </div>
        )}
      </Card>

      {panel && (
        <PartnerPanel
          key={panel}
          partnerId={panel === 'new' ? null : panel}
          onClose={closePanel}
          onSaved={() => { void load(); if (panel === 'new') {closePanel()} }}
        />
      )}
    </div>
  )
}

export default function OutreachPartnersPage() {
  useDocumentTitle('Outreach partners')
  return (
    <Suspense fallback={<p className="text-sm text-slate-500">Loading…</p>}>
      <PartnersContent />
    </Suspense>
  )
}
