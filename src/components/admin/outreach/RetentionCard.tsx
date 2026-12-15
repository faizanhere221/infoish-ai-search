'use client'

import { useCallback, useEffect, useState } from 'react'
import { Download, Play, Power, ShieldCheck } from 'lucide-react'
import { readJson, useOutreach } from '@/components/admin/outreach/OutreachContext'
import { buttonClass, Card, ghostButtonClass, inputClass } from '@/components/admin/outreach/ui'

interface Mode {
  env_live: boolean
  switch_on: boolean
  live: boolean
  first_manual_at: string | null
  cron_live: boolean
  backup: { creators: string | null; brands: string | null }
  label: string
}

interface Counts {
  paused: boolean
  pause_reasons: string[]
  caps: { clear: number; delete: number }
  cleared: { creators: number; brands: number; not_found: number; stale_30_days: number }
  clear_total: number
  soft_deleted: { creators: number; brands: number }
  hard_deleted: { creators: number; brands: number; contacts: number; partners: number }
  hard_delete_total: number
  hard_delete_remaining: number
  kept_needs_review: { creators_in_database: number; creators_partner_linked: number; brands_in_database: number }
  backlog?: {
    creators: { total: number; never_contacted: number }
    brands: { total: number; never_contacted: number }
    contacts: number
    partners: number
    creators_by_list: Record<string, number>
    creators_by_status: Record<string, number>
  }
}

interface Youtube {
  skipped?: string
  due_creators?: number
  due_brands?: number
  refreshed?: number
  not_found?: number
  errors?: number
  unresolvable?: number
  quota_used?: number
  stopped?: string
}

interface RunResult {
  run_id: string
  live: boolean
  mode: Mode
  youtube: Youtube
  retention: Counts
  rounds: number
  before?: Record<string, number>
  after?: Record<string, number>
  error?: string
  carry_over?: boolean // schema 20: hard deletes 100 a run, carried over; a pause holds back only 12-month soft deletes
}

const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0)
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Karachi', dateStyle: 'medium', timeStyle: 'short' }) : 'never')
const list = (o: Record<string, number> | undefined) => Object.entries(o ?? {}).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'

