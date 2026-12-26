'use client'

import { useCallback, useEffect, useState } from 'react'
import { Bot, KeyRound, Plus, ShieldOff } from 'lucide-react'
import type { AgentAccount, AgentKeyRow } from '@/lib/outreach/agents-server'
import { ReasonDialog } from '@/components/admin/ReasonDialog'
import { NewKeyModal } from '@/components/admin/outreach/NewKeyModal'
import { readJson, useOutreach } from '@/components/admin/outreach/OutreachContext'
import { buttonClass, Card, ghostButtonClass, inputClass, selectClass } from '@/components/admin/outreach/ui'

interface AgentsResponse {
  ready: boolean
  agents: AgentAccount[]
  scopes: { id: string; label: string }[]
  names: string[]
  default_scopes: Record<string, string[]>
}

type Pending =
  | { kind: 'add'; agent: string }
  | { kind: 'key'; account: AgentAccount; label: string }
  | { kind: 'revoke'; key: AgentKeyRow }

// The full key from POST .../agents/[userId]/keys, or null when the body has
// none or a cut one (only a whole iak_ key works). Same pattern as
// AGENT_KEY_PATTERN in src/lib/agent-access.ts, copied because that file
// holds server code; scripts/agent-key-check.mjs checks the two match.
const FULL_AGENT_KEY = /^iak_[0-9a-f]{8}_[A-Za-z0-9_-]{43}$/
function newKeyFromResponse(body: { key?: unknown }): string | null {
  return typeof body.key === 'string' && FULL_AGENT_KEY.test(body.key) ? body.key : null
}

