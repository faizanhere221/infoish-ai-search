// Technical SEO monitoring (v4.1 section 10): the issue types, their tier
// and severity, fingerprints, grouping and the pricing-claim scan. Pure, no
// imports: the app (POST /api/admin/seo/issues), the runner
// (agents/seo/technical.ts, the image copies this file) and
// scripts/seo-check.mjs use the same rules.
//
// Detection is Tier 0. The tier here is the tier of the FIX, set by the
// server from the type (the runner can't lower it). Tier 3 is never
// auto-fixed: an issue only ever becomes a task for a person. Core Web
// Vitals are not checked (decided 2026-12).

export type TechSeverity = 'critical' | 'high' | 'medium' | 'low'

interface TechType { label: string; tier: 2 | 3; severity: TechSeverity; fix: string }

export const TECH_ISSUE_TYPES = {
  noindex: { label: 'Noindex on a page we list in the sitemap', tier: 3, severity: 'critical', fix: 'Remove the noindex (Faizan with Claude Code)' },
  robots_blocked: { label: 'robots.txt blocks a page we list in the sitemap', tier: 3, severity: 'critical', fix: 'Change robots.txt (Faizan with Claude Code)' },
  canonical_mismatch: { label: 'Canonical points to another URL', tier: 3, severity: 'critical', fix: 'Fix the canonical (Faizan with Claude Code)' },
  pricing_drift: { label: 'Pricing or fee claim differs from the approved wording', tier: 3, severity: 'critical', fix: 'Correct the copy after Faizan approves; never auto-edited' },
  sitemap_error: { label: 'Sitemap missing or unreadable', tier: 2, severity: 'high', fix: 'Fix sitemap generation' },
  sitemap_bad_url: { label: 'Sitemap lists a URL that fails or redirects', tier: 2, severity: 'medium', fix: 'Fix the page or drop it from the sitemap' },
  broken_link: { label: 'Broken internal link', tier: 2, severity: 'medium', fix: 'Fix or remove the link' },
  redirect_chain: { label: 'Internal link goes through a redirect chain', tier: 2, severity: 'low', fix: 'Link to the final URL' },
  schema_error: { label: 'Structured data error', tier: 2, severity: 'medium', fix: 'Fix the JSON-LD' },
  metadata_duplicate: { label: 'Title or description used on several pages', tier: 2, severity: 'low', fix: 'Write distinct metadata (a Tier 1 proposal only with an exact diff)' },
  og_missing: { label: 'Open Graph title or image missing', tier: 2, severity: 'low', fix: 'Add Open Graph tags' },
  title_truncation: { label: 'Title longer than 60 characters', tier: 2, severity: 'low', fix: 'Shorten the title (a Tier 1 proposal only with an exact diff)' },
} as const satisfies Record<string, TechType>

export type TechIssueType = keyof typeof TECH_ISSUE_TYPES
export const TECH_ISSUE_TYPE_LIST = Object.keys(TECH_ISSUE_TYPES) as TechIssueType[]
export const isTechIssueType = (t: string): t is TechIssueType => Object.prototype.hasOwnProperty.call(TECH_ISSUE_TYPES, t)

export const TECH_STATUSES = ['open', 'acknowledged', 'resolved', 'ignored'] as const
export type TechStatus = (typeof TECH_STATUSES)[number]

export const SEVERITY_ORDER: Record<TechSeverity, number> = { critical: 0, high: 1, medium: 2, low: 3 }
/** Critical issues (indexing, canonical, noindex, robots, pricing copy) alert Faizan at once; the rest wait for Monday. */
export const alertsAtOnce = (t: TechIssueType) => TECH_ISSUE_TYPES[t].severity === 'critical'
/** The briefing shows at most this many technical issues. */
export const TECH_BRIEFING_TOP = 5
export const TECH_MAX_ISSUES_PER_REPORT = 500

/** A path for an issue: our own URLs as a path, query and hash dropped; anything else as written. */
export function issuePath(url: string, siteOrigin: string): string {
  try {
    const u = new URL(url, siteOrigin)
    if (u.origin !== new URL(siteOrigin).origin) {return u.toString().slice(0, 500)}
    const p = u.pathname.replace(/\/+$/, '') || '/'
    return p.slice(0, 500)
  } catch {
    return url.slice(0, 500)
  }
}

