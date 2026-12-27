// Proposing a new SEO seed version: shared by the admin paste page
// (POST /api/admin/seo/seeds) and the research key
// (POST /api/admin/seo/seed/propose). Both only save a 'proposed' seed and
// add a rule_change item with the diff to Approvals. Nothing here activates
// a seed: only an admin approving that item does (approvals/[id]).

import { createHash } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { diffText, parseSeed } from '@/lib/seo/seed'
import { clusterDiffText, seedClusterDiff, SEED_FORMAT, sourceTrust, validateSeed, type SeedSource as SeedSourceRow } from '@/lib/seo/seed-validate'
import { coveringUrls } from '@/lib/seo/inventory'
import { loadInventory } from '@/lib/seo/inventory-server'
import { supersedePendingSeeds } from '@/lib/queue/server'
import { loadActiveSeed, SEO_SCHEMA, seoSchemaVersion } from '@/lib/seo/server'

type Db = Parameters<typeof seoSchemaVersion>[0]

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
  | { ok: false; status: 400 | 409; error: string; errors?: string[]; warnings?: string[] }

export function byteLength(s: string): number {
  return new TextEncoder().encode(s).length
}

const LINK_TIMEOUT_MS = 6000
const MAX_LINK_CHECKS = 40

/** HTTP status of a source link (HEAD, then GET when HEAD is refused), or null when it could not be read. */
async function linkStatus(url: string): Promise<number | null> {
  for (const method of ['HEAD', 'GET'] as const) {
    try {
      const res = await fetch(url, { method, redirect: 'follow', cache: 'no-store', signal: AbortSignal.timeout(LINK_TIMEOUT_MS), headers: { 'User-Agent': 'InfoishaiSeoSourceCheck/1.0' } })
      if (method === 'HEAD' && (res.status === 405 || res.status === 403 || res.status === 501)) {continue}
      return res.status
    } catch {
      if (method === 'GET') {return null}
    }
  }
  return null
}

/** The source-link check (v4.1 section 8): a gone page (404 / 410) is an error, a page we could not read a warning. */
export async function checkSourceLinks(sources: SeedSourceRow[]): Promise<{ status: Map<string, number | null>; errors: string[]; warnings: string[] }> {
  const status = new Map<string, number | null>()
  const errors: string[] = []
  const warnings: string[] = []
  const list = sources.slice(0, MAX_LINK_CHECKS)
  if (sources.length > MAX_LINK_CHECKS) {warnings.push(`Only the first ${MAX_LINK_CHECKS} source links were checked`)}
  for (let i = 0; i < list.length; i += 5) {
    await Promise.all(list.slice(i, i + 5).map(async (s) => { status.set(s.id, await linkStatus(s.url)) }))
  }
  for (const s of list) {
    const st = status.get(s.id) ?? null
    if (st === 404 || st === 410) {errors.push(`Source ${s.id} is gone (HTTP ${st}): ${s.url}`)}
    else if (st === null) {warnings.push(`Source ${s.id} could not be read: ${s.url}`)}
    else if (st >= 400) {warnings.push(`Source ${s.id} answered HTTP ${st}: ${s.url}`)}
  }
  return { status, errors, warnings }
}

export const sha256 = (s: string) => createHash('sha256').update(s.replace(/\s+/g, ' ').trim()).digest('hex')

