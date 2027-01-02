'use client'

import { useCallback, useEffect, useState } from 'react'
import { Check, CircleDashed, RefreshCw, ThumbsDown, ThumbsUp } from 'lucide-react'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { useAdminSession } from '@/components/admin/AdminSession'
import { ReasonDialog } from '@/components/admin/ReasonDialog'
import { Card, ghostButtonClass, inputClass } from '@/components/admin/outreach/ui'
import { RollbackTestCard } from '@/components/admin/seo/RollbackTestCard'
import { SHADOW_FLAG_LABELS, SHADOW_FLAGS, shadowBriefSendProblem, type RefusalRow, type ShadowFlag } from '@/lib/seo/shadow'

interface Proposal {
  id: string
  tier: number
  kind: string
  path: string | null
  query: string | null
  title: string
  rationale: string | null
  evidence: { summary?: string; window?: string } | null
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
  created_at: string
  shadow_verdict: 'good' | 'bad' | null
  shadow_flags: string[]
  shadow_note: string | null
}

interface Brief { id: string; slug: string; title: string; keyword: string; audience: string; country: string | null; status: string; expires_at: string | null; created_at: string }

interface ShadowState {
  mode: 'shadow' | 'live'
  started_at: string | null
  rollback_test: { passed_at: string; path: string } | null
  gate: { ok: boolean; checks: { key: string; ok: boolean; label: string }[]; good: number; scored: number }
  sample: Proposal[]
  unscored_total: number
  scored: Proposal[]
  briefs: Brief[]
  refusals?: RefusalRow[]
  pending_batch?: { id: string; created_at: string | null } | null
  can_switch: boolean
}

const STAGE_LABELS: Record<string, string> = {
  api: 'API',
  tier1_values: 'Tier 1 value check',
  batch_result: 'Batch result',
  brief_check: 'Brief check',
  scored_down: 'Kind scored down',
  unknown: 'Not recorded',
}

function show(v: unknown): string {
  if (v === null || v === undefined) {return '(value in code)'}
  if (typeof v === 'string') {return v}
  return JSON.stringify(v, null, 1)
}

function ProposalBody({ p }: { p: Proposal }) {
  const fields = Array.from(new Set([...Object.keys(p.before ?? {}), ...Object.keys(p.after ?? {})]))
  return (
    <div className="space-y-2 text-sm">
      <p className="text-xs text-slate-500">
        Tier {p.tier} · {p.kind}{p.path ? ` · ${p.path}` : ''}{p.query ? ` · query "${p.query}"` : ''} · {new Date(p.created_at).toLocaleString()}
      </p>
      {p.rationale && <p className="text-slate-300">{p.rationale}</p>}
      {p.evidence?.summary && <p className="text-xs text-slate-400">Evidence: {p.evidence.summary}{p.evidence.window ? ` (${p.evidence.window})` : ''}</p>}
      {fields.map((f) => (
        <div key={f} className="grid gap-2 md:grid-cols-2">
          <div className="rounded-lg border border-slate-800 p-2">
            <p className="text-xs uppercase tracking-wide text-slate-500">{f.replace('_', ' ')} now</p>
            <p className="whitespace-pre-wrap text-slate-300">{show(p.before?.[f])}</p>
          </div>
          <div className="rounded-lg border border-violet-500/20 p-2">
            <p className="text-xs uppercase tracking-wide text-violet-300">{f.replace('_', ' ')} proposed</p>
            <p className="whitespace-pre-wrap text-slate-200">{show(p.after?.[f])}</p>
          </div>
        </div>
      ))}
    </div>
  )
}

