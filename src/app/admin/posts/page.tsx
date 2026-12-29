'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { ChevronLeft, ChevronRight, ExternalLink, RefreshCw } from 'lucide-react'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { useAdminSession } from '@/components/admin/AdminSession'
import { Card, buttonClass, ghostButtonClass, inputClass } from '@/components/admin/outreach/ui'
import { CopyTextButton, MarkPostedForm, pktTime } from '@/components/admin/posts/PostDraftDetails'
import {
  addDays, CHANNEL_LABELS, currentWeekOf, daysBetween, karachiDate, PH_WINDOW_DAYS_BEFORE, POST_CHANNELS, SLOT_LABELS, WEEKLY_TARGET,
  type PostChannel, type PostSlot,
} from '@/lib/posts/rules'
import { cn } from '@/lib/utils'

interface Draft {
  id: string
  approval_id: string | null
  week_of: string
  channel: PostChannel
  track: string
  slot: PostSlot
  suggested_at: string
  text: string
  version: number
  status: 'pending' | 'redo' | 'approved' | 'rejected' | 'posted'
  redo_note: string | null
  posted_url: string | null
  posted_at: string | null
}

interface Settings { launch_date: string | null; enabled: boolean; github_configured: boolean }

const STATUS_STYLE: Record<Draft['status'], string> = {
  pending: 'bg-amber-500/15 text-amber-300', redo: 'bg-sky-500/15 text-sky-300', approved: 'bg-violet-500/15 text-violet-300',
  rejected: 'bg-slate-700 text-slate-400', posted: 'bg-emerald-500/15 text-emerald-300',
}
const STATUS_LABEL: Record<Draft['status'], string> = {
  pending: 'Waiting in Approvals', redo: 'Sent back, redo coming', approved: 'Approved, ready to post', rejected: 'Rejected', posted: 'Posted',
}

const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

