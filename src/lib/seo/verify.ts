// Tier 1 change safety (v4.1 section 5), the pure part: what the live page
// must show after an apply or a rollback, the rollback plan stored before
// a change goes live, the internal-link graph check and the rules for the
// rollback test page. No imports (scripts/seo-check.mjs tests it).

export type Tier1Field = 'title' | 'description' | 'faq' | 'internal_links'

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : m
    }
    return ENTITIES[e.toLowerCase()] ?? m
  })
}

const norm = (s: string) => decodeEntities(s).replace(/\s+/g, ' ').trim()

/** The page's <title>, decoded. null when there is none. */
export function pageTitle(html: string): string | null {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  return m ? norm(m[1]) : null
}

/** The page's meta description, decoded. */
export function metaDescription(html: string): string | null {
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    if (!/\bname\s*=\s*["']description["']/i.test(tag)) {continue}
    const c = /\bcontent\s*=\s*"([^"]*)"|\bcontent\s*=\s*'([^']*)'/i.exec(tag)
    if (c) {return norm(c[1] ?? c[2] ?? '')}
  }
  return null
}

/** The page's visible text, roughly: tags and scripts removed, decoded. */
function pageText(html: string): string {
  return norm(html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' '))
}

export type FieldCheck = { field: string; ok: boolean; detail: string }

/**
 * Whether the live page shows `value` for `field`. For a rollback to the
 * code value of faq / internal_links (value null) pass `absent`: the
 * block must be gone, so its first question / link label must not show.
 */
export function fieldShown(html: string, field: string, value: unknown, absent?: unknown): FieldCheck {
  if (field === 'title' || field === 'description') {
    const live = field === 'title' ? pageTitle(html) : metaDescription(html)
    if (typeof value !== 'string' || !value) {
      // Back to the code value: the page must no longer show the removed value.
      const gone = typeof absent === 'string' ? live !== norm(absent) : true
      return { field, ok: gone, detail: gone ? `shows the code value: ${live ?? '(none)'}` : `still shows ${live}` }
    }
    const ok = live === norm(value)
    return { field, ok, detail: ok ? `shows ${live}` : `expected "${norm(value)}", page shows "${live ?? '(none)'}"` }
  }
  const text = pageText(html)
  const items = (v: unknown): { q?: unknown; label?: unknown; href?: unknown }[] => (Array.isArray(v) ? v : [])
  if (field === 'faq') {
    const list = items(value)
    if (list.length === 0) {
      const first = items(absent)[0]
      const gone = !first || typeof first.q !== 'string' || !text.includes(norm(first.q))
      return { field, ok: gone, detail: gone ? 'FAQ block removed' : 'the FAQ block still shows' }
    }
    const missing = list.filter((i) => typeof i.q !== 'string' || !text.includes(norm(i.q)))
    return { field, ok: missing.length === 0, detail: missing.length ? `${missing.length} of ${list.length} questions missing` : `${list.length} questions show` }
  }
  if (field === 'internal_links') {
    const list = items(value)
    const hasHref = (h: unknown) => typeof h === 'string' && new RegExp(`href\\s*=\\s*["']${h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']`).test(html)
    if (list.length === 0) {
      const first = items(absent)[0]
      const gone = !first || typeof first.label !== 'string' || !text.includes(norm(first.label)) || !hasHref(first.href)
      return { field, ok: gone, detail: gone ? 'links block removed' : 'the links block still shows' }
    }
    const missing = list.filter((i) => !hasHref(i.href) || typeof i.label !== 'string' || !text.includes(norm(i.label)))
    return { field, ok: missing.length === 0, detail: missing.length ? `${missing.length} of ${list.length} links missing` : `${list.length} links show` }
  }
  return { field, ok: false, detail: `unknown field ${field}` }
}

/** One seo_changes_log row as far as verification needs it. */
export interface ChangeRow {
  field: string
  old_value: unknown
  new_value: unknown
  code_value: unknown
  rolled_back_at: string | null
}

/**
 * What the page must show for one change row: the new value while applied;
 * after a rollback the old override value, else the code value (then the
 * check is that the new value no longer shows).
 */
export function expectedFor(row: ChangeRow): { value: unknown; absent: unknown } {
  if (!row.rolled_back_at) {return { value: row.new_value, absent: null }}
  // Back to the code value: the rendered code value is not stored exactly
  // (the layout template adds to it), so the check is that the removed value is gone.
  return { value: row.old_value ?? null, absent: row.new_value }
}

export function verifyRows(html: string, rows: ChangeRow[]): { ok: boolean; checks: FieldCheck[] } {
  const checks = rows.map((r) => {
    const e = expectedFor(r)
    return fieldShown(html, r.field, e.value, e.absent)
  })
  return { ok: checks.length > 0 && checks.every((c) => c.ok), checks }
}

export interface RollbackPlan {
  override_table: 'seo_overrides'
  path: string
  fields: string[]
  /** The override values now (null = no override, the page uses its code value). */
  override_before: Record<string, unknown>
  /** The values in code, shown when an override is removed. */
  code_before: Record<string, unknown>
  /** The cache refresh step after apply and after rollback. */
  revalidate: string[]
  /** How the live page is checked after apply and after rollback. */
  verify: 'live_page'
  made_at: string
}

/** Stored on the proposal before it goes live (seo_proposals.rollback_plan). */
export function buildRollbackPlan(
  path: string,
  fields: string[],
  override: Record<string, unknown> | null,
  codeBefore: Record<string, unknown> | null,
  now = new Date(),
): RollbackPlan {
  return {
    override_table: 'seo_overrides',
    path,
    fields,
    override_before: Object.fromEntries(fields.map((f) => [f, override?.[f] ?? null])),
    code_before: Object.fromEntries(fields.map((f) => [f, codeBefore?.[f] ?? null])),
    revalidate: [path],
    verify: 'live_page',
    made_at: now.toISOString(),
  }
}

/**
 * Internal-link graph check for an internal_links block: every link goes
 * to one of our pages, never to the page itself. Problems as text; empty = fine.
 */
export function linkGraphProblems(path: string, links: { href: string }[], knownPaths: ReadonlySet<string>): string[] {
  const problems: string[] = []
  for (const [i, l] of links.entries()) {
    const target = (l.href.split('#')[0] || '/').replace(/(.)\/$/, '$1')
    if (target === path) {problems.push(`internal_links ${i + 1}: links to the page itself`)}
    else if (!knownPaths.has(target)) {problems.push(`internal_links ${i + 1}: ${target} is not one of our pages`)}
  }
  return problems
}

/** Same title or description already on another page (an override or a waiting proposal). */
export function duplicateValue(value: string, others: { path: string; value: string | null }[], path: string): string | null {
  const v = norm(value).toLowerCase()
  const hit = others.find((o) => o.path !== path && o.value && norm(o.value).toLowerCase() === v)
  return hit ? hit.path : null
}

// The rollback test runs on one low-risk live page: never the homepage,
// pricing, terms, privacy, signup or login pages.
const NOT_FOR_TEST = new Set(['/', '/pricing', '/terms', '/privacy', '/login', '/signup', '/about', '/creators', '/campaigns'])

export function rollbackTestPathOk(path: string, knownPaths: ReadonlySet<string>): string | null {
  if (!knownPaths.has(path)) {return `${path} is not one of our static pages`}
  if (NOT_FOR_TEST.has(path)) {return `${path} is not a low-risk page. Pick a blog post or a tool page.`}
  return null
}

/** The test title: clearly a test, unique, under 60 characters. */
export function rollbackTestTitle(token: string): string {
  return `Rollback test ${token.slice(0, 8)} | Infoishai`
}
