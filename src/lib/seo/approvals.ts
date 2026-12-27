import { revalidatePath } from 'next/cache'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { checkTier1Values } from '@/lib/seo/values'
import { activateSeed, SEO_SCHEMA, seoSchemaVersion, type SeedRow } from '@/lib/seo/server'
import { buildRollbackPlan } from '@/lib/seo/verify'
import { SEED_FORMAT, validateSeed } from '@/lib/seo/seed-validate'
import { loadOverrideRow, tier1PageProblems } from '@/lib/seo/live-verify'
import { loadSeoModeState } from '@/lib/seo/shadow-server'
import { PAGE_COOLDOWN_DAYS, TIER1_PER_WEEK } from '@/lib/seo/limits'
import { isSeedRuleChange } from '@/lib/seo/approval-rules'
import { awayBlocks } from '@/lib/away/server'

type Supabase = ReturnType<typeof createServerSupabase>

// What approving an Agent 2 (SEO) item does, and closing the linked row on
// reject / redo. The rules per type are in src/lib/seo/approval-rules.ts.

interface Item {
  id: string
  type: string
  payload: Record<string, unknown>
  /** Set on a decided item (closeSeoItem tells reject from redo by it). */
  status?: string
  decision_note?: string | null
}

export class SeoApplyError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function limitMessage(error: { message?: string; details?: string }): SeoApplyError | null {
  const m = error.message ?? ''
  if (m.includes('seo_week_limit')) {
    return new SeoApplyError(409, `${TIER1_PER_WEEK} Tier 1 changes were applied in the last 7 days. Approve this one later.`)
  }
  if (m.includes('seo_page_cooldown')) {
    return new SeoApplyError(409, `This page changed less than ${PAGE_COOLDOWN_DAYS} days ago. It can change again from ${error.details ?? 'later'}.`)
  }
  if (m.includes('seo_shadow')) {
    return new SeoApplyError(409, 'SEO is in shadow mode: nothing is applied until a super admin switches it to live on SEO, Shadow.')
  }
  if (m.includes('seo_away')) {
    return new SeoApplyError(409, 'Away mode is on: Tier 1 changes are not applied until it ends. End away mode on the Approvals page to apply now.')
  }
  if (m.includes('seo_expired')) {
    return new SeoApplyError(409, `This proposal expired on ${error.details ?? 'an earlier date'}. Ask Agent 2 to propose it again.`)
  }
  if (m.includes('seo_no_rollback_plan')) {
    return new SeoApplyError(409, 'This proposal has no rollback plan yet. Try again.')
  }
  if (m.includes('seo_rollback_test_running')) {
    return new SeoApplyError(409, 'A rollback test is running on this page. Finish it on SEO, Shadow first.')
  }
  if (m.includes('only a pending Tier 1 proposal')) {
    return new SeoApplyError(409, 'This proposal was already decided.')
  }
  return null
}

