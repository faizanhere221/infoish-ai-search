import { createServerSupabase } from '@/lib/db'
import { SEO_SCHEMA, seoSchemaVersion } from '@/lib/seo/server'
import { inventorySummary } from '@/lib/seo/inventory'
import { loadInventory } from '@/lib/seo/inventory-server'
import { BLOG_CUTOVER_KEY, blogMigrationStatus, parseCutover } from '@/lib/seo/blog-migration'
import {
  parseSeoMode, SEO_MODE_KEY, SEO_ROLLBACK_TEST_KEY, SEO_SHADOW_STARTED_KEY, shadowGate,
  type GateResult, type SeoMode, type ShadowScore,
} from '@/lib/seo/shadow'

type Supabase = ReturnType<typeof createServerSupabase>

// Server side of Agent 2's shadow mode (rules in src/lib/seo/shadow.ts).

export interface RollbackTest {
  passed_at: string
  path: string
  proposal_id: string | null
  by: string | null
}

export interface SeoModeState {
  mode: SeoMode
  /** Before seo_shadow_migration.sql there is no shadow mode: everything behaves as before (live). */
  legacy: boolean
  started_at: string | null
  rollback_test: RollbackTest | null
}

export async function loadSeoModeState(supabase: Supabase, version: number): Promise<SeoModeState> {
  if (version < SEO_SCHEMA.shadow) {return { mode: 'live', legacy: true, started_at: null, rollback_test: null }}
  const { data, error } = await supabase.from('outreach_settings').select('key, value')
    .in('key', [SEO_MODE_KEY, SEO_SHADOW_STARTED_KEY, SEO_ROLLBACK_TEST_KEY])
  if (error) {throw error}
  const get = (k: string) => (data ?? []).find((r) => r.key === k)?.value
  const rt = get(SEO_ROLLBACK_TEST_KEY) as RollbackTest | null | undefined
  return {
    mode: parseSeoMode(get(SEO_MODE_KEY)),
    legacy: false,
    started_at: typeof get(SEO_SHADOW_STARTED_KEY) === 'string' ? (get(SEO_SHADOW_STARTED_KEY) as string) : null,
    rollback_test: rt && typeof rt.passed_at === 'string' ? rt : null,
  }
}

export async function setSetting(supabase: Supabase, key: string, value: unknown, userId: string): Promise<void> {
  const { error } = await supabase.from('outreach_settings').upsert({ key, value, updated_by: userId, updated_at: new Date().toISOString() })
  if (error) {throw error}
}

/** The gate, from Agent 2's runs and the scored shadow proposals since shadow mode started. */
export async function loadShadowGate(supabase: Supabase, state: SeoModeState, now = new Date()): Promise<GateResult> {
  const since = state.started_at ?? new Date(0).toISOString()
  const [runs, scored] = await Promise.all([
    supabase.from('agent_runs').select('status, started_at, counts').eq('agent', 'seo').gte('started_at', since).limit(500),
    supabase.from('seo_proposals').select('shadow_verdict, shadow_flags').eq('shadow', true).not('shadow_verdict', 'is', null)
      .gte('created_at', since).limit(1000),
  ])
  if (runs.error) {throw runs.error}
  if (scored.error) {throw scored.error}
  // "Migration inventory complete" (v4.1 section 6, Phase 2B gate), from schema 7.
  let inventory: { total: number; competing: number; undecided: number } | null = null
  let blogMigration: { passed: boolean; unclassified: number } | null = null
  const version = await seoSchemaVersion(supabase)
  if (version >= SEO_SCHEMA.inventory) {
    const rows = await loadInventory(supabase)
    const s = inventorySummary(rows)
    inventory = { total: s.total, competing: s.competing.length, undecided: s.undecided.length }
    // Blog migration (schema 13): cutover passed, old posts and drafts classified.
    if (version >= SEO_SCHEMA.blogMigration) {
      const { data: cut, error: cutErr } = await supabase.from('outreach_settings').select('value').eq('key', BLOG_CUTOVER_KEY).maybeSingle()
      if (cutErr) {throw cutErr}
      const m = blogMigrationStatus(rows, parseCutover(cut?.value), now)
      blogMigration = { passed: m.passed, unclassified: m.unclassified }
    }
  }
  return shadowGate({
    startedAt: state.started_at,
    now,
    runs: (runs.data ?? [])
      .filter((r) => !(r.counts as Record<string, unknown> | null)?.dry_run)
      .map((r) => ({ mode: String((r.counts as Record<string, unknown> | null)?.mode ?? '') || null, status: r.status, started_at: r.started_at })),
    scores: (scored.data ?? []).map((s) => ({ verdict: s.shadow_verdict as ShadowScore['verdict'], flags: (s.shadow_flags as string[] | null) ?? [] })),
    rollbackTestPassedAt: state.rollback_test?.passed_at ?? null,
    inventory,
    blogMigration,
  })
}