// Team page, super admins: the retention job's mode and kill switch, the
// Backup CSV, a dry run and the manual run (outreach_youtube_refresh_migration.sql).
export function RetentionCard() {
  const { toast } = useOutreach()
  const [dry, setDry] = useState<RunResult | null>(null)
  const [needsMigration, setNeedsMigration] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [confirm, setConfirm] = useState('')
  const [manual, setManual] = useState<RunResult | null>(null)

  const load = useCallback(async (youtube = false) => {
    setBusy(youtube ? 'youtube' : 'load')
    const res = await fetch(`/api/admin/outreach/retention${youtube ? '?youtube=1' : ''}`)
    const body = await readJson<RunResult & { code?: string; legacy?: boolean }>(res)
    setBusy(null)
    if (body.legacy || body.code === 'outreach_needs_migration') {setNeedsMigration(true); return}
    if (!res.ok) {toast('error', body.error ?? 'Could not load the retention dry run'); return}
    setDry(body)
  }, [toast])
  useEffect(() => { void load() }, [load])

  if (needsMigration) {
    return (
      <Card title="Data retention">
        <p className="px-4 py-3 text-sm text-slate-400">Counting only. Run supabase/outreach_youtube_refresh_migration.sql to use the switch, the backup and the manual run.</p>
      </Card>
    )
  }
  if (!dry) {return <Card title="Data retention"><p className="px-4 py-3 text-sm text-slate-500">Loading…</p></Card>}

  const m = dry.mode
  const c = dry.retention
  const y = dry.youtube

  const toggle = async () => {
    setBusy('switch')
    const res = await fetch('/api/admin/outreach/retention', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ switch_on: !m.switch_on }),
    })
    const body = await readJson<{ message?: string }>(res)
    setBusy(null)
    if (!res.ok) {toast('error', body.error ?? 'Could not change the switch'); return}
    toast('success', body.message ?? 'Saved')
    void load()
  }

  const runManual = async () => {
    setBusy('run')
    const res = await fetch('/api/admin/outreach/retention', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'run', confirm: 'RUN', backlog_total: c.hard_delete_total }),
    })
    const body = await readJson<RunResult>(res)
    setBusy(null)
    setConfirm('')
    if (!res.ok) {toast('error', body.error ?? 'The run failed'); void load(); return}
    setManual(body)
    toast(body.retention.paused ? 'warn' : 'success', body.retention.paused ? 'Retention paused: nothing changed' : 'Retention run done')
    void load()
  }

  const backupFresh = (iso: string | null) => !!iso && Date.now() - Date.parse(iso) <= 24 * 3_600_000

  return (
    <Card title="Data retention" actions={<span className={m.cron_live ? 'text-xs font-medium text-emerald-400' : 'text-xs font-medium text-amber-300'}>{m.label}</span>}>
      <div className="space-y-4 px-4 py-3 text-sm text-slate-300">
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className={m.switch_on ? ghostButtonClass : buttonClass} disabled={busy !== null} onClick={() => void toggle()}>
            <Power className="h-4 w-4" /> {m.switch_on ? 'Switch off' : 'Switch on'}
          </button>
          <span className="text-xs text-slate-400">
            Switch {m.switch_on ? 'on' : 'off'}. OUTREACH_RETENTION_LIVE {m.env_live ? 'is 1' : 'is not 1'}. Live needs both.
            {' '}First manual run: {when(m.first_manual_at)}.
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(['creators', 'brands', 'contacts'] as const).map((t) => (
            <a key={t} href={`/api/admin/outreach/backup?type=${t}`} className={ghostButtonClass} onClick={() => setTimeout(() => void load(), 3000)}>
              <Download className="h-4 w-4" /> Backup {t}
            </a>
          ))}
          <span className="text-xs text-slate-400">
            Creators: {when(m.backup.creators)}{backupFresh(m.backup.creators) ? '' : ' (needed)'}. Brands: {when(m.backup.brands)}{backupFresh(m.backup.brands) ? '' : ' (needed)'}.
          </span>
        </div>

        <div className="rounded-lg border border-slate-800 p-3">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="font-medium text-white">If the job ran now</h3>
            <button type="button" className={ghostButtonClass} disabled={busy !== null} onClick={() => void load(true)}>
              {busy === 'youtube' ? 'Asking YouTube…' : 'Dry run with YouTube API'}
            </button>
          </div>
          <ul className="space-y-1 text-xs text-slate-400">
            <li>
              YouTube refresh: {y.skipped
                ? `not called (${y.skipped === 'no_key' ? 'YOUTUBE_API_KEY not set' : 'dry run without the API'}); due ${y.due_creators ?? 0} creators, ${y.due_brands ?? 0} brands`
                : `would refresh ${y.refreshed ?? 0}, not found ${y.not_found ?? 0}, errors ${y.errors ?? 0}, can't check ${y.unresolvable ?? 0}, quota ${y.quota_used ?? 0} units${y.stopped ? `, stopped: ${y.stopped}` : ''}`}
            </li>
            <li>
              YouTube API fields cleared: {c.cleared.creators + c.cleared.brands} leads ({c.cleared.not_found} after 3 not-found days,
              {' '}{c.cleared.stale_30_days} fetched 30+ days ago; typed and web values are kept). Soft-deleted at 12 months: {sum(c.soft_deleted)}.
            </li>
            <li>
              Hard-deleted (soft-deleted 30+ days): {sum(c.hard_deleted)} ({c.hard_deleted.creators} creators, {c.hard_deleted.brands} brands,
              {' '}{c.hard_deleted.contacts} contacts, {c.hard_deleted.partners} partners).
              {dry.carry_over && c.hard_delete_total > sum(c.hard_deleted) && ` ${c.hard_delete_total - sum(c.hard_deleted)} more wait for the next runs (${c.caps.delete} a day, oldest first).`}
              {' '}Kept for review: {c.kept_needs_review.creators_in_database + c.kept_needs_review.creators_partner_linked + c.kept_needs_review.brands_in_database}.
            </li>
            {c.paused && (
              <li className="text-amber-300">
                {dry.carry_over
                  ? `The daily cron would hold back the 12-month soft deletes for review: ${c.pause_reasons.join('; ')}. YouTube clears and hard deletes still apply.`
                  : `The daily cron would pause and change nothing: ${c.pause_reasons.join('; ')}.`}
              </li>
            )}
            {c.backlog && c.hard_delete_total > 0 && (
              <li>
                Backlog: creators {c.backlog.creators.total} (never contacted {c.backlog.creators.never_contacted}; lists {list(c.backlog.creators_by_list)}; statuses {list(c.backlog.creators_by_status)}),
                {' '}brands {c.backlog.brands.total}, contacts {c.backlog.contacts}, partners {c.backlog.partners}.
              </li>
            )}
          </ul>
        </div>

        <div className="rounded-lg border border-slate-800 p-3">
          <h3 className="mb-1 flex items-center gap-1.5 font-medium text-white"><ShieldCheck className="h-4 w-4" /> Manual run</h3>
          <p className="mb-2 text-xs text-slate-400">
            Runs the job once now: the YouTube refresh, then the rules in steps (up to 1,000 YouTube field clears, 100 soft deletes, 100 hard deletes each) until the backlogs above are done or 40 seconds pass; run it again to carry on.
            Needs the switch on, OUTREACH_RETENTION_LIVE=1 and both backups from the last 24 hours. After the first one, the daily cron runs it.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input className={`${inputClass} max-w-[12rem]`} placeholder="Type RUN" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            <button type="button" className={buttonClass}
              disabled={busy !== null || confirm !== 'RUN' || !m.live || !backupFresh(m.backup.creators) || !backupFresh(m.backup.brands)}
              onClick={() => void runManual()}>
              <Play className="h-4 w-4" /> {busy === 'run' ? 'Running…' : `Run now (${c.hard_delete_total} to delete)`}
            </button>
          </div>
          {manual && (
            <div className="mt-3 overflow-x-auto">
              <table className="text-xs">
                <thead><tr className="text-slate-500"><th className="pr-4 text-left">Table</th><th className="pr-4 text-right">Before</th><th className="text-right">After</th></tr></thead>
                <tbody>
                  {Object.keys(manual.before ?? {}).map((k) => (
                    <tr key={k}><td className="pr-4">{k.replace(/_/g, ' ')}</td><td className="pr-4 text-right">{manual.before?.[k]}</td><td className="text-right">{manual.after?.[k]}</td></tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-1 text-xs text-slate-400">
                {manual.retention.paused ? `Paused: ${manual.retention.pause_reasons.join('; ')}.` : `Done in ${manual.rounds} step${manual.rounds === 1 ? '' : 's'}.`}
                {' '}Refreshed {manual.youtube.refreshed ?? 0}, quota {manual.youtube.quota_used ?? 0} units.
              </p>
            </div>
          )}
        </div>
      </div>
    </Card>
  )
}
