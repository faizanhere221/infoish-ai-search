'use client'

import { useCallback, useEffect, useState } from 'react'
import { Check, Pause, Play, RefreshCw, Send, X } from 'lucide-react'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { readJson, useOutreach } from '@/components/admin/outreach/OutreachContext'
import { buttonClass, Card, ExternalLink, ghostButtonClass, inputClass, selectClass } from '@/components/admin/outreach/ui'
import {
  FIT_CATEGORY_LABELS, FIT_OK, QUEUE_WAIT_LABELS, SEND_CAP_MAX, SEND_SKIP_LABELS, SEND_STATUS_LABELS, pauseLabel,
  type FitCategory, type SendStatus as SendStatusName,
} from '@/lib/outreach/sending'
import type { SendStatus } from '@/lib/outreach/sending-server'

interface MailboxRow {
  id: string
  address: string
  is_active: boolean
  send_enabled: boolean
  send_cap_brands: number
  send_cap_creators: number
  send_warmup_started_on: string | null
  send_paused_at: string | null
  send_pause_reason: string | null
  sender_first_name: string | null
  sender_title: string | null
  signature: string | null
  dns_check: { ok?: boolean; problems?: string[] } | null
  dns_checked_at: string | null
  problems: string[]
  warmup_week: number | null
}

interface QueueItem {
  lead_id: string
  company: string | null
  country: string | null
  score: number
  contact: { first_name: string | null; last_name: string | null; title: string | null; email: string | null; role_tag: string | null } | null
  line: { kind: string; source_url: string; evidence: string } | null
  waiting: string | null
  display_name: string | null
}
interface NeedsName { lead_id: string; company: string | null; domain: string | null; website: string | null }
interface Queue { total: number; ready: number; waiting: Record<string, number>; items: QueueItem[] }

interface CreatorQueueItem { lead_id: string; name: string | null; niche: string | null; country: string | null; list: string | null; first_name: string | null; noted_video_url: string | null; noted_video_title: string | null }
interface CreatorSection {
  mode: string
  queue: { total: number; ready: number; waiting: Record<string, number>; items: CreatorQueueItem[] }
  follow_ups_due: { lead_id: string; name: string | null; niche: string | null; to_name: string | null; subject: string; open_request: boolean }[]
}

interface FitRow {
  id: string
  lead_id: string
  company: string | null
  url: string
  final_url: string | null
  outcome: string
  category: string | null
  product_line: string | null
  checked_on: string
}

interface SendRow {
  id: string
  stream: string
  brand_lead_id: string | null
  creator_lead_id: string | null
  kind: string
  to_email: string
  to_name: string | null
  subject: string
  status: SendStatusName
  approval_id: string | null
  sent_at: string | null
  bounced_at: string | null
  complaint_at: string | null
  error: string | null
  log_error: string | null
  cancelled_reason: string | null
  updated_at: string
}

const pkt = (iso: string | null | undefined) => iso ? `${new Date(Date.parse(iso) + 5 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ')} PKT` : 'never'
const OUTCOME_LABELS: Record<string, string> = { not_fit: 'Not a fit', unclear: 'Not clear', unreadable: 'Page not readable', robots_blocked: 'Blocked by robots.txt', fit: 'Fit' }

