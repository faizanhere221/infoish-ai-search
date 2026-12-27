'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Ban, Loader2, RotateCcw, Trash2, Undo2, X } from 'lucide-react'
import { useEscapeKey } from '@/hooks/useEscapeKey'
import { COUNTRIES, NICHES, PLATFORMS } from '@/utils/constants'
import {
  CHANNEL_LABELS, CHANNELS, karachiToday, PARTNER_STATUS_LABELS, PARTNER_STATUSES, PARTNER_TYPE_LABELS, PARTNER_TYPES,
  UNDO_WINDOW_MS, type PartnerStatus,
} from '@/lib/outreach/rules'
import type { DuplicateMatch, OutreachLeadRow, OutreachPartnerRow, PartnerCreatorLink } from '@/lib/outreach/types'
import { readJson, useOutreach } from '@/components/admin/outreach/OutreachContext'
import { DuplicateNotice } from '@/components/admin/outreach/LeadForm'
import { SearchPicker, searchCreators } from '@/components/admin/outreach/ManagedBy'
import { buttonClass, ghostButtonClass, inputClass, selectClass } from '@/components/admin/outreach/ui'
import { countryName } from '@/lib/outreach/database'

interface ActivityRow {
  id: string
  user_id: string | null
  action: string
  channel: string | null
  changes: Record<string, unknown> | null
  undone_at: string | null
  created_at: string
}

interface Detail {
  partner: OutreachPartnerRow
  creators: PartnerCreatorLink[]
  introducer: PartnerCreatorLink | null
  activity: ActivityRow[]
}

const TEXT_FIELDS: { name: string; label: string; wide?: boolean; area?: boolean }[] = [
  { name: 'name', label: 'Name' },
  { name: 'company', label: 'Company' },
  { name: 'email', label: 'Email' },
  { name: 'phone', label: 'Phone / WhatsApp' },
  { name: 'linkedin', label: 'LinkedIn' },
  { name: 'website', label: 'Website' },
  { name: 'source', label: 'How we met (source)', wide: true },
  { name: 'terms', label: 'Terms: rates, commission, how they work', wide: true, area: true },
  { name: 'response_time', label: 'Typical response time' },
  { name: 'follow_up_date', label: 'Next follow-up (YYYY-MM-DD)' },
  { name: 'other_creators', label: 'Creators they represent who are not leads yet', wide: true, area: true },
  { name: 'notes', label: 'Notes', wide: true, area: true },
]

const ACTION_TEXT: Record<string, string> = {
  partner_added: 'Added', partner_edited: 'Edited', partner_contacted: 'Contacted', partner_note: 'Note',
  partner_status: 'Status changed', partner_linked: 'Linked creator', partner_unlinked: 'Removed creator link',
  partner_deleted: 'Deleted', partner_restored: 'Restored',
}

