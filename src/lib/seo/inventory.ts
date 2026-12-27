// URL inventory (v4.1 sections 4 and 6, seo_url_inventory_migration.sql),
// the pure part: which URLs we have or plan, which one is primary per
// intent + cluster, and the cannibalisation rules built on it. No imports
// (scripts/seo-check.mjs tests it).

export const INVENTORY_INTENTS = ['informational', 'commercial', 'transactional', 'navigational', 'unknown'] as const
export type InventoryIntent = (typeof INVENTORY_INTENTS)[number]

export const INVENTORY_STATUSES = ['unreviewed', 'keep', 'refresh', 'merge', 'redirect_proposed', 'archive', 'salvage'] as const
export type InventoryStatus = (typeof INVENTORY_STATUSES)[number]

export const INVENTORY_STATUS_LABELS: Record<InventoryStatus, string> = {
  unreviewed: 'Not reviewed',
  keep: 'Keep',
  refresh: 'Refresh (Tier 2)',
  merge: 'Merge into another page',
  redirect_proposed: 'Redirect proposed (Tier 3, you decide)',
  archive: 'Archive',
  salvage: 'Salvage as a brief',
}

/** old_draft: a quarantined old draft (schema 13, src/lib/seo/blog-migration.ts). */
export type InventorySource = 'static_page' | 'blog_post' | 'draft' | 'brief' | 'manual' | 'old_draft'

export interface InventoryRow {
  path: string
  source: InventorySource
  title: string | null
  canonical_path: string | null
  indexable: boolean
  intent: InventoryIntent
  cluster: string | null
  status: InventoryStatus
  is_primary: boolean
  competing_path: string | null
  decision: 'approved' | 'declined' | null
  target_path: string | null
  note: string | null
  missing: boolean
  last_reviewed_at: string | null
}

/** Statuses that mean "this URL answers its intent". */
const COVERING: readonly InventoryStatus[] = ['keep', 'refresh']
/** Statuses where a Tier 1 edit is the wrong fix: consolidate first. */
const NO_TIER1: readonly InventoryStatus[] = ['merge', 'redirect_proposed', 'archive']

export interface FoundUrl { path: string; source: InventorySource; title: string | null }

/**
 * Creator profiles and campaign pages are dynamic and user-owned: never in
 * the inventory (the table CHECK says the same), only in the technical scan.
 */
export function isProfilePath(path: string): boolean {
  return /^\/(creators|campaigns)\/./.test(path)
}

/** Statuses that need Faizan's decision before go-live. */
export const NEEDS_DECISION: readonly InventoryStatus[] = ['merge', 'redirect_proposed']

/**
 * Every URL from its sources, one per path. A path seen in more than one
 * place keeps the strongest source: a static page, then a published post,
 * then a draft, then a brief (a brief whose post went live shows as the post).
 */
export function inventoryFromSources(input: {
  staticPaths: string[]
  posts: { slug: string; title: string | null }[]
  drafts: { slug: string; title: string | null }[]
  briefs: { slug: string; title: string | null }[]
  oldDrafts?: { slug: string; title: string | null }[]
}): FoundUrl[] {
  const out = new Map<string, FoundUrl>()
  const add = (path: string, source: InventorySource, title: string | null) => {
    if (!out.has(path) && !isProfilePath(path)) {out.set(path, { path, source, title })}
  }
  for (const p of input.staticPaths) {add(p, 'static_page', null)}
  for (const p of input.posts) {add(`/blog/${p.slug}`, 'blog_post', p.title)}
  for (const p of input.drafts) {add(`/blog/${p.slug}`, 'draft', p.title)}
  for (const b of input.briefs) {add(`/blog/${b.slug}`, 'brief', b.title)}
  for (const p of input.oldDrafts ?? []) {add(`/blog/${p.slug}`, 'old_draft', p.title)}
  return Array.from(out.values())
}

const normCluster = (c: string | null | undefined) => (c ?? '').trim().toLowerCase()

/**
 * The seed cluster whose keywords Search Console ranks this page for most
 * often (seo_keywords.gsc_page), or null. Only a suggestion: sync fills it
 * on rows nobody has reviewed yet.
 */
export function guessCluster(path: string, keywords: { cluster: string; gsc_page: string | null }[]): string | null {
  const counts = new Map<string, number>()
  for (const k of keywords) {
    if (!k.gsc_page) {continue}
    let p = k.gsc_page
    try { p = new URL(k.gsc_page).pathname } catch { /* a path already */ }
    if (p.replace(/(.)\/$/, '$1') !== path) {continue}
    counts.set(k.cluster, (counts.get(k.cluster) ?? 0) + 1)
  }
  let best: string | null = null
  let n = 0
  for (const [c, v] of counts) {if (v > n) { best = c; n = v }}
  return best
}

