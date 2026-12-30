'use client'

import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, RefreshCw } from 'lucide-react'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { APPROVAL_STATUSES, APPROVAL_TYPE_LABELS, APPROVAL_TYPES, type ApprovalDecision } from '@/lib/outreach/approvals'
import type { MonthCost } from '@/lib/outreach/agent-runs'
import type { QueueSummary } from '@/lib/queue/rules'
import { readJson, useOutreach } from '@/components/admin/outreach/OutreachContext'
import { ApprovalCard, type ApprovalItem } from '@/components/admin/outreach/ApprovalCard'
import { AwayModeCard } from '@/components/admin/outreach/AwayModeCard'
import { buttonClass, Card, ghostButtonClass, ProgressBar, selectClass } from '@/components/admin/outreach/ui'

interface ListResponse {
  ready: boolean
  approvals: ApprovalItem[]
  total: number
  pending?: { opt_out: number; urgent: number; normal: number }
  agents?: string[]
  cost?: MonthCost
  queue?: QueueSummary | null
}

const QUEUE_LABELS: Record<keyof QueueSummary['pending'], string> = {
  actionable: 'Approvals', creator_replies: 'Creator replies', seo_tier1: 'SEO Tier 1', seo_briefs: 'SEO briefs',
  blog_drafts: 'Blog drafts', seed_pending: 'Seed versions', post_drafts: 'Post drafts',
}

const PAGE = 50

interface PendingDraft { id: string; lead_id: string; lead_name: string | null; received_at: string | null; late: boolean }

