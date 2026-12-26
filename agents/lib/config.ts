import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { z } from 'zod'
import { AGENTS_DIR } from './env.ts'

const modelSchema = z.object({
  model: z.string().min(1),
  effort: z.enum(['low', 'medium', 'high']).default('medium'),
  max_tokens: z.number().int().min(256).max(32_000).default(2000),
})

const priceSchema = z.object({
  input: z.number().min(0),
  output: z.number().min(0),
  cache_write: z.number().min(0),
  cache_read: z.number().min(0),
})

export const outreachConfigSchema = z.object({
  agent: z.literal('outreach'),
  enabled: z.boolean(),
  draft_only: z.boolean(),
  caps: z.object({
    max_replies_per_run: z.number().int().min(1).max(500),
    first_run_days: z.number().int().min(1).max(60),
    max_message_chars: z.number().int().min(1000).max(100_000),
    max_images_per_reply: z.number().int().min(0).max(10),
    max_pdfs_per_reply: z.number().int().min(0).max(5).default(2),
    max_pdf_bytes: z.number().int().min(100_000).max(25_000_000).default(20_000_000),
  }),
  folders: z.array(z.string().min(1)).min(1),
  models: z.object({ classify: modelSchema, extract: modelSchema, draft: modelSchema }),
  prices_per_mtok: z.record(z.string(), priceSchema),
  budget: z.object({ monthly_usd: z.number().min(1), pause_at_pct: z.number().min(1).max(100) }),
  signatures: z.object({
    default: z.string().min(1),
    by_mailbox: z.record(z.string(), z.string()).default({}),
    company_line: z.string().min(1),
  }),
  generic_email_domains: z.array(z.string()).default([]),
  // Never read or used for outreach, even when switched on in the Mailboxes tab.
  reserved_mailboxes: z.array(z.string()).default([]),
})
export type OutreachConfig = z.infer<typeof outreachConfigSchema>

export const briefingConfigSchema = z.object({
  agent: z.literal('briefing'),
  enabled: z.boolean(),
  model: modelSchema,
  prices_per_mtok: z.record(z.string(), priceSchema),
  budget: z.object({ monthly_usd: z.number().min(1) }),
  // Sent through the Resend HTTPS API (RESEND_API_KEY); from must be on a domain verified in Resend.
  email: z.object({
    from: z.string().email(),
    max_emails_per_day: z.number().int().min(1).max(50),
    send_timeout_ms: z.number().int().min(1000).max(60000).default(15000),
  }),
  own_domains: z.array(z.string().min(3)).min(1),
  admin_base_url: z.string().url(),
  max_alerts_per_run: z.number().int().min(1).max(20),
  // Hours between an agent's runs; the briefing flags it as not running after that plus one hour.
  expected_every_hours: z.record(z.string(), z.number().min(1)).default({}),
  tomorrow: z.record(z.string(), z.string()).default({}),
})
export type BriefingConfig = z.infer<typeof briefingConfigSchema>

// Agent 2 (SEO). The hard limits (5 Tier 1 a week, 28-day cooldown, 3 new
// pages a week, 20 web searches a month, $8) live in src/lib/seo/limits.ts and
// are enforced by the API; these are tighter knobs and may never loosen them
// (seoConfigSchema clamps every one to its limit).
export const seoConfigSchema = z.object({
  agent: z.literal('seo'),
  enabled: z.boolean(),
  site_url: z.string().url(),
  user_agent: z.string().min(3),
  models: z.object({ classify: modelSchema, write: modelSchema, plan: modelSchema, search: modelSchema }),
  prices_per_mtok: z.record(z.string(), priceSchema),
  // Batch API requests cost half (prices above x batch_discount).
  batch_discount: z.number().min(0.1).max(1).default(0.5),
  budget: z.object({
    shared_monthly_usd: z.number().min(1),
    pause_at_pct: z.number().min(1).max(90),
    own_monthly_usd: z.number().min(0.5).max(8),
  }),
  web_search: z.object({ per_run: z.number().int().min(0).max(20) }),
  gsc: z.object({
    first_run_days: z.number().int().min(1).max(486),
    max_days_per_run: z.number().int().min(1).max(486),
    repull_days: z.number().int().min(0).max(7),
  }),
  detect: z.object({
    min_impressions: z.number().int().min(1),
    max_candidates: z.number().int().min(1).max(80),
    decay_share: z.number().min(0.1).max(0.9),
    decay_min_clicks: z.number().int().min(1),
  }),
  batch_wait_minutes: z.number().int().min(1).max(55),
  competitors: z.object({
    max_urls: z.number().int().min(10).max(5000),
    max_child_sitemaps: z.number().int().min(1).max(30),
    timeout_ms: z.number().int().min(1000).max(60000),
    max_new_to_classify: z.number().int().min(1).max(200),
  }),
  trends: z.object({ geos: z.array(z.string().regex(/^[A-Z]{2}$/)).max(9), tech_words: z.array(z.string().min(2)).min(1) }),
  // Technical checks on our own site (agents/seo/technical.ts).
  technical: z.object({
    enabled: z.boolean(),
    max_pages: z.number().int().min(1).max(2000),
    max_links: z.number().int().min(0).max(3000),
    concurrency: z.number().int().min(1).max(8),
    timeout_ms: z.number().int().min(1000).max(60000),
  }),
})
export type SeoConfig = z.infer<typeof seoConfigSchema>

export function loadSeoConfig(): SeoConfig {
  const raw = parse(readFileSync(join(AGENTS_DIR, 'seo', 'config.yaml'), 'utf8'))
  const parsed = seoConfigSchema.safeParse(raw)
  if (!parsed.success) {
    throw new Error(`seo/config.yaml is invalid:\n${z.prettifyError(parsed.error)}`)
  }
  return parsed.data
}

export function loadBriefingConfig(): BriefingConfig {
  const raw = parse(readFileSync(join(AGENTS_DIR, 'briefing', 'config.yaml'), 'utf8'))
  const parsed = briefingConfigSchema.safeParse(raw)
  if (!parsed.success) {
    throw new Error(`briefing/config.yaml is invalid:\n${z.prettifyError(parsed.error)}`)
  }
  return parsed.data
}

export function loadOutreachConfig(): OutreachConfig {
  const raw = parse(readFileSync(join(AGENTS_DIR, 'outreach', 'config.yaml'), 'utf8'))
  const parsed = outreachConfigSchema.safeParse(raw)
  if (!parsed.success) {
    throw new Error(`outreach/config.yaml is invalid:\n${z.prettifyError(parsed.error)}`)
  }
  return parsed.data
}