// Team page: agent service accounts and their API keys. Admins see them;
// super admins add agents, make keys (shown once) and revoke keys. A key
// stops working on its next request after it is revoked.
export function AgentsCard({ isSuper }: { isSuper: boolean }) {
  const { toast } = useOutreach()
  const [data, setData] = useState<AgentsResponse | null>(null)
  // The agent type picked in "Add an agent". It must always be one of the
  // options shown: a hard-coded 'outreach' default stayed in state after the
  // outreach agent existed (and its option was hidden), so picking the first
  // visible option fired no change and the form re-added outreach.
  const [picked, setPicked] = useState('')
  const [labels, setLabels] = useState<Record<string, string>>({})
  const [pending, setPending] = useState<Pending | null>(null)
  const [shownKey, setShownKey] = useState<{ agent: string; key: string } | null>(null)
  const [highlight, setHighlight] = useState<string | null>(null)
  const available = data ? data.names.filter((n) => !data.agents.some((a) => a.agent === n && a.is_active)) : []
  const newAgent = available.includes(picked) ? picked : available[0] ?? ''

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/outreach/agents')
    const body = await readJson<AgentsResponse>(res)
    if (res.ok) {setData(body)}
  }, [])
  useEffect(() => { void load() }, [load])

  const run = async (reason: string) => {
    if (!pending) {return}
    let res: Response
    if (pending.kind === 'add') {
      res = await fetch('/api/admin/outreach/agents', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent: pending.agent, reason }),
      })
    } else if (pending.kind === 'key') {
      res = await fetch(`/api/admin/outreach/agents/${encodeURIComponent(pending.account.user_id)}/keys`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ label: pending.label || null, reason }),
      })
    } else {
      res = await fetch(`/api/admin/outreach/agent-keys/${encodeURIComponent(pending.key.id)}`, {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason }),
      })
    }
    const body = await readJson<{ message: string; key?: string; agent?: string }>(res)
    if (!res.ok) {
      toast('error', body.error ?? 'Failed')
      return
    }
    // A new key opens NewKeyModal on top of the page: before, it was a line at
    // the top of this card, far above the row whose "New key" was clicked, so
    // the confirm dialog closed onto a toast saying "copy it now" and no key
    // in view. The modal stays until the person closes it.
    if (pending.kind === 'key') {
      const key = newKeyFromResponse(body)
      if (key) {
        setShownKey({ agent: pending.account.agent, key })
      } else {
        toast('error', 'The key was made but the response did not include it. Revoke it and make a new one.')
      }
    }
    // Show the agent that was added (or already existed): its row and keys.
    if (pending.kind === 'add') {
      setHighlight(body.agent ?? pending.agent)
      setPicked('')
    }
    if (pending.kind !== 'key') {toast('success', body.message)}
    setPending(null)
    await load()
  }

  return (
    <Card title={<span className="flex items-center gap-2"><Bot className="h-4 w-4" /> Agents</span>}>
      {!data ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : !data.ready ? (
        <p className="text-sm text-amber-300">Run supabase/outreach_agents_migration.sql in the Supabase SQL Editor to add agents.</p>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-slate-400">
            Agents are service accounts with no password: they never sign in and reach the outreach API only with a key, limited to the routes
            its scopes name. Every key is checked on every request. Keys are shown once; only a hash is stored.
          </p>

          {data.agents.length === 0 && <p className="text-sm text-slate-500">No agents yet.</p>}
          {data.agents.map((a) => {
            const active = a.keys.filter((k) => !k.revoked_at)
            return (
              <div key={a.user_id} className={highlight === a.agent ? 'rounded-lg border border-emerald-500/60 p-3' : 'rounded-lg border border-slate-800 p-3'}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm text-white">{a.agent} <span className="text-xs text-slate-500">{a.email}{a.is_active ? '' : ' · deactivated'}</span>
                    <span className="block text-xs text-slate-500">New keys get: {(data.default_scopes?.[a.agent] ?? []).join(', ') || 'no default scopes'}</span>
                  </p>
                  {isSuper && a.is_active && (
                    <div className="flex items-center gap-2">
                      <input value={labels[a.user_id] ?? ''} onChange={(e) => setLabels({ ...labels, [a.user_id]: e.target.value })}
                        placeholder="Key label (e.g. Railway)" className={`${inputClass} w-48`} aria-label={`Label for a new ${a.agent} key`} />
                      <button onClick={() => setPending({ kind: 'key', account: a, label: labels[a.user_id] ?? '' })} className={ghostButtonClass}>
                        <KeyRound className="h-4 w-4" /> New key
                      </button>
                    </div>
                  )}
                </div>
                <table className="mt-2 w-full text-xs">
                  <thead className="text-left text-slate-500">
                    <tr><th className="py-1 pr-3">Key</th><th className="py-1 pr-3">Label</th><th className="py-1 pr-3">Scopes</th><th className="py-1 pr-3">Created</th><th className="py-1 pr-3">Last used</th><th className="py-1">Status</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {a.keys.length === 0 && <tr><td colSpan={6} className="py-2 text-slate-500">No keys.</td></tr>}
                    {a.keys.map((k) => (
                      <tr key={k.id} className={k.revoked_at ? 'opacity-50' : ''}>
                        <td className="py-1 pr-3 font-mono text-slate-300">{k.key_prefix}…</td>
                        <td className="py-1 pr-3 text-slate-300">{k.label ?? '–'}</td>
                        <td className="py-1 pr-3 text-slate-400">{k.scopes.join(', ')}</td>
                        <td className="py-1 pr-3 text-slate-400">{new Date(k.created_at).toLocaleDateString()}</td>
                        <td className="py-1 pr-3 text-slate-400">{k.last_used_at ? new Date(k.last_used_at).toLocaleString() : 'Never'}</td>
                        <td className="py-1">
                          {k.revoked_at ? <span className="text-slate-500">Revoked</span> : (
                            <span className="flex items-center gap-2">
                              <span className="text-emerald-300">Active</span>
                              {isSuper && (
                                <button onClick={() => setPending({ kind: 'revoke', key: k })} className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-red-400" title="Revoke" aria-label={`Revoke ${k.key_prefix}`}>
                                  <ShieldOff className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {active.length > 1 && <p className="mt-1 text-xs text-amber-300">{active.length} active keys: revoke the ones you no longer use.</p>}
              </div>
            )
          })}

          {isSuper ? (
            available.length === 0 ? <p className="text-xs text-slate-500">Every agent type has an account.</p> : (
              <div className="flex flex-wrap items-end gap-2">
                <label className="flex flex-col gap-1 text-xs text-slate-400">Add an agent
                  <select value={newAgent} onChange={(e) => setPicked(e.target.value)} className={selectClass}>
                    {available.map((n) => <option key={n} value={n}>{n}</option>)}
                  </select>
                </label>
                <button onClick={() => setPending({ kind: 'add', agent: newAgent })} disabled={!newAgent} className={buttonClass}><Plus className="h-4 w-4" /> Add {newAgent || 'agent'}</button>
              </div>
            )
          ) : <p className="text-xs text-slate-500">Only a super admin adds agents and makes or revokes keys.</p>}
        </div>
      )}

      {pending && (
        <ReasonDialog
          danger={pending.kind === 'revoke'}
          title={pending.kind === 'add' ? `Add the ${pending.agent} agent?` : pending.kind === 'key' ? `New key for ${pending.account.agent}?` : `Revoke key ${pending.key.key_prefix}…?`}
          description={pending.kind === 'add'
            ? `Creates the ${pending.agent} service account (${pending.agent}@agents.invalid) with no password and no profile. It does nothing until you give it a key.`
            : pending.kind === 'key'
              ? `The key gets the ${pending.account.agent} agent's default scopes: ${(data?.default_scopes?.[pending.account.agent] ?? []).join(', ') || 'none'}. It is shown once, right after this.`
              : 'The agent using this key is refused from its next request.'}
          confirmLabel={pending.kind === 'add' ? 'Add agent' : pending.kind === 'key' ? 'Create key' : 'Revoke'}
          onConfirm={run}
          onClose={() => setPending(null)}
        />
      )}

      {shownKey && <NewKeyModal agent={shownKey.agent} keyValue={shownKey.key} onClose={() => setShownKey(null)} />}
    </Card>
  )
}