function ScoreForm({ p, onDone }: { p: Proposal; onDone: () => void }) {
  const [flags, setFlags] = useState<ShadowFlag[]>([])
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const blocking = flags.includes('pricing_error') || flags.includes('invented_fact')

  const score = async (verdict: 'good' | 'bad') => {
    setBusy(true)
    setError(null)
    const res = await fetch(`/api/admin/seo/shadow/${encodeURIComponent(p.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ verdict, flags, note: note || undefined }),
    })
    const body = (await res.json().catch(() => ({}))) as { error?: string }
    setBusy(false)
    if (!res.ok) {
      setError(body.error ?? 'Could not save the score')
      return
    }
    onDone()
  }

  return (
    <div className="mt-3 space-y-2 border-t border-slate-800 pt-3">
      <div className="flex flex-wrap gap-3">
        {SHADOW_FLAGS.map((f) => (
          <label key={f} className="flex items-center gap-1.5 text-xs text-slate-300">
            <input type="checkbox" checked={flags.includes(f)} onChange={(e) => setFlags(e.target.checked ? [...flags, f] : flags.filter((x) => x !== f))} />
            {SHADOW_FLAG_LABELS[f]}
          </label>
        ))}
      </div>
      <input value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" className={`${inputClass} w-full`} />
      {error && <p className="text-xs text-red-300">{error}</p>}
      <div className="flex gap-2">
        <button disabled={busy || blocking} onClick={() => void score('good')} className={ghostButtonClass}><ThumbsUp className="h-4 w-4" /> Good</button>
        <button disabled={busy} onClick={() => void score('bad')} className={ghostButtonClass}><ThumbsDown className="h-4 w-4" /> Bad</button>
      </div>
    </div>
  )
}

// /admin/seo/shadow (admins): Agent 2's shadow mode. Proposals and briefs
// are saved here, never sent to Approvals and never applied. Score the
// sample (5 at a time) in the Monday session; the gate shows what is left
// before a super admin can switch Tier 1 to live.
export default function SeoShadowPage() {
  useDocumentTitle('SEO shadow mode')
  const { isSuperAdmin } = useAdminSession()
  const [state, setState] = useState<ShadowState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [switchTo, setSwitchTo] = useState<'live' | 'shadow' | null>(null)
  const [sendBrief, setSendBrief] = useState<Brief | null>(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/seo/shadow')
    const body = (await res.json().catch(() => ({}))) as ShadowState & { error?: string }
    if (!res.ok) {
      setError(body.error ?? 'Could not load shadow mode')
      return
    }
    setError(null)
    setState(body)
  }, [])

  useEffect(() => { void load() }, [load])

  const doSwitch = async (reason: string) => {
    if (!switchTo) {return}
    const res = await fetch('/api/admin/seo/mode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: switchTo, reason }),
    })
    const body = (await res.json().catch(() => ({}))) as { message?: string; error?: string; missing?: string[] }
    if (!res.ok) {throw new Error(body.missing?.length ? `${body.error}: ${body.missing.join('; ')}` : body.error ?? 'Could not switch')}
    setMessage(body.message ?? 'Done')
    setSwitchTo(null)
    void load()
  }

  const doSend = async (reason: string) => {
    if (!sendBrief) {return}
    const res = await fetch(`/api/admin/seo/briefs/${encodeURIComponent(sendBrief.id)}/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason }),
    })
    const body = (await res.json().catch(() => ({}))) as { message?: string; error?: string }
    if (!res.ok) {throw new Error(body.error ?? 'Could not send the brief')}
    setMessage(`${sendBrief.title}: ${body.message ?? 'sent to Approvals'}`)
    setSendBrief(null)
    void load()
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">SEO shadow mode</h1>
          <p className="text-sm text-slate-400">
            {state?.mode === 'live'
              ? 'Live: approved Tier 1 changes apply, at most 5 a week.'
              : 'Shadow: Agent 2 proposes here only. Nothing reaches Approvals and nothing is applied.'}
          </p>
        </div>
        <button onClick={() => void load()} className={ghostButtonClass}><RefreshCw className="h-4 w-4" /> Refresh</button>
      </div>
      {error && <p className="text-sm text-red-300">{error}</p>}
      {message && <p className="text-sm text-emerald-300">{message}</p>}

      {state && (
        <Card title="Go-live gate" actions={isSuperAdmin && state.can_switch ? (
          state.mode === 'shadow'
            ? <button disabled={!state.gate.ok} onClick={() => setSwitchTo('live')} className={ghostButtonClass}>Switch Tier 1 to live</button>
            : <button onClick={() => setSwitchTo('shadow')} className={ghostButtonClass}>Back to shadow mode</button>
        ) : undefined}>
          <ul className="space-y-1 text-sm">
            {state.gate.checks.map((c) => (
              <li key={c.key} className={`flex items-center gap-2 ${c.ok ? 'text-emerald-300' : 'text-slate-400'}`}>
                {c.ok ? <Check className="h-4 w-4" /> : <CircleDashed className="h-4 w-4" />} {c.label}
              </li>
            ))}
          </ul>
          {state.started_at && <p className="mt-2 text-xs text-slate-500">Shadow started {new Date(state.started_at).toLocaleString()}.</p>}
        </Card>
      )}

      {state && <RollbackTestCard isSuperAdmin={isSuperAdmin} onPassed={() => void load()} />}

      {state && (
        <Card title={`To score (${state.unscored_total} waiting, ${state.sample.length} shown)`}>
          {state.sample.length === 0 && <p className="text-sm text-slate-400">Nothing waiting. Agent 2 adds proposals on its Monday and Thursday runs.</p>}
          <div className="space-y-5">
            {state.sample.map((p) => (
              <div key={p.id} className="rounded-lg border border-slate-800 p-3">
                <p className="mb-1 font-medium text-white">{p.title}</p>
                <ProposalBody p={p} />
                <ScoreForm p={p} onDone={() => void load()} />
              </div>
            ))}
          </div>
        </Card>
      )}

      {state && state.scored.length > 0 && (
        <Card title={`Scored (${state.gate.good} good of ${state.gate.scored} since shadow started)`}>
          <ul className="space-y-1 text-sm">
            {state.scored.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-2">
                <span className={p.shadow_verdict === 'good' ? 'text-emerald-300' : 'text-red-300'}>{p.shadow_verdict}</span>
                <span className="text-slate-300">{p.title}</span>
                {p.shadow_flags.length > 0 && <span className="text-xs text-amber-300">{p.shadow_flags.map((f) => SHADOW_FLAG_LABELS[f as ShadowFlag] ?? f).join(', ')}</span>}
                {p.shadow_note && <span className="text-xs text-slate-500">{p.shadow_note}</span>}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {state?.pending_batch && (
        <Card title="Batch waiting to be collected">
          <p className="text-sm text-slate-300">
            Batch <span className="font-mono text-xs">{state.pending_batch.id}</span>
            {state.pending_batch.created_at ? `, started ${new Date(state.pending_batch.created_at).toLocaleString()}` : ''}.
            The next Agent 2 run posts its proposals here (shadow mode). To post them now: <span className="font-mono text-xs">cd agents &amp;&amp; npm run seo:collect</span>.
          </p>
        </Card>
      )}

      {state?.refusals && state.refusals.length > 0 && (
        <Card title={`Refused or dropped (${state.refusals.length} in the last 10 runs)`}>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-left text-slate-500">
                <tr><th className="py-1 pr-3">Run</th><th className="py-1 pr-3">Item</th><th className="py-1 pr-3">Refused by</th><th className="py-1">Reason</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {state.refusals.map((r, i) => (
                  <tr key={`${r.run_id}-${i}`} className="align-top">
                    <td className="py-1 pr-3 text-slate-400">{new Date(r.started_at).toLocaleString()}{r.mode ? ` · ${r.mode}` : ''}</td>
                    <td className="py-1 pr-3 text-slate-300">{r.tier !== null ? `Tier ${r.tier} ` : ''}{r.kind}{r.path ? ` ${r.path}` : ''}{r.title ? <span className="block text-slate-500">{r.title}</span> : null}</td>
                    <td className="py-1 pr-3 text-amber-300">{STAGE_LABELS[r.stage] ?? r.stage}<span className="block font-mono text-slate-500">{r.check}</span></td>
                    <td className="py-1 text-slate-300">{r.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {state && state.briefs.length > 0 && (
        <Card title="Shadow briefs (would have gone to Approvals)">
          {isSuperAdmin && state.mode !== 'live' && (
            <p className="mb-2 text-xs text-slate-500">Switch to live mode to send a brief to Approvals.</p>
          )}
          <ul className="space-y-2 text-sm">
            {state.briefs.map((b) => {
              const problem = shadowBriefSendProblem({ mode: state.mode, away: false, shadow: true, status: b.status, expires_at: b.expires_at })
              return (
                <li key={b.id} className="flex items-start justify-between gap-3 text-slate-300">
                  <span>
                    <span className="font-mono text-xs text-violet-300">/blog/{b.slug}</span> {b.title}
                    <span className="text-xs text-slate-500"> · {b.keyword} ({b.audience}{b.country ? `, ${b.country}` : ''})</span>
                    {b.status !== 'proposed' && <span className="text-xs text-slate-500"> · {b.status}</span>}
                  </span>
                  {isSuperAdmin && state.mode === 'live' && (
                    <button disabled={!!problem} title={problem ?? undefined} onClick={() => setSendBrief(b)} className={`${ghostButtonClass} flex-none`}>
                      Send to Approvals
                    </button>
                  )}
                </li>
              )
            })}
          </ul>
        </Card>
      )}

      {sendBrief && (
        <ReasonDialog
          title="Send this brief to Approvals?"
          description={`${sendBrief.title}. It goes to Approvals as a live brief: the limits are checked again (3 briefs in 7 days, 3 waiting). Once you approve it there, the writer picks it up.`}
          confirmLabel="Send to Approvals"
          onConfirm={doSend}
          onClose={() => setSendBrief(null)}
        />
      )}

      {switchTo && (
        <ReasonDialog
          title={switchTo === 'live' ? 'Switch Tier 1 to live?' : 'Go back to shadow mode?'}
          description={switchTo === 'live'
            ? 'Agent 2 proposals go to Approvals again. Approved Tier 1 changes apply, at most 5 a week, each page once in 28 days.'
            : 'New proposals stay here and nothing applies. The shadow week starts again from now.'}
          confirmLabel={switchTo === 'live' ? 'Switch to live' : 'Back to shadow'}
          onConfirm={doSwitch}
          onClose={() => setSwitchTo(null)}
        />
      )}
    </div>
  )
}
