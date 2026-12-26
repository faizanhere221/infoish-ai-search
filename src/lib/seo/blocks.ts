// Blog posts written by the scheduled writing task (blog_posts.body): a
// list of blocks, never HTML. The page renders them with React elements
// (src/components/blog/BlogBlocks.tsx), so nothing in a draft becomes
// markup. Pure: zod plus ./values (scripts/seo-check.mjs tests it).
//
// Inline text supports **bold** and [label](href), where href is one of our
// paths (/blog/x) or an https URL. Nothing else is parsed.

import { z } from 'zod'
import { isInternalPath, textProblems } from './values.ts'

const text = (max: number) => z.string().trim().min(1).max(max)

export const blockSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('h2'), text: text(200) }),
  z.object({ type: z.literal('h3'), text: text(200) }),
  z.object({ type: z.literal('p'), text: text(4000) }),
  z.object({ type: z.literal('ul'), items: z.array(text(1000)).min(1).max(30) }),
  z.object({ type: z.literal('ol'), items: z.array(text(1000)).min(1).max(30) }),
  z.object({ type: z.literal('quote'), text: text(1500), cite: z.string().trim().max(200).optional() }),
  z.object({ type: z.literal('callout'), text: text(1500) }),
  z.object({
    type: z.literal('table'),
    head: z.array(text(200)).min(1).max(8),
    rows: z.array(z.array(z.string().trim().max(500)).min(1).max(8)).min(1).max(50),
  }),
  z.object({ type: z.literal('faq'), items: z.array(z.object({ q: text(200), a: text(1500) })).min(1).max(10) }),
])
export type Block = z.infer<typeof blockSchema>

export const BLOG_CATEGORIES = ['Strategy', 'Guide', 'Marketing', 'Pricing', 'Tools', 'Technology'] as const

export const draftSchema = z.object({
  title: z.string().trim().min(10).max(120),
  meta_title: z.string().trim().min(10).max(70).nullable().optional(),
  description: z.string().trim().min(50).max(160),
  excerpt: z.string().trim().max(600).nullable().optional(),
  category: z.enum(BLOG_CATEGORIES).default('Guide'),
  body: z.array(blockSchema).min(3).max(200),
})
export type Draft = z.infer<typeof draftSchema>

export type InlineToken = { t: 'text'; v: string } | { t: 'bold'; v: string } | { t: 'link'; v: string; href: string }

/** An href a post may link to: one of our paths, or https. */
export function isAllowedHref(href: string): boolean {
  if (isInternalPath(href)) {return true}
  try {
    const u = new URL(href)
    return u.protocol === 'https:' && !!u.hostname
  } catch {
    return false
  }
}

/** **bold** and [label](href) in a line of text; a link with a bad href stays plain text. */
export function inlineTokens(s: string): InlineToken[] {
  const out: InlineToken[] = []
  const re = /\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g
  let last = 0
  for (let m = re.exec(s); m; m = re.exec(s)) {
    if (m.index > last) {out.push({ t: 'text', v: s.slice(last, m.index) })}
    if (m[1] !== undefined) {out.push({ t: 'bold', v: m[1] })}
    else if (isAllowedHref(m[3])) {out.push({ t: 'link', v: m[2], href: m[3] })}
    else {out.push({ t: 'text', v: m[2] })}
    last = re.lastIndex
  }
  if (last < s.length) {out.push({ t: 'text', v: s.slice(last) })}
  return out
}

/** Every text in a block, for the content checks. */
function blockTexts(b: Block): string[] {
  switch (b.type) {
    case 'ul': case 'ol': return b.items
    case 'table': return [...b.head, ...b.rows.flat()]
    case 'faq': return b.items.flatMap((i) => [i.q, i.a])
    case 'quote': return [b.text]
    default: return [b.text]
  }
}

/**
 * The site's content rules on a whole draft (banned words, dashes), with
 * where each problem is. Quotes are someone else's words and are not
 * checked. Pricing words are allowed in posts (the writing task follows
 * the pricing copy rules); Tier 1 values stay stricter (values.ts).
 */
export function draftProblems(d: Pick<Draft, 'title' | 'description' | 'body'> & { meta_title?: string | null; excerpt?: string | null }): string[] {
  const problems: string[] = []
  const add = (where: string, t: string) => {
    for (const p of textProblems(t.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1'), { pricingAllowed: true })) {problems.push(`${where}: ${p}`)}
  }
  add('title', d.title)
  add('description', d.description)
  if (d.meta_title) {add('meta_title', d.meta_title)}
  if (d.excerpt) {add('excerpt', d.excerpt)}
  d.body.forEach((b, i) => {
    if (b.type === 'quote') {return}
    for (const t of blockTexts(b)) {add(`block ${i + 1} (${b.type})`, t)}
  })
  d.body.forEach((b, i) => {
    for (const t of blockTexts(b)) {
      for (const m of t.matchAll(/\[[^\]]+\]\(([^)\s]+)\)/g)) {
        if (!isAllowedHref(m[1])) {problems.push(`block ${i + 1}: link ${m[1]} is not one of our paths or an https URL`)}
      }
    }
  })
  if (!d.body.some((b) => b.type === 'h2')) {problems.push('body: no h2 sections')}
  return problems
}

/** About 220 words a minute. */
export function readMinutes(body: Block[]): number {
  const words = body.flatMap(blockTexts).join(' ').split(/\s+/).filter(Boolean).length
  return Math.max(1, Math.round(words / 220))
}
