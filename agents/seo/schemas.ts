import { z } from 'zod'

// What each model call returns (structured output, checked with zod).
// Every value is checked again in code (src/lib/seo/values.ts) and by the
// API before it reaches Approvals.

export const TRIAGE_ACTIONS = ['title', 'description', 'faq', 'internal_links', 'refresh', 'skip'] as const

// Monday, Haiku: which finding gets which kind of proposal.
export const triageSchema = z.object({
  items: z.array(z.object({
    id: z.number().int(),
    action: z.enum(TRIAGE_ACTIONS),
    reason: z.string().describe('One short line: why this action, from the numbers'),
  })),
})
export type Triage = z.infer<typeof triageSchema>

// Monday, Sonnet (Batch API): one Tier 1 or refresh proposal.
export const proposalSchema = z.object({
  card_title: z.string().describe('Approvals card title, under 120 characters, e.g. "New title for /blog/x: target <query>"'),
  rationale: z.string().describe('Two or three plain sentences: what the numbers show and why this change should help'),
  title: z.string().nullable().describe('kind title: the new <title>, aim for 50 to 60 characters (hard limit 70), else null'),
  description: z.string().nullable().describe('kind description: the new meta description, aim for 120 to 155 characters (hard limits 50 to 160), else null'),
  faq: z.array(z.object({ q: z.string(), a: z.string() })).nullable().describe('kind faq: 2 to 6 questions ending in "?", answers 20 to 800 characters, else null'),
  internal_links: z.array(z.object({ href: z.string(), label: z.string() })).nullable().describe('kind internal_links: 2 to 6 links to our own pages from the page list, else null'),
  details: z.string().nullable().describe('kind refresh: the refresh plan (sections to add or update, queries to cover), else null'),
})
export type ProposalOut = z.infer<typeof proposalSchema>

// Thursday, Haiku: which new competitor pages are worth a web search.
export const relevanceSchema = z.object({
  pages: z.array(z.object({
    url: z.string(),
    relevant: z.boolean(),
    cluster: z.string().nullable().describe('The seed cluster it overlaps, or null'),
    reason: z.string(),
  })),
})

// Thursday, Sonnet: briefs, page candidates, Tier 4 tasks, Tier 3 notes.
export const planSchema = z.object({
  briefs: z.array(z.object({
    slug: z.string().describe('lowercase-words-with-hyphens, new (not in the page list)'),
    title: z.string().describe('10 to 120 characters, no banned words, no dashes'),
    keyword: z.string(),
    audience: z.enum(['brand', 'creator']),
    country: z.string().nullable().describe('ISO code like US, or null'),
    angle: z.string().describe('What the post says that ranking pages miss, 20 to 2000 characters'),
    outline: z.array(z.object({ heading: z.string(), points: z.array(z.string()) })).describe('3 to 12 sections'),
    sources: z.array(z.object({ url: z.string(), note: z.string() })).describe('https sources the writer may cite; none invented'),
    facts: z.array(z.object({ fact: z.string(), source: z.string() })).describe('Only numbers from the context (our own data); Faizan confirms them by approving'),
    internal_links: z.array(z.object({ href: z.string(), label: z.string() })).describe('Our own paths from the page list'),
    rationale: z.string(),
  })),
  page_candidates: z.array(z.object({
    title: z.string(),
    path: z.string().describe('Proposed path, e.g. /influencers/usa/ai'),
    keyword: z.string(),
    country: z.string().nullable().describe('ISO code, or null'),
    niche: z.string().nullable().describe('One of the marketplace niches, or null'),
    rationale: z.string(),
    details: z.string().describe('Page plan: sections, which creators it lists, internal links'),
  })),
  tasks: z.array(z.object({
    title: z.string(),
    details: z.string().describe('Steps for Faizan, plain and short'),
    rationale: z.string(),
  })),
  tier3: z.array(z.object({
    title: z.string(),
    details: z.string(),
    rationale: z.string(),
  })).describe('Changes only a person makes (robots, canonicals, redirects, slugs, noindex, deletes, pricing copy)'),
})
export type Plan = z.infer<typeof planSchema>