// /admin/outreach/sending (admins; changes are super admins only).
// Sending in approve-each mode: every email waits on Approvals, then the PC
// runner sends it inside the recipient's window. The gate before the first
// send, the mailboxes, the queue of brands, the homepage fit check and every
// email with its result.
export default function SendingPage() {
  useDocumentTitle('Sending')
  const { me, toast } = useOutreach()
  const [status, setStatus] = useState<SendStatus | null>(null)
  const [mailboxes, setMailboxes] = useState<MailboxRow[]>([])
  const [queue, setQueue] = useState<Queue | null>(null)
  const [creatorQueue, setCreatorQueue] = useState<CreatorSection | null>(null)
  const [needsName, setNeedsName] = useState<NeedsName[]>([])
  const [fits, setFits] = useState<FitRow[]>([])
  const [sends, setSends] = useState<SendRow[]>([])
  const [sendFilter, setSendFilter] = useState('')
  const [migration, setMigration] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const superAdmin = Boolean(me?.is_super_admin)

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/outreach/sending')
    const body = await readJson<{ status: SendStatus; mailboxes: MailboxRow[] }>(res)
    if (res.status === 409) {setMigration(body.error ?? 'Run the sending migration.'); return}
    if (!res.ok) {toast('error', body.error ?? 'Failed to load sending'); return}
    setStatus(body.status)
    setMailboxes(body.mailboxes)
    const [q, f, s] = await Promise.all([
      fetch('/api/admin/outreach/sending/queue?limit=50').then((r) => readJson<{ queue: Queue; needs_name?: NeedsName[]; creator?: CreatorSection | null }>(r)),
      fetch('/api/admin/outreach/sending/fit').then((r) => readJson<{ checks: FitRow[] }>(r)),
      fetch(`/api/admin/outreach/sending/sends?limit=50${sendFilter ? `&status=${sendFilter}` : ''}`).then((r) => readJson<{ sends: SendRow[] }>(r)),
    ])
    setQueue(q.queue ?? null)
    setCreatorQueue(q.creator ?? null)
    setNeedsName(q.needs_name ?? [])
    setFits(f.checks ?? [])
    setSends(s.sends ?? [])
  }, [toast, sendFilter])

  useEffect(() => { if (me?.is_admin) {void load()} }, [load, me])

  if (me && !me.is_admin) {return <p className="text-sm text-slate-400">Only admins see sending.</p>}
  if (migration) {return <Card title="Sending"><p className="text-sm text-amber-300">{migration}</p></Card>}

  const call = async (url: string, method: string, body?: unknown, done = 'Saved') => {
    setBusy(true)
    const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    const d = await readJson<{ message?: string }>(res)
    setBusy(false)
    if (!res.ok) {toast('error', d.error ?? 'Not saved'); return null}
    toast('success', d.message ?? done)
    await load()
    return d
  }
  const setting = (b: Record<string, unknown>) => call('/api/admin/outreach/sending', 'PATCH', b)

  const plan = async () => {
    setBusy(true)
    const res = await fetch('/api/admin/outreach/sending/plan', { method: 'POST' })
    const d = await readJson<{ plan: { ran: boolean; reason: string | null; drafted: number; capped: number; waiting: Record<string, number> } }>(res)
    setBusy(false)
    if (!res.ok) {toast('error', d.error ?? 'Plan failed'); return}
    const p = d.plan
    const why: Record<string, string> = { mode_off: 'brand sending is off', paused: 'sending is paused', gate: 'the gate is not passed', no_mailbox: 'no mailbox is sending' }
    toast(p.ran ? 'success' : 'warn', p.ran ? `${p.drafted} email${p.drafted === 1 ? '' : 's'} added to Approvals${p.capped ? `, ${p.capped} held by the pending cap` : ''}.` : `Nothing drafted: ${why[p.reason ?? ''] ?? p.reason}.`)
    await load()
  }

  return (
    <div className="space-y-5">
      <p className="text-sm text-slate-400">
        Every email waits for a person on Approvals. The runner on Faizan&apos;s PC sends approved emails inside the recipient&apos;s window
        (US / Canada 10:00 to 14:00 Eastern, UK / EU 09:00 to 17:00 local, else 13:00 to 17:00 UTC) and reports each result. Every rule is checked again at the claim.
      </p>

      {status && (
        <Card
          title="Status"
          actions={(
            <div className="flex flex-wrap gap-2">
              <button className={ghostButtonClass} onClick={() => void load()} disabled={busy}><RefreshCw className="h-4 w-4" /> Reload</button>
              <button className={buttonClass} onClick={() => void plan()} disabled={busy}><Send className="h-4 w-4" /> Draft next emails</button>
            </div>
          )}
        >
          {status.paused && (
            <div className="mb-3 rounded-lg border border-red-900 bg-red-950/40 p-3 text-sm text-red-200">
              {pauseLabel(status.paused.reason)} since {pkt(status.paused.at)}. No email goes until a super admin resumes.
            </div>
          )}
          <div className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
            {(['brand', 'creator'] as const).map((s) => (
              <div key={s}>
                <p className="text-xs uppercase text-slate-500">{s === 'brand' ? 'Brand emails' : 'Creator emails'}</p>
                {superAdmin ? (
                  <select className={selectClass} value={status.modes[s]} disabled={busy} onChange={(e) => void setting({ mode: { stream: s, mode: e.target.value } })}>
                    <option value="off">Off</option>
                    <option value="approve_each">Approve each</option>
                  </select>
                ) : <p className="text-white">{status.modes[s] === 'approve_each' ? 'Approve each' : 'Off'}</p>}
                {s === 'creator' && <p className="mt-1 text-xs text-slate-500">Creator first emails come with step 4.</p>}
              </div>
            ))}
            <div>
              <p className="text-xs uppercase text-slate-500">Today&apos;s capacity</p>
              <p className="text-white">{status.capacity.brand} brands + {status.capacity.creator} creators</p>
              <p className="text-xs text-slate-500">First emails waiting on Approvals stop at {status.capacity.total}.</p>
            </div>
            <div>
              <p className="text-xs uppercase text-slate-500">Bounce gate (last {status.bounces.sends} sends)</p>
              <p className={status.bounces.tripped ? 'text-red-300' : 'text-white'}>{status.bounces.bounces} bounces, {status.bounces.complaints} complaints</p>
              <p className="text-xs text-slate-500">Pauses at 3+ bounces and over 5%, or any complaint.</p>
            </div>
          </div>
          <div className="mt-4 flex flex-wrap gap-x-6 gap-y-1 text-sm text-slate-300">
            <span>Waiting on Approvals: <b className="text-white">{status.counts.pending_approval}</b></span>
            <span>Approved, to send: <b className="text-white">{status.counts.approved}</b></span>
            <span>Sending now: <b className="text-white">{status.counts.claimed}</b></span>
            <span>Sent today: <b className="text-white">{status.counts.sent_today}</b></span>
            <span>Failed today: <b className={status.counts.failed_today ? 'text-amber-300' : 'text-white'}>{status.counts.failed_today}</b></span>
            <span>Not sure it went: <b className={status.counts.unknown ? 'text-amber-300' : 'text-white'}>{status.counts.unknown}</b></span>
            <span>Runner last ran: <b className="text-white">{pkt(status.runner.last_run_at)}</b>{status.runner.last_status ? ` (${status.runner.last_status})` : ''}</span>
          </div>
          {superAdmin && (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              {status.paused
                ? <button className={buttonClass} disabled={busy} onClick={() => void setting({ pause: false })}><Play className="h-4 w-4" /> Resume sending</button>
                : <button className={ghostButtonClass} disabled={busy} onClick={() => void setting({ pause: true })}><Pause className="h-4 w-4" /> Pause all sending</button>}
              <label className="flex items-center gap-2 text-sm text-slate-300">
                <input
                  type="checkbox" checked={status.bulk_approve.on} disabled={busy || (!status.bulk_approve.unlocked && !status.bulk_approve.on)}
                  onChange={(e) => void setting({ bulk_approve: e.target.checked })}
                />
                &quot;Approve all of today&apos;s&quot; on Approvals
              </label>
              {!status.bulk_approve.unlocked && <span className="text-xs text-slate-500">Turns on only after 14 clean days of sending. {status.bulk_approve.reason}</span>}
            </div>
          )}
        </Card>
      )}

      {status && (
        <Card title={status.gate.ok ? 'Before the first send: all done' : 'Before the first send'}>
          <ul className="space-y-2 text-sm">
            {status.gate.items.map((i) => (
              <li key={i.key} className="flex items-start gap-2">
                {i.ok ? <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" /> : <X className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />}
                <div className="flex-1">
                  <p className="text-slate-200">{i.label}</p>
                  {i.detail && <p className="text-xs text-slate-500">{i.detail}</p>}
                </div>
                {superAdmin && (i.key === 'privacy_approved' || i.key === 'opt_out_confirmed') && (
                  <button className={ghostButtonClass} disabled={busy} onClick={() => void setting({ gate: { item: i.key, ok: !i.ok } })}>
                    {i.ok ? 'Undo' : 'Mark done'}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title="Sending mailboxes">
        <p className="mb-3 text-xs text-slate-500">
          Turn a mailbox on only after its DNS check passes (docs/sending-domains.md). Warm-up: 2 + 1 a day in week 1, 3 + 2 in week 2, 5 + 3 in week 3,
          then one more of each a week up to the caps. Never from infoishai.com or a shared address.
        </p>
        <div className="space-y-3">
          {mailboxes.filter((m) => m.is_active).map((m) => <MailboxSending key={m.id} m={m} superAdmin={superAdmin} busy={busy} call={call} />)}
        </div>
      </Card>

      {status && (
        <Card
          title={`Homepage fit check (${status.fit_check.today} of ${status.fit_check.max} pages today)`}
          actions={superAdmin ? (
            <label className="flex items-center gap-2 text-sm text-slate-300">
              <input type="checkbox" checked={status.fit_check.on} disabled={busy} onChange={(e) => void setting({ fit_check: e.target.checked })} />
              On
            </label>
          ) : undefined}
        >
          <p className="mb-3 text-xs text-slate-500">
            For brands with no signal to write a first line from, the runner reads the homepage (robots.txt obeyed, one page every few seconds, 40 a day).
            A fit adds an AI / SaaS fit signal with the page&apos;s own words. The brands below need a person.
          </p>
          {fits.length === 0 ? <p className="text-sm text-slate-400">Nothing to review.</p> : (
            <div className="space-y-2">
              {fits.map((f) => <FitReview key={f.id} f={f} busy={busy} call={call} />)}
            </div>
          )}
        </Card>
      )}

      {queue && (
        <Card title={`Brand queue: ${queue.ready} ready of ${queue.total}`}>
          <div className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-400">
            {Object.entries(queue.waiting).filter(([k]) => k !== 'no_work_email').map(([k, n]) => <span key={k}>{QUEUE_WAIT_LABELS[k] ?? k}: {n}</span>)}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase text-slate-500">
                <tr><th className="py-1 pr-3">Brand</th><th className="pr-3">Score</th><th className="pr-3">Contact</th><th className="pr-3">First line from</th><th>Waiting</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {queue.items.map((q) => (
                  <tr key={q.lead_id}>
                    <td className="py-1.5 pr-3 text-white">{q.display_name ?? q.company ?? q.lead_id}{q.display_name && q.company && q.display_name !== q.company ? <span className="text-xs text-slate-500"> (stored: {q.company})</span> : null} <span className="text-xs text-slate-500">{q.lead_id}{q.country ? ` · ${q.country}` : ''}</span></td>
                    <td className="pr-3 text-slate-300">{q.score}</td>
                    <td className="pr-3 text-slate-300">{q.contact ? `${[q.contact.first_name, q.contact.last_name].filter(Boolean).join(' ')}${q.contact.title ? `, ${q.contact.title}` : ''}` : 'none'}</td>
                    <td className="pr-3 text-slate-300">{q.line ? <ExternalLink href={q.line.source_url}>{q.line.kind.replace(/_/g, ' ')}</ExternalLink> : 'none'}</td>
                    <td className="text-xs text-slate-400">{q.waiting ? QUEUE_WAIT_LABELS[q.waiting] ?? q.waiting : 'Ready'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {needsName.length > 0 && (
        <Card title={`Needs name check: ${needsName.length}`}>
          <p className="mb-3 text-xs text-slate-400">
            Apollo brands get their company name from the domain, so their emails use the name read from the homepage. These have none yet
            (the next fit check reads it when the page gives one). Set the name as the brand writes it; it goes in the subject and body.
          </p>
          <div className="space-y-2">
            {needsName.map((n) => <NameCheck key={n.lead_id} n={n} busy={busy} call={call} />)}
          </div>
        </Card>
      )}

      {creatorQueue && (
        <Card title={`Creator queue: ${creatorQueue.queue.ready} ready of ${creatorQueue.queue.total}`}>
          {creatorQueue.mode !== 'approve_each' && (
            <p className="mb-3 text-sm text-amber-300">Creator sending is off. Nothing here is drafted until a super admin sets creators to approve each.</p>
          )}
          <div className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-400">
            {Object.entries(creatorQueue.queue.waiting).map(([k, n]) => <span key={k}>{QUEUE_WAIT_LABELS[k] ?? k}: {n}</span>)}
            <span>Follow-ups due: {creatorQueue.follow_ups_due.length}</span>
          </div>
          {creatorQueue.follow_ups_due.length > 0 && (
            <div className="mb-4">
              <p className="mb-1 text-xs uppercase text-slate-500">Follow-ups due (same thread, once)</p>
              <ul className="space-y-1 text-sm text-slate-300">
                {creatorQueue.follow_ups_due.map((f) => (
                  <li key={f.lead_id}>
                    {f.name ?? f.lead_id} <span className="text-xs text-slate-500">{f.lead_id}{f.niche ? ` · ${f.niche}` : ''}</span>
                    <span className="text-xs text-slate-400"> · {f.open_request ? 'open request line' : 'shortlists line'}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {creatorQueue.queue.items.length === 0 ? <p className="text-sm text-slate-400">No creator ready for a first email.</p> : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs uppercase text-slate-500">
                  <tr><th className="py-1 pr-3">Creator</th><th className="pr-3">Niche</th><th className="pr-3">First name</th><th className="pr-3">Noted video</th><th>List</th></tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {creatorQueue.queue.items.map((c) => (
                    <tr key={c.lead_id}>
                      <td className="py-1.5 pr-3 text-white">{c.name ?? c.lead_id} <span className="text-xs text-slate-500">{c.lead_id}{c.country ? ` · ${c.country}` : ''}</span></td>
                      <td className="pr-3 text-slate-300">{c.niche ?? 'none'}</td>
                      <td className="pr-3 text-slate-300">{c.first_name ?? 'none'}</td>
                      <td className="pr-3 text-slate-300">{c.noted_video_url ? <ExternalLink href={c.noted_video_url}>{c.noted_video_title ?? 'video'}</ExternalLink> : 'none'}</td>
                      <td className="text-xs text-slate-400">{c.list ?? ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      <Card
        title="Emails"
        actions={(
          <select className={selectClass} value={sendFilter} onChange={(e) => setSendFilter(e.target.value)}>
            <option value="">All</option>
            {Object.entries(SEND_STATUS_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        )}
      >
        {sends.length === 0 ? <p className="text-sm text-slate-400">No emails yet.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase text-slate-500">
                <tr><th className="py-1 pr-3">To</th><th className="pr-3">Subject</th><th className="pr-3">Status</th><th className="pr-3">Updated</th><th /></tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {sends.map((s) => (
                  <tr key={s.id}>
                    <td className="py-1.5 pr-3 text-white">{s.to_name ?? s.to_email} <span className="text-xs text-slate-500">{s.brand_lead_id ?? s.creator_lead_id} · {s.kind === 'first' ? 'first' : 'follow-up'}</span></td>
                    <td className="pr-3 text-slate-300">{s.subject}</td>
                    <td className="pr-3 text-slate-300">
                      {SEND_STATUS_LABELS[s.status]}{s.bounced_at ? ' (bounced)' : ''}{s.complaint_at ? ' (complaint)' : ''}
                      {(s.error || s.log_error || s.cancelled_reason) && <p className="text-xs text-slate-500">{s.error ?? s.log_error ?? (SEND_SKIP_LABELS[s.cancelled_reason ?? ''] ?? s.cancelled_reason)}</p>}
                    </td>
                    <td className="pr-3 text-xs text-slate-400">{pkt(s.updated_at)}</td>
                    <td className="whitespace-nowrap text-right">
                      {(s.status === 'pending_approval' || s.status === 'approved') && (
                        <button className={ghostButtonClass} disabled={busy} onClick={() => void call(`/api/admin/outreach/sending/sends/${s.id}`, 'PATCH', { action: 'cancel' })}>Cancel</button>
                      )}
                      {s.status === 'unknown' && (
                        <span className="inline-flex gap-1">
                          <button className={ghostButtonClass} disabled={busy} onClick={() => void call(`/api/admin/outreach/sending/sends/${s.id}`, 'PATCH', { action: 'resolve_unknown', outcome: 'sent' })}>It&apos;s in Sent</button>
                          <button className={ghostButtonClass} disabled={busy} onClick={() => void call(`/api/admin/outreach/sending/sends/${s.id}`, 'PATCH', { action: 'resolve_unknown', outcome: 'failed' })}>Not in Sent</button>
                        </span>
                      )}
                      {s.status === 'sent' && superAdmin && !s.complaint_at && (
                        <button
                          className={ghostButtonClass} disabled={busy}
                          onClick={() => { if (window.confirm('Record a spam complaint? Sending pauses and the address goes on the do-not-contact list.')) {void call(`/api/admin/outreach/sending/sends/${s.id}`, 'PATCH', { action: 'complaint' })} }}
                        >Spam complaint</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  )
}

type Call = (url: string, method: string, body?: unknown, done?: string) => Promise<unknown>

function MailboxSending({ m, superAdmin, busy, call }: { m: MailboxRow; superAdmin: boolean; busy: boolean; call: Call }) {
  const [form, setForm] = useState({
    sender_first_name: m.sender_first_name ?? '', sender_title: m.sender_title ?? '', signature: m.signature ?? '',
    send_cap_brands: m.send_cap_brands, send_cap_creators: m.send_cap_creators,
  })
  const url = `/api/admin/outreach/sending/mailboxes/${m.id}`
  const dnsProblems = m.dns_check?.problems ?? []
  return (
    <div className="rounded-lg border border-slate-800 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-medium text-white">{m.address}</p>
          <p className="text-xs text-slate-500">
            {m.send_paused_at ? pauseLabel(m.send_pause_reason) : m.send_enabled ? 'Sending' : 'Not sending'}
            {m.warmup_week ? ` · warm-up week ${m.warmup_week}` : ' · not started'}
            {' · DNS '}{m.dns_check ? (m.dns_check.ok ? 'passed' : 'failing') : 'not checked'}{m.dns_checked_at ? ` (${m.dns_checked_at.slice(0, 10)})` : ''}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button className={ghostButtonClass} disabled={busy} onClick={() => void call(`${url}/dns`, 'POST', undefined, 'DNS checked')}>Check DNS</button>
          {superAdmin && m.send_paused_at && <button className={ghostButtonClass} disabled={busy} onClick={() => void call(url, 'PATCH', { pause: false })}>Resume</button>}
          {superAdmin && m.send_enabled && !m.send_paused_at && <button className={ghostButtonClass} disabled={busy} onClick={() => void call(url, 'PATCH', { pause: true })}>Pause</button>}
          {superAdmin && (
            <button className={m.send_enabled ? ghostButtonClass : buttonClass} disabled={busy || (!m.send_enabled && m.problems.length > 0)} onClick={() => void call(url, 'PATCH', { send_enabled: !m.send_enabled })}>
              {m.send_enabled ? 'Turn off sending' : 'Turn on sending'}
            </button>
          )}
        </div>
      </div>
      {dnsProblems.length > 0 && <ul className="mt-2 list-disc pl-5 text-xs text-amber-300">{dnsProblems.map((p) => <li key={p}>{p}</li>)}</ul>}
      {!m.send_enabled && m.problems.length > 0 && <p className="mt-2 text-xs text-slate-400">Before it sends: {m.problems.join(' ')}</p>}
      {superAdmin && (
        <div className="mt-3 grid gap-2 sm:grid-cols-6">
          <input className={inputClass} placeholder="First name (Faizan)" value={form.sender_first_name} maxLength={60} onChange={(e) => setForm({ ...form, sender_first_name: e.target.value })} />
          <input className={inputClass} placeholder="Title (Founder)" value={form.sender_title} maxLength={60} onChange={(e) => setForm({ ...form, sender_title: e.target.value })} />
          <label className="text-xs text-slate-400 sm:col-span-2">Signature (up to 3 lines, plain text)
            <textarea className={`${inputClass} resize-none`} rows={3} placeholder={'Faizan Islam\nFounder, Infoishai'} value={form.signature} maxLength={200}
              onChange={(e) => setForm({ ...form, signature: e.target.value.split(/\r?\n/).slice(0, 3).join('\n') })} />
          </label>
          <label className="text-xs text-slate-400">Brands a day
            <input className={inputClass} type="number" min={0} max={SEND_CAP_MAX.brand} value={form.send_cap_brands} onChange={(e) => setForm({ ...form, send_cap_brands: Number(e.target.value) })} />
          </label>
          <label className="text-xs text-slate-400">Creators a day
            <input className={inputClass} type="number" min={0} max={SEND_CAP_MAX.creator} value={form.send_cap_creators} onChange={(e) => setForm({ ...form, send_cap_creators: Number(e.target.value) })} />
          </label>
          <div className="sm:col-span-6">
            <button className={ghostButtonClass} disabled={busy} onClick={() => void call(url, 'PATCH', form)}>Save</button>
          </div>
        </div>
      )}
    </div>
  )
}

function NameCheck({ n, busy, call }: { n: NeedsName; busy: boolean; call: Call }) {
  const [name, setName] = useState('')
  const url = n.website ?? (n.domain ? `https://${n.domain}` : null)
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="min-w-[12rem] text-white">{n.company ?? n.lead_id} <span className="text-xs text-slate-500">{n.lead_id}{n.domain ? ` · ${n.domain}` : ''}</span></span>
      {url && <ExternalLink href={url}>Open the site</ExternalLink>}
      <input className={`${inputClass} max-w-xs`} placeholder="Name for emails" value={name} maxLength={80} aria-label={`Name for emails, ${n.lead_id}`}
        onChange={(e) => setName(e.target.value)} />
      <button className={ghostButtonClass} disabled={busy || !name.trim()} onClick={() => void call('/api/admin/outreach/sending/name', 'POST', { lead_id: n.lead_id, name }, 'Name saved')}>Save name</button>
    </div>
  )
}

function FitReview({ f, busy, call }: { f: FitRow; busy: boolean; call: Call }) {
  const [line, setLine] = useState(f.product_line ?? '')
  const [category, setCategory] = useState<FitCategory>((FIT_OK as readonly string[]).includes(f.category ?? '') ? (f.category as FitCategory) : 'saas')
  const url = `/api/admin/outreach/sending/fit/${f.id}`
  return (
    <div className="rounded-lg border border-slate-800 p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-white">
          {f.company ?? f.lead_id} <span className="text-xs text-slate-500">{f.lead_id} · {OUTCOME_LABELS[f.outcome] ?? f.outcome}{f.category ? ` · ${FIT_CATEGORY_LABELS[f.category as FitCategory] ?? f.category}` : ''} · {f.checked_on}</span>
        </p>
        <ExternalLink href={f.final_url ?? f.url}>Open the page</ExternalLink>
      </div>
      <div className="mt-2 grid gap-2 sm:grid-cols-6">
        <input className={`${inputClass} sm:col-span-3`} placeholder="The product line, in the page's own words" value={line} maxLength={300} onChange={(e) => setLine(e.target.value)} />
        <select className={selectClass} value={category} onChange={(e) => setCategory(e.target.value as FitCategory)}>
          {FIT_OK.map((c) => <option key={c} value={c}>{FIT_CATEGORY_LABELS[c]}</option>)}
        </select>
        <button className={ghostButtonClass} disabled={busy || line.trim().length < 10} onClick={() => void call(url, 'PATCH', { decision: 'marked_fit', category, product_line: line })}>Mark as a fit</button>
        <button className={ghostButtonClass} disabled={busy} onClick={() => void call(url, 'PATCH', { decision: 'confirmed_not_fit' })}>Not a fit</button>
      </div>
    </div>
  )
}
