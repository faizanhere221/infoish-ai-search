'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { AlertTriangle, Check, ChevronDown, ChevronRight, Pencil, RotateCcw, ShieldOff, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  AGENT_STATUS_ACTIONS, appliesOnApprove, APPROVAL_TYPE_LABELS, approvalSummary, type ApprovalDecision, type ApprovalRow,
} from '@/lib/outreach/approvals'
import { isSeoAgentItem, seoSummary } from '@/lib/seo/approval-rules'
import { SeoApprovalDetails } from '@/components/admin/seo/SeoApprovalDetails'
import { pktTime, PostDraftDetails } from '@/components/admin/posts/PostDraftDetails'
import { CURRENCIES, DB_PLATFORM_LABELS, DB_PLATFORMS, RATE_FORMAT_LABELS, RATE_FORMATS } from '@/lib/outreach/database'
import { approvalTagLabel, CONTACT_ROLE_TAG_LABELS, CONTACT_ROLE_TAGS, PARTNER_TYPE_LABELS, PARTNER_TYPES } from '@/lib/outreach/rules'
import { ReasonDialog } from '@/components/admin/ReasonDialog'
import { VettingBadge } from '@/components/admin/outreach/database/VettingPanel'
import { ShortlistTable } from '@/components/admin/outreach/BriefPanel'
import { shortlistCsv, shortlistPlainText, shortlistVersion, type ShortlistRow, type ShortlistTotals } from '@/lib/outreach/shortlist'
import {
  VETTING_PERIOD_LABELS, VETTING_SOURCE_LABELS, vettingReasons, vettingVerdict, verifiedLine,
  type VettingCountry, type VettingPeriod, type VettingSource, type VettingSummary,
} from '@/lib/outreach/vetting'
import { buttonClass, ExternalLink, ghostButtonClass, inputClass, selectClass } from '@/components/admin/outreach/ui'
import { EMAIL_NAME_MAX, cleanEmailName, replaceCompanyName } from '@/lib/outreach/sending'

export type ApprovalItem = ApprovalRow & {
  lead_name: string | null
  decided_by_name: string | null
  // Shortlists: where each creator's vetting stands today (GET /approvals).
  shortlist_vetting?: Record<string, VettingSummary>
  // Post drafts: the post's state now (GET /approvals).
  post?: { status: string; posted_url: string | null; version: number; approval_id: string | null } | null
}

type Payload = Record<string, unknown>
type Rate = { platform?: string; format?: string; price?: unknown; currency?: string; usage_note?: string | null }

function leadHref(leadId: string | null): string | null {
  if (!leadId) {return null}
  if (/^C-\d+$/.test(leadId)) {return `/admin/outreach/creators?q=${encodeURIComponent(leadId)}`}
  if (/^B-\d+$/.test(leadId)) {return `/admin/outreach/brands?q=${encodeURIComponent(leadId)}`}
  if (/^P-\d+$/.test(leadId)) {return `/admin/outreach/partners?open=${encodeURIComponent(leadId)}`}
  return null
}

const PRIORITY_STYLE: Record<string, string> = {
  opt_out: 'bg-red-500/15 text-red-300 border-red-500/40',
  urgent: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
  normal: 'bg-slate-800 text-slate-400 border-slate-700',
}

const listText = (v: unknown): string => (Array.isArray(v) ? v.join(', ') : v === null || v === undefined ? '' : String(v))
const fromListText = (s: string): string[] => s.split(',').map((x) => x.trim()).filter(Boolean)

const DB_LIST_FIELDS = ['payment_methods', 'audience_countries', 'audience_languages', 'past_collabs', 'tags']
const DB_FIELD_LABELS: Record<string, string> = {
  availability: 'Availability (available, limited, booked)', next_available_date: 'Next available (YYYY-MM-DD)',
  min_lead_days: 'Days of notice', payment_methods: 'Payment methods (wise, payoneer, bank, paypal)',
  upfront_pct: 'Upfront %', audience_countries: 'Top audience countries', audience_languages: 'Audience languages',
  past_collabs: 'Past collaborations', followers: 'Followers (platform: count)', tags: 'Tags', notes: 'Notes (added with a date)',
}

// Agent 2 items: tier, kind and page in one line.
function seoMetaLine(p: Payload): string | null {
  const parts = [
    typeof p.tier === 'number' || typeof p.tier === 'string' ? `Tier ${String(p.tier)}` : null,
    typeof p.kind === 'string' ? p.kind.replace(/_/g, ' ') : null,
    typeof p.path === 'string' && p.path ? p.path : typeof p.slug === 'string' ? `/blog/${p.slug}` : null,
  ].filter(Boolean)
  return parts.length ? parts.join(' · ') : null
}

