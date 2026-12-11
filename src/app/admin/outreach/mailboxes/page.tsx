'use client'

import { useCallback, useEffect, useState } from 'react'
import { Plus } from 'lucide-react'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import {
  isGmailMailbox, karachiSlotLabel, karachiToday, mailboxState, MAILBOX_MAX_LIMIT, MAILBOX_WINDOW_MAX, MAILBOX_WINDOW_MIN,
} from '@/lib/outreach/rules'
import type { OutreachMailboxWithUsage } from '@/lib/outreach/types'
import type { Capacity } from '@/lib/outreach/stats'
import { readJson, useOutreach } from '@/components/admin/outreach/OutreachContext'
import { buttonClass, Card, ExternalLink, inputClass, mailboxStateClass, ProgressBar, selectClass } from '@/components/admin/outreach/ui'

interface MailboxForm {
  address: string
  owner_user_id: string
  start_date: string
  is_personal: boolean
  custom_limit: string
}

function warmupLabel(m: OutreachMailboxWithUsage, today: string): string {
  if (m.custom_limit) {return `Custom ${m.custom_limit}/day`}
  if (m.is_personal) {return 'Personal, 30/day'}
  const days = Math.round((Date.parse(today) - Date.parse(m.start_date)) / 86_400_000)
  if (days < 0) {return 'Not started'}
  const week = Math.floor(days / 7) + 1
  return week >= 4 ? 'Warmed up' : `Warm-up week ${week}`
}

