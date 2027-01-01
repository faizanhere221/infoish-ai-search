import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { checkRepairLog } from '@/lib/seo/seed-repair'
import { rateLimit } from '@/lib/rate-limit'
import {
  AGENT_SEED_PROPOSALS_PER_DAY, agentSeedsLastDay, byteLength, MAX_AGENT_SEED_BYTES, proposeSeed,
} from '@/lib/seo/seed-propose'
import {
  getSeoCaller, isSeoResearch, NEEDS_SEO_RESEARCH_MIGRATION, seoSchemaVersion, seoUnauthorized,
} from '@/lib/seo/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const DAY_MS = 24 * 60 * 60 * 1000

const proposeSchema = z.object({
  content: z.string().trim().min(200, 'Send the whole seed file')
    .refine((s) => byteLength(s) <= MAX_AGENT_SEED_BYTES, 'The seed is over 100 KB'),
  changes_summary: z.string().trim().min(10, 'Say what changed').max(500),
  // The repair_log POST /seed/validate returned (shown on the Approvals card).
  repair_log: z.unknown().optional(),
}).strict()

// POST /api/admin/seo/seed/propose (the research key only, scope seo:seed:propose)
// The research handoff by key: saves the markdown as a new seed version with
// status 'proposed' and adds a rule_change item with the diff to Approvals.
// It never activates a seed: only an admin approving that item does. The
// paste page (POST /api/admin/seo/seeds) stays as the manual fallback.
// At most AGENT_SEED_PROPOSALS_PER_DAY a day: the rate_limits table, plus a
// count of seeds saved by key (rateLimit() fails open, the count does not).
export async function POST(request: NextRequest) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!isSeoResearch(caller)) {
    return NextResponse.json({ error: 'Only the research key proposes seeds here. Admins use SEO, Research.' }, { status: 403 })
  }

  try {
    const parsed = proposeSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }

    const { allowed, retryAfterMs } = await rateLimit(`seo-seed-propose:${caller.userId}`, AGENT_SEED_PROPOSALS_PER_DAY, DAY_MS)
    if (!allowed) {
      return NextResponse.json(
        { error: `At most ${AGENT_SEED_PROPOSALS_PER_DAY} seed proposals a day`, code: 'seo_seed_rate_limited' },
        { status: 429, headers: retryAfterMs ? { 'Retry-After': String(Math.ceil(retryAfterMs / 1000)) } : undefined },
      )
    }

    const supabase = createServerSupabase()
    if ((await seoSchemaVersion(supabase)) < 2) {return NextResponse.json(NEEDS_SEO_RESEARCH_MIGRATION, { status: 409 })}
    if ((await agentSeedsLastDay(supabase)) >= AGENT_SEED_PROPOSALS_PER_DAY) {
      return NextResponse.json(
        { error: `At most ${AGENT_SEED_PROPOSALS_PER_DAY} seed proposals a day`, code: 'seo_seed_rate_limited' },
        { status: 429 },
      )
    }

    const log = checkRepairLog(parsed.data.repair_log)
    if (!log.ok) {return NextResponse.json({ error: log.error, fields: { repair_log: [log.error] } }, { status: 400 })}
    const result = await proposeSeed(supabase, {
      content: parsed.data.content, note: parsed.data.changes_summary, createdBy: caller.userId, source: 'agent', repairLog: log.log,
    })
    if (!result.ok) {return NextResponse.json({ error: result.error, errors: result.errors, warnings: result.warnings }, { status: result.status })}

    logAdminAction({
      request, adminId: caller.userId, action: 'seo_seed_proposed', targetType: 'seo_seed', targetId: result.seed.id,
      reason: parsed.data.changes_summary,
      after: { version: result.seed.version, approval_id: result.approvalId, source: 'agent', agent_key_id: caller.agentKeyId },
    })
    return NextResponse.json({
      message: `Seed version ${result.seed.version} is waiting in Approvals`,
      seed: result.seed,
      approval_id: result.approvalId,
      replaces_version: result.activeVersion,
      warnings: result.warnings,
    }, { status: 201 })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/seo/seed/propose' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