// Agent 5's vetting check, read off the creator's analytics: the numbers as
// shown, the verdict the fixed rules give them. Presenter is the reviewer's call.
function VettingProposal({ vetting, onChange, onRemove }: { vetting: Payload; onChange: (v: Payload) => void; onRemove: () => void }) {
  const ads = Number(vetting.ads_share_pct)
  const target = Number(vetting.target_country_share_pct)
  const presenter = typeof vetting.presenter_real === 'boolean' ? vetting.presenter_real : null
  const verdict = Number.isFinite(ads) && Number.isFinite(target) ? vettingVerdict(ads, target, presenter) : null
  const countries = Array.isArray(vetting.top_countries) ? (vetting.top_countries as VettingCountry[]) : []
  const num = (v: string) => (v.trim() === '' ? null : Number(v))
  return (
    <div className="rounded border border-slate-700 p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-medium text-slate-300">
          Vetting check · {VETTING_SOURCE_LABELS[vetting.source as VettingSource] ?? String(vetting.source)} · {VETTING_PERIOD_LABELS[vetting.period as VettingPeriod] ?? String(vetting.period)}
        </p>
        <button onClick={onRemove} className="text-xs text-slate-500 hover:text-red-300">Leave the check out</button>
      </div>
      <div className="grid gap-2 md:grid-cols-4">
        <label className="flex flex-col gap-1 text-xs text-slate-400">
          Date of the numbers
          <input type="date" value={String(vetting.checked_at ?? '')} onChange={(e) => onChange({ ...vetting, checked_at: e.target.value })} className={inputClass} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-400">
          YouTube advertising traffic %
          <input defaultValue={String(vetting.ads_share_pct ?? '')} onBlur={(e) => onChange({ ...vetting, ads_share_pct: num(e.target.value) })} className={inputClass} inputMode="decimal" />
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-400">
          US + UK + CA + EU + AU %
          <input defaultValue={String(vetting.target_country_share_pct ?? '')} onBlur={(e) => onChange({ ...vetting, target_country_share_pct: num(e.target.value) })} className={inputClass} inputMode="decimal" />
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-400">
          Real presenter on camera
          <select value={vetting.presenter_real === true ? 'yes' : vetting.presenter_real === false ? 'no' : ''}
            onChange={(e) => onChange({ ...vetting, presenter_real: e.target.value === '' ? null : e.target.value === 'yes' })} className={selectClass}>
            <option value="">Not checked</option>
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </select>
        </label>
      </div>
      {countries.length > 0 && (
        <p className="mt-2 text-xs text-slate-400">Countries shown: {countries.map((c) => `${c.country} ${c.pct}%`).join(', ')}</p>
      )}
      {verdict && (
        <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-300">
          Verdict when saved: <VettingBadge status={verdict} />
          {vettingReasons(ads, target, presenter).join(', ')}
        </p>
      )}
      <p className="mt-1 text-xs text-slate-500">Check the numbers against the screenshot or PDF in the thread.</p>
    </div>
  )
}

