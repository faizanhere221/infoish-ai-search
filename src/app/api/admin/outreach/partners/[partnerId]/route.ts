import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { validatePartnerFields } from '@/lib/outreach/rules'
import { NEEDS_PARTNERS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, loadTeam, superAdminOnly, unauthorized } from '@/lib/outreach/server'
import {
  PARTNER_LISTS, partnerAccess, partnerKeyCheck, partnerLinkedLeadIds, partnerNotFound, partnerWriteError, withPartnerExtras,
} from '@/lib/outreach/partners-server'
import type { OutreachPartner, PartnerCreatorLink } from '@/lib/outreach/types'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

type Params = { params: { partnerId: string } }

const editSchema = z.record(z.unknown())

// GET: the partner, its linked creators, who introduced them, and the last
// 50 activity rows. Members: their own partners only (else 404).
export async function GET(request: NextRequest, { params }: Params) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}

  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).partners) {return NextResponse.json(NEEDS_PARTNERS_MIGRATION, { status: 409 })}
    const p = await partnerAccess(supabase, caller, params.partnerId)
    if (!p) {return partnerNotFound()}
    const [partner] = await withPartnerExtras(supabase, [p])

    const { data: links, error: linkError } = await supabase.from('outreach_partner_creators').select('lead_id, created_at').eq('partner_id', p.partner_id)
    if (linkError) {throw linkError}
    const leadIds = [...new Set([...(links ?? []).map((l) => l.lead_id as string), ...(p.introduced_by ? [p.introduced_by] : [])])]
    const { data: creators, error: cError } = leadIds.length > 0
      ? await supabase.from('outreach_creators').select('lead_id, name, profile_url, country, niche, subscribers, owner_user_id').in('lead_id', leadIds)
      : { data: [], error: null }
    if (cError) {throw cError}
    // A member sees their own creators in full, others by name only.
    const toLink = (c: Record<string, unknown>): PartnerCreatorLink => {
      const visible = caller.isAdmin || caller.isAgent || c.owner_user_id === caller.userId
      return {
        lead_id: c.lead_id as string,
        name: (c.name as string | null) ?? null,
        profile_url: visible ? (c.profile_url as string | null) ?? null : null,
        country: (c.country as string | null) ?? null,
        niche: (c.niche as string | null) ?? null,
        subscribers: visible ? (c.subscribers as number | null) ?? null : null,
        owner_user_id: (c.owner_user_id as string | null) ?? null,
        visible,
      }
    }
    const byId = new Map((creators ?? []).map((c) => [c.lead_id as string, c as Record<string, unknown>]))
    const linked = (links ?? []).map((l) => byId.get(l.lead_id as string)).filter(Boolean).map((c) => toLink(c as Record<string, unknown>))
    const introducer = p.introduced_by && byId.get(p.introduced_by) ? toLink(byId.get(p.introduced_by) as Record<string, unknown>) : null

    const { data: activity, error: aError } = await supabase
      .from('outreach_activity').select('id, user_id, action, channel, changes, undone_at, created_at')
      .eq('lead_type', 'partner').eq('lead_id', p.partner_id)
      .order('created_at', { ascending: false }).limit(50)
    if (aError) {throw aError}

    return NextResponse.json({ partner, creators: linked, introducer, activity: activity ?? [] })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/partners/[partnerId]' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// PATCH: edit fields (only the keys sent). Members edit their own partners,