export async function proposeSeed(supabase: SupabaseClient, input: ProposeSeedInput): Promise<ProposeSeedResult> {
  const content = input.content.replace(/\r\n/g, '\n').trim() + '\n'
  const version8 = (await seoSchemaVersion(supabase as unknown as Db)) >= SEO_SCHEMA.seedSafety

  const check = parseSeed(content)
  if (check.competitors.length === 0 || check.keywords.length === 0) {
    return { ok: false, status: 400, error: `This doesn't look like a seed file: ${check.warnings.join(' ')}`, warnings: check.warnings }
  }

  // Validation before it reaches Faizan (schema 8): every check, then the links.
  const validation = version8 ? validateSeed(content) : null
  let links: Awaited<ReturnType<typeof checkSourceLinks>> | null = null
  const extraWarnings: string[] = []
  if (validation) {
    if (!validation.ok) {
      return { ok: false, status: 400, error: `The seed did not pass validation (${validation.errors.length} problems)`, errors: validation.errors, warnings: validation.warnings }
    }
    links = await checkSourceLinks(validation.sources)
    if (links.errors.length) {
      return { ok: false, status: 400, error: 'Some source links are gone', errors: links.errors, warnings: [...validation.warnings, ...links.warnings] }
    }
    // Cannibalisation: a cluster two of our pages already cover, with no primary picked.
    const inventory = await loadInventory(supabase as unknown as Db)
    for (const c of validation.parsed.clusters) {
      const cover = coveringUrls(inventory, c.name)
      if (cover.length > 1 && !cover.some((r) => r.is_primary)) {
        extraWarnings.push(`"${c.name}" is covered by ${cover.map((r) => r.path).join(', ')} with no primary (pick one on SEO, Inventory)`)
      }
    }
  }

  const active = await loadActiveSeed(supabase)
  if (active && active.content.replace(/\r\n/g, '\n').trim() === content.trim()) {
    return { ok: false, status: 400, error: 'This is the same as the active seed.' }
  }

  const { data: last, error: lastError } = await supabase.from('seo_seeds').select('version').order('version', { ascending: false }).limit(1).maybeSingle()
  if (lastError) {throw lastError}
  const version = (last?.version ?? 0) + 1

  const warnings = [...(validation?.warnings ?? check.warnings), ...(links?.warnings ?? []), ...extraWarnings]
  const { data: seed, error: seedError } = await supabase.from('seo_seeds').insert({
    version, content, status: 'proposed', source: input.source, note: input.note, created_by: input.createdBy,
    ...(validation ? {
      schema_version: SEED_FORMAT,
      validation: { ok: true, errors: [], warnings, review_by: validation.review_by, checked_at: new Date().toISOString(), sources: validation.sources.length, clusters: validation.parsed.clusters.length },
    } : {}),
  }).select('id, version').single()
  if (seedError) {
    if (seedError.code === '23505') {return { ok: false, status: 409, error: 'Someone saved a seed a moment ago. Reload and try again.' }}
    throw seedError
  }

  // Provenance: one seo_sources row per source the seed cites.
  if (validation) {
    const domains = check.competitors.map((c) => c.domain)
    const rows = validation.sources.map((s) => ({
      source_type: 'seed_research', url: s.url, retrieved_at: s.retrieved, title: s.title.slice(0, 300), excerpt_hash: sha256(s.excerpt),
      trust_level: sourceTrust(s.url, domains), ref: s.id, linked_record_type: 'seo_seed', linked_record_id: seed.id,
      check_status: links?.status.get(s.id) ?? null, checked_at: new Date().toISOString(),
    }))
    const { data: saved, error: srcError } = await supabase.from('seo_sources').insert(rows).select('id')
    if (srcError) {throw srcError}
    await supabase.from('seo_seeds').update({ source_ids: (saved ?? []).map((r) => r.id) }).eq('id', seed.id)
  }

  const diff = diffText(active?.content ?? '', content)
  const clusters = seedClusterDiff(active?.content ?? '', content)
  const counts = `${check.competitors.length} competitors, ${check.keywords.length} keywords${validation ? `, ${validation.sources.length} sources, all checks passed` : ''}${warnings.length ? `. Warnings: ${warnings.join(' ')}` : ''}`
  const by = input.source === 'agent' ? 'Proposed by the research key. ' : ''
  const { data: approval, error: approvalError } = await supabase.from('approvals').insert({
    type: 'rule_change',
    agent: 'seo',
    priority: 'normal',
    subject: `SEO seed version ${seed.version}${active ? ` (replaces version ${active.version})` : ''}`,
    draft: `Clusters:\n${clusterDiffText(clusters)}\n\nLines:\n${diff}`.slice(0, 20_000),
    original_draft: `Clusters:\n${clusterDiffText(clusters)}\n\nLines:\n${diff}`.slice(0, 20_000),
    note: `${by}${input.note ? `${input.note}. ` : ''}${counts}`,
    payload: { seed_id: seed.id, version: seed.version, source: input.source, cluster_diff: clusters.slice(0, 200), ...(validation ? { format: SEED_FORMAT, review_by: validation.review_by } : {}) },
    dedupe_key: `seo_seed:${seed.id}`,
  }).select('id').single()
  if (approvalError) {throw approvalError}
  await supabase.from('seo_seeds').update({ approval_id: approval.id }).eq('id', seed.id)
  // One pending seed at a time (v4.1 section 3): this one supersedes older pending ones.
  const superseded = await supersedePendingSeeds(supabase, seed.id)
  if (superseded) {warnings.push(`Superseded ${superseded} older pending seed version${superseded === 1 ? '' : 's'}.`)}

  return { ok: true, seed, approvalId: approval.id, activeVersion: active?.version ?? null, warnings }
}

/** Seeds proposed by key in the last 24 hours (the hard cap; rateLimit() fails open). */
export async function agentSeedsLastDay(supabase: SupabaseClient): Promise<number> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
  const { count, error } = await supabase.from('seo_seeds').select('id', { count: 'exact', head: true })
    .eq('source', 'agent').gte('created_at', since)
  if (error) {throw error}
  return count ?? 0
}
