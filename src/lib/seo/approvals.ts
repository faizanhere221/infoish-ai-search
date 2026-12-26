import { revalidatePath } from 'next/cache'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { checkTier1Values } from '@/lib/seo/values'
import { activateSeed, seoSchemaVersion, type SeedRow } from '@/lib/seo/server'
import { loadSeoModeState } from '@/lib/seo/shadow-server'
import { PAGE_COOLDOWN_DAYS, TIER1_PER_WEEK } from '@/lib/seo/limits'
import { isSeedRuleChange } from '@/lib/seo/approval-rules'

type Supabase = ReturnType<typeof createServerSupabase>

// What approving an Agent 2 (SEO) item does, and closing the linked row on
// reject / redo. The rules per type are in src/lib/seo/approval-rules.ts.

interface Item {
  id: string
  type: string
  payload: Record<string, unknown>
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
    // The values come from the approval (an admin may have edited them),
    // checked again here, right before they go live.
    const check = checkTier1Values(String(prop.kind), item.payload.after ?? prop.after)
    if (!check.ok) {throw new SeoApplyError(400, check.error)}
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
    return { ...(data as Record<string, unknown>), path: prop.path }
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
