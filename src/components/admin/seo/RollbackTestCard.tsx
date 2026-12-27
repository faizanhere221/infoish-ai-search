'use client'

import { useCallback, useEffect, useState } from 'react'
import { FlaskConical } from 'lucide-react'
import { Card, ghostButtonClass, inputClass } from '@/components/admin/outreach/ui'

interface TestRow {
  id: string
  path: string
  test_title: string
  live_before: string | null
  status: 'applied' | 'restored' | 'passed' | 'failed'
  error: string | null
  started_at: string
  finished_at: string | null
}

interface StepAnswer { message?: string; error?: string; passed?: boolean; test?: TestRow }

// The rollback test (v4.1 section 5, step 9): sets a test title on one
// low-risk live page, checks the live page shows it, restores the page
// exactly and checks the old title is back. One request per step: a cache
// refresh takes effect only after the request that made it has answered.
// Run it on production (the live page is read from the site URL).
export function RollbackTestCard({ isSuperAdmin, onPassed }: { isSuperAdmin: boolean; onPassed: () => void }) {
  const [tests, setTests] = useState<TestRow[]>([])
  const [needsMigration, setNeedsMigration] = useState<string | null>(null)
  const [path, setPath] = useState('')
  const [log, setLog] = useState<string[]>([])
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/seo/rollback-test')
    const body = (await res.json().catch(() => ({}))) as { tests?: TestRow[]; code?: string; error?: string }
    setNeedsMigration(body.code === 'seo_migration_needed' ? body.error ?? 'Run the migration first.' : null)
    setTests(body.tests ?? [])
  }, [])

  useEffect(() => { void load() }, [load])

  const post = async (body: Record<string, unknown>): Promise<StepAnswer & { ok: boolean }> => {
    const res = await fetch('/api/admin/seo/rollback-test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const out = (await res.json().catch(() => ({}))) as StepAnswer
    return { ...out, ok: res.ok }
  }

  // From any open state to finished: check (if applied), restore, check.
  const finish = async (test: Pick<TestRow, 'id' | 'status'>, lines: string[]) => {
    const say = (s: string) => { lines.push(s); setLog([...lines]) }
    if (test.status === 'applied') {
      const seen = await post({ action: 'check', test_id: test.id })
      say(seen.message ?? seen.error ?? 'Checked')
      const restored = await post({ action: 'restore', test_id: test.id })
      say(restored.message ?? restored.error ?? 'Restored')
      if (!restored.ok) {return}
    }
    const back = await post({ action: 'check', test_id: test.id })
    say(back.message ?? back.error ?? 'Checked')
    if (back.passed) {onPassed()}
  }

  const run = async () => {
    setBusy(true)
    const lines: string[] = []
    const say = (s: string) => { lines.push(s); setLog([...lines]) }
    try {
      const started = await post({ action: 'start', path: path.trim(), confirm: 'TEST' })
      if (!started.ok || !started.test) {
        say(started.error ?? 'Could not start the test')
        return
      }
      say(`${started.message}: "${started.test.test_title}" (was "${started.test.live_before}")`)
      await finish(started.test, lines)
    } finally {
      setBusy(false)
      void load()
    }
  }

  const resume = async (t: TestRow) => {
    setBusy(true)
    const lines = [`Finishing the open test on ${t.path}`]
    setLog(lines)
    try {
      await finish(t, lines)
    } finally {
      setBusy(false)
      void load()
    }
  }

  const open = tests.find((t) => t.status === 'applied' || t.status === 'restored')

  return (
    <Card title="Rollback test">
      <div className="space-y-3 text-sm">
        <p className="text-xs text-slate-400">
          Before Tier 1 goes live: set a test title on one low-risk live page (a blog post or tool page), check the live page shows it,
          put the page back exactly and check the old title is back. Takes under a minute. Run it on infoishai.com, not on a local server.
        </p>
        {needsMigration && <p className="text-xs text-amber-300">{needsMigration}</p>}
        {isSuperAdmin && !needsMigration && (
          open ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-amber-300">A test on {open.path} is still open ({open.status}).</span>
              <button disabled={busy} onClick={() => void resume(open)} className={ghostButtonClass}>Restore and finish it</button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <input value={path} onChange={(e) => setPath(e.target.value)} placeholder="/blog/post-slug" className={`${inputClass} min-w-[18rem]`} />
              <button disabled={busy || !path.trim().startsWith('/')} onClick={() => void run()} className={ghostButtonClass}>
                <FlaskConical className="h-4 w-4" /> {busy ? 'Running...' : 'Run rollback test'}
              </button>
            </div>
          )
        )}
        {log.length > 0 && (
          <ol className="list-decimal space-y-0.5 pl-5 text-xs text-slate-300">
            {log.map((l, i) => <li key={i}>{l}</li>)}
          </ol>
        )}
        {tests.length > 0 && (
          <ul className="space-y-0.5 text-xs">
            {tests.map((t) => (
              <li key={t.id} className={t.status === 'passed' ? 'text-emerald-300' : t.status === 'failed' ? 'text-red-300' : 'text-amber-300'}>
                {new Date(t.started_at).toLocaleString()} · {t.path} · {t.status}{t.error ? `: ${t.error}` : ''}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  )
}
