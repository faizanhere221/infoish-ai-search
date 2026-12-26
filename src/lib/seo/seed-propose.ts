// Proposing a new SEO seed version: shared by the admin paste page
// (POST /api/admin/seo/seeds) and the research key
// (POST /api/admin/seo/seed/propose). Both only save a 'proposed' seed and
// add a rule_change item with the diff to Approvals. Nothing here activates
// a seed: only an admin approving that item does (approvals/[id]).

import type { SupabaseClient } from '@supabase/supabase-js'
import { diffText, parseSeed } from '@/lib/seo/seed'
import { loadActiveSeed } from '@/lib/seo/server'

// A seed proposed by key is markdown of at most 100 KB (UTF-8 bytes).
export const MAX_AGENT_SEED_BYTES = 100 * 1024
// Seeds proposed by key per rolling 24 hours.
export const AGENT_SEED_PROPOSALS_PER_DAY = 3

export type SeedSource = 'paste' | 'agent'

export interface ProposeSeedInput {
  content: string
  note: string | null
  createdBy: string
  source: SeedSource
}

export type ProposeSeedResult =
  | { ok: true; seed: { id: string; version: number }; approvalId: string; activeVersion: number | null; warnings: string[] }
  | { ok: false; status: 400 | 409; error: string; warnings?: string[] }

export function byteLength(s: string): number {
  return new TextEncoder().encode(s).length
}

export async function proposeSeed(supabase: SupabaseClient, input: ProposeSeedInput): Promise<ProposeSeedResult> {
  const content = input.content.replace(/\r\n/g, '\n').trim() + '\n'

  const check = parseSeed(content)
  if (check.competitors.length === 0 || check.keywords.length === 0) {
    return { ok: false, status: 400, error: `This doesn't look like a seed file: ${check.warnings.join(' ')}`, warnings: check.warnings }
  }

  const active = await loadActiveSeed(supabase)
  if (active && active.content.replace(/\r\n/g, '\n').trim() === content.trim()) {
    return { ok: false, status: 400, error: 'This is the same as the active seed.' }
  }

  const { data: last, error: lastError } = await supabase.from('seo_seeds').select('version').order('version', { ascending: false }).limit(1).maybeSingle()
  if (lastError) {throw lastError}
  const version = (last?.version ?? 0) + 1

  const { data: seed, error: seedError } = await supabase.from('seo_seeds').insert({
    version, content, status: 'proposed', source: input.source, note: input.note, created_by: input.createdBy,
  }).select('id, version').single()
  if (seedError) {
    if (seedError.code === '23505') {return { ok: false, status: 409, error: 'Someone saved a seed a moment ago. Reload and try again.' }}
    throw seedError
  }

  const diff = diffText(active?.content ?? '', content)
  const counts = `${check.competitors.length} competitors, ${check.keywords.length} keywords${check.warnings.length ? `. Warnings: ${check.warnings.join(' ')}` : ''}`
  const by = input.source === 'agent' ? 'Proposed by the research key. ' : ''
  const { data: approval, error: approvalError } = await supabase.from('approvals').insert({
    type: 'rule_change',
    agent: 'seo',
    priority: 'normal',
    subject: `SEO seed version ${seed.version}${active ? ` (replaces version ${active.version})` : ''}`,
    draft: diff.slice(0, 20_000),
    original_draft: diff.slice(0, 20_000),
    note: `${by}${input.note ? `${input.note}. ` : ''}${counts}`,
    payload: { seed_id: seed.id, version: seed.version, source: input.source },
    dedupe_key: `seo_seed:${seed.id}`,
  }).select('id').single()
  if (approvalError) {throw approvalError}
  await supabase.from('seo_seeds').update({ approval_id: approval.id }).eq('id', seed.id)

  return { ok: true, seed, approvalId: approval.id, activeVersion: active?.version ?? null, warnings: check.warnings }
}

/** Seeds proposed by key in the last 24 hours (the hard cap; rateLimit() fails open). */
export async function agentSeedsLastDay(supabase: SupabaseClient): Promise<number> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
  const { count, error } = await supabase.from('seo_seeds').select('id', { count: 'exact', head: true })
    .eq('source', 'agent').gte('created_at', since)
  if (error) {throw error}
  return count ?? 0
}
