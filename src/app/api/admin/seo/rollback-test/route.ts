import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { getSeoCaller, needsSeoFile, SEO_SCHEMA, seoForbidden, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'
import { checkLivePage, fetchLivePage, loadKnownPaths } from '@/lib/seo/live-verify'
import { pageTitle, rollbackTestPathOk, rollbackTestTitle } from '@/lib/seo/verify'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'
export const maxDuration = 60

// /api/admin/seo/rollback-test: the recorded rollback test on one low-risk
// live page, the last check of the go-live gate (v4.1 section 5, step 9).
// Super admins only: it changes a live page title for under a minute.
// The page drives it in steps, one request each, because a cache refresh
// takes effect only after the request that made it has answered:
//   start   save the override row, set a test title, refresh the cache
//   check   the live page shows the test title (status applied)
//   restore put the override row back exactly, refresh the cache
//   check   the live page shows its old title again (status restored); then
//           the test is finished: passed only when both checks passed.
// A pass sets outreach_settings.seo_rollback_test. Every step is logged.

const startSchema = z.object({ action: z.literal('start'), path: z.string().min(1).max(300), confirm: z.literal('TEST') })
const stepSchema = z.object({ action: z.enum(['check', 'restore']), test_id: z.string().min(1).max(255) })

type Step = Record<string, unknown>

interface TestRow {
  id: string
  path: string
  test_title: string
  live_before: string | null
  status: 'applied' | 'restored' | 'passed' | 'failed'
  steps: Step[]
  error: string | null
  started_at: string
  finished_at: string | null
}

const COLUMNS = 'id, path, test_title, live_before, status, steps, error, started_at, finished_at'

export async function GET(request: NextRequest) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!caller.isAdmin) {return seoForbidden()}
  try {
    const supabase = createServerSupabase()
    if ((await seoSchemaVersion(supabase)) < SEO_SCHEMA.tier1Safety) {
      return NextResponse.json({ ...needsSeoFile('seo_tier1_safety_migration.sql'), tests: [] })
    }
    const { data, error } = await supabase.from('seo_rollback_tests').select(COLUMNS).order('started_at', { ascending: false }).limit(5)
    if (error) {throw error}
    return NextResponse.json({ tests: data ?? [] })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/seo/rollback-test' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!caller.isSuperAdmin) {return NextResponse.json({ error: 'Only a super admin runs the rollback test' }, { status: 403 })}

  try {
    const raw = await request.json().catch(() => null)
    const supabase = createServerSupabase()
    if ((await seoSchemaVersion(supabase)) < SEO_SCHEMA.tier1Safety) {
      return NextResponse.json(needsSeoFile('seo_tier1_safety_migration.sql'), { status: 409 })
    }

    const start = startSchema.safeParse(raw)
    if (start.success) {
      const path = start.data.path.trim()
      const bad = rollbackTestPathOk(path, await loadKnownPaths(supabase))
      if (bad) {return NextResponse.json({ error: bad }, { status: 400 })}
      const page = await fetchLivePage(path)
      if (!page.ok) {return NextResponse.json({ error: `${path} did not load (${page.error}). Pick another page.` }, { status: 409 })}
      const liveBefore = pageTitle(page.html)
      if (!liveBefore) {return NextResponse.json({ error: `${path} has no title to check. Pick another page.` }, { status: 409 })}
      const testTitle = rollbackTestTitle(randomUUID().replace(/-/g, ''))
      const { data, error } = await supabase.rpc('seo_rollback_test_start', {
        p_path: path, p_test_title: testTitle, p_live_before: liveBefore, p_user: caller.userId,
      })
      if (error) {
        const m = error.message ?? ''
        if (m.includes('seo_rollback_test_running')) {return NextResponse.json({ error: 'A rollback test is already open. Finish it first.' }, { status: 409 })}
        if (m.includes('seo_page_cooldown')) {return NextResponse.json({ error: `${path} changed less than 28 days ago. Pick another page.` }, { status: 409 })}
        if (m.includes('seo_page_pending')) {return NextResponse.json({ error: `${path} has a Tier 1 proposal waiting. Pick another page.` }, { status: 409 })}
        throw error
      }
      revalidatePath(path)
      const testId = String((data as { test_id: string }).test_id)
      logAdminAction({ request, adminId: caller.userId, action: 'seo_rollback_test_started', targetType: 'seo_rollback_test', targetId: testId, reason: 'rollback test before Tier 1 goes live', after: { path, test_title: testTitle } })
      return NextResponse.json({ message: `Test title set on ${path}`, test: { id: testId, path, test_title: testTitle, live_before: liveBefore, status: 'applied' } })
    }

    const step = stepSchema.safeParse(raw)
    if (!step.success) {return NextResponse.json({ error: 'Invalid input' }, { status: 400 })}
    const { data: found, error: findError } = await supabase.from('seo_rollback_tests').select(COLUMNS).eq('id', step.data.test_id).maybeSingle()
    if (findError) {throw findError}
    const test = found as TestRow | null
    if (!test) {return NextResponse.json({ error: 'Test not found' }, { status: 404 })}

    if (step.data.action === 'restore') {
      const { error } = await supabase.rpc('seo_rollback_test_restore', { p_test_id: test.id, p_user: caller.userId })
      if (error) {throw error}
      revalidatePath(test.path)
      logAdminAction({ request, adminId: caller.userId, action: 'seo_rollback_test_restored', targetType: 'seo_rollback_test', targetId: test.id, reason: 'rollback test restore', after: { path: test.path } })
      return NextResponse.json({ message: `${test.path} restored`, test: { ...test, status: test.status === 'applied' ? 'restored' : test.status } })
    }

    // check
    if (test.status === 'applied') {
      const { result, attempts, error } = await checkLivePage(test.path, (html) => {
        const live = pageTitle(html)
        return { ok: live === test.test_title, live }
      })
      const s: Step = { step: 'test_title_seen', ok: !!result?.ok, attempts, live: result?.live ?? null, error, at: new Date().toISOString() }
      const { error: saveError } = await supabase.from('seo_rollback_tests').update({ steps: [...test.steps, s] }).eq('id', test.id).eq('status', 'applied')
      if (saveError) {throw saveError}
      return NextResponse.json({
        message: s.ok ? 'The live page shows the test title. Restore next.' : 'The live page did not show the test title. Restore next; the test will fail.',
        step: s,
      })
    }
    if (test.status === 'restored') {
      const { result, attempts, error } = await checkLivePage(test.path, (html) => {
        const live = pageTitle(html)
        return { ok: live === test.live_before, live }
      })
      const s: Step = { step: 'original_title_seen', ok: !!result?.ok, attempts, live: result?.live ?? null, error, at: new Date().toISOString() }
      const appliedSeen = test.steps.some((x) => x.step === 'test_title_seen' && x.ok === true)
      const passed = appliedSeen && !!result?.ok
      const why = passed ? null : !appliedSeen ? 'the live page never showed the test title' : 'the live page did not show its old title after the restore'
      const { data, error: finishError } = await supabase.rpc('seo_rollback_test_finish', {
        p_test_id: test.id, p_passed: passed, p_steps: [s], p_error: why, p_user: caller.userId,
      })
      if (finishError) {throw finishError}
      logAdminAction({
        request, adminId: caller.userId, action: passed ? 'seo_rollback_test_passed' : 'seo_rollback_test_failed',
        targetType: 'seo_rollback_test', targetId: test.id, after: { path: test.path, status: (data as { status?: string })?.status ?? null }, reason: why ?? 'rollback test passed',
      })
      return NextResponse.json({
        message: passed ? `Rollback test passed on ${test.path}.` : `Rollback test failed: ${why}.`,
        step: s,
        passed,
      })
    }
    return NextResponse.json({ message: `This test already ${test.status}.`, passed: test.status === 'passed' })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/seo/rollback-test' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