// /admin/posts (admins): Agent 1's posts by week. Drafts are decided in
// Outreach, Approvals; here you copy an approved post, post it on LinkedIn
// by hand and mark it posted with its link. Nothing is posted by the app.
export default function PostsCalendarPage() {
  useDocumentTitle('Posts')
  const { isSuperAdmin } = useAdminSession()
  const [week, setWeek] = useState(() => currentWeekOf(new Date()))
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [settings, setSettings] = useState<Settings | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [launchInput, setLaunchInput] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    const [d, s] = await Promise.all([
      fetch(`/api/admin/posts/drafts?from=${week}&to=${week}`),
      fetch('/api/admin/posts/settings'),
    ])
    const db = (await d.json().catch(() => ({}))) as { drafts?: Draft[]; error?: string }
    const sb = (await s.json().catch(() => ({}))) as { settings?: Settings; error?: string }
    setLoading(false)
    if (!d.ok) {setError(db.error ?? 'Loading the posts failed'); return}
    setError(null)
    setDrafts(db.drafts ?? [])
    if (sb.settings) {
      setSettings(sb.settings)
      setLaunchInput(sb.settings.launch_date ?? '')
    }
  }, [week])

  useEffect(() => { void load() }, [load])

  const byDay = useMemo(() => DAY_NAMES.map((name, i) => {
    const date = addDays(week, i)
    return { name, date, items: drafts.filter((d) => karachiDate(new Date(d.suggested_at)) === date) }
  }), [drafts, week])

  const posted = (c: PostChannel) => drafts.filter((d) => d.channel === c && d.status === 'posted').length
  const pendingCompany = drafts.filter((d) => d.channel === 'linkedin_company' && d.status === 'pending').length
  const today = karachiDate(new Date())
  const launchIn = settings?.launch_date ? daysBetween(today, settings.launch_date) : null

  const saveSettings = async (patch: Partial<Pick<Settings, 'launch_date' | 'enabled'>>) => {
    setBusy(true)
    const res = await fetch('/api/admin/posts/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) })
    const body = (await res.json().catch(() => ({}))) as { settings?: Settings; error?: string }
    setBusy(false)
    if (!res.ok) {setError(body.error ?? 'Saving failed'); return}
    if (body.settings) {setSettings(body.settings); setLaunchInput(body.settings.launch_date ?? '')}
    setMessage('Saved')
  }

  const approveCompany = async () => {
    setBusy(true)
    const res = await fetch('/api/admin/posts/approve-batch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ week_of: week }) })
    const body = (await res.json().catch(() => ({}))) as { message?: string; error?: string }
    setBusy(false)
    if (!res.ok) {setError(body.error ?? 'Approving failed'); return}
    setMessage(body.message ?? 'Approved')
    void load()
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-white">Posts</h1>
          <p className="text-sm text-slate-400">Agent 1 drafts next week every Sunday at 18:00 PKT. Approve drafts in Approvals, post them on LinkedIn yourself, then mark them posted here.</p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => setWeek(addDays(week, -7))} className={ghostButtonClass} aria-label="Previous week"><ChevronLeft className="h-4 w-4" /></button>
          <span className="text-sm text-slate-300">Week of {week}</span>
          <button onClick={() => setWeek(addDays(week, 7))} className={ghostButtonClass} aria-label="Next week"><ChevronRight className="h-4 w-4" /></button>
          <button onClick={() => void load()} className={ghostButtonClass} aria-label="Refresh"><RefreshCw className="h-4 w-4" /></button>
        </div>
      </div>

      {error && <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">{error}</p>}
      {message && <p className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200">{message}</p>}

      <div className="grid gap-4 md:grid-cols-3">
        {POST_CHANNELS.map((c) => (
          <Card key={c} title={CHANNEL_LABELS[c]}>
            <p className="text-2xl font-semibold text-white">{posted(c)} <span className="text-sm font-normal text-slate-400">of {WEEKLY_TARGET[c]} posted</span></p>
            <p className="text-xs text-slate-500">{drafts.filter((d) => d.channel === c).length} drafted this week</p>
            {c === 'linkedin_company' && pendingCompany > 0 && (
              <button disabled={busy} onClick={() => void approveCompany()} className={cn(buttonClass, 'mt-3')}>Approve all {pendingCompany} company posts</button>
            )}
          </Card>
        ))}
        <Card title="Settings">
          {settings ? (
            <div className="space-y-3 text-sm">
              <p className="text-slate-300">
                Product Hunt launch: {settings.launch_date ?? 'not set'}
                {launchIn !== null && launchIn >= 0 && <span className="text-slate-400"> · in {launchIn} day{launchIn === 1 ? '' : 's'}{launchIn <= PH_WINDOW_DAYS_BEFORE ? ', launch posts on' : ''}</span>}
              </p>
              {isSuperAdmin ? (
                <>
                  <div className="flex gap-2">
                    <input type="date" value={launchInput} onChange={(e) => setLaunchInput(e.target.value)} className={inputClass} aria-label="Launch date" />
                    <button disabled={busy} onClick={() => void saveSettings({ launch_date: launchInput || null })} className={ghostButtonClass}>Save</button>
                  </div>
                  <label className="flex items-center gap-2 text-slate-300">
                    <input type="checkbox" checked={settings.enabled} disabled={busy} onChange={(e) => void saveSettings({ enabled: e.target.checked })} />
                    Posting agent on
                  </label>
                </>
              ) : <p className="text-xs text-slate-500">Posting agent {settings.enabled ? 'on' : 'off'}. A super admin changes these.</p>}
            </div>
          ) : <p className="text-sm text-slate-500">Loading…</p>}
        </Card>
      </div>

      {loading && !drafts.length ? <p className="text-sm text-slate-500">Loading…</p> : !drafts.length ? (
        <p className="rounded-xl border border-slate-800 bg-slate-900 px-4 py-10 text-center text-sm text-slate-500">No drafts for this week yet. The agent drafts each Sunday for the week after.</p>
      ) : byDay.filter((d) => d.items.length).map((d) => (
        <Card key={d.date} title={`${d.name} ${d.date}`}>
          <div className="space-y-4">
            {d.items.map((p) => (
              <div key={p.id} className="space-y-2 border-b border-slate-800 pb-4 last:border-0 last:pb-0">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-slate-300">{pktTime(p.suggested_at)}</span>
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">{CHANNEL_LABELS[p.channel]}</span>
                  <span className="text-slate-400">{SLOT_LABELS[p.slot] ?? p.slot}</span>
                  <span className={cn('rounded px-1.5 py-0.5', STATUS_STYLE[p.status])}>{STATUS_LABEL[p.status]}</span>
                  {p.version > 1 && <span className="text-slate-500">version {p.version}</span>}
                  {p.approval_id && p.status === 'pending' && (
                    <Link href={`/admin/outreach/approvals#approval-${p.approval_id}`} className="text-violet-300 hover:underline">Open in Approvals</Link>
                  )}
                </div>
                <p className="whitespace-pre-wrap text-sm text-slate-200">{p.text}</p>
                {p.status === 'redo' && p.redo_note && <p className="text-xs text-sky-300">Your note: {p.redo_note}</p>}
                {p.status === 'approved' && (
                  <div className="space-y-2">
                    <CopyTextButton text={p.text} />
                    <MarkPostedForm postId={p.id} onDone={() => void load()} />
                  </div>
                )}
                {p.status === 'posted' && p.posted_url && (
                  <a href={p.posted_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm text-violet-300 hover:underline">
                    View on LinkedIn <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>
            ))}
          </div>
        </Card>
      ))}
    </div>
  )
}
