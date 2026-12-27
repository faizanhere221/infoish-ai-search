import { createServerSupabase } from '@/lib/db'
import { STATIC_PAGES } from '@/lib/seo/static-pages'
import { guessCluster, inventoryFromSources, type InventoryRow } from '@/lib/seo/inventory'

type Supabase = ReturnType<typeof createServerSupabase>

// URL inventory, the server part (rules in src/lib/seo/inventory.ts).

export const INVENTORY_COLUMNS = 'path, source, title, canonical_path, indexable, intent, cluster, status, is_primary, competing_path, decision, target_path, decided_at, decided_by, note, missing, first_seen_at, last_seen_at, last_reviewed_at, last_reviewed_by'

export async function loadInventory(supabase: Supabase): Promise<InventoryRow[]> {
  const { data, error } = await supabase.from('seo_url_inventory').select(INVENTORY_COLUMNS).order('path').limit(5000)
  if (error) {throw error}
  return (data ?? []) as InventoryRow[]
}

export async function loadInventoryRow(supabase: Supabase, path: string): Promise<InventoryRow | null> {
  const { data, error } = await supabase.from('seo_url_inventory').select(INVENTORY_COLUMNS).eq('path', path).maybeSingle()
  if (error) {throw error}
  return (data as InventoryRow | null) ?? null
}

/**
 * Adds every URL we have or plan and refreshes where each comes from.
 * Never changes what a person set (intent, cluster once reviewed, status,
 * primary, competing page, note). A row whose source is gone (a brief
 * rejected, a draft archived) is kept and marked missing.
 */
export async function syncInventory(supabase: Supabase): Promise<{ added: number; updated: number; missing: number; total: number }> {
  const [posts, briefs, keywords, existing] = await Promise.all([
    // quarantined exists from schema 13 (old drafts, source old_draft).
    supabase.from('blog_posts').select('slug, title, status').in('status', ['published', 'pending_review', 'quarantined']).limit(2000),
    supabase.from('seo_briefs').select('slug, title, status').in('status', ['proposed', 'approved', 'drafting', 'drafted']).eq('shadow', false).limit(2000),
    supabase.from('seo_keywords').select('cluster, gsc_page').eq('active', true).not('gsc_page', 'is', null).limit(2000),
    loadInventory(supabase),
  ])
  for (const r of [posts, briefs, keywords]) {if (r.error) {throw r.error}}

  const found = inventoryFromSources({
    staticPaths: STATIC_PAGES.map((p) => p.path),
    posts: (posts.data ?? []).filter((p) => p.status === 'published'),
    drafts: (posts.data ?? []).filter((p) => p.status === 'pending_review'),
    briefs: briefs.data ?? [],
    oldDrafts: (posts.data ?? []).filter((p) => p.status === 'quarantined'),
  })
  const kw = (keywords.data ?? []) as { cluster: string; gsc_page: string | null }[]
  const byPath = new Map(existing.map((r) => [r.path, r]))
  const now = new Date().toISOString()
  const seen = new Set<string>()
  let added = 0
  let updated = 0

  // Two lists with the same keys in every row: a batch upsert writes NULL
  // into a column one row names and another leaves out.
  const inserts: Record<string, unknown>[] = []
  const updates: Record<string, unknown>[] = []
  for (const f of found) {
    seen.add(f.path)
    const row = byPath.get(f.path)
    if (!row) {
      inserts.push({ path: f.path, source: f.source, title: f.title, canonical_path: f.path, cluster: guessCluster(f.path, kw), first_seen_at: now, last_seen_at: now, updated_at: now })
      added++
      continue
    }
    const cluster = row.cluster ?? (row.last_reviewed_at ? null : guessCluster(f.path, kw))
    updates.push({ path: f.path, source: f.source, title: f.title ?? row.title, cluster, missing: false, last_seen_at: now, updated_at: now })
    updated++
  }
  // Only the columns named are written, so a person's classification stays.
  for (let i = 0; i < inserts.length; i += 500) {
    const { error } = await supabase.from('seo_url_inventory').upsert(inserts.slice(i, i + 500), { onConflict: 'path', ignoreDuplicates: true })
    if (error) {throw error}
  }
  for (let i = 0; i < updates.length; i += 500) {
    const { error } = await supabase.from('seo_url_inventory').upsert(updates.slice(i, i + 500), { onConflict: 'path' })
    if (error) {throw error}
  }
  const gone = existing.filter((r) => !seen.has(r.path) && r.source !== 'manual' && !r.missing).map((r) => r.path)
  if (gone.length) {
    const { error } = await supabase.from('seo_url_inventory').update({ missing: true, updated_at: now }).in('path', gone)
    if (error) {throw error}
  }
  return { added, updated, missing: gone.length, total: found.length }
}
