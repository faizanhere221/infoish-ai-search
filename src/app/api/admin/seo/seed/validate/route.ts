import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { rateLimit } from '@/lib/rate-limit'
import { byteLength, checkSeed, MAX_AGENT_SEED_BYTES } from '@/lib/seo/seed-propose'
import { applyRepairs, REPAIR_LOG_MAX, type SeedRepair } from '@/lib/seo/seed-repair'
import { sourceReport } from '@/lib/seo/seed-validate'
import { getSeoCaller, isSeoResearch, NEEDS_SEO_RESEARCH_MIGRATION, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const DAY_MS = 24 * 60 * 60 * 1000
/** Validate calls per caller per 24 hours (separate from the 3 proposals a day). */
export const SEED_VALIDATIONS_PER_DAY = 20

const reason = z.string().trim().min(3).max(300)
const repairSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('replace'), id: z.string().trim().regex(/^S\d{1,3}$/i),
    url: z.string().trim().max(500), title: z.string().trim().max(300), excerpt: z.string().trim().max(500),
    retrieved: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/), reason,
  }).strict(),
  z.object({ action: z.literal('remove'), id: z.string().trim().regex(/^S\d{1,3}$/i), reason }).strict(),
])
const bodySchema = z.object({
  content: z.string().trim().min(200, 'Send the whole seed file')
    .refine((s) => byteLength(s) <= MAX_AGENT_SEED_BYTES, 'The seed is over 100 KB'),
  repairs: z.array(repairSchema).max(REPAIR_LOG_MAX).optional(),
  remove_unused: z.boolean().optional(),
}).strict()

// POST /api/admin/seo/seed/validate (the research key, scope seo:seed:propose,
// or an admin in the browser)
// The dry run of a proposal: applies the repairs sent (replace / remove a
// source, remove_unused, and always the Sources table tidy), then runs
// exactly the checks POST /seed/propose runs (checkSeed(): validateSeed(),
// every source link fetched, the inventory warnings). Saves nothing and adds
// nothing to Approvals. Answers the repaired content and its repair_log: send
// both to /seed/propose once errors is empty (docs/seo-research-prompt.md).
export async function POST(request: NextRequest) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!isSeoResearch(caller) && !caller.isAdmin) {
    return NextResponse.json({ error: 'Only the research key or an admin checks seeds' }, { status: 403 })
  }
  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const { allowed, retryAfterMs } = await rateLimit(`seo-seed-validate:${caller.userId}`, SEED_VALIDATIONS_PER_DAY, DAY_MS)
    if (!allowed) {
      return NextResponse.json(
        { error: `At most ${SEED_VALIDATIONS_PER_DAY} seed checks a day`, code: 'seo_seed_validate_rate_limited' },
        { status: 429, headers: retryAfterMs ? { 'Retry-After': String(Math.ceil(retryAfterMs / 1000)) } : undefined },
      )
    }
    const supabase = createServerSupabase()
    if ((await seoSchemaVersion(supabase)) < 2) {return NextResponse.json(NEEDS_SEO_RESEARCH_MIGRATION, { status: 409 })}

    const repaired = applyRepairs(parsed.data.content.replace(/\r\n/g, '\n'), (parsed.data.repairs ?? []) as SeedRepair[], { removeUnused: parsed.data.remove_unused === true })
    const content = repaired.content.trim() + '\n'
    const checked = await checkSeed(supabase, content, { allLinks: true })
    const errors = [...repaired.errors.map((e) => `Repair: ${e}`), ...checked.errors]
    return NextResponse.json({
      ok: errors.length === 0,
      errors,
      warnings: checked.warnings,
      sources: checked.validation ? sourceReport(checked.validation, checked.links?.status ?? new Map()) : [],
      content,
      repair_log: repaired.log,
      saved: false,
    })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/seo/seed/validate' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
