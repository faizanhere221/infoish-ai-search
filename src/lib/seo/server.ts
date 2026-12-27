import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { parseSeed } from '@/lib/seo/seed'

type Supabase = ReturnType<typeof createServerSupabase>

// Agent 2 (SEO) server helpers. Routes live under /api/admin/seo/*:
// middleware already limits /api/admin/* to staff with a live role, sends
// outreach members a 403 there, and checks agent keys (scopes in
// src/lib/agent-access.ts) on every request.

export interface SeoCaller {
  userId: string
  isAdmin: boolean
  isSuperAdmin: boolean
  isAgent: boolean
  agentName: string | null
  agentKeyId: string | null
}

export function getSeoCaller(request: NextRequest): SeoCaller | null {
  const userId = request.headers.get('x-user-id')
  const role = request.headers.get('x-user-role') ?? ''
  if (!userId || !['admin', 'super_admin', 'agent'].includes(role)) {return null}
  const isAgent = role === 'agent'
  return {
    userId,
    isAdmin: role === 'admin' || role === 'super_admin',
    isSuperAdmin: role === 'super_admin',
    isAgent,
    agentName: isAgent ? request.headers.get('x-agent-name') : null,
    agentKeyId: isAgent ? request.headers.get('x-agent-key-id') : null,
  }
}

export const seoUnauthorized = () => NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
export const seoForbidden = () => NextResponse.json({ error: 'Admin access required' }, { status: 403 })
export const seoAgentOnly = () => NextResponse.json({ error: 'Only the SEO agent key can do this' }, { status: 403 })

/** Agent 2's own key (the scopes in agent-access.ts are checked first, in middleware). */
export const isSeoAgent = (c: SeoCaller) => c.isAgent && c.agentName === 'seo'
/** The writing task's key (briefs:read + briefs:draft only). */
export const isWriter = (c: SeoCaller) => c.isAgent && c.agentName === 'writer'
/** The research handoff key (seo:seed:read + seo:seed:propose only). */
export const isSeoResearch = (c: SeoCaller) => c.isAgent && c.agentName === 'seo_research'

// Briefs the writing task may work on: approved, or drafting / drafted
// (a draft sent again replaces the one waiting for review).
export const WRITABLE_BRIEF_STATUSES = ['approved', 'drafting', 'drafted'] as const

export const NEEDS_SEO_RESEARCH_MIGRATION = {
  error: 'Run supabase/seo_research_agent_migration.sql in the Supabase SQL Editor first.',
  code: 'seo_migration_needed',
}

/** The answer when a feature needs a later SEO migration (schema version in seo_schema_version()). */
export const needsSeoFile = (file: string) => ({
  error: `Run supabase/${file} in the Supabase SQL Editor first.`,
  code: 'seo_migration_needed',
})

/** Schema version each SEO migration file sets. */
export const SEO_SCHEMA = { base: 1, research: 2, measurement: 3, shadow: 4, technical: 5, tier1Safety: 6, inventory: 7, seedSafety: 8, costLedger: 9, queue: 10, away: 11, briefClaims: 12, blogMigration: 13 } as const

export const NEEDS_SEO_MIGRATION = {
  error: 'Run supabase/seo_agent_migration.sql in the Supabase SQL Editor first.',
  code: 'seo_migration_needed',
}

/** 0 until supabase/seo_agent_migration.sql has run. One cheap RPC; no in-memory cache (serverless). */
export async function seoSchemaVersion(supabase: Supabase): Promise<number> {
  const { data, error } = await supabase.rpc('seo_schema_version')
  if (error) {return 0}
  return typeof data === 'number' ? data : Number(data) || 0
}

export interface SeedRow {
  id: string
  version: number
  content: string
  status: 'proposed' | 'active' | 'superseded' | 'rejected'
  source: string
  note: string | null
  approval_id: string | null
  created_at: string
  activated_at: string | null
  synced_at: string | null
}

/** Parses a seed and makes it the active one, syncing competitors and keywords (seo_activate_seed()). */
export async function activateSeed(supabase: Supabase, seed: Pick<SeedRow, 'id' | 'content'>, userId: string | null) {
  const parsed = parseSeed(seed.content)
  const { data, error } = await supabase.rpc('seo_activate_seed', {
    p_seed_id: seed.id,
    p_competitors: parsed.competitors,
    p_keywords: parsed.keywords,
    p_user: userId,
  })
  if (error) {throw error}
  return { result: data as Record<string, number>, warnings: parsed.warnings }
}

/**
 * The active seed. Seed version 1 comes from the migration with synced_at
 * NULL: the first read syncs competitors and keywords from it.
 */
export async function loadActiveSeed(supabase: Supabase): Promise<SeedRow | null> {
  const { data, error } = await supabase.from('seo_seeds').select('*').eq('status', 'active').maybeSingle()
  if (error) {throw error}
  const seed = data as SeedRow | null
  if (seed && !seed.synced_at) {
    await activateSeed(supabase, seed, null)
    const { data: again, error: againError } = await supabase.from('seo_seeds').select('*').eq('id', seed.id).single()
    if (againError) {throw againError}
    return again as SeedRow
  }
  return seed
}