// Every creator on a shortlist with its vetting today. Approving is refused
// while any of them lacks a green or amber check from the last 90 days.
function ShortlistVetting({ ids, vetting }: { ids: string[]; vetting: Record<string, VettingSummary> | undefined }) {
  return (
    <div className="rounded-lg border border-slate-800 p-3">
      <p className="mb-2 text-xs uppercase tracking-wide text-slate-500">Creators and vetting</p>
      <ul className="space-y-1 text-sm">
        {ids.map((id) => {
          const v = vetting?.[id]
          return (
            <li key={id} className="flex flex-wrap items-center gap-2 text-slate-300">
              <Link href={`/admin/outreach/database/creators/${id}`} className="font-mono text-xs text-violet-300 hover:underline">{id}</Link>
              <VettingBadge status={v?.status ?? 'none'} />
              {v?.checked_at && <span className="text-xs text-slate-400">checked {v.checked_at}</span>}
              {v && (v.status === 'amber' || v.status === 'red') && <span className="text-xs text-amber-200">{v.reasons.join(', ')}</span>}
              {v && (v.status === 'green' || v.status === 'amber') && v.checked_at && <span className="text-xs text-slate-500">Brand sees: {verifiedLine(v.checked_at)}</span>}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

// Payload editors: what approving does, editable before Edit & approve.
function PayloadEditor({ item, payload, onChange }: { item: ApprovalItem; payload: Payload; onChange: (p: Payload) => void }) {
  if (item.type === 'status_change') {
    const actions: readonly string[] = item.lead_type === 'brand' ? AGENT_STATUS_ACTIONS.brand : AGENT_STATUS_ACTIONS.creator
    const nc = (payload.new_contact as Payload | null | undefined) ?? null
    const setNc = (k: string, v: string) => onChange({ ...payload, new_contact: { ...nc, [k]: v.trim() === '' ? null : v } })
    return (
      <div className="space-y-3">
        <label className="flex items-center gap-2 text-sm text-slate-300">
          Set status to
          <select value={String(payload.action ?? '')} onChange={(e) => onChange({ ...payload, action: e.target.value })} className={selectClass}>
            {actions.map((a) => <option key={a} value={a}>{a.replace(/_/g, ' ')}</option>)}
          </select>
        </label>
        {typeof payload.add_email === 'string' && payload.add_email && (
          <p className="rounded-lg border border-white/10 p-3 text-xs text-slate-400">
            Matched by thread: this reply came from {payload.add_email}, which {item.lead_id} does not have yet. Approving adds it
            to {item.lead_id} (as the main email if it has none, else as an extra email; the main email stays), then sets the status.
          </p>
        )}
        {nc && (
          <div className="rounded-lg border border-white/10 p-3">
            <p className="mb-2 text-xs text-slate-400">
              {String(nc.email)} is not a contact of {item.lead_id} yet. Approving adds them as a contact, then sets the status for them.
            </p>
            <div className="grid gap-2 md:grid-cols-4">
              {(['first_name', 'last_name', 'title'] as const).map((k) => (
                <label key={k} className="flex flex-col gap-1 text-xs text-slate-400">
                  {k === 'first_name' ? 'First name' : k === 'last_name' ? 'Last name' : 'Title'}
                  <input value={String(nc[k] ?? '')} onChange={(e) => setNc(k, e.target.value)} className={inputClass} />
                </label>
              ))}
              <label className="flex flex-col gap-1 text-xs text-slate-400">
                Role
                <select value={String(nc.role_tag ?? 'unknown')} onChange={(e) => setNc('role_tag', e.target.value)} className={selectClass}>
                  {CONTACT_ROLE_TAGS.map((r) => <option key={r} value={r}>{CONTACT_ROLE_TAG_LABELS[r]}</option>)}
                </select>
              </label>
            </div>
          </div>
        )}
      </div>
    )
  }
  if (item.type === 'database_update') {
    const fields = (payload.fields as Payload | undefined) ?? {}
    const rates = ((payload.rates as Rate[] | undefined) ?? [])
    const setField = (k: string, v: string) => {
      const next = { ...fields }
      if (v.trim() === '') {delete next[k]}
      else if (DB_LIST_FIELDS.includes(k)) {next[k] = fromListText(v)}
      else if (k === 'min_lead_days' || k === 'upfront_pct') {next[k] = Number(v)}
      else {next[k] = v}
      onChange({ ...payload, fields: next })
    }
    const setRate = (i: number, patch: Partial<Rate>) => onChange({ ...payload, rates: rates.map((r, j) => (j === i ? { ...r, ...patch } : r)) })
    const persona = Array.isArray(payload.quality_flags) && payload.quality_flags.includes('persona')
    const vetting = payload.vetting && typeof payload.vetting === 'object' ? (payload.vetting as Payload) : null
    return (
      <div className="space-y-3">
        {vetting && (
          <VettingProposal
            vetting={vetting}
            onChange={(v) => onChange({ ...payload, vetting: v })}
            onRemove={() => { const next = { ...payload }; delete next.vetting; onChange(next) }}
          />
        )}
        {persona && (
          <p className="rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            Possible persona account: one person offering several accounts, or a celebrity or fictional name. Check before pitching.
          </p>
        )}
        <label className="flex items-center gap-2 text-xs text-slate-400">
          <input type="checkbox" checked={persona} onChange={(e) => onChange({ ...payload, quality_flags: e.target.checked ? ['persona'] : [] })} />
          Tag as persona account
        </label>
        <div className="grid gap-2 md:grid-cols-2">
          {Object.keys(DB_FIELD_LABELS).filter((k) => k in fields || k === 'notes').map((k) => (
            <label key={k} className="flex flex-col gap-1 text-xs text-slate-400">
              {DB_FIELD_LABELS[k]}
              {k === 'followers' ? (
                <input value={JSON.stringify(fields[k] ?? {})} readOnly className={cn(inputClass, 'opacity-70')} />
              ) : (
                <input defaultValue={listText(fields[k])} onBlur={(e) => setField(k, e.target.value)} className={inputClass} />
              )}
            </label>
          ))}
        </div>
        <div>
          <p className="mb-1 text-xs text-slate-400">Rates</p>
          {rates.length === 0 && <p className="text-xs text-slate-500">No rates in this reply.</p>}
          {rates.map((r, i) => (
            <div key={i} className="mb-1 flex flex-wrap items-center gap-2">
              <select value={r.platform ?? ''} onChange={(e) => setRate(i, { platform: e.target.value })} className={selectClass}>
                {DB_PLATFORMS.map((p) => <option key={p} value={p}>{DB_PLATFORM_LABELS[p]}</option>)}
              </select>
              <select value={r.format ?? ''} onChange={(e) => setRate(i, { format: e.target.value })} className={selectClass}>
                {RATE_FORMATS.map((f) => <option key={f} value={f}>{RATE_FORMAT_LABELS[f]}</option>)}
              </select>
              <input defaultValue={String(r.price ?? '')} onBlur={(e) => setRate(i, { price: e.target.value })} className={cn(inputClass, 'w-28')} aria-label="Price" />
              <select value={r.currency ?? 'USD'} onChange={(e) => setRate(i, { currency: e.target.value })} className={selectClass}>
                {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              <button onClick={() => onChange({ ...payload, rates: rates.filter((_, j) => j !== i) })} className="rounded p-1 text-slate-500 hover:text-red-400" aria-label="Remove rate">
                <X className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
      </div>
    )
  }
  if (item.type === 'partner_link') {
    const partner = (payload.partner as Payload | undefined) ?? null
    const leadIds = (payload.lead_ids as string[] | undefined) ?? []
    const setP = (k: string, v: unknown) => onChange({ ...payload, partner: { ...(partner ?? {}), [k]: v } })
    return (
      <div className="space-y-2">
        {payload.partner_id ? (
          <p className="text-sm text-slate-300">Existing partner <span className="font-mono">{String(payload.partner_id)}</span></p>
        ) : partner && (
          <div className="grid gap-2 md:grid-cols-3">
            <label className="flex flex-col gap-1 text-xs text-slate-400">Name
              <input defaultValue={String(partner.name ?? '')} onBlur={(e) => setP('name', e.target.value)} className={inputClass} />
            </label>
            <label className="flex flex-col gap-1 text-xs text-slate-400">Type
              <select value={String(partner.type ?? 'talent_manager')} onChange={(e) => setP('type', e.target.value)} className={selectClass}>
                {PARTNER_TYPES.map((t) => <option key={t} value={t}>{PARTNER_TYPE_LABELS[t]}</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-slate-400">Email
              <input defaultValue={String(partner.email ?? '')} onBlur={(e) => setP('email', e.target.value || null)} className={inputClass} />
            </label>
            <label className="flex flex-col gap-1 text-xs text-slate-400">Company
              <input defaultValue={String(partner.company ?? '')} onBlur={(e) => setP('company', e.target.value || null)} className={inputClass} />
            </label>
            <label className="flex flex-col gap-1 text-xs text-slate-400 md:col-span-2">Terms
              <input defaultValue={String(partner.terms ?? '')} onBlur={(e) => setP('terms', e.target.value || null)} className={inputClass} />
            </label>
          </div>
        )}
        <label className="flex flex-col gap-1 text-xs text-slate-400">Link to creators (C-0123, comma-separated)
          <input defaultValue={leadIds.join(', ')} onBlur={(e) => onChange({ ...payload, lead_ids: fromListText(e.target.value) })} className={inputClass} />
        </label>
      </div>
    )
  }
  return null
}

export function ApprovalCard({ item, onDecide }: {
  item: ApprovalItem
  onDecide: (item: ApprovalItem, decision: ApprovalDecision, body: { draft?: string | null; payload?: Payload; note?: string | null }) => Promise<boolean>
}) {
  const [open, setOpen] = useState(item.priority !== 'normal')
  const [draft, setDraft] = useState(item.draft ?? '')
  const [payload, setPayload] = useState<Payload>(item.payload ?? {})
  const [busy, setBusy] = useState(false)
  const [dialog, setDialog] = useState<'reject' | 'redo' | null>(null)
  const pending = item.status === 'pending'
  const appliesChange = appliesOnApprove(item)
  // Agent 2 items (report, seo_proposal, brief, task, seed rule_change):
  // no sender, no match badges, no reply draft. Before, a `report` was not
  // an SEO type, so it showed "Unknown sender" and a clipped "Draft (edit
  // in place)" box that hid the report's Notes.
  const seo = isSeoAgentItem(item)
  const seoMeta = seo ? seoMetaLine(item.payload ?? {}) : null
  // Agent 1 post drafts: no sender or lead; the text, when to post and the facts used.
  const post = item.type === 'post_draft'
  const draftEdited = draft !== (item.draft ?? '')
  const payloadEdited = useMemo(() => JSON.stringify(payload) !== JSON.stringify(item.payload ?? {}), [payload, item.payload])
  const edited = draftEdited || payloadEdited
  const href = leadHref(item.lead_id)
  const ctx = item.context ?? {}

  const decide = async (decision: ApprovalDecision, note?: string) => {
    setBusy(true)
    const body: { draft?: string | null; payload?: Payload; note?: string | null } = { note: note ?? null }
    if (decision === 'edit_approve') {
      if (draftEdited) {body.draft = draft}
      if (payloadEdited) {body.payload = payload}
    }
    const ok = await onDecide(item, decision, body)
    setBusy(false)
    if (ok) {setDialog(null)}
  }

  return (
    <article className={cn('rounded-xl border bg-slate-900', item.priority === 'opt_out' ? 'border-red-500/40' : item.priority === 'urgent' ? 'border-amber-500/40' : 'border-slate-800')}>
      <header className="flex flex-wrap items-start gap-3 px-4 py-3">
        <button onClick={() => setOpen(!open)} className="mt-0.5 text-slate-500 hover:text-white" aria-label={open ? 'Collapse' : 'Expand'}>
          {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {seo
              ? <span className="rounded border border-violet-500/40 bg-violet-500/10 px-1.5 py-0.5 font-medium text-violet-300">SEO</span>
              : post
              ? <span className="rounded border border-sky-500/40 bg-sky-500/10 px-1.5 py-0.5 font-medium text-sky-300">Post</span>
              : <span className={cn('rounded border px-1.5 py-0.5 font-medium', PRIORITY_STYLE[item.priority])}>{approvalTagLabel(item.priority, item.lead_type, ctx.sender_kind)}</span>}
            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">{APPROVAL_TYPE_LABELS[item.type]}</span>
            <span className="text-slate-500">{item.agent} agent · {new Date(item.created_at).toLocaleString()}</span>
            {!seo && ctx.category && <span className="text-slate-500">· {ctx.category.replace(/_/g, ' ')}</span>}
            {!seo && ctx.confidence && ctx.confidence !== 'high' && <span className="text-amber-300">· {ctx.confidence} confidence</span>}
            {!seo && ctx.match_via?.startsWith('thread') && (
              <span className="rounded bg-sky-500/10 px-1.5 py-0.5 text-sky-300" title={ctx.match_via}>Matched by thread</span>
            )}
            {!seo && ctx.match_via?.startsWith('domain') && (
              <span className="rounded bg-sky-500/10 px-1.5 py-0.5 text-sky-300" title={ctx.match_via}>Matched by company domain</span>
            )}
          </div>
          {post ? (
            <>
              <p className="mt-1 text-sm text-white">{item.subject}</p>
              <p className="text-xs text-slate-400">Suggested {pktTime(String(ctx.suggested_at ?? ''))}{item.post?.status === 'posted' ? ' · posted' : ''}</p>
            </>
          ) : seo ? (
            <>
              <p className="mt-1 text-sm text-white">{item.subject ?? seoSummary(item)}</p>
              {seoMeta && <p className="text-xs text-slate-400">{seoMeta}</p>}
            </>
          ) : (
            <>
              <p className="mt-1 text-sm text-white">
                {href ? <Link href={href} className="text-violet-300 hover:underline">{item.lead_name ?? item.lead_id}</Link> : <span>{ctx.from ?? 'Unknown sender'}</span>}
                {item.lead_id && <span className="ml-1 font-mono text-xs text-slate-500">{item.lead_id}</span>}
                <span className="text-slate-400"> · {approvalSummary(item)}</span>
              </p>
              {item.subject && <p className="truncate text-xs text-slate-500">Subject: {item.subject}</p>}
            </>
          )}
          {item.apply_error && (
            <p className="mt-1 flex items-center gap-1 text-xs text-red-300"><AlertTriangle className="h-3.5 w-3.5" /> Not applied: {item.apply_error}</p>
          )}
          {ctx.late_reply && (
            <p className="mt-1 flex items-center gap-1 text-xs text-amber-300"><AlertTriangle className="h-3.5 w-3.5" /> Late reply: their message came {ctx.late_days ?? 7}+ days ago and waited while the queue was full.</p>
          )}
          {pending && (item.deferred_count ?? 0) > 0 && (
            <p className="mt-1 flex items-center gap-1 text-xs text-amber-300"><AlertTriangle className="h-3.5 w-3.5" /> Draft is 3+ days old: check it still fits.</p>
          )}
          {!pending && item.closed_reason && (
            <p className="mt-1 text-xs text-slate-500">
              Closed automatically{item.decided_at ? ` · ${new Date(item.decided_at).toLocaleString()}` : ''}{item.decision_note ? ` · ${item.decision_note}` : ''}
            </p>
          )}
          {!pending && !item.closed_reason && (
            <p className="mt-1 text-xs text-slate-500">
              {item.status} by {item.decided_by_name ?? 'an admin'}{item.decided_at ? ` · ${new Date(item.decided_at).toLocaleString()}` : ''}
              {item.applied_at ? ' · applied' : ''}{item.decision_note ? ` · "${item.decision_note}"` : ''}
            </p>
          )}
        </div>
      </header>

      {open && (
        <div className="space-y-4 border-t border-slate-800 px-4 py-4">
          {item.note && (
            <p className="rounded-lg border border-slate-700 bg-slate-800/60 px-3 py-2 text-sm text-slate-200"><span className="text-slate-400">{seo ? 'Why: ' : 'Agent note: '}</span>{item.note}</p>
          )}
          {(ctx.flags ?? []).length > 0 && (
            <div className="flex flex-wrap gap-1">
              {(ctx.flags ?? []).map((f) => <span key={f} className="rounded bg-amber-500/10 px-1.5 py-0.5 text-xs text-amber-300">{f.replace(/_/g, ' ')}</span>)}
            </div>
          )}

          {!seo && (ctx.thread ?? []).length > 0 && (
            <div>
              <p className="mb-1 text-xs uppercase tracking-wide text-slate-500">
                Thread{ctx.mailbox ? ` · ${ctx.mailbox}` : ''}{ctx.folder && ctx.folder !== 'INBOX' ? ` (${ctx.folder})` : ''}
              </p>
              <div className="max-h-96 space-y-2 overflow-y-auto">
                {(ctx.thread ?? []).map((m, i) => (
                  <div key={i} className="rounded-lg border border-slate-800 bg-slate-950/50 px-3 py-2">
                    <p className="mb-1 text-xs text-slate-500">{m.from ?? 'Unknown'}{m.date ? ` · ${new Date(m.date).toLocaleString()}` : ''}</p>
                    <p className="whitespace-pre-wrap text-sm text-slate-200">{m.text}</p>
                  </div>
                ))}
              </div>
              {(ctx.attachments ?? []).length > 0 && (
                <p className="mt-1 text-xs text-slate-500">Attachments: {(ctx.attachments ?? []).map((a) => a.filename).join(', ')}</p>
              )}
            </div>
          )}

          {!seo && ctx.extracted && Object.keys(ctx.extracted).length > 0 && (
            <div>
              <p className="mb-1 text-xs uppercase tracking-wide text-slate-500">What the agent read from the reply</p>
              <dl className="grid gap-x-4 gap-y-1 text-sm md:grid-cols-2">
                {Object.entries(ctx.extracted).filter(([, v]) => v !== null && v !== '' && !(Array.isArray(v) && v.length === 0)).map(([k, v]) => (
                  <div key={k} className="flex gap-2">
                    <dt className="shrink-0 text-slate-500">{k.replace(/_/g, ' ')}:</dt>
                    <dd className="text-slate-200">{typeof v === 'object' ? JSON.stringify(v) : String(v)}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )}

          {seo && (
            <div className="rounded-lg border border-slate-800 p-3">
              <SeoApprovalDetails type={item.type} payload={payload} pending={pending} onChange={setPayload} />
            </div>
          )}

          {item.type === 'shortlist' && Array.isArray(payload.rows) && typeof payload.totals === 'object' && payload.totals !== null && (
            <BriefShortlist rows={payload.rows as ShortlistRow[]} totals={payload.totals as ShortlistTotals} approved={item.status === 'approved' || item.status === 'edited'}
              review={((item.context ?? {}) as Record<string, unknown>).cuto_review as CutoReview | undefined} version={shortlistVersion(payload)} />
          )}

          {item.type === 'shortlist' && Array.isArray(payload.creator_lead_ids) && (
            <ShortlistVetting ids={(payload.creator_lead_ids as unknown[]).filter((x): x is string => typeof x === 'string')} vetting={item.shortlist_vetting} />
          )}

          {item.type === 'outreach_email' && <EmailDetails payload={payload} pending={pending} onChange={setPayload} draft={draft} onDraft={setDraft} />}

          {appliesChange && !seo && (
            <div className="rounded-lg border border-slate-800 p-3">
              <p className="mb-2 text-xs uppercase tracking-wide text-slate-500">Change to apply when approved</p>
              {pending ? <PayloadEditor item={item} payload={payload} onChange={setPayload} /> : <p className="text-sm text-slate-300">{approvalSummary(item)}</p>}
              {item.type === 'opt_out' && (
                <p className="mt-2 flex items-center gap-1 text-xs text-slate-400"><ShieldOff className="h-3.5 w-3.5" /> Marks the lead Opted out and adds its email to the do-not-contact list.</p>
              )}
            </div>
          )}

          {seo && item.draft && (
            <div>
              <p className="mb-1 text-xs uppercase tracking-wide text-slate-500">
                {item.type === 'rule_change' ? 'Diff against the active seed' : item.type === 'report' ? 'Full report (read-only)' : 'Details (read-only)'}
              </p>
              <pre data-testid="seo-body" className="whitespace-pre-wrap break-words rounded-lg border border-slate-800 bg-slate-950/50 p-3 font-sans text-sm leading-relaxed text-slate-200">{item.draft}</pre>
            </div>
          )}

          {!seo && (item.draft !== null || ['reply', 'dm', 'question'].includes(item.type)) && (
            <div>
              <p className="mb-1 flex items-center gap-1 text-xs uppercase tracking-wide text-slate-500">
                <Pencil className="h-3 w-3" /> {item.type === 'question' ? 'Question for you' : post ? 'Post text' : item.type === 'outreach_email' ? 'Email body' : 'Draft'}{pending ? ' (edit in place)' : ''}
              </p>
              <textarea value={draft} onChange={(e) => setDraft(e.target.value)} readOnly={!pending} rows={Math.min(14, Math.max(4, draft.split('\n').length + 1))}
                className={cn(inputClass, 'font-sans leading-relaxed')} />
              {item.type === 'outreach_email' && pending && (
                <p className="mt-1 text-xs text-slate-500">Approving queues it: the runner sends it in the recipient&apos;s window, after the claim checks pass again.</p>
              )}
              {item.type === 'reply' && pending && (
                <p className="mt-1 text-xs text-slate-500">Nothing is sent yet: approving marks the draft approved. Copy it into the mailbox to reply.</p>
              )}
              {!pending && item.original_draft && item.original_draft !== item.draft && (
                <details className="mt-1 text-xs text-slate-500"><summary className="cursor-pointer">Agent's original draft</summary>
                  <p className="mt-1 whitespace-pre-wrap">{item.original_draft}</p>
                </details>
              )}
            </div>
          )}

          {post && <PostDraftDetails item={item as unknown as { id: string; status: string; context: Record<string, unknown> | null; payload: Record<string, unknown> | null }} text={draft} pending={pending} post={item.post} />}

          {pending && (
            <div className="flex flex-wrap justify-end gap-2">
              {item.type !== 'outreach_email' && <button disabled={busy} onClick={() => setDialog('redo')} className={ghostButtonClass}><RotateCcw className="h-4 w-4" /> Redo</button>}
              <button disabled={busy} onClick={() => setDialog('reject')} className={ghostButtonClass}><X className="h-4 w-4" /> Reject</button>
              <button disabled={busy || !edited} onClick={() => void decide('edit_approve')} className={ghostButtonClass} title={edited ? '' : 'Edit the draft or the change first'}>
                <Pencil className="h-4 w-4" /> Edit &amp; approve
              </button>
              <button disabled={busy || edited} onClick={() => void decide('approve')} className={buttonClass} title={edited ? 'You edited it: use Edit & approve' : ''}>
                <Check className="h-4 w-4" /> {appliesChange ? 'Approve and apply' : 'Approve'}
              </button>
            </div>
          )}
        </div>
      )}

      {dialog && (
        <ReasonDialog
          title={dialog === 'redo' ? 'Send back to the agent?' : 'Reject this item?'}
          description={dialog === 'redo' ? 'Say what to change. The agent drafts a new item on its next run.' : 'Say why. The agent saves it as a lesson.'}
          confirmLabel={dialog === 'redo' ? 'Send back' : 'Reject'}
          danger={dialog === 'reject'}
          onConfirm={(note) => decide(dialog, note)}
          onClose={() => setDialog(null)}
        />
      )}
    </article>
  )
}

// A shortlist built from a brand brief (schema 27): rows, fees and total.
// Copy and CSV are what the brand gets (no vetting verdict, notes or ids).
interface CutoReview { review_note: string; cover_email: string | null; shortlist_version: string; at: string }

function BriefShortlist({ rows, totals, approved, review, version }: { rows: ShortlistRow[]; totals: ShortlistTotals; approved: boolean; review?: CutoReview; version: string }) {
  const [copied, setCopied] = useState<string | null>(null)
  const copyText = async (key: string, text: string) => {
    await navigator.clipboard.writeText(text)
    setCopied(key)
    setTimeout(() => setCopied(null), 1500)
  }
  const copy = () => copyText('list', shortlistPlainText(rows, totals))
  const download = () => {
    const url = URL.createObjectURL(new Blob([shortlistCsv(rows, totals)], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `shortlist_${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }
  return (
    <div className="space-y-2 rounded-lg border border-slate-800 p-3">
      <ShortlistTable rows={rows} totals={totals} />
      <div className="flex flex-wrap items-center gap-2">
        <button onClick={() => void copy()} className={ghostButtonClass + ' px-2 py-1 text-xs'}>{copied === 'list' ? 'Copied' : 'Copy text'}</button>
        <button onClick={download} className={ghostButtonClass + ' px-2 py-1 text-xs'}>Download CSV</button>
        {!approved && <span className="text-xs text-slate-500">Approve it before it goes to the brand. Taking a creator off (edit) updates the total.</span>}
      </div>
      {review && (
        <div className="space-y-1 rounded border border-violet-500/30 bg-violet-500/5 p-2 text-xs">
          <p className="font-medium text-violet-300">Cuto&apos;s review{review.shortlist_version !== version ? ' (of an earlier version: the shortlist changed since)' : ''}</p>
          <p className="whitespace-pre-wrap text-slate-300">{review.review_note}</p>
          {review.cover_email && (
            <>
              <p className="pt-1 font-medium text-violet-300">Cover email draft</p>
              <p className="whitespace-pre-wrap text-slate-300">{review.cover_email}</p>
              <button onClick={() => void copyText('cover', review.cover_email ?? '')} className={ghostButtonClass + ' px-2 py-0.5 text-xs'}>{copied === 'cover' ? 'Copied' : 'Copy cover email'}</button>
            </>
          )}
        </div>
      )}
    </div>
  )
}

// An email to send (schema 29): who it goes to, from which mailbox and when,
// the stored signal its first line comes from (with the source), and the
// subject, editable before approving.
const NAME_SOURCE_LABELS: Record<string, string> = {
  homepage: 'read from the brand\'s homepage', company: 'the stored company name without batch tags', person: 'set by a person',
}

/**
 * The company name a brand email uses, editable before approving: "Use this
 * name" swaps it everywhere in the subject and body, and approving saves it
 * for the brand's later emails (extra.email_name).
 */
function EmailNameEditor({ payload, pending, onChange, draft, onDraft }: { payload: Payload; pending: boolean; onChange: (p: Payload) => void; draft: string; onDraft: (d: string) => void }) {
  const current = String(payload.display_name ?? '')
  const [value, setValue] = useState(current)
  useEffect(() => { setValue(current) }, [current])
  const clean = cleanEmailName(value)
  const changed = value.trim() !== current
  const apply = () => {
    if (!clean || clean === current) {return}
    onDraft(replaceCompanyName(draft, current, clean))
    onChange({ ...payload, display_name: clean, email_subject: replaceCompanyName(String(payload.email_subject ?? ''), current, clean) })
  }
  const stored = String(payload.company ?? '')
  return (
    <div className="text-xs uppercase tracking-wide text-slate-500">
      <label htmlFor={`email-name-${String(payload.send_id ?? '')}`}>Company name in this email</label>
      <div className="mt-1 flex gap-2">
        <input id={`email-name-${String(payload.send_id ?? '')}`} className={cn(inputClass, 'normal-case')} value={value} readOnly={!pending} maxLength={EMAIL_NAME_MAX}
          onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') {e.preventDefault(); apply()} }} />
        {pending && (
          <button type="button" className={ghostButtonClass} disabled={!changed || !clean} onClick={apply}>Use this name</button>
        )}
      </div>
      <p className="mt-1 normal-case tracking-normal text-slate-500">
        {payload.display_name_source ? `Now: ${NAME_SOURCE_LABELS[String(payload.display_name_source)] ?? String(payload.display_name_source)}.` : ''}
        {stored && stored !== current ? ` Stored as "${stored}".` : ''}
        {pending ? ' Using a new name replaces it in the subject and body; approving keeps it for this brand\'s later emails.' : ''}
        {pending && changed && !clean ? ' Plain text only, no links or dashes.' : ''}
      </p>
    </div>
  )
}

function EmailDetails({ payload, pending, onChange, draft, onDraft }: { payload: Payload; pending: boolean; onChange: (p: Payload) => void; draft: string; onDraft: (d: string) => void }) {
  const line = (payload.line ?? null) as { kind?: string; text?: string; source_url?: string; evidence?: string; seen_on?: string } | null
  return (
    <div className="space-y-2 rounded-lg border border-slate-800 p-3 text-sm">
      {payload.stream === 'brand' && typeof payload.display_name === 'string' && (
        <EmailNameEditor payload={payload} pending={pending} onChange={onChange} draft={draft} onDraft={onDraft} />
      )}
      <dl className="grid gap-x-4 gap-y-1 md:grid-cols-2">
        <div className="flex gap-2"><dt className="text-slate-500">To:</dt><dd className="text-slate-200">{String(payload.to_name ?? '')} {payload.to ? `<${String(payload.to)}>` : ''}{payload.title ? `, ${String(payload.title)}` : ''}</dd></div>
        <div className="flex gap-2"><dt className="text-slate-500">From:</dt><dd className="text-slate-200">{String(payload.mailbox_address ?? '')}</dd></div>
        <div className="flex gap-2"><dt className="text-slate-500">Window:</dt><dd className="text-slate-200">{String(payload.window ?? 'the thread window')}</dd></div>
        <div className="flex gap-2"><dt className="text-slate-500">Template:</dt><dd className="text-slate-200">{String(payload.template ?? '')}</dd></div>
      </dl>
      {line && (
        <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-2">
          <p className="text-xs text-slate-500">
            {line.kind === 'noted_video' ? 'First line from the video noted at the Check queue' : `First line from the ${String(line.kind ?? '').replace(/_/g, ' ')} signal`}{line.seen_on ? ` (seen ${line.seen_on})` : ''}:{' '}
            <ExternalLink href={line.source_url ?? null}>source</ExternalLink>
          </p>
          {line.evidence && <p className="mt-1 text-xs text-slate-400">{line.kind === 'noted_video' ? 'Title' : 'Evidence'}: {line.evidence}</p>}
        </div>
      )}
      <label className="block text-xs uppercase tracking-wide text-slate-500">
        Subject
        <input className={cn(inputClass, 'mt-1 normal-case')} value={String(payload.email_subject ?? '')} readOnly={!pending} maxLength={200}
          onChange={(e) => onChange({ ...payload, email_subject: e.target.value })} />
      </label>
    </div>
  )
}
