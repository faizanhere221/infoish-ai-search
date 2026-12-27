// Blog migration (docs/infoishai-agent-system-hybrid-v4-1-amendment.md
// section 6, "Migration from the daily blog task and 60-post plan"; step 11,
// supabase/seo_blog_migration_migration.sql, schema 13). Pure, no imports:
// the app and scripts/seo-check.mjs use it.
//
//   Cutover: a super admin sets the date the old daily blog task stops
//     (outreach_settings.blog_cutover_at). Nothing salvages before it.
//   Quarantine: old drafts (pasted in on SEO, Drafts, or any draft from
//     before the brief flow) sit in blog_posts with status 'quarantined',
//     with where they came from and their date. A quarantined draft is
//     never published and never reaches the writer.
//   Classify: every old blog post and old draft gets an inventory status
//     (keep / refresh / merge / redirect_proposed / archive / salvage). The
//     go-live gate needs the cutover passed and none left unreviewed.
//   Salvage: only a draft whose inventory row says salvage, with no
//     competing page, after the cutover, at most 3 in any 7 days (Faizan's
//     change 4: 3 blog publishes a week). It goes to pending_review and
//     its publish counts in the normal publish cap (3 in 7 days).

export const BLOG_CUTOVER_KEY = 'blog_cutover_at'
export const SALVAGE_PER_WEEK = 3
export const OLD_DRAFT_ORIGINS = ['old_task', 'import'] as const
export type OldDraftOrigin = (typeof OLD_DRAFT_ORIGINS)[number]

export function parseCutover(value: unknown): string | null {
  if (typeof value !== 'string') {return null}
  const t = Date.parse(value)
  return Number.isFinite(t) ? new Date(t).toISOString() : null
}

export function cutoverPassed(cutover: string | null, now: Date = new Date()): boolean {
  return !!cutover && Date.parse(cutover) <= now.getTime()
}

type TextBlock =
  | { type: 'h2' | 'h3' | 'p' | 'callout'; text: string }
  | { type: 'ul' | 'ol'; items: string[] }
  | { type: 'quote'; text: string }

/**
 * Plain text or simple Markdown from an old draft into blocks: "## " and
 * "### " headings, "- " / "* " bullets, "1. " numbered items, "> " quotes,
 * blank lines between paragraphs. A "# " line is the title and is dropped.
 * HTML tags are removed (blocks are never HTML). Inline **bold** and
 * [label](href) stay; the content checks run on them later.
 */
export function textToBlocks(input: string): TextBlock[] {
  const lines = input.replace(/\r\n/g, '\n').replace(/<[^>]+>/g, '').split('\n')
  const out: TextBlock[] = []
  let para: string[] = []
  let list: { type: 'ul' | 'ol'; items: string[] } | null = null
  const flushPara = () => {
    if (para.length) {out.push({ type: 'p', text: para.join(' ').replace(/\s+/g, ' ').trim().slice(0, 4000) })}
    para = []
  }
  const flushList = () => {
    if (list && list.items.length) {out.push({ type: list.type, items: list.items.slice(0, 30) })}
    list = null
  }
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) {flushPara(); flushList(); continue}
    const h = /^(#{1,3})\s+(.+)$/.exec(line)
    if (h) {
      flushPara(); flushList()
      if (h[1].length > 1) {out.push({ type: h[1].length === 2 ? 'h2' : 'h3', text: h[2].trim().slice(0, 200) })}
      continue
    }
    const ul = /^[-*]\s+(.+)$/.exec(line)
    const ol = /^\d+[.)]\s+(.+)$/.exec(line)
    if (ul || ol) {
      flushPara()
      const type = ul ? 'ul' : 'ol'
      if (!list || list.type !== type) {flushList(); list = { type, items: [] }}
      list.items.push(((ul ?? ol) as RegExpExecArray)[1].trim().slice(0, 1000))
      continue
    }
    const q = /^>\s?(.*)$/.exec(line)
    if (q) {
      flushPara(); flushList()
      if (q[1].trim()) {out.push({ type: 'quote', text: q[1].trim().slice(0, 1500) })}
      continue
    }
    flushList()
    para.push(line)
  }
  flushPara()
  flushList()
  return out.slice(0, 200)
}

export interface SalvageInput {
  status: string
  cutover: string | null
  /** The inventory row for /blog/<slug>; null when it is not synced yet. */
  inventory: { status: string; competing_path: string | null; missing: boolean } | null
  salvagedLast7d: number
  staticSlug: boolean
}

/** Why a quarantined draft can't be salvaged, or null when it can. */
export function salvageProblem(i: SalvageInput, now: Date = new Date()): string | null {
  if (i.status !== 'quarantined') {return 'Only a quarantined draft is salvaged.'}
  if (!cutoverPassed(i.cutover, now)) {return 'Set the blog cutover date first (it must have passed): nothing old is salvaged before the old daily task stops.'}
  if (i.staticSlug) {return 'This slug is already a page in code. Archive the draft or give it another slug.'}
  if (!i.inventory) {return 'Sync the URL inventory (SEO, Inventory), then classify this draft as salvage.'}
  if (i.inventory.status !== 'salvage') {return `The inventory says "${i.inventory.status}" for this draft. Classify it as salvage on SEO, Inventory first.`}
  if (i.inventory.competing_path) {return `This draft competes with ${i.inventory.competing_path}. Decide the primary page first.`}
  if (i.salvagedLast7d >= SALVAGE_PER_WEEK) {return `${SALVAGE_PER_WEEK} drafts were salvaged in the last 7 days. Salvage this one later.`}
  return null
}

/** Old blog rows: the blog pages in code and the quarantined drafts. */
export function isOldBlogRow(r: { path: string; source: string }): boolean {
  return r.source === 'old_draft' || (r.source === 'static_page' && r.path.startsWith('/blog/') && r.path !== '/blog')
}

/** The go-live check: cutover passed, every old blog post and draft classified. */
export function blogMigrationStatus(rows: { path: string; source: string; status: string; missing: boolean }[], cutover: string | null, now: Date = new Date()): {
  cutover: string | null; passed: boolean; old: number; unclassified: number; quarantined_rows: number; ok: boolean
} {
  const old = rows.filter((r) => !r.missing && isOldBlogRow(r))
  const unclassified = old.filter((r) => r.status === 'unreviewed').length
  const passed = cutoverPassed(cutover, now)
  return { cutover, passed, old: old.length, unclassified, quarantined_rows: old.filter((r) => r.source === 'old_draft').length, ok: passed && unclassified === 0 }
}