// /admin/outreach/approvals (admin, super_admin): everything the agents want
// to do that needs a person. Opt-outs first, then brand replies, then the rest.
export default function ApprovalsPage() {
  useDocumentTitle('Approvals')
  const { me, toast, bump } = useOutreach()
  const [status, setStatus] = useState('pending')
  const [type, setType] = useState('')
  const [agent, setAgent] = useState('')
  const [offset, setOffset] = useState(0)
  const [data, setData] = useState<ListResponse | null>(null)
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    const qs = new URLSearchParams({ status, limit: String(PAGE), offset: String(offset) })
    if (type) {qs.set('type', type)}
    if (agent) {qs.set('agent', agent)}
    const res = await fetch(`/api/admin/outreach/approvals?${qs}`)
    const body = await readJson<ListResponse>(res)
    setLoading(false)
    if (!res.ok) {
      toast('error', body.error ?? 'Failed to load approvals')
      return
    }
    setData(body)
  }, [status, type, agent, offset, toast])

  useEffect(() => { if (me?.is_admin) {void load()} }, [load, me])
  // Links from Cuto's briefing end in #approval-<id>: scroll to that card once it is on the page.
  useEffect(() => {
    const hash = window.location.hash
    if (!data || !hash.startsWith('#approval-')) {return}
    document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start' })
  }, [data])
  // Creator replies not drafted while the queue was full: listed on the Queue caps card.
  const [waitingDrafts, setWaitingDrafts] = useState<PendingDraft[]>([])
  const waitingCount = data?.queue?.pending_drafts?.waiting ?? 0
  useEffect(() => {
    if (!waitingCount) {setWaitingDrafts([]); return}
    void (async () => {
      const res = await fetch('/api/admin/outreach/approvals/pending-drafts?limit=50')
      const body = await readJson<{ pending_drafts?: PendingDraft[] }>(res)
      if (res.ok) {setWaitingDrafts(body.pending_drafts ?? [])}
    })()
  }, [waitingCount])

  // "Approve all of today's" emails: on only after 14 clean days of sending and a super admin's switch (Sending page).
  const [bulkEmails, setBulkEmails] = useState(false)
  const [bulkBusy, setBulkBusy] = useState(false)
  useEffect(() => {
    if (!me?.is_admin) {return}
    void (async () => {
      const res = await fetch('/api/admin/outreach/sending/status')
      if (!res.ok) {setBulkEmails(false); return}
      const body = await readJson<{ status?: { bulk_approve?: { on?: boolean } } }>(res)
      setBulkEmails(Boolean(body.status?.bulk_approve?.on))
    })()
  }, [me, data])

  if (me && !me.is_admin) {return <p className="text-sm text-slate-400">Only admins review agent work.</p>}

  const todayPkt = new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 10)
  const todaysEmails = (data?.approvals ?? []).filter((a) => a.type === 'outreach_email' && a.status === 'pending'
    && new Date(Date.parse(a.created_at) + 5 * 3_600_000).toISOString().slice(0, 10) === todayPkt)
  const approveTodaysEmails = async () => {
    if (!window.confirm(`Approve ${todaysEmails.length} email${todaysEmails.length === 1 ? '' : 's'} drafted today, as written?`)) {return}
    setBulkBusy(true)
    let ok = 0
    for (const a of todaysEmails) {
      const res = await fetch(`/api/admin/outreach/approvals/${encodeURIComponent(a.id)}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision: 'approve' }),
      })
      if (res.ok) {ok += 1}
    }
    setBulkBusy(false)
    toast(ok === todaysEmails.length ? 'success' : 'warn', `${ok} of ${todaysEmails.length} emails approved.`)
    bump()
    await load()
  }

  const decide = async (item: ApprovalItem, decision: ApprovalDecision, body: Record<string, unknown>): Promise<boolean> => {
    const res = await fetch(`/api/admin/outreach/approvals/${encodeURIComponent(item.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision, ...body }),
    })
    const out = await readJson<{ message: string; approval?: { apply_result?: { verify?: string; proposal_id?: string } | null } }>(res)
    if (!res.ok) {
      toast('error', out.error ?? 'Failed')
      await load()
      return false
    }
    toast('success', out.message)
    bump()
    await load()
    // An applied Tier 1 SEO change: check the live page now (a separate
    // request, after the cache refresh). Not shown = rolled back at once.
    const applied = out.approval?.apply_result
    if (applied?.verify === 'needed' && applied.proposal_id) {void verifySeoChange(applied.proposal_id)}
    return true
  }

  const verifySeoChange = async (proposalId: string) => {
    toast('success', 'Checking the live page...')
    for (let round = 0; round < 2; round++) {
      const res = await fetch('/api/admin/seo/changes/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ proposal_id: proposalId }),
      })
      const v = await readJson<{ message?: string; rolled_back?: boolean; verify?: { ok: boolean } }>(res)
      if (!res.ok) {
        toast('error', v.error ?? 'Could not check the live page')
        return
      }
      toast(v.verify?.ok ? 'success' : 'error', v.message ?? 'Checked')
      if (!v.rolled_back) {return}
    }
  }

  const pending = data?.pending
  const cost = data?.cost
  const queue = data?.queue
  const costState = !cost ? 'ok' : cost.pct >= 90 ? 'bad' : cost.pct >= 70 ? 'warn' : 'ok'

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-white">Approvals</h1>
          <p className="text-sm text-slate-400">Agent drafts and proposed CRM changes. Approving a CRM change applies it as you; nothing is emailed in this phase.</p>
        </div>
        <button onClick={() => void load()} className={ghostButtonClass}><RefreshCw className="h-4 w-4" /> Refresh</button>
      </div>

      {data && !data.ready && (
        <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
          Run supabase/outreach_agents_migration.sql in the Supabase SQL Editor to use the approval queue.
        </p>
      )}

      {pending && (pending.opt_out > 0 || pending.urgent > 0) && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">
          <AlertTriangle className="h-4 w-4" />
          {pending.opt_out > 0 && <span>{pending.opt_out} opt-out{pending.opt_out === 1 ? '' : 's'} to confirm</span>}
          {pending.opt_out > 0 && pending.urgent > 0 && <span>·</span>}
          {pending.urgent > 0 && <span>{pending.urgent} brand repl{pending.urgent === 1 ? 'y' : 'ies'} waiting</span>}
        </div>
      )}

      <AwayModeCard />

      {cost && (
        <Card title="Agent API spend this month (estimate)">
          <div className="flex flex-wrap items-baseline gap-3">
            <span className="text-2xl font-semibold text-white">${cost.spent_usd.toFixed(2)}</span>
            <span className="text-sm text-slate-400">of ${cost.budget_usd.toFixed(0)} · {cost.pct}% · {cost.runs} run{cost.runs === 1 ? '' : 's'} in {cost.month}</span>
          </div>
          <div className="mt-2"><ProgressBar value={cost.spent_usd} max={cost.budget_usd} state={costState} /></div>
          {cost.paused_non_urgent && (
            <p className="mt-2 text-xs text-red-300">Over 90% of the budget: non-urgent agent work is paused. Reading replies and opt-outs keep running.</p>
          )}
          {cost.ledger && cost.lanes.length > 0 && (
            <ul className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
              {cost.lanes.filter((l) => l.lane !== 'shared').map((l) => (
                <li key={l.lane} className="text-xs text-slate-400">
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-300">{l.label}</span>
                    <span className={l.level >= 90 ? 'text-red-300' : l.level >= 70 ? 'text-amber-300' : ''}>${l.spent_usd.toFixed(2)} of ${l.cap_usd}</span>
                  </div>
                  <div className="mt-1"><ProgressBar value={l.spent_usd} max={l.cap_usd} state={l.level >= 90 ? 'bad' : l.level >= 70 ? 'warn' : 'ok'} /></div>
                  {l.level >= 100 && <p className="mt-1 text-red-300">Stopped until next month</p>}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {queue && (
        <Card title="Queue caps">
          <ul className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-400">
            {(Object.keys(QUEUE_LABELS) as (keyof QueueSummary['pending'])[]).map((k) => (
              <li key={k} className={queue.pending[k] >= queue.caps[k] ? 'text-amber-300' : ''}>
                {QUEUE_LABELS[k]} {queue.pending[k]} of {queue.caps[k]}{queue.pending[k] >= queue.caps[k] ? ' · full, new ones pause' : ''}
              </li>
            ))}
          </ul>
          {queue.pending_drafts && queue.pending_drafts.waiting > 0 && (
            <div className="mt-3 text-xs text-slate-400">
              <p className="text-slate-300">
                {queue.pending_drafts.waiting} creator repl{queue.pending_drafts.waiting === 1 ? 'y' : 'ies'} waiting to be drafted. The next run below the cap drafts them oldest first, before new mail; after 7 days they are drafted anyway as late replies.
              </p>
              <ul className="mt-1 space-y-0.5">
                {waitingDrafts.slice(0, 20).map((d) => (
                  <li key={d.id}>
                    <a href={`/admin/outreach/creators?q=${encodeURIComponent(d.lead_id)}`} className="text-violet-300 hover:underline">{d.lead_name ?? d.lead_id}</a>
                    <span className="ml-1 font-mono text-slate-500">{d.lead_id}</span>
                    {d.received_at && <span> · received {new Date(d.received_at).toLocaleString()}</span>}
                    {d.late && <span className="ml-1 text-amber-300">· late</span>}
                  </li>
                ))}
                {waitingDrafts.length > 20 && <li>and {waitingDrafts.length - 20} more</li>}
              </ul>
            </div>
          )}
          {(queue.last_24h.expired + queue.last_24h.deferred + queue.last_24h.stale_low_value + queue.last_24h.superseded) > 0 && (
            <p className="mt-2 text-xs text-slate-500">
              Last 24 hours: {queue.last_24h.expired} expired, {queue.last_24h.deferred} deferred, {queue.last_24h.stale_low_value} closed as stale, {queue.last_24h.superseded} superseded.
            </p>
          )}
        </Card>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <select value={status} onChange={(e) => { setStatus(e.target.value); setOffset(0) }} className={selectClass} aria-label="Status">
          {APPROVAL_STATUSES.map((s) => <option key={s} value={s}>{s === 'pending' ? 'Waiting for you' : s[0].toUpperCase() + s.slice(1)}</option>)}
          <option value="all">All</option>
        </select>
        <select value={type} onChange={(e) => { setType(e.target.value); setOffset(0) }} className={selectClass} aria-label="Type">
          <option value="">Every type</option>
          {APPROVAL_TYPES.map((t) => <option key={t} value={t}>{APPROVAL_TYPE_LABELS[t]}</option>)}
        </select>
        <select value={agent} onChange={(e) => { setAgent(e.target.value); setOffset(0) }} className={selectClass} aria-label="Agent">
          <option value="">Every agent</option>
          {(data?.agents ?? []).map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
        {data && <span className="text-xs text-slate-500">{data.total.toLocaleString()} item{data.total === 1 ? '' : 's'}</span>}
        {bulkEmails && status === 'pending' && todaysEmails.length > 0 && (
          <button className={buttonClass} disabled={bulkBusy} onClick={() => void approveTodaysEmails()}>
            Approve all of today&apos;s emails ({todaysEmails.length})
          </button>
        )}
      </div>

      {loading && !data ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : (data?.approvals ?? []).length === 0 ? (
        <p className="rounded-xl border border-slate-800 bg-slate-900 px-4 py-10 text-center text-sm text-slate-500">
          {status === 'pending' ? 'Nothing waiting for you.' : 'No items.'}
        </p>
      ) : (
        <div className="space-y-3">
          {(data?.approvals ?? []).map((a) => (
            <div key={`${a.id}-${a.status}-${a.apply_error ?? ''}`} id={`approval-${a.id}`} className="scroll-mt-20">
              <ApprovalCard item={a} onDecide={decide} />
            </div>
          ))}
        </div>
      )}

      {data && data.total > PAGE && (
        <div className="flex items-center justify-end gap-2 text-sm text-slate-400">
          <button disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))} className={ghostButtonClass}>Previous</button>
          <span>{offset + 1}–{Math.min(offset + PAGE, data.total)} of {data.total}</span>
          <button disabled={offset + PAGE >= data.total} onClick={() => setOffset(offset + PAGE)} className={ghostButtonClass}>Next</button>
        </div>
      )}
    </div>
  )
}