function MultiPick({ options, value, onChange }: { options: { id: string; label: string }[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((o) => {
        const on = value.includes(o.id)
        return (
          <button key={o.id} type="button" onClick={() => onChange(on ? value.filter((v) => v !== o.id) : [...value, o.id])}
            className={`rounded-full border px-2.5 py-1 text-xs ${on ? 'border-violet-500 bg-violet-600/30 text-white' : 'border-slate-700 text-slate-400 hover:text-white'}`}>
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

function activityText(a: ActivityRow): string {
  const c = a.changes ?? {}
  const parts: string[] = [ACTION_TEXT[a.action] ?? a.action]
  if (a.channel) {parts.push(`via ${CHANNEL_LABELS[a.channel as keyof typeof CHANNEL_LABELS] ?? a.channel}`)}
  const status = c.status as { old?: string; new?: string } | undefined
  if (a.action === 'partner_status' && status) {
    parts.push(`${PARTNER_STATUS_LABELS[status.old as PartnerStatus] ?? status.old} → ${PARTNER_STATUS_LABELS[status.new as PartnerStatus] ?? status.new}`)
  }
  if (typeof c.creator === 'string') {parts.push(c.creator)}
  if (a.action === 'partner_edited') {parts.push(Object.keys(c).join(', '))}
  if (typeof c.note === 'string') {parts.push(`: ${c.note}`)}
  return parts.join(' ')
}

// Add / edit one partner: fields, logged contacts / notes / status (undo
// for 10 minutes), linked creators, how we met, activity history.
export function PartnerPanel({ partnerId, onClose, onSaved }: {
  partnerId: string | null // null: add a new partner
  onClose: () => void
  onSaved: () => void
}) {
  const { team, me, toast, ownerName } = useOutreach()
  useEscapeKey(onClose)
  const [detail, setDetail] = useState<Detail | null>(null)
  const [values, setValues] = useState<Record<string, string>>({ type: 'talent_manager', owner_user_id: me?.user_id ?? '' })
  const [initial, setInitial] = useState<Record<string, string>>({})
  const [arrays, setArrays] = useState<{ countries: string[]; platforms: string[]; niches: string[] }>({ countries: [], platforms: [], niches: [] })
  const [initialArrays, setInitialArrays] = useState(arrays)
  const [introducedBy, setIntroducedBy] = useState<string | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [duplicates, setDuplicates] = useState<DuplicateMatch[]>([])
  // A creator's email this partner keeps (it manages them): no clash, the
  // save links that creator (schema 22).
  const [shared, setShared] = useState<DuplicateMatch[]>([])
  const [dnc, setDnc] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [note, setNote] = useState('')
  const [channel, setChannel] = useState('email')
  const [nextDate, setNextDate] = useState('')
  const [status, setStatus] = useState<PartnerStatus>('in_contact')
  const [lastUndo, setLastUndo] = useState<{ id: string; until: number } | null>(null)
  const [now, setNow] = useState(Date.now())
  const canChangeOwner = !!me?.is_admin
  // The page passes a new onClose each render; a ref keeps load() stable.
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  const load = useCallback(async () => {
    if (!partnerId) {return}
    const res = await fetch(`/api/admin/outreach/partners/${encodeURIComponent(partnerId)}`)
    const data = await readJson<Detail>(res)
    if (!res.ok) {
      toast('error', data.error ?? 'Failed to load partner')
      onCloseRef.current()
      return
    }
    setDetail(data)
    const p = data.partner as unknown as Record<string, unknown>
    const v: Record<string, string> = {}
    for (const f of [...TEXT_FIELDS.map((t) => t.name), 'type', 'owner_user_id']) {v[f] = p[f] === null || p[f] === undefined ? '' : String(p[f])}
    setValues(v)
    setInitial(v)
    const a = { countries: data.partner.countries, platforms: data.partner.platforms, niches: data.partner.niches }
    setArrays(a)
    setInitialArrays(a)
    setIntroducedBy(data.partner.introduced_by)
    setStatus(data.partner.status)
  }, [partnerId, toast])
  useEffect(() => { void load() }, [load])
  useEffect(() => {
    if (!lastUndo) {return}
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [lastUndo])

  // Live duplicate + DNC check on email, LinkedIn, website.
  const keySig = `${values.email ?? ''}|${values.linkedin ?? ''}|${values.website ?? ''}`
  useEffect(() => {
    if (!keySig.replace(/\|/g, '').trim()) {
      setDuplicates([])
      setShared([])
      setDnc([])
      return
    }
    const t = setTimeout(async () => {
      const qs = new URLSearchParams({ email: values.email ?? '', linkedin: values.linkedin ?? '', website: values.website ?? '' })
      if (partnerId) {qs.set('exclude', partnerId)}
      if (introducedBy) {qs.set('introduced_by', introducedBy)}
      const res = await fetch(`/api/admin/outreach/partners/check?${qs}`)
      const data = await readJson<{ duplicates: DuplicateMatch[]; dnc: string[]; shared?: DuplicateMatch[] }>(res)
      if (res.ok) {
        setDuplicates(data.duplicates)
        setShared(data.shared ?? [])
        setDnc(data.dnc)
      }
    }, 400)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keySig covers the three key fields
  }, [keySig, partnerId, introducedBy])

  const set = (k: string, v: string) => setValues((prev) => ({ ...prev, [k]: v }))

  const save = async () => {
    setSaving(true)
    setErrors({})
    const body: Record<string, unknown> = {}
    for (const k of Object.keys(values)) {
      if (partnerId && values[k] === initial[k]) {continue}
      if (k === 'owner_user_id' && !canChangeOwner) {continue}
      body[k] = values[k] === '' ? null : values[k]
    }
    for (const k of ['countries', 'platforms', 'niches'] as const) {
      if (!partnerId || JSON.stringify(arrays[k]) !== JSON.stringify(initialArrays[k])) {body[k] = arrays[k]}
    }
    if (!partnerId || introducedBy !== (detail?.partner.introduced_by ?? null)) {body.introduced_by = introducedBy}
    if (partnerId && Object.keys(body).length === 0) {
      setSaving(false)
      onClose()
      return
    }
    const res = await fetch(partnerId ? `/api/admin/outreach/partners/${encodeURIComponent(partnerId)}` : '/api/admin/outreach/partners', {
      method: partnerId ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    const data = await readJson<{ partner: OutreachPartnerRow; fields?: Record<string, string>; duplicates?: DuplicateMatch[] }>(res)
    setSaving(false)
    if (!res.ok) {
      if (data.fields) {setErrors(data.fields)}
      if (data.duplicates) {setDuplicates(data.duplicates)}
      toast('error', data.error ?? 'Save failed')
      return
    }
    toast('success', partnerId ? `${partnerId} saved` : `${data.partner.partner_id} added`)
    onSaved()
  }

  const act = async (action: 'contacted' | 'note' | 'status') => {
    if (!partnerId) {return}
    const body: Record<string, unknown> = { action }
    if (note.trim()) {body.note = note.trim()}
    if (action === 'contacted') {body.channel = channel}
    if (action === 'status') {body.status = status}
    if (nextDate) {body.follow_up_date = nextDate}
    const res = await fetch(`/api/admin/outreach/partners/${encodeURIComponent(partnerId)}/actions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    const data = await readJson<{ activity_id: string }>(res)
    if (!res.ok) {
      toast('error', data.error ?? 'Failed to log')
      return
    }
    setNote('')
    setNextDate('')
    setLastUndo({ id: data.activity_id, until: Date.now() + UNDO_WINDOW_MS })
    toast('success', action === 'contacted' ? 'Contact logged' : action === 'note' ? 'Note added' : 'Status changed')
    await load()
    onSaved()
  }

  const undo = async () => {
    if (!lastUndo) {return}
    const res = await fetch('/api/admin/outreach/partners/undo', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activity_id: lastUndo.id }),
    })
    const data = await readJson<{ message: string }>(res)
    if (!res.ok) {
      toast('error', data.error ?? 'Undo failed')
      return
    }
    setLastUndo(null)
    toast('success', 'Undone')
    await load()
    onSaved()
  }

  const setLink = async (leadId: string, link: boolean) => {
    if (!partnerId) {return}
    const res = await fetch(`/api/admin/outreach/partners/${encodeURIComponent(partnerId)}/creators`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lead_id: leadId, link }),
    })
    const data = await readJson<{ message: string }>(res)
    if (!res.ok) {
      toast('error', data.error ?? 'Failed to update')
      return
    }
    await load()
    onSaved()
  }

  const setDeleted = async (deleted: boolean) => {
    if (!partnerId) {return}
    const res = await fetch(`/api/admin/outreach/partners/${encodeURIComponent(partnerId)}${deleted ? '' : '/restore'}`, { method: deleted ? 'DELETE' : 'POST' })
    const data = await readJson<{ message: string }>(res)
    if (!res.ok) {
      toast('error', data.error ?? 'Failed')
      return
    }
    toast('success', data.message)
    onSaved()
    onClose()
  }

  const isDeleted = !!detail?.partner.deleted_at
  const undoLeft = lastUndo ? Math.max(0, Math.ceil((lastUndo.until - now) / 1000)) : 0

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50" onClick={onClose}>
      <div className="flex h-full w-full max-w-2xl flex-col border-l border-slate-800 bg-slate-900 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <h2 className="text-base font-semibold text-white">{partnerId ? `${partnerId} ${detail?.partner.name ?? ''}` : 'Add partner'}</h2>
          <button onClick={onClose} className="text-slate-500 hover:text-white" aria-label="Close"><X className="h-5 w-5" /></button>
        </div>
        {partnerId && !detail ? (
          <p className="p-5 text-sm text-slate-500">Loading…</p>
        ) : (
          <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {isDeleted && <div className="rounded-lg border border-red-800 bg-red-950/50 px-3 py-2 text-sm text-red-200">Deleted. A super admin restores it below.</div>}
            <DuplicateNotice duplicates={duplicates} />
            {shared.length > 0 && duplicates.length === 0 && (
              <div className="rounded-lg border border-slate-700 bg-slate-800/60 px-3 py-2 text-sm text-slate-300">
                Same email as {shared.map((d) => d.lead_id).join(', ')}. {partnerId ? 'This partner manages that creator, so the email stays.' : 'Saving adds the partner and links that creator ("Managed by").'}
              </div>
            )}
            {dnc.length > 0 && (
              <div className="flex items-start gap-2 rounded-lg border border-red-800 bg-red-950/50 px-3 py-2 text-sm text-red-200">
                <Ban className="mt-0.5 h-4 w-4 flex-shrink-0" />
                <span>On the do-not-contact list: {dnc.map((h) => h.replace(':', ' ')).join(', ')}</span>
              </div>
            )}

            {partnerId && detail && !isDeleted && (
              <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="text-slate-400">Status</span>
                  <select value={status} onChange={(e) => setStatus(e.target.value as PartnerStatus)} className={selectClass}>
                    {PARTNER_STATUSES.map((s) => <option key={s} value={s}>{PARTNER_STATUS_LABELS[s]}</option>)}
                  </select>
                  <button type="button" disabled={status === detail.partner.status} onClick={() => void act('status')} className={ghostButtonClass}>Set status</button>
                  <span className="ml-auto text-xs text-slate-500">
                    Last contact: {detail.partner.last_contacted_at ? karachiToday(new Date(detail.partner.last_contacted_at)) : 'never'}
                  </span>
                </div>
                <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="What happened, what they said (optional for a contact)" className={inputClass} />
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <select value={channel} onChange={(e) => setChannel(e.target.value)} className={selectClass} aria-label="Channel">
                    {CHANNELS.map((c) => <option key={c} value={c}>{CHANNEL_LABELS[c]}</option>)}
                  </select>
                  <input type="date" value={nextDate} onChange={(e) => setNextDate(e.target.value)} className={`${selectClass}`} aria-label="Next follow-up" title="Next follow-up" />
                  <button type="button" onClick={() => void act('contacted')} className={buttonClass}>Log contact</button>
                  <button type="button" disabled={!note.trim()} onClick={() => void act('note')} className={ghostButtonClass}>Add note</button>
                  {lastUndo && undoLeft > 0 && (
                    <button type="button" onClick={() => void undo()} className={ghostButtonClass}><Undo2 className="h-4 w-4" /> Undo ({undoLeft}s)</button>
                  )}
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-400">Type</label>
                <select value={values.type ?? 'talent_manager'} onChange={(e) => set('type', e.target.value)} className={`${selectClass} w-full`}>
                  {PARTNER_TYPES.map((t) => <option key={t} value={t}>{PARTNER_TYPE_LABELS[t]}</option>)}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-400">Owner</label>
                <select value={values.owner_user_id ?? ''} onChange={(e) => set('owner_user_id', e.target.value)} disabled={!canChangeOwner}
                  title={canChangeOwner ? undefined : 'Only admins change the owner'} className={`${selectClass} w-full disabled:opacity-60`}>
                  <option value="">Unassigned</option>
                  {team.map((t) => <option key={t.user_id} value={t.user_id}>{t.display_name}</option>)}
                </select>
              </div>
              {TEXT_FIELDS.map((f) => (
                <div key={f.name} className={f.wide ? 'col-span-2' : ''}>
                  <label className="mb-1 block text-xs font-medium text-slate-400">{f.label}</label>
                  {f.area
                    ? <textarea value={values[f.name] ?? ''} onChange={(e) => set(f.name, e.target.value)} rows={3} className={inputClass} />
                    : <input value={values[f.name] ?? ''} onChange={(e) => set(f.name, e.target.value)} className={inputClass} />}
                  {errors[f.name] && <p className="mt-1 text-xs text-red-400">{errors[f.name]}</p>}
                </div>
              ))}
            </div>

            {([
              ['countries', 'Countries covered', COUNTRIES.map((c) => ({ id: c.code, label: c.name }))],
              ['platforms', 'Platforms', PLATFORMS.map((p) => ({ id: p.id, label: p.name }))],
              ['niches', 'Niches', NICHES.map((n) => ({ id: n, label: n }))],
            ] as const).map(([key, label, options]) => (
              <div key={key}>
                <label className="mb-1 block text-xs font-medium text-slate-400">{label}</label>
                <MultiPick options={[...options]} value={arrays[key]} onChange={(v) => setArrays((prev) => ({ ...prev, [key]: v }))} />
                {errors[key] && <p className="mt-1 text-xs text-red-400">{errors[key]}</p>}
              </div>
            ))}

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-400">Introduced by (creator lead)</label>
              {introducedBy ? (
                <div className="flex items-center gap-2 text-sm text-slate-200">
                  <span className="font-mono text-xs text-slate-500">{introducedBy}</span>
                  {detail?.introducer?.lead_id === introducedBy ? detail.introducer.name : null}
                  <button type="button" onClick={() => setIntroducedBy(null)} className="text-slate-500 hover:text-red-300" aria-label="Clear introducer"><X className="h-4 w-4" /></button>
                </div>
              ) : (
                <SearchPicker<OutreachLeadRow> placeholder="Search creator leads by name, email or C-id" search={searchCreators}
                  label={(c) => ({ id: c.lead_id, text: String((c as unknown as { name?: string }).name ?? '') })}
                  onPick={(c) => setIntroducedBy(c.lead_id)} />
              )}
              {errors.introduced_by && <p className="mt-1 text-xs text-red-400">{errors.introduced_by}</p>}
            </div>

            {partnerId && detail && (
              <div className="border-t border-slate-800 pt-4">
                <h3 className="mb-2 text-sm font-semibold text-white">Creators they represent ({detail.creators.length})</h3>
                <ul className="mb-2 space-y-1 text-sm">
                  {detail.creators.map((c) => (
                    <li key={c.lead_id} className="flex items-center gap-2">
                      <span className="font-mono text-xs text-slate-500">{c.lead_id}</span>
                      {c.visible
                        ? <Link href={`/admin/outreach/creators?q=${encodeURIComponent(c.lead_id)}`} className="text-violet-300 hover:underline">{c.name ?? c.lead_id}</Link>
                        : <span className="text-slate-300">{c.name ?? c.lead_id}</span>}
                      <span className="text-xs text-slate-500">{[c.country ? countryName(c.country) : null, c.niche, c.visible ? null : `owner ${ownerName(c.owner_user_id)}`].filter(Boolean).join(' · ')}</span>
                      {!isDeleted && c.visible && (
                        <button type="button" onClick={() => void setLink(c.lead_id, false)} className="ml-auto text-slate-500 hover:text-red-300" aria-label={`Remove ${c.lead_id}`}><X className="h-4 w-4" /></button>
                      )}
                    </li>
                  ))}
                </ul>
                {!isDeleted && (
                  <SearchPicker<OutreachLeadRow> placeholder="Link a creator lead: search by name, email or C-id" search={searchCreators}
                    label={(c) => ({ id: c.lead_id, text: String((c as unknown as { name?: string }).name ?? '') })}
                    onPick={(c) => setLink(c.lead_id, true)} />
                )}
              </div>
            )}

            {partnerId && detail && (
              <div className="border-t border-slate-800 pt-4">
                <h3 className="mb-2 text-sm font-semibold text-white">Activity</h3>
                <ul className="space-y-1 text-xs text-slate-400">
                  {detail.activity.map((a) => (
                    <li key={a.id} className={a.undone_at ? 'line-through opacity-60' : ''}>
                      <span className="text-slate-500">{a.created_at.slice(0, 16).replace('T', ' ')}</span> · {ownerName(a.user_id)} · {activityText(a)}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
        <div className="flex items-center justify-end gap-2 border-t border-slate-800 px-5 py-3">
          {partnerId && me?.is_super_admin && detail && (
            isDeleted
              ? <button onClick={() => void setDeleted(false)} className={`${ghostButtonClass} mr-auto`}><RotateCcw className="h-4 w-4" /> Restore</button>
              : <button onClick={() => void setDeleted(true)} className={`${ghostButtonClass} mr-auto text-red-300`}><Trash2 className="h-4 w-4" /> Delete</button>
          )}
          <button onClick={onClose} className={ghostButtonClass}>Cancel</button>
          {!isDeleted && (
            <button onClick={() => void save()} disabled={saving || (!partnerId && duplicates.length > 0)} className={buttonClass}>
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              {partnerId ? 'Save' : 'Add partner'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
