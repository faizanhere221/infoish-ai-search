// Pure rules for Agent 2 (SEO) items in the approval queue, shared by the
// routes, src/lib/outreach/approvals.ts and the Approvals card (client).
// What approving does lives in src/lib/seo/approvals.ts (server).
//
//   seo_proposal  payload {proposal_id, tier, kind, path, title, before?, after?, evidence?}
//                 Tier 1: approving applies `after` and refreshes the page.
//                 Tier 2 / 3: approving only accepts the task; a person does
//                 it in code. Nothing Tier 2 or 3 is ever applied.
//   brief         payload {brief_id, slug, title}: approving lets the writing task read it.
//   task          payload {proposal_id, title}: a Tier 4 task, approving records it.
//                 Or {issue_ids, group_key, type, tier, title}: a technical fix
//                 (seo_technical_issues); approving acknowledges the issues.
//   rule_change   payload {seed_id, version}: a pasted seed; approving makes
//                 it active and re-syncs competitors and keywords.
//   blog_draft    payload {post_id, slug, title, description, version, brief_id,
//                 keyword, facts, internal_links, salvaged}: a draft waiting for
//                 review (schema 13). Approving marks it reviewed and publishes
//                 nothing (publish stays on SEO, Drafts); redo sends it back to
//                 the writer with the note; reject archives it.
// These items are created only by the SEO routes and the research page,
// never through POST /api/admin/outreach/approvals.

import { checkTier1Values } from './values.ts'

export const SEO_APPROVAL_TYPES = ['seo_proposal', 'brief', 'task', 'blog_draft'] as const

type ItemLike = { type: string; payload?: Record<string, unknown> | null }

export function isSeedRuleChange(item: ItemLike): boolean {
  return item.type === 'rule_change' && typeof item.payload?.seed_id === 'string'
}

export function isSeoItem(item: ItemLike): boolean {
  return (SEO_APPROVAL_TYPES as readonly string[]).includes(item.type) || isSeedRuleChange(item)
}

/**
 * Any item Agent 2 made, its weekly / monthly `report` included (type
 * report, agent seo, payload.proposal_id). Its card never shows sender
 * matching or a reply draft: kind, tier, page, evidence and the body,
 * read-only. Only outreach replies keep the sender / draft layout.
 */
export function isSeoAgentItem(item: ItemLike & { agent?: string | null }): boolean {
  return item.agent === 'seo' || isSeoItem(item)
}

/** True when approving changes something (the card says "Approve and apply"). */
export function seoApplies(item: ItemLike): boolean {
  if (isSeedRuleChange(item) || item.type === 'brief') {return true}
  return item.type === 'seo_proposal' && Number(item.payload?.tier) === 1
}

/** Edits an admin makes in Approvals: only the `after` value of a Tier 1 change. */
export function checkSeoPayload(item: ItemLike, edited: Record<string, unknown>): { ok: boolean; error?: string; payload?: Record<string, unknown> } {
  const current = item.payload ?? {}
  if (item.type !== 'seo_proposal' || Number(current.tier) !== 1) {
    return { ok: false, error: 'Only the new value of a Tier 1 change can be edited.' }
  }
  const check = checkTier1Values(String(current.kind), edited.after)
  if (!check.ok) {return { ok: false, error: check.error }}
  return { ok: true, payload: { ...current, after: check.values } }
}

/** One line: what approving does. */
export function seoSummary(item: ItemLike): string {
  const p = item.payload ?? {}
  if (isSeedRuleChange(item)) {return `Make seed version ${String(p.version ?? '?')} active and re-sync competitors and keywords`}
  if (item.type === 'brief') {return `Brief: ${String(p.title ?? p.slug ?? '')}`}
  if (item.type === 'blog_draft') {return `${p.salvaged ? 'Salvaged old draft' : 'Blog draft'} for /blog/${String(p.slug ?? '')}: review it, then publish on SEO, Drafts (approving publishes nothing)`}
  if (item.type === 'task' && Array.isArray(p.issue_ids)) {return `Tier ${String(p.tier ?? 2)} technical fix for a person (never automatic): ${String(p.title ?? '')}`}
  if (item.type === 'task') {return `Tier 4 task: ${String(p.title ?? '')}`}
  if (item.type === 'report') {return `${p.kind === 'measurement' ? 'Monthly results' : 'Weekly report'}: ${String(p.title ?? '')}`}
  const tier = Number(p.tier)
  if (tier === 1) {return `Tier 1 ${String(p.kind ?? '').replace('_', ' ')} on ${String(p.path ?? '')}`}
  return `Tier ${tier} task for a person: ${String(p.title ?? p.path ?? '')}`
}
