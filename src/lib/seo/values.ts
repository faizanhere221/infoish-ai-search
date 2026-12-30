// Tier 1 values (title, description, FAQ, internal links): the rules a
// value must pass before it is stored in seo_overrides. Checked when the
// agent proposes it, when an admin edits it in Approvals, and again right
// before seo_apply_change(). Pure, no imports beyond ./limits
// (scripts/seo-check.mjs and agents/seo use it).

import {
  DESCRIPTION_MAX, DESCRIPTION_MIN, FAQ_MAX_ITEMS, LINKS_MAX_ITEMS, TITLE_MAX, TIER1_KINDS, type Tier1Kind,
} from './limits.ts'

// The site's content rules (CLAUDE.md "Content Writing Rules").
export const SITE_BANNED_WORDS = [
  'can', 'may', 'just', 'that', 'very', 'really', 'literally', 'actually', 'certainly', 'probably', 'basically',
  'could', 'maybe', 'delve', 'embark', 'enlightening', 'esteemed', 'shed light', 'craft', 'crafting', 'imagine',
  'realm', 'game-changer', 'unlock', 'discover', 'skyrocket', 'abyss', 'not alone', 'in a world where',
  'revolutionize', 'disruptive', 'utilize', 'dive deep', 'tapestry', 'illuminate', 'unveil', 'pivotal',
  'intricate', 'elucidate', 'hence', 'furthermore', 'however', 'harness', 'exciting', 'groundbreaking',
  'cutting-edge', 'remarkable', 'remains to be seen', 'glimpse into', 'navigating', 'landscape', 'stark',
  'testament', 'in summary', 'moreover', 'boost', 'skyrocketing', 'opened up', 'powerful', 'inquiries',
  'ever-evolving',
]

// Outreach emails and Agent 5's replies refuse only the hype words. The
// everyday words below stay style advice there (docs/playbook.md "Writing
// replies"); posts and site pages keep the full list.
export const EVERYDAY_WORDS: readonly string[] = [
  'can', 'may', 'just', 'that', 'very', 'really', 'literally', 'actually', 'certainly', 'probably', 'basically',
  'could', 'maybe', 'hence', 'furthermore', 'however', 'moreover', 'in summary', 'inquiries',
]
export const HYPE_WORDS: readonly string[] = SITE_BANNED_WORDS.filter((w) => !EVERYDAY_WORDS.includes(w))

// Pricing and fee claims are Tier 3: never applied from a Tier 1 proposal.
const PRICING_RE = /\bfree\b|\bfees?\b|\bcommission|\bescrow|\bstripe\b|\bpric(e|es|ing)\b|\bcost(s)?\b|\$\s?\d|\d\s?%|\bpercent/i

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Banned words found in the text (whole words / phrases, case-insensitive). */
export function bannedFound(textIn: string, words: readonly string[] = SITE_BANNED_WORDS): string[] {
  const t = textIn.toLowerCase()
  return words.filter((w) => new RegExp(`(^|[^a-z0-9-])${escapeRe(w)}($|[^a-z0-9-])`, 'i').test(t))
}

/** Content-rule problems in one piece of text. Empty = fine. */
export function textProblems(textIn: string, opts: { pricingAllowed?: boolean } = {}): string[] {
  const problems: string[] = []
  if (/[\u2014\u2013]/.test(textIn)) {problems.push('no em or en dashes')}
  const banned = bannedFound(textIn)
  if (banned.length) {problems.push(`banned words: ${banned.join(', ')}`)}
  if (!opts.pricingAllowed && PRICING_RE.test(textIn)) {problems.push('pricing or fee wording is Tier 3 (never applied from Tier 1)')}
  return problems
}