/** The text hashed into the fingerprint: one issue = one type on one path for one cause. */
export function fingerprintInput(type: TechIssueType, path: string, key = ''): string {
  return `${type}|${path.toLowerCase()}|${key.toLowerCase().trim().slice(0, 300)}`
}

/** Pages built from one template share a group, so 200 creator profiles with the same fault are one task. */
export function templateOf(path: string): string {
  if (/^\/creators\/[^/]+$/.test(path)) {return '/creators/[username]'}
  if (/^\/campaigns\/[^/]+$/.test(path)) {return '/campaigns/[id]'}
  if (/^\/blog\/[^/]+$/.test(path)) {return '/blog/[slug]'}
  if (/^\/influencers\/[^/]+$/.test(path)) {return '/influencers/[country]'}
  return path
}

export function groupKey(type: TechIssueType, path: string): string {
  return `${type}:${templateOf(path)}`
}

// ── Pricing and fee claims ──────────────────────────────────────────────────
// The approved wording (CLAUDE.md "Platform fee"): the marketplace is free;
// managed campaigns have a 10% fee ($100 minimum); creators pay 10% of their
// fee. Never "no platform fees" on a public page, never escrow.

export interface PricingHit { rule: 'no_platform_fees' | 'escrow' | 'fee_percent' | 'fee_minimum'; snippet: string }

const OURS = /\b(infoishai|we|our|us)\b/i

/**
 * Sentences an admin read and approved: they match a rule but describe
 * other platforms, not Infoishai. Each entry is one page, one rule and one
 * exact phrase (case and spacing ignored), so the same words anywhere else
 * are still flagged. Add an entry only with the approving admin's name, in a
 * commit they approve; nothing adds one automatically.
 */
export interface PricingAllow { path: string; rule: PricingHit['rule']; phrase: string; reason: string; approved_by: string; approved_on: string }

export const PRICING_ALLOWLIST: readonly PricingAllow[] = [
  {
    path: '/blog/free-vs-enterprise-influencer-platforms', rule: 'no_platform_fees',
    phrase: 'No subscription and, on some marketplaces, no platform fee',
    reason: 'Comparison table cell about free marketplaces in general, not Infoishai.',
    approved_by: 'Faizan (super admin)', approved_on: '2026-12-27',
  },
  {
    path: '/blog/free-vs-enterprise-influencer-platforms', rule: 'no_platform_fees',
    phrase: 'On a free marketplace with no platform fee, the tool costs nothing.',
    reason: 'Describes free marketplaces in general, not Infoishai.',
    approved_by: 'Faizan (super admin)', approved_on: '2026-12-27',
  },
]

const squash = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim()

/** True when an admin approved this hit on this page (PRICING_ALLOWLIST). */
export function pricingAllowed(path: string | null, hit: PricingHit, list: readonly PricingAllow[] = PRICING_ALLOWLIST): boolean {
  if (!path) {return false}
  const p = path.replace(/\/+$/, '') || '/'
  return list.some((a) => a.path === p && a.rule === hit.rule && squash(hit.snippet).includes(squash(a.phrase).slice(0, 200)))
}

/**
 * Sentences on a public page that break the approved pricing wording. Other
 * platforms' fees are left alone; with a path, hits on PRICING_ALLOWLIST are
 * dropped.
 */
export function pricingDrift(text: string, path: string | null = null): PricingHit[] {
  const hits: PricingHit[] = []
  const sentences = text.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/)
  for (const raw of sentences) {
    const s = raw.trim()
    if (!s) {continue}
    const snippet = s.slice(0, 200)
    if (/\bno (?:platform|service|marketplace) fees?\b/i.test(s)) {hits.push({ rule: 'no_platform_fees', snippet })}
    if (!OURS.test(s)) {continue}
    if (/\bescrow\b/i.test(s)) {hits.push({ rule: 'escrow', snippet })}
    for (const m of s.matchAll(/(\d{1,2}(?:\.\d+)?)\s?%\s*(?:platform |service |management |marketplace |commission |infoishai )?(?:fee|commission|cut)/gi)) {
      if (Number(m[1]) !== 10) {hits.push({ rule: 'fee_percent', snippet })}
    }
    for (const m of s.matchAll(/\$\s?(\d[\d,]*)\s*(?:minimum|min\.?)\b/gi)) {
      if (Number(m[1].replace(/,/g, '')) !== 100) {hits.push({ rule: 'fee_minimum', snippet })}
    }
  }
  return hits.filter((h) => !pricingAllowed(path, h))
}