// everything except the owner. Status moves through actions.
export async function PATCH(request: NextRequest, { params }: Params) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}

  try {
    const parsed = editSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const supabase = createServerSupabase()
    const features = await outreachFeatures(supabase)
    if (!features.partners) {return NextResponse.json(NEEDS_PARTNERS_MIGRATION, { status: 409 })}
    const p = await partnerAccess(supabase, caller, params.partnerId)
    if (!p) {return partnerNotFound()}
    if (p.deleted_at) {return NextResponse.json({ error: 'This partner was deleted. A super admin restores it first.', code: 'outreach_deleted' }, { status: 409 })}

    const { values, errors } = validatePartnerFields(parsed.data, PARTNER_LISTS, true)
    if (Object.keys(errors).length > 0) {return NextResponse.json({ error: 'Check the highlighted fields', fields: errors }, { status: 400 })}
    if ('owner_user_id' in values && values.owner_user_id !== p.owner_user_id) {
      if (!caller.isAdmin) {return NextResponse.json({ error: 'Only admins change the owner', fields: { owner_user_id: 'Only admins change the owner' } }, { status: 403 })}
      if (values.owner_user_id && !(await loadTeam(supabase)).some((t) => t.user_id === values.owner_user_id && t.is_active)) {
        return NextResponse.json({ error: 'Owner must be an active team member', fields: { owner_user_id: 'Pick an active team member' } }, { status: 400 })
      }
    }
    if (Object.keys(values).length === 0) {
      const [partner] = await withPartnerExtras(supabase, [p])
      return NextResponse.json({ partner, changed: false })
    }

    // A key held elsewhere or on the DNC list: 409 on that field. The email
    // of a creator this partner is linked to is no clash (schema 22).
    const shareWith = features.partnerSharedEmail ? await partnerLinkedLeadIds(supabase, p.partner_id) : []
    if ('email' in values || 'linkedin' in values || 'website' in values) {
      const merged = { email: 'email' in values ? values.email : p.email, linkedin: 'linkedin' in values ? values.linkedin : p.linkedin, website: 'website' in values ? values.website : p.website }
      const check = await partnerKeyCheck(supabase, merged, p.partner_id, shareWith)
      if (check.duplicates.length > 0) {
        const d = check.duplicates[0]
        return NextResponse.json({ error: `Already used by ${d.lead_id || 'a removed record'}${d.owner_name ? `, owned by ${d.owner_name}` : ''}.`, code: 'outreach_duplicate', duplicates: check.duplicates }, { status: 409 })
      }
      if (check.dnc.length > 0) {
        return NextResponse.json({ error: 'This email, LinkedIn or website is on the do-not-contact list.', code: 'outreach_dnc', dnc: check.dnc }, { status: 409 })
      }
    }

    const { data, error } = await supabase.rpc('outreach_partner_save', { p_partner_id: p.partner_id, p_fields: values, p_user_id: caller.userId })
    if (error) {
      const answer = await partnerWriteError(supabase, error, values, p.partner_id, shareWith)
      if (answer) {return answer}
      throw error
    }
    const [partner] = await withPartnerExtras(supabase, [data as OutreachPartner])
    return NextResponse.json({ partner, changed: true })
  } catch (err) {
    captureError(err, { route: 'PATCH /api/admin/outreach/partners/[partnerId]' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// DELETE (super admin): soft delete. The row and its keys stay (they still
// block duplicates); restore with POST .../restore. Retention removes it
// for good 30 days later.
export async function DELETE(request: NextRequest, { params }: Params) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isSuperAdmin) {return superAdminOnly()}

  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).partners) {return NextResponse.json(NEEDS_PARTNERS_MIGRATION, { status: 409 })}
    const { data, error } = await supabase.rpc('outreach_partner_set_deleted', { p_partner_ids: [params.partnerId], p_deleted: true, p_user_id: caller.userId })
    if (error) {throw error}
    if (Number(data ?? 0) === 0) {
      const { data: row } = await supabase.from('outreach_partners').select('partner_id').eq('partner_id', params.partnerId).maybeSingle()
      return row ? NextResponse.json({ message: 'Partner already deleted' }) : partnerNotFound()
    }
    logAdminAction({ request, adminId: caller.userId, action: 'outreach_partner_deleted', targetType: 'outreach_partner', targetId: params.partnerId, reason: 'soft delete' })
    return NextResponse.json({ message: `${params.partnerId} deleted` })
  } catch (err) {
    captureError(err, { route: 'DELETE /api/admin/outreach/partners/[partnerId]' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
