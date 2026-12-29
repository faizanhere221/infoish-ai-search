import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import type { ApprovalRow } from '@/lib/outreach/approvals'
import { CHANNEL_LABELS, postDedupeKey, SLOT_LABELS, type PostChannel, type PostFact, type PostSlot, type PostTrack } from '@/lib/posts/rules'

type Supabase = ReturnType<typeof createServerSupabase>

// Post drafts and their Approvals items. One post_drafts row per post; one
// approvals item (type post_draft) per version of its text. Approving marks
// it ready to post: nothing is posted by the app.

export interface PostDraftRow {
  id: string
  approval_id: string | null
  week_of: string
  channel: PostChannel
  track: PostTrack
  slot: PostSlot
  suggested_at: string
  text: string
  original_text: string | null
  fact_refs: { id: string; text: string }[]
  checks: Record<string, unknown>
  version: number
  status: 'pending' | 'redo' | 'approved' | 'rejected' | 'posted'
  redo_note: string | null
  decided_by: string | null
  decided_at: string | null
  posted_url: string | null
  posted_at: string | null
  posted_by: string | null
  created_at: string
  updated_at: string
}

/** The text part of a draft the agent sends (new draft or redo). */
export const draftInputSchema = z.object({
  text: z.string().trim().min(1).max(3000),
  fact_refs: z.array(z.string().trim().min(1).max(200)).min(1).max(30),
  checks: z.record(z.unknown()).optional(),
  run_id: z.string().max(255).optional(),
})

export const POST_DRAFT_FIELDS = 'id, approval_id, week_of, channel, track, slot, suggested_at, text, original_text, fact_refs, checks, version, status, redo_note, decided_by, decided_at, posted_url, posted_at, posted_by, created_at, updated_at'

/** The facts a draft cites, copied with their text so the card still shows them after the notes change. */
export function citedFacts(refs: readonly string[], facts: readonly PostFact[]): { id: string; text: string }[] {
  const byId = new Map(facts.map((f) => [f.id, f.text]))
  return [...new Set(refs)].filter((r) => byId.has(r)).map((id) => ({ id, text: byId.get(id) as string }))
}

/** Adds the Approvals item for one version of a draft and links it. Throws on failure (the caller answers 500). */
export async function queuePostDraftItem(supabase: Supabase, d: PostDraftRow, opts: { keyId?: string | null; runId?: string | null } = {}): Promise<string> {
  const dedupe = postDedupeKey(d.week_of, d.channel, d.slot, d.version)
  const item = {
    type: 'post_draft',
    agent: 'posting',
    priority: 'normal',
    subject: `${CHANNEL_LABELS[d.channel]}: ${SLOT_LABELS[d.slot]}`,
    draft: d.text,
    note: 'Approving posts nothing. Copy the text, post it on LinkedIn, then mark it posted with the post URL.',
    context: { channel: d.channel, slot: d.slot, track: d.track, week_of: d.week_of, suggested_at: d.suggested_at },
    payload: { post_draft_id: d.id, version: d.version, fact_refs: d.fact_refs, checks: d.checks },
    key_id: opts.keyId ?? null,
    run_id: opts.runId ?? null,
    dedupe_key: dedupe,
  }
  let approvalId: string
  const { data, error } = await supabase.from('approvals').insert(item).select('id').single()
  if (error) {
    // 23505: this version is queued already (a retry).
    if (error.code !== '23505') {throw error}
    const { data: existing, error: exErr } = await supabase.from('approvals').select('id').eq('dedupe_key', dedupe).single()
    if (exErr) {throw exErr}
    approvalId = existing.id
  } else {
    approvalId = data.id
  }
  const { error: linkErr } = await supabase.from('post_drafts').update({ approval_id: approvalId }).eq('id', d.id)
  if (linkErr) {throw linkErr}
  return approvalId
}

/**
 * Copies an Approvals decision onto its post draft: approved (with the
 * edited text, the agent's kept in original_text), rejected, or redo (the
 * note goes to the daily redo run). Never fails the decision: an error is
 * reported and the draft row is fixed by the next decision.
 */
export async function syncPostDecision(supabase: Supabase, item: ApprovalRow, userId: string): Promise<void> {
  try {
    const id = typeof item.payload?.post_draft_id === 'string' ? item.payload.post_draft_id : null
    if (!id) {return}
    const now = new Date().toISOString()
    const base = { decided_by: userId, decided_at: now, updated_at: now }
    let update: Record<string, unknown>
    if (item.status === 'approved' || item.status === 'edited') {
      update = { ...base, status: 'approved', redo_note: null }
      if (item.status === 'edited' && item.draft) {
        const { data: cur } = await supabase.from('post_drafts').select('text, original_text').eq('id', id).maybeSingle()
        update.text = item.draft
        update.original_text = cur?.original_text ?? cur?.text ?? null
      }
    } else if (item.status === 'rejected') {
      update = { ...base, status: 'rejected' }
    } else if (item.status === 'redo') {
      update = { ...base, status: 'redo', redo_note: item.decision_note ?? 'Redo' }
    } else {
      return
    }
    // Only the version this item holds: an older item decided late changes nothing.
    const { error } = await supabase.from('post_drafts').update(update).eq('id', id).eq('approval_id', item.id).eq('status', 'pending')
    if (error) {throw error}
  } catch (err) {
    captureError(err, { where: 'syncPostDecision', approval: item.id })
  }
}