/** Same-site paths only: "/blog/x", "/creators", never a scheme, host, "//" or "..". */
export function isInternalPath(href: string): boolean {
  return /^\/(?!\/)[a-z0-9/_#-]*$/.test(href) && !href.includes('..')
}

/** A public path the overrides can attach to (seo_overrides.path CHECK). */
export function isOverridePath(p: string): boolean {
  return /^\/[a-z0-9/_-]*$/.test(p) && !p.includes('//') && !/^\/(api|admin|dashboard|settings|messages|notifications|share|contracts|invoices)(\/|$)/.test(p)
}

export interface FaqItem { q: string; a: string }
export interface LinkItem { href: string; label: string }

export type Tier1Values = Partial<{ title: string; description: string; faq: FaqItem[]; internal_links: LinkItem[] }>

export type ValueCheck =
  | { ok: true; values: Tier1Values }
  | { ok: false; error: string }

const str = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '')

/** Validates the after-values of a Tier 1 proposal of `kind`. Only that kind's field is kept. */
export function checkTier1Values(kind: string, raw: unknown): ValueCheck {
  if (!(TIER1_KINDS as readonly string[]).includes(kind)) {return { ok: false, error: `${kind} is not a Tier 1 change` }}
  const k = kind as Tier1Kind
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}

  if (k === 'title') {
    const v = str(obj.title)
    if (v.length < 10) {return { ok: false, error: 'title: at least 10 characters' }}
    if (v.length > TITLE_MAX) {return { ok: false, error: `title: at most ${TITLE_MAX} characters` }}
    const p = textProblems(v)
    if (p.length) {return { ok: false, error: `title: ${p.join('; ')}` }}
    return { ok: true, values: { title: v } }
  }
  if (k === 'description') {
    const v = str(obj.description)
    if (v.length < DESCRIPTION_MIN) {return { ok: false, error: `description: at least ${DESCRIPTION_MIN} characters` }}
    if (v.length > DESCRIPTION_MAX) {return { ok: false, error: `description: at most ${DESCRIPTION_MAX} characters` }}
    const p = textProblems(v)
    if (p.length) {return { ok: false, error: `description: ${p.join('; ')}` }}
    return { ok: true, values: { description: v } }
  }
  if (k === 'faq') {
    const list = Array.isArray(obj.faq) ? obj.faq : null
    if (!list || list.length === 0) {return { ok: false, error: 'faq: send at least one question' }}
    if (list.length > FAQ_MAX_ITEMS) {return { ok: false, error: `faq: at most ${FAQ_MAX_ITEMS} questions` }}
    const out: FaqItem[] = []
    for (const [i, item] of list.entries()) {
      const it = item && typeof item === 'object' ? (item as Record<string, unknown>) : {}
      const q = str(it.q)
      const a = str(it.a)
      if (q.length < 10 || q.length > 200 || !q.endsWith('?')) {return { ok: false, error: `faq ${i + 1}: a question of 10 to 200 characters ending in "?"` }}
      if (a.length < 20 || a.length > 800) {return { ok: false, error: `faq ${i + 1}: an answer of 20 to 800 characters` }}
      const p = textProblems(`${q} ${a}`)
      if (p.length) {return { ok: false, error: `faq ${i + 1}: ${p.join('; ')}` }}
      out.push({ q, a })
    }
    return { ok: true, values: { faq: out } }
  }
  const list = Array.isArray(obj.internal_links) ? obj.internal_links : null
  if (!list || list.length === 0) {return { ok: false, error: 'internal_links: send at least one link' }}
  if (list.length > LINKS_MAX_ITEMS) {return { ok: false, error: `internal_links: at most ${LINKS_MAX_ITEMS} links` }}
  const out: LinkItem[] = []
  const seen = new Set<string>()
  for (const [i, item] of list.entries()) {
    const it = item && typeof item === 'object' ? (item as Record<string, unknown>) : {}
    const href = str(it.href)
    const label = str(it.label)
    if (!isInternalPath(href)) {return { ok: false, error: `internal_links ${i + 1}: same-site paths only, like /blog/post-slug` }}
    if (label.length < 3 || label.length > 100) {return { ok: false, error: `internal_links ${i + 1}: a label of 3 to 100 characters` }}
    const p = textProblems(label)
    if (p.length) {return { ok: false, error: `internal_links ${i + 1}: ${p.join('; ')}` }}
    if (seen.has(href)) {continue}
    seen.add(href)
    out.push({ href, label })
  }
  return { ok: true, values: { internal_links: out } }
}