/** The live, indexable URLs covering a cluster (any intent when none is given). Primary first. */
export function coveringUrls(rows: InventoryRow[], cluster: string, intent: InventoryIntent | null = null): InventoryRow[] {
  const c = normCluster(cluster)
  if (!c) {return []}
  return rows
    .filter((r) => !r.missing && r.indexable && COVERING.includes(r.status) && normCluster(r.cluster) === c
      && (intent === null || r.intent === intent) && (r.source === 'static_page' || r.source === 'blog_post' || r.source === 'manual'))
    .sort((a, b) => Number(b.is_primary) - Number(a.is_primary))
}

/**
 * A new brief for a cluster a kept URL already covers is refused: refresh
 * that page instead. Returns the reason, or null when the brief is fine.
 */
export function briefCoveredBy(rows: InventoryRow[], cluster: string | null): string | null {
  if (!cluster) {return null}
  const cover = coveringUrls(rows, cluster)
  if (cover.length === 0) {return null}
  const primary = cover.find((r) => r.is_primary)
  if (primary) {return `${primary.path} is the primary page for "${cluster}". Propose a refresh of it instead of a new post.`}
  if (cover.length > 1) {return `${cover.length} pages already cover "${cluster}" (${cover.map((r) => r.path).join(', ')}) and no primary is set. Faizan picks the primary on SEO, Inventory first.`}
  return `${cover[0].path} already covers "${cluster}". Propose a refresh of it instead of a new post.`
}

/** A Tier 1 edit on a page that competes or is being consolidated is refused. */
export function tier1Blocked(row: InventoryRow | null): string | null {
  if (!row) {return null}
  if (NO_TIER1.includes(row.status)) {return `${row.path} is marked "${INVENTORY_STATUS_LABELS[row.status]}" in the URL inventory. Propose a Tier 2 consolidation task instead.`}
  if (row.competing_path) {return `${row.path} competes with ${row.competing_path}. Propose a Tier 2 consolidation task instead of a Tier 1 edit.`}
  return null
}

export interface InventorySummary {
  total: number
  reviewed: number
  unreviewed: number
  /** merge / redirect_proposed rows with no decision yet. */
  undecided: string[]
  /** intent + cluster groups with 2+ covering URLs and no primary. */
  competing: { intent: InventoryIntent; cluster: string; paths: string[] }[]
}

export function inventorySummary(rows: InventoryRow[]): InventorySummary {
  const live = rows.filter((r) => !r.missing)
  const groups = new Map<string, InventoryRow[]>()
  for (const r of live) {
    if (!r.cluster || r.intent === 'unknown' || !COVERING.includes(r.status) || !r.indexable) {continue}
    const key = `${r.intent}|${normCluster(r.cluster)}`
    groups.set(key, [...(groups.get(key) ?? []), r])
  }
  const competing = Array.from(groups.values())
    .filter((g) => g.length > 1 && !g.some((r) => r.is_primary))
    .map((g) => ({ intent: g[0].intent, cluster: g[0].cluster as string, paths: g.map((r) => r.path) }))
  const reviewed = live.filter((r) => r.status !== 'unreviewed').length
  const undecided = live.filter((r) => NEEDS_DECISION.includes(r.status) && !r.decision).map((r) => r.path)
  return { total: live.length, reviewed, unreviewed: live.length - reviewed, undecided, competing }
}

/**
 * Go-live gate check: synced, no intent + cluster with competing pages and
 * no primary, no merge / redirect without a decision. Unreviewed rows that
 * compete with nothing don't block.
 */
export function inventoryReady(s: InventorySummary): boolean {
  return s.total > 0 && s.competing.length === 0 && s.undecided.length === 0
}

/**
 * The rows "Mark all unreviewed, non-competing rows as keep" changes: not
 * reviewed, not gone, no competing page, nobody's competing page, and
 * marking it keep leaves no intent + cluster with two covering pages and
 * no primary.
 */
export function bulkKeepPaths(rows: InventoryRow[]): string[] {
  const live = rows.filter((r) => !r.missing)
  const named = new Set(live.map((r) => r.competing_path).filter(Boolean) as string[])
  const candidates = live.filter((r) => r.status === 'unreviewed' && !r.competing_path && !named.has(r.path))
  const after = live.map((r) => (candidates.includes(r) ? { ...r, status: 'keep' as const } : r))
  const crowded = new Set(inventorySummary(after).competing.flatMap((g) => g.paths))
  return candidates.filter((r) => !crowded.has(r.path)).map((r) => r.path)
}