export async function applySeoApproval(supabase: Supabase, item: Item, adminId: string): Promise<Record<string, unknown>> {
  if (isSeedRuleChange(item)) {
    const { data, error } = await supabase.from('seo_seeds').select('*').eq('id', String(item.payload.seed_id)).maybeSingle()
    if (error) {throw error}
    const seed = data as SeedRow | null
    if (!seed) {throw new SeoApplyError(404, 'This seed no longer exists.')}
    if (seed.status !== 'proposed') {throw new SeoApplyError(409, `This seed is already ${seed.status}.`)}
    // Away mode: a new seed waits (the item stays pending).
    const awaySeed = await awayBlocks(supabase, 'seed')
    if (awaySeed) {throw new SeoApplyError(409, awaySeed)}
    // Validation again right before it goes live (schema 8): a seed item
    // without provenance, or any other failed check, can't be approved.
    if ((await seoSchemaVersion(supabase)) >= SEO_SCHEMA.seedSafety) {
      const row = seed as SeedRow & { schema_version?: number | null }
      if (row.schema_version !== SEED_FORMAT) {
        throw new SeoApplyError(409, `This seed was saved before the seed checks. Propose it again in format ${SEED_FORMAT} (docs/seo-seed-format.md).`)
      }
      const v = validateSeed(seed.content)
      if (!v.ok) {throw new SeoApplyError(409, `The seed no longer passes validation: ${v.errors.slice(0, 5).join('; ')}`)}
    }
    const { result, warnings } = await activateSeed(supabase, seed, adminId)
    return { ...result, warnings }
  }

  if (item.type === 'brief') {
    const { data, error } = await supabase.from('seo_briefs')
      .update({ status: 'approved', approved_at: new Date().toISOString(), approved_by: adminId })
      .eq('id', String(item.payload.brief_id)).eq('status', 'proposed').select('id, slug').maybeSingle()
    if (error) {throw error}
    if (!data) {throw new SeoApplyError(409, 'This brief was already decided or no longer exists.')}
    return { brief_id: data.id, slug: data.slug }
  }

  // A technical-issue task (seo_technical_migration.sql): approving accepts
  // the fix for a person; the issues become acknowledged. Nothing changes on the site.
  if (item.type === 'task' && Array.isArray(item.payload.issue_ids)) {
    const ids = (item.payload.issue_ids as unknown[]).map(String).slice(0, 500)
    const { error } = await supabase.from('seo_technical_issues').update({ status: 'acknowledged', updated_at: new Date().toISOString() })
      .in('id', ids).eq('status', 'open')
    if (error) {throw error}
    return { accepted: true, tier: item.payload.tier ?? null, issues: ids.length }
  }

  const proposalId = String(item.payload.proposal_id ?? '')
  const { data: prop, error: propError } = await supabase.from('seo_proposals').select('*').eq('id', proposalId).maybeSingle()
  if (propError) {throw propError}
  if (!prop) {throw new SeoApplyError(404, 'This proposal no longer exists.')}

  if (prop.shadow) {throw new SeoApplyError(409, 'A shadow proposal is scored on SEO, Shadow, never applied.')}

  if (item.type === 'seo_proposal' && prop.tier === 1) {
    // Checked here and again in seo_apply_change(): nothing applies outside live mode.
    if ((await loadSeoModeState(supabase, await seoSchemaVersion(supabase))).mode !== 'live') {
      throw new SeoApplyError(409, 'SEO is in shadow mode: nothing is applied until a super admin switches it to live on SEO, Shadow.')
    }
    // Away mode: checked here and again in SQL (seo_away_active(), schema 11).
    const awayTier1 = await awayBlocks(supabase, 'tier1')
    if (awayTier1) {throw new SeoApplyError(409, awayTier1)}
    // The values come from the approval (an admin may have edited them),
    // checked again here, right before they go live.
    const check = checkTier1Values(String(prop.kind), item.payload.after ?? prop.after)
    if (!check.ok) {throw new SeoApplyError(400, check.error)}
    const version = await seoSchemaVersion(supabase)
    if (version >= SEO_SCHEMA.tier1Safety) {
      if (prop.expires_at && new Date(prop.expires_at).getTime() < Date.now()) {
        throw new SeoApplyError(409, `This proposal expired on ${String(prop.expires_at).slice(0, 10)}. Ask Agent 2 to propose it again.`)
      }
      // Rollback readiness before it goes live (v4.1 section 5). Proposals made
      // before this check get their plan here, from the override as it is now.
      const pageProblem = await tier1PageProblems(supabase, String(prop.path), check.values, prop.id, version)
      if (pageProblem) {throw new SeoApplyError(409, pageProblem.error)}
      if (!prop.rollback_plan) {
        const over = await loadOverrideRow(supabase, String(prop.path))
        const plan = buildRollbackPlan(String(prop.path), Object.keys(check.values), over, prop.before ?? null)
        const { error: planError } = await supabase.from('seo_proposals').update({ rollback_plan: plan }).eq('id', prop.id).is('rollback_plan', null)
        if (planError) {throw planError}
      }
    }
    const { data, error } = await supabase.rpc('seo_apply_change', {
      p_proposal_id: prop.id,
      p_values: check.values,
      p_code_values: prop.before ?? null,
      p_user: adminId,
    })
    if (error) {
      const mapped = limitMessage(error)
      if (mapped) {throw mapped}
      captureError(error, { step: 'seo_apply_change', proposal: prop.id })
      throw new SeoApplyError(500, 'Could not apply this change.')
    }
    revalidatePath(String(prop.path))
    // The live page is checked in the next request (POST /api/admin/seo/changes/verify):
    // the cache refresh takes effect only after this one answers.
    return { ...(data as Record<string, unknown>), path: prop.path, proposal_id: prop.id, verify: version >= SEO_SCHEMA.tier1Safety ? 'needed' : 'skipped' }
  }

  // Tier 0, 2, 3, 4: approving accepts the task. Nothing changes on the site.
  const { error } = await supabase.from('seo_proposals')
    .update({ status: 'approved', decided_at: new Date().toISOString(), decided_by: adminId })
    .eq('id', prop.id).eq('status', 'pending')
  if (error) {throw error}
  return { accepted: true, tier: prop.tier }
}

