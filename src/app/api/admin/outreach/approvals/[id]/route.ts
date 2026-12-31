import { NextRequest, NextResponse } from 'next/server'
import { approvalCreatorIds, blockedApprovalMessage } from '@/lib/outreach/blocks'
import { blockedLeadIds } from '@/lib/outreach/blocks-server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import {
  appliesOnApprove, approvalDecisionSchema, checkApprovalPayload, DECISION_STATUS, type ApprovalRow,
} from '@/lib/outreach/approvals'
import { ApplyError, applyApproval } from '@/lib/outreach/approvals-apply'
import { isSeoAgentItem, isSeoItem } from '@/lib/seo/approval-rules'
import { applySeoApproval, closeSeoItem, SeoApplyError } from '@/lib/seo/approvals'
import { PARTNER_LISTS } from '@/lib/outreach/partners-server'
import { NEEDS_AGENTS_MIGRATION, NEEDS_SENDING_MIGRATION, NEEDS_VETTING_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { checkShortlistVetting } from '@/lib/outreach/vetting-server'
import { releaseBriefAfterReject } from '@/lib/outreach/briefs-server'
import { adminOnly, getOutreachCaller, mapDbError, unauthorized } from '@/lib/outreach/server'
import { emailProblems } from '@/lib/outreach/sending'
import { setEmailName } from '@/lib/outreach/sending-server'
import { checkPostText, isPostChannel, type PostTrack } from '@/lib/posts/rules'
import { nameCheck } from '@/lib/posts/server'
import { syncPostDecision } from '@/lib/posts/drafts-server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// PATCH /api/admin/outreach/approvals/[id] (admin, super_admin)
// Body: { decision: approve | edit_approve | reject | redo, draft?, payload?, note? }
//   approve       status approved
//   edit_approve  status edited; the edited draft / payload replace the
//                 agent's (original_draft keeps what the agent wrote)
//   reject        status rejected (note = why, the agent learns from it)
//   redo          status redo (note = what to change); the agent drafts a
//                 new item on its next run
// Approving status_change / opt_out / database_update / partner_link
// applies the change as the approving admin (approvals-apply.ts). If that
// fails, the item goes back to pending with the error and nothing is
// decided. Reply drafts are only marked approved in Phase 1 (no sending).
//
// One conditional UPDATE ... WHERE status = 'pending' claims the item, so a
// double click or two admins at once decide it once; the second gets the
// item back unchanged. Every decision is logged (logAdminAction).
export async function PATCH(request: NextRequest, { params }: { params: { id: string } }) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin) {return adminOnly()}

  try {
    const parsed = approvalDecisionSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const { decision, note } = parsed.data
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).agents) {return NextResponse.json(NEEDS_AGENTS_MIGRATION, { status: 409 })}

    const { data: current, error: loadError } = await supabase.from('approvals').select('*').eq('id', params.id).maybeSingle()
    if (loadError) {throw loadError}
    if (!current) {return NextResponse.json({ error: 'Approval item not found' }, { status: 404 })}
    const item = current as ApprovalRow
    if (item.status !== 'pending') {
      const same = item.status === DECISION_STATUS[decision]
      return NextResponse.json(
        same ? { message: 'Already decided', approval: item } : { error: `Already decided (${item.status}). Reload the page.`, approval: item },
        { status: same ? 200 : 409 },
      )
    }
    if ((decision === 'reject' || decision === 'redo') && !note) {
      return NextResponse.json({ error: decision === 'redo' ? 'Say what to change' : 'Say why (the agent learns from it)', fields: { note: ['Required'] } }, { status: 400 })
    }

    const update: Record<string, unknown> = {
      status: DECISION_STATUS[decision],
      decided_by: caller.userId,
      decided_at: new Date().toISOString(),
      decision_note: note ?? null,
      apply_error: null,
      updated_at: new Date().toISOString(),
    }
    if (decision === 'edit_approve') {
      const draftChanged = parsed.data.draft !== undefined && parsed.data.draft !== item.draft
      if (!draftChanged && parsed.data.payload === undefined) {
        return NextResponse.json({ error: 'Nothing was edited. Use Approve.' }, { status: 400 })
      }
      if (draftChanged) {
        update.draft = parsed.data.draft ?? null
        update.original_draft = item.original_draft ?? item.draft
      }
      if (parsed.data.payload !== undefined) {
        const check = checkApprovalPayload(item, parsed.data.payload, PARTNER_LISTS)
        if (!check.ok) {return NextResponse.json({ error: check.error, fields: { payload: [check.error] } }, { status: 400 })}
        update.payload = check.payload ?? {}
      }
    }

    // Blocked from campaigns since the item was added: nothing is decided.
    if (decision === 'approve' || decision === 'edit_approve') {
      const payload = (update.payload as Record<string, unknown> | undefined) ?? item.payload ?? {}
      const touched = approvalCreatorIds({ type: item.type, lead_type: item.lead_type, lead_id: item.lead_id, payload })
      const blocked = touched.length ? await blockedLeadIds(supabase, await outreachFeatures(supabase), touched) : []
      if (blocked.length > 0) {
        return NextResponse.json({ error: blockedApprovalMessage(item.type, blocked), code: 'outreach_blocked', blocked }, { status: 409 })
      }
    }

    // A shortlist goes out only when every creator on it still has a green
    // or amber vetting check from the last 90 days (one may have expired, or
    // a newer check turned red, since the agent made it). Nothing is decided.
    if (item.type === 'shortlist' && (decision === 'approve' || decision === 'edit_approve')) {
      if (!(await outreachFeatures(supabase)).vetting) {return NextResponse.json(NEEDS_VETTING_MIGRATION, { status: 409 })}
      const payload = (update.payload as Record<string, unknown> | undefined) ?? item.payload ?? {}
      const ids = Array.isArray(payload.creator_lead_ids) ? payload.creator_lead_ids.filter((x): x is string => typeof x === 'string') : []
      const vetted = await checkShortlistVetting(supabase, ids)
      if (!vetted.ok) {
        return NextResponse.json({
          error: `Not vetted: ${vetted.missing.map((m) => `${m.lead_id} (${m.reason})`).join('; ')}. Add a check, or edit the shortlist to leave them out.`,
          code: 'outreach_unvetted', missing: vetted.missing,
        }, { status: 409 })
      }
    }

    // A post draft is checked again on approval: an edit must pass the same
    // rules as the agent's text, and a name revoked since it was drafted is
    // refused. Nothing is decided.
    if (item.type === 'post_draft' && (decision === 'approve' || decision === 'edit_approve')) {
      const text = String((update.draft as string | null | undefined) ?? item.draft ?? '')
      const channel = item.context?.channel
      const track: PostTrack = item.context?.track === 'product_hunt' ? 'product_hunt' : 'regular'
      const problems = [...(isPostChannel(channel) ? checkPostText(text, channel, track).problems : ['unknown channel']), ...(await nameCheck(supabase, text))]
      if (problems.length) {
        return NextResponse.json({ error: `The post breaks the posting rules: ${problems.join('; ')}`, code: 'post_rules', problems }, { status: 400 })
      }
    }

    // An email to send (schema 29): checked again with the person's edits,
    // and only while its send still waits for this decision. Redo has no
    // agent to send it back to: edit it, or reject it.
    const sendId = item.type === 'outreach_email' && typeof item.context?.send_id === 'string' ? item.context.send_id : null
    if (item.type === 'outreach_email') {
      if (!(await outreachFeatures(supabase)).sending) {return NextResponse.json(NEEDS_SENDING_MIGRATION, { status: 409 })}
      if (decision === 'redo') {return NextResponse.json({ error: 'Emails are not redrafted. Edit it and approve, or reject it.' }, { status: 400 })}
      if (!sendId) {return NextResponse.json({ error: 'This email item has no send.' }, { status: 409 })}
      const { data: send, error: sendErr } = await supabase.from('outreach_sends').select('id, status, cancelled_reason').eq('id', sendId).maybeSingle()
      if (sendErr) {throw sendErr}
      if (!send || send.status !== 'pending_approval') {
        await supabase.from('approvals').update({
          status: 'rejected', closed_reason: 'superseded', decided_at: new Date().toISOString(),
          decision_note: `The email is ${send ? String(send.status) : 'gone'}${send?.cancelled_reason ? ` (${String(send.cancelled_reason)})` : ''}.`, updated_at: new Date().toISOString(),
        }).eq('id', item.id).eq('status', 'pending')
        return NextResponse.json({ error: 'This email no longer waits for approval (the lead replied, opted out or was stopped). The item is closed.', code: 'outreach_send_closed' }, { status: 409 })
      }
      if (decision === 'approve' || decision === 'edit_approve') {
        const payload = ((update.payload as Record<string, unknown> | undefined) ?? item.payload ?? {}) as Record<string, unknown>
        const problems = emailProblems(String(payload.email_subject ?? ''), String((update.draft as string | null | undefined) ?? item.draft ?? ''))
        if (problems.length) {return NextResponse.json({ error: `The email breaks the sending rules: ${problems.join(' ')}`, code: 'email_rules', problems }, { status: 400 })}
      }
    }

    // Claim it.
    const { data: claimed, error: claimError } = await supabase.from('approvals').update(update)
      .eq('id', item.id).eq('status', 'pending').select('*').maybeSingle()
    if (claimError) {throw claimError}
    if (!claimed) {
      const { data: now } = await supabase.from('approvals').select('*').eq('id', item.id).maybeSingle()
      return NextResponse.json({ error: 'Someone decided this item a moment ago. Reload the page.', approval: now }, { status: 409 })
    }
    let decided = claimed as ApprovalRow

    if ((decision === 'approve' || decision === 'edit_approve') && appliesOnApprove(decided)) {
      try {
        const result = isSeoItem(decided)
          ? await applySeoApproval(supabase, decided, caller.userId)
          : await applyApproval(supabase, decided, caller.userId)
        const { data: done, error: doneError } = await supabase.from('approvals')
          .update({ applied_at: new Date().toISOString(), apply_result: result }).eq('id', decided.id).select('*').single()
        if (doneError) {throw doneError}
        decided = done as ApprovalRow
      } catch (err) {
        const known = err instanceof ApplyError || err instanceof SeoApplyError
        const message = known ? err.message : 'Could not apply this change.'
        if (!known) {captureError(err, { route: 'PATCH /api/admin/outreach/approvals/[id]', step: 'apply', id: decided.id })}
        // Back to pending (edits kept), with the reason on the item.
        await supabase.from('approvals').update({
          status: 'pending', decided_by: null, decided_at: null, decision_note: null, apply_error: message, updated_at: new Date().toISOString(),
        }).eq('id', decided.id)
        return NextResponse.json({ error: message, code: 'approval_apply_failed' }, { status: known ? err.status : 500 })
      }
    }

    // The send follows its item: approved (with the edits) for the next claim, or cancelled.
    if (sendId) {
      const payload = (decided.payload ?? {}) as Record<string, unknown>
      const { error: decideErr } = await supabase.rpc('outreach_send_decide', {
        p_send_id: sendId, p_decision: decision, p_subject: String(payload.email_subject ?? '') || null,
        p_body: decided.draft ?? null, p_user_id: caller.userId,
      })
      if (decideErr) {
        captureError(decideErr, { route: 'PATCH /api/admin/outreach/approvals/[id]', step: 'send_decide', id: decided.id })
        await supabase.from('approvals').update({
          status: 'pending', decided_by: null, decided_at: null, decision_note: null, apply_error: 'Could not update the email. Try again.', updated_at: new Date().toISOString(),
        }).eq('id', decided.id)
        const mapped = mapDbError(decideErr)
        return NextResponse.json({ error: mapped?.message ?? 'Could not update the email.', code: 'approval_apply_failed' }, { status: mapped?.status ?? 500 })
      }
      // A company name changed on the card becomes the brand's email name,
      // so its follow-up and the next person at the company use it too.
      const name = typeof payload.display_name === 'string' ? payload.display_name : null
      if ((decision === 'approve' || decision === 'edit_approve') && payload.stream === 'brand' && decided.lead_id && name && name !== item.payload?.display_name) {
        await setEmailName(supabase, decided.lead_id, name, caller.userId)
          .catch((err) => captureError(err, { route: 'PATCH /api/admin/outreach/approvals/[id]', step: 'email_name', id: decided.id }))
      }
    }

    // A post draft follows its item: approved (with the edit), rejected or redo.
    if (decided.type === 'post_draft') {await syncPostDecision(supabase, decided, caller.userId)}

    // A rejected shortlist built from a brand brief frees the brief's slot (schema 27).
    const briefRef = (decided.context as Record<string, unknown> | null)?.brief_id
    const briefId = typeof briefRef === 'string' ? briefRef : null
    if (decision === 'reject' && decided.type === 'shortlist' && briefId) {
      await releaseBriefAfterReject(supabase, briefId).catch((err) => captureError(err, { route: 'PATCH /api/admin/outreach/approvals/[id]', step: 'release_brief', id: decided.id }))
    }

    // A rejected or redone SEO item closes its proposal, brief or seed.
    if ((decision === 'reject' || decision === 'redo') && isSeoAgentItem(decided)) {
      await closeSeoItem(supabase, decided, caller.userId)
    }

    logAdminAction({
      request, adminId: caller.userId, action: `outreach_approval_${decision}`, targetType: 'approval', targetId: decided.id,
      reason: note || decision,
      before: { status: 'pending', type: item.type, lead_id: item.lead_id },
      after: { status: decided.status, applied: !!decided.applied_at, draft_edited: decision === 'edit_approve' && update.draft !== undefined },
    })
    const verb = { approve: 'Approved', edit_approve: 'Edited and approved', reject: 'Rejected', redo: 'Sent back to the agent' }[decision]
    return NextResponse.json({ message: decided.applied_at ? `${verb} and applied` : verb, approval: decided })
  } catch (err) {
    captureError(err, { route: 'PATCH /api/admin/outreach/approvals/[id]' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