export default function OutreachMailboxesPage() {
  useDocumentTitle('Outreach mailboxes')
  const { me, team, ownerName, toast, refreshMailboxes, version } = useOutreach()
  const [mailboxes, setMailboxes] = useState<OutreachMailboxWithUsage[]>([])
  const [capacity, setCapacity] = useState<Capacity | null>(null)
  const [today, setToday] = useState('')
  const [form, setForm] = useState<MailboxForm>({ address: '', owner_user_id: '', start_date: karachiToday(), is_personal: false, custom_limit: '' })
  const [saving, setSaving] = useState(false)
  // Hours a send counts against its mailbox (null before the contacts/lists migration).
  const [windowHours, setWindowHours] = useState<number | null>(null)
  const [windowDraft, setWindowDraft] = useState('')
  // Webmail URL column (outreach_followups_migration.sql)
  const [webmailReady, setWebmailReady] = useState(false)
  // Agent settings columns (outreach_agents_migration.sql)
  const [agentReady, setAgentReady] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/outreach/mailboxes')
    const data = await readJson<{ mailboxes: OutreachMailboxWithUsage[]; capacity: Capacity; today: string; features?: { webmailUrl: boolean; agentSettings?: boolean } }>(res)
    if (!res.ok) {
      toast('error', data.error ?? 'Failed to load mailboxes')
      return
    }
    setMailboxes(data.mailboxes)
    setWebmailReady(!!data.features?.webmailUrl)
    setAgentReady(!!data.features?.agentSettings)
    setCapacity(data.capacity)
    setToday(data.today)
    const sr = await fetch('/api/admin/outreach/settings')
    const sd = await readJson<{ settings: { mailbox_window_hours: number | null } }>(sr)
    if (sr.ok) {
      setWindowHours(sd.settings.mailbox_window_hours)
      setWindowDraft(sd.settings.mailbox_window_hours ? String(sd.settings.mailbox_window_hours) : '')
    }
  }, [toast])

  useEffect(() => { void load() }, [load, version])

  const save = async (id: string | null, body: Record<string, unknown>) => {
    const res = await fetch(id ? `/api/admin/outreach/mailboxes/${encodeURIComponent(id)}` : '/api/admin/outreach/mailboxes', {
      method: id ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = await readJson<{ message?: string }>(res)
    if (!res.ok) {
      toast('error', data.error ?? 'Save failed')
      return false
    }
    toast('success', data.message ?? 'Saved')
    await load()
    void refreshMailboxes()
    return true
  }

  const add = async () => {
    setSaving(true)
    const ok = await save(null, {
      address: form.address,
      owner_user_id: form.owner_user_id || null,
      start_date: form.start_date,
      is_personal: form.is_personal,
      custom_limit: form.custom_limit ? Number(form.custom_limit) : null,
    })
    setSaving(false)
    if (ok) {setForm({ ...form, address: '', custom_limit: '' })}
  }

  const saveWindow = async () => {
    const hours = Number(windowDraft)
    if (!Number.isInteger(hours) || hours < MAILBOX_WINDOW_MIN || hours > MAILBOX_WINDOW_MAX) {
      toast('error', `Pick ${MAILBOX_WINDOW_MIN} to ${MAILBOX_WINDOW_MAX} hours`)
      return
    }
    const res = await fetch('/api/admin/outreach/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mailbox_window_hours: hours }),
    })
    const data = await readJson<{ message: string }>(res)
    if (!res.ok) {
      toast('error', data.error ?? 'Save failed')
      return
    }
    toast('success', data.message)
    await load()
    void refreshMailboxes()
  }

  const isAdmin = !!me?.is_admin
  const short = capacity ? capacity.sendsNeededPerDay - capacity.mailboxCapacityToday : 0

  return (
    <div className="space-y-5">
      <h1 className="text-xl font-semibold text-white">Mailboxes</h1>

      <Card title="Sending window">
        {windowHours ? (
          <div className="flex flex-wrap items-center gap-3 text-sm text-slate-300">
            <span>A send counts against its mailbox for</span>
            {isAdmin ? (
              <>
                <input type="number" min={MAILBOX_WINDOW_MIN} max={MAILBOX_WINDOW_MAX} value={windowDraft} onChange={(e) => setWindowDraft(e.target.value)}
                  className="w-20 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-sm text-white" aria-label="Window in hours" />
                <span>hours, then frees up.</span>
                {Number(windowDraft) !== windowHours && <button onClick={() => void saveWindow()} className={buttonClass}>Save</button>}
              </>
            ) : <span>{windowHours} hours, then frees up.</span>}
            <span className="text-xs text-slate-500">Between {MAILBOX_WINDOW_MIN} and {MAILBOX_WINDOW_MAX} hours. Dashboard and targets still count per Karachi day.</span>
          </div>
        ) : (
          <p className="text-sm text-slate-400">Limits reset at midnight Karachi time. Run supabase/outreach_contacts_lists_migration.sql for a rolling window.</p>
        )}
      </Card>

      {capacity && (
        <div className="grid gap-4 md:grid-cols-3">
          <Card title="Email capacity today">
            <p className="text-2xl font-semibold text-white">{capacity.mailboxCapacityToday.toLocaleString()}</p>
            <p className="text-xs text-slate-500">sends/day across {capacity.activeMailboxes} active mailboxes</p>
          </Card>
          <Card title="Targets need">
            <p className="text-2xl font-semibold text-white">{capacity.sendsNeededPerDay.toLocaleString()}</p>
            <p className="text-xs text-slate-500">
              sends per working day: {capacity.firstContactsNeededPerDay.toLocaleString()} first contacts plus up to the same in follow-ups
            </p>
          </Card>
          <Card title="Gap">
            <p className={`text-2xl font-semibold ${short > 0 ? 'text-amber-300' : 'text-emerald-300'}`}>
              {short > 0 ? `${short.toLocaleString()} short` : 'Covered'}
            </p>
            <p className="text-xs text-slate-500">Counts email only. DMs on LinkedIn, X, Instagram and TikTok cover part of the gap.</p>
          </Card>
        </div>
      )}

      <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900">
        <table className="w-full text-sm">
          <thead className="border-b border-slate-800 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-3 py-2">Mailbox</th><th className="px-3 py-2">Owner</th><th className="px-3 py-2">Start</th>
              <th className="px-3 py-2">Schedule</th><th className="w-56 px-3 py-2">{windowHours ? `Last ${windowHours} hours` : 'Today'}</th>
              {isAdmin && <th className="px-3 py-2">Custom limit</th>}
              {webmailReady && <th className="px-3 py-2">Webmail</th>}
              <th className="px-3 py-2">Active</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {mailboxes.length === 0 ? (
              <tr><td colSpan={8} className="px-3 py-8 text-center text-slate-500">No mailboxes yet.</td></tr>
            ) : mailboxes.map((m) => {
              const state = mailboxState(m.sent_today, m.daily_limit)
              return (
                <tr key={m.id} className={m.is_active ? '' : 'opacity-50'}>
                  <td className="px-3 py-2 text-slate-200">{m.address}{m.is_personal && <span className="ml-2 rounded bg-slate-800 px-1.5 py-0.5 text-xs text-slate-400">personal</span>}</td>
                  <td className="px-3 py-2">
                    {isAdmin ? (
                      <select value={m.owner_user_id ?? ''} onChange={(e) => void save(m.id, { owner_user_id: e.target.value || null })} className="rounded-md border border-slate-700 bg-slate-800 px-1.5 py-1 text-xs text-slate-200">
                        <option value="">No owner</option>
                        {team.map((t) => <option key={t.user_id} value={t.user_id}>{t.display_name}</option>)}
                      </select>
                    ) : <span className="text-slate-300">{ownerName(m.owner_user_id)}</span>}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-slate-400">{m.start_date}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-slate-400">{warmupLabel(m, today)}</td>
                  <td className="px-3 py-2">
                    <div className={`mb-1 text-xs ${mailboxStateClass(state)}`}>{m.sent_today} / {m.daily_limit}{state === 'warn' ? ' · over 80%' : state === 'full' ? ' · limit reached' : ''}</div>
                    <ProgressBar value={m.sent_today} max={m.daily_limit} state={state === 'full' ? 'bad' : state === 'warn' ? 'warn' : 'ok'} />
                    {state === 'full' && karachiSlotLabel(m.next_free_at) && (
                      <div className="mt-1 text-xs text-red-300">Next slot frees at {karachiSlotLabel(m.next_free_at)} (Karachi)</div>
                    )}
                  </td>
                  {isAdmin && (
                    <td className="px-3 py-2">
                      <input type="number" min={1} max={MAILBOX_MAX_LIMIT} defaultValue={m.custom_limit ?? ''} placeholder="Auto"
                        onBlur={(e) => {
                          const v = e.target.value ? Number(e.target.value) : null
                          if (v !== m.custom_limit) {void save(m.id, { custom_limit: v })}
                        }}
                        className="w-20 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-white" />
                    </td>
                  )}
                  {webmailReady && (
                    <td className="px-3 py-2">
                      {isAdmin ? (
                        <input type="url" defaultValue={m.webmail_url ?? ''} key={m.webmail_url ?? ''}
                          placeholder={isGmailMailbox(m) ? 'Gmail (automatic)' : 'https://mail.hostinger.com'}
                          aria-label={`Webmail URL for ${m.address}`}
                          onBlur={(e) => {
                            const v = e.target.value.trim()
                            if (v !== (m.webmail_url ?? '')) {void save(m.id, { webmail_url: v || null })}
                          }}
                          className="w-56 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-white" />
                      ) : m.webmail_url ? (
                        <ExternalLink href={m.webmail_url} className="text-xs">Open</ExternalLink>
                      ) : (
                        <span className="text-xs text-slate-500">{isGmailMailbox(m) ? 'Gmail' : '–'}</span>
                      )}
                    </td>
                  )}
                  <td className="px-3 py-2">
                    <input type="checkbox" checked={m.is_active} disabled={!isAdmin} onChange={() => void save(m.id, { is_active: !m.is_active })} aria-label={`Active ${m.address}`} />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <p className="text-xs text-slate-500">
        Warm-up: week 1 = 10/day, week 2 = 15, week 3 = 25, week 4+ = 30. A custom limit (max {MAILBOX_MAX_LIMIT}) replaces the schedule.
        Personal mailboxes skip warm-up: 30/day unless a custom limit is set. Contacted and followed up both count. A warning shows at 80% and sends stop at the limit.
      </p>

      <Card title="Agents">
        {!agentReady ? (
          <p className="text-sm text-slate-400">Run supabase/outreach_agents_migration.sql to turn agents on for a mailbox.</p>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-slate-800 text-left text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-3 py-2">Mailbox</th><th className="px-3 py-2">Agents use it</th>
                    <th className="px-3 py-2">Follow-ups per day</th><th className="px-3 py-2">Days before a follow-up</th>
                    <th className="px-3 py-2">Follow-ups per lead</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {mailboxes.map((m) => (
                    <tr key={m.id} className={m.is_active ? '' : 'opacity-50'}>
                      <td className="px-3 py-2 text-slate-200">{m.address}</td>
                      <td className="px-3 py-2">
                        <input type="checkbox" checked={!!m.agent_enabled} disabled={!isAdmin}
                          onChange={() => void save(m.id, { agent_enabled: !m.agent_enabled })} aria-label={`Agents use ${m.address}`} />
                      </td>
                      <td className="px-3 py-2">
                        <input type="number" min={0} max={40} defaultValue={m.followups_per_day ?? ''} key={`fpd-${m.followups_per_day ?? ''}`} placeholder="No cap" disabled={!isAdmin}
                          aria-label={`Follow-ups per day for ${m.address}`}
                          onBlur={(e) => {
                            const v = e.target.value === '' ? null : Number(e.target.value)
                            if (v !== (m.followups_per_day ?? null)) {void save(m.id, { followups_per_day: v })}
                          }}
                          className="w-24 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-white" />
                      </td>
                      <td className="px-3 py-2">
                        <input type="number" min={1} max={30} defaultValue={m.followup_after_days ?? 4} key={`fad-${m.followup_after_days ?? 4}`} disabled={!isAdmin}
                          aria-label={`Days before a follow-up for ${m.address}`}
                          onBlur={(e) => {
                            const v = Number(e.target.value)
                            if (e.target.value !== '' && v !== m.followup_after_days) {void save(m.id, { followup_after_days: v })}
                          }}
                          className="w-20 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-white" />
                      </td>
                      <td className="px-3 py-2">
                        <input type="number" min={0} max={5} defaultValue={m.max_followups ?? 1} key={`mf-${m.max_followups ?? 1}`} disabled={!isAdmin}
                          aria-label={`Follow-ups per lead for ${m.address}`}
                          onBlur={(e) => {
                            const v = Number(e.target.value)
                            if (e.target.value !== '' && v !== m.max_followups) {void save(m.id, { max_followups: v })}
                          }}
                          className="w-20 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-white" />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-3 text-xs text-slate-500">
              Agents read replies only from mailboxes switched on here (Inbox and Junk, read-only). Sending is not built yet: the
              follow-up settings are stored now and used when agents start sending. Follow-ups always stay inside the mailbox limit above.
            </p>
          </>
        )}
      </Card>

      {isAdmin && (
        <Card title="Add a mailbox">
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex min-w-[240px] flex-1 flex-col gap-1 text-xs text-slate-400">
              Address
              <input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} placeholder="name@yourdomain.com" className={inputClass} />
            </label>
            <label className="flex flex-col gap-1 text-xs text-slate-400">
              Owner
              <select value={form.owner_user_id} onChange={(e) => setForm({ ...form, owner_user_id: e.target.value })} className={selectClass}>
                <option value="">No owner</option>
                {team.map((t) => <option key={t.user_id} value={t.user_id}>{t.display_name}</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-slate-400">
              Start date
              <input type="date" value={form.start_date} onChange={(e) => setForm({ ...form, start_date: e.target.value })} className={inputClass} />
            </label>
            <label className="flex flex-col gap-1 text-xs text-slate-400">
              Custom limit
              <input type="number" min={1} max={MAILBOX_MAX_LIMIT} value={form.custom_limit} onChange={(e) => setForm({ ...form, custom_limit: e.target.value })} placeholder="Auto" className={`${inputClass} w-24`} />
            </label>
            <label className="flex items-center gap-2 pb-2 text-sm text-slate-300">
              <input type="checkbox" checked={form.is_personal} onChange={(e) => setForm({ ...form, is_personal: e.target.checked })} /> Personal
            </label>
            <button onClick={add} disabled={saving || !form.address.trim()} className={buttonClass}><Plus className="h-4 w-4" /> Add</button>
          </div>
        </Card>
      )}
    </div>
  )
}