/** A rejected or redone SEO item: the linked proposal, brief or seed is closed too. */
export async function closeSeoItem(supabase: Supabase, item: Item, adminId: string): Promise<void> {
  const now = new Date().toISOString()
  if (isSeedRuleChange(item)) {
    await supabase.from('seo_seeds').update({ status: 'rejected' }).eq('id', String(item.payload.seed_id)).eq('status', 'proposed')
    return
  }
  if (item.type === 'brief') {
    await supabase.from('seo_briefs').update({ status: 'rejected' }).eq('id', String(item.payload.brief_id)).eq('status', 'proposed')
    return
  }
  // A blog draft (schema 13): redo = back to the writer with the note, the
  // brief open for a new claim; reject = archived, its brief rejected.
  if (item.type === 'blog_draft' && typeof item.payload.post_id === 'string') {
    const { data: post } = await supabase.from('blog_posts').select('id, status, brief_id').eq('id', item.payload.post_id).maybeSingle()
    if (!post || post.status !== 'pending_review') {return}
    const redo = item.status === 'redo'
    const note = item.decision_note ?? (redo ? 'Sent back from Approvals' : 'Rejected in Approvals')
    // An old draft has no brief and no writer: redo only leaves the note,
    // so it stays publishable once a person edits it on SEO, Drafts.
    const sentBack = redo && post.brief_id ? { sent_back_at: now } : {}
    await supabase.from('blog_posts').update(redo ? { review_note: note, ...sentBack, updated_at: now } : { status: 'archived', review_note: note, updated_at: now }).eq('id', post.id)
    if (post.brief_id) {
      await supabase.from('seo_briefs').update(redo ? { status: 'approved', claim_token: null, claim_expires_at: null, claimed_by: null } : { status: 'rejected' })
        .eq('id', post.brief_id).neq('status', 'published')
    }
    return
  }
  if (item.type === 'task' && Array.isArray(item.payload.issue_ids)) {
    // Rejected = not fixing it: ignored, so the next run does not raise it again.
    await supabase.from('seo_technical_issues').update({ status: 'ignored', resolved_by: adminId, updated_at: now })
      .in('id', (item.payload.issue_ids as unknown[]).map(String).slice(0, 500)).in('status', ['open', 'acknowledged'])
    return
  }
  if (typeof item.payload.proposal_id === 'string') {
    await supabase.from('seo_proposals').update({ status: 'rejected', decided_at: now, decided_by: adminId })
      .eq('id', item.payload.proposal_id).eq('status', 'pending')
  }
}
