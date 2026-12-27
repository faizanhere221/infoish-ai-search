import { createServerSupabase } from '@/lib/db'
import { STATIC_PAGES } from '@/lib/seo/static-pages'
import { duplicateValue, linkGraphProblems, verifyRows, type ChangeRow, type FieldCheck } from '@/lib/seo/verify'
import { tier1Blocked } from '@/lib/seo/inventory'
import { loadInventoryRow } from '@/lib/seo/inventory-server'
import { SEO_SCHEMA } from '@/lib/seo/server'

type Supabase = ReturnType<typeof createServerSupabase>

// Tier 1 change safety, the server part: reads the live page after an
// apply or a rollback. revalidatePath() takes effect only after the
// request that called it has answered, so the check always runs in a
// later request (the verify and rollback-test routes), with a few tries.

export const SITE_URL = (process.env.NEXT_PUBLIC_APP_URL || 'https://infoishai.com').replace(/\/$/, '')
const TRIES = 4
const WAIT_MS = 2500
const TIMEOUT_MS = 8000

export async function fetchLivePage(path: string): Promise<{ ok: true; html: string } | { ok: false; error: string }> {
  try {
    const res = await fetch(`${SITE_URL}${path}`, {
      cache: 'no-store',
      headers: { 'Cache-Control': 'no-cache', 'User-Agent': 'InfoishaiSeoVerify/1.0' },
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) {return { ok: false, error: `HTTP ${res.status}` }}
    return { ok: true, html: await res.text() }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.name : 'fetch failed' }
  }
}

/** Fetches the page until `test` passes, at most TRIES times. */
export async function checkLivePage<T extends { ok: boolean }>(
  path: string, test: (html: string) => T,
): Promise<{ result: T | null; attempts: number; error: string | null }> {
  let last: T | null = null
  let error: string | null = null
  for (let i = 1; i <= TRIES; i++) {
    const page = await fetchLivePage(path)
    if (page.ok) {
      last = test(page.html)
      error = null
      if (last.ok) {return { result: last, attempts: i, error: null }}
    } else {
      error = page.error
    }
    if (i < TRIES) {await new Promise((r) => setTimeout(r, WAIT_MS))}
  }
  return { result: last, attempts: TRIES, error }
}

export interface VerifyOutcome {
  ok: boolean
  /** The page could not be read at all: no auto-rollback on that alone. */
  unreachable: boolean
  checks: FieldCheck[]
  attempts: number
  error: string | null
  state: 'applied' | 'rolled_back'
  checked_at: string
}

/** Checks one proposal's change rows on the live page and stores the result on them. */
export async function verifyChange(supabase: Supabase, proposalId: string): Promise<{ path: string; outcome: VerifyOutcome } | null> {
  const { data, error } = await supabase.from('seo_changes_log')
    .select('id, path, field, old_value, new_value, code_value, rolled_back_at').eq('proposal_id', proposalId)
  if (error) {throw error}
  const rows = (data ?? []) as (ChangeRow & { id: string; path: string })[]
  if (rows.length === 0) {return null}
  const path = rows[0].path
  const { result, attempts, error: fetchError } = await checkLivePage(path, (html) => verifyRows(html, rows))
  const outcome: VerifyOutcome = {
    ok: !!result?.ok,
    unreachable: !result,
    checks: result?.checks ?? [],
    attempts,
    error: fetchError,
    state: rows.every((r) => r.rolled_back_at) ? 'rolled_back' : 'applied',
    checked_at: new Date().toISOString(),
  }
  const { error: saveError } = await supabase.from('seo_changes_log').update({ verify: outcome }).in('id', rows.map((r) => r.id))
  if (saveError) {throw saveError}
  return { path, outcome }
}

/** Every path a Tier 1 link may point at: the static pages and published database posts. */
export async function loadKnownPaths(supabase: Supabase): Promise<Set<string>> {
  const known = new Set(STATIC_PAGES.map((p) => p.path))
  const { data, error } = await supabase.from('blog_posts').select('slug').eq('status', 'published').limit(2000)
  if (error) {throw error}
  for (const p of data ?? []) {known.add(`/blog/${p.slug}`)}
  return known
}

/**
 * The Tier 1 checks that read other pages (v4.1 section 5), run when the
 * agent proposes and again right before apply: an internal-links block
 * points only at our pages and never at the page itself; a title or
 * description is not already used by another page (an override or a
 * waiting Tier 1 proposal). null = fine.
 */
export async function tier1PageProblems(
  supabase: Supabase, path: string, values: Record<string, unknown>, proposalId: string | null = null, version = 0,
): Promise<{ error: string; code: string } | null> {
  // Cannibalisation (schema 7): a page being merged, redirected or archived,
  // or competing with another, gets a Tier 2 consolidation task, not a Tier 1 edit.
  if (version >= SEO_SCHEMA.inventory) {
    const blocked = tier1Blocked(await loadInventoryRow(supabase, path))
    if (blocked) {return { error: blocked, code: 'seo_page_competing' }}
  }
  const links = values.internal_links
  if (Array.isArray(links)) {
    const problems = linkGraphProblems(path, links as { href: string }[], await loadKnownPaths(supabase))
    if (problems.length) {return { error: problems.join('; '), code: 'seo_link_graph' }}
  }
  for (const field of ['title', 'description'] as const) {
    const v = values[field]
    if (typeof v !== 'string') {continue}
    const [overrides, pending] = await Promise.all([
      supabase.from('seo_overrides').select(`path, ${field}`).not(field, 'is', null).limit(2000),
      supabase.from('seo_proposals').select('id, path, after').eq('tier', 1).eq('kind', field).in('status', ['pending', 'approved']).eq('shadow', false).limit(500),
    ])
    if (overrides.error) {throw overrides.error}
    if (pending.error) {throw pending.error}
    const others = [
      ...((overrides.data ?? []) as unknown as Record<string, string | null>[]).map((o) => ({ path: String(o.path), value: o[field] ?? null })),
      ...(pending.data ?? []).filter((p) => p.id !== proposalId && p.path)
        .map((p) => ({ path: String(p.path), value: ((p.after ?? {}) as Record<string, unknown>)[field] as string | null ?? null })),
    ]
    const dup = duplicateValue(v, others, path)
    if (dup) {return { error: `${field}: the same ${field} is already on ${dup}`, code: 'seo_duplicate_value' }}
  }
  return null
}

export async function loadOverrideRow(supabase: Supabase, path: string): Promise<Record<string, unknown> | null> {
  const { data, error } = await supabase.from('seo_overrides').select('title, description, faq, internal_links').eq('path', path).maybeSingle()
  if (error) {throw error}
  return (data as Record<string, unknown> | null) ?? null
}
