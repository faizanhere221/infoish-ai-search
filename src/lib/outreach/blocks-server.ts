import { createServerSupabase } from '@/lib/db'
import { blockInfo, type BlockInfo, type CreatorBlock } from '@/lib/outreach/blocks'
import type { OutreachFeatures } from '@/lib/outreach/schema'

type Supabase = ReturnType<typeof createServerSupabase>

const BLOCK_COLUMNS = 'id, lead_id, profile_url_norm, reason, note, blocked_on, blocked_by, created_at'
const CHUNK = 200

interface LeadKey { lead_id: string; profile_url_norm?: string | null }

// Active blocks matching these creator leads, by lead id or channel key (a
// block outlives a hard delete and covers a re-import of the same channel).
// Before outreach_creator_block_migration.sql: none.
export async function activeBlocks(supabase: Supabase, features: Pick<OutreachFeatures, 'creatorBlock'>, leads: LeadKey[]): Promise<Map<string, CreatorBlock>> {
  const out = new Map<string, CreatorBlock>()
  if (!features.creatorBlock || leads.length === 0) {return out}
  const ids = [...new Set(leads.map((l) => l.lead_id))]
  const norms = [...new Set(leads.map((l) => l.profile_url_norm).filter((n): n is string => !!n))]
  const rows: CreatorBlock[] = []
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await supabase.from('creator_blocks').select(BLOCK_COLUMNS)
      .is('unblocked_at', null).in('lead_id', ids.slice(i, i + CHUNK))
    if (error) {throw error}
    rows.push(...((data ?? []) as CreatorBlock[]))
  }
  for (let i = 0; i < norms.length; i += CHUNK) {
    const { data, error } = await supabase.from('creator_blocks').select(BLOCK_COLUMNS)
      .is('unblocked_at', null).in('profile_url_norm', norms.slice(i, i + CHUNK))
    if (error) {throw error}
    rows.push(...((data ?? []) as CreatorBlock[]))
  }
  const byId = new Map(rows.filter((r) => r.lead_id).map((r) => [r.lead_id as string, r]))
  const byNorm = new Map(rows.filter((r) => r.profile_url_norm).map((r) => [r.profile_url_norm as string, r]))
  for (const l of leads) {
    const b = byId.get(l.lead_id) ?? (l.profile_url_norm ? byNorm.get(l.profile_url_norm) : undefined)
    if (b) {out.set(l.lead_id, b)}
  }
  return out
}

// Adds `block` (admins: reason, note, date, who; members: { blocked: true })
// to each creator row that is blocked.
export async function withBlocks<T extends LeadKey>(
  supabase: Supabase, features: Pick<OutreachFeatures, 'creatorBlock'>, rows: T[], isAdmin: boolean,
): Promise<(T & { block?: BlockInfo })[]> {
  const blocks = await activeBlocks(supabase, features, rows)
  if (blocks.size === 0) {return rows}
  return rows.map((r) => {
    const b = blocks.get(r.lead_id)
    return b ? { ...r, block: blockInfo(b, isAdmin) } : r
  })
}

// Active blocks of these creator lead ids (loads their channel keys).
export async function blocksForLeadIds(supabase: Supabase, features: Pick<OutreachFeatures, 'creatorBlock'>, leadIds: string[]): Promise<Map<string, CreatorBlock>> {
  if (!features.creatorBlock || leadIds.length === 0) {return new Map()}
  const leads: LeadKey[] = []
  const ids = [...new Set(leadIds)]
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await supabase.from('outreach_creators').select('lead_id, profile_url_norm').in('lead_id', ids.slice(i, i + CHUNK))
    if (error) {throw error}
    leads.push(...((data ?? []) as LeadKey[]))
  }
  const found = new Set(leads.map((l) => l.lead_id))
  // Ids with no lead row still count by lead id (a stale link).
  for (const id of ids) {if (!found.has(id)) {leads.push({ lead_id: id })}}
  return activeBlocks(supabase, features, leads)
}

// Which of these creator lead ids are blocked.
export async function blockedLeadIds(supabase: Supabase, features: Pick<OutreachFeatures, 'creatorBlock'>, leadIds: string[]): Promise<string[]> {
  return [...(await blocksForLeadIds(supabase, features, leadIds)).keys()]
}

// Every active block's lead id and channel key, for excluding blocked creators
// from a list query (Today, the claim count). Blocks are few.
export async function allActiveBlockKeys(supabase: Supabase, features: Pick<OutreachFeatures, 'creatorBlock'>): Promise<{ leadIds: string[]; norms: string[] }> {
  if (!features.creatorBlock) {return { leadIds: [], norms: [] }}
  const { data, error } = await supabase.from('creator_blocks').select('lead_id, profile_url_norm').is('unblocked_at', null).limit(5000)
  if (error) {throw error}
  const rows = (data ?? []) as { lead_id: string | null; profile_url_norm: string | null }[]
  return {
    leadIds: rows.map((r) => r.lead_id).filter((x): x is string => !!x),
    norms: rows.map((r) => r.profile_url_norm).filter((x): x is string => !!x),
  }
}

export function isBlockedByKeys(lead: LeadKey, keys: { leadIds: string[]; norms: string[] }): boolean {
  return keys.leadIds.includes(lead.lead_id) || (!!lead.profile_url_norm && keys.norms.includes(lead.profile_url_norm))
}
