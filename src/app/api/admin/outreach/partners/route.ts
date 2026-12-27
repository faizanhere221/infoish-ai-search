import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { PARTNER_STATUSES, PARTNER_TYPES, validatePartnerFields } from '@/lib/outreach/rules'
import { NEEDS_PARTNERS_MIGRATION, NEEDS_PARTNER_SHARED_EMAIL_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, leadAccess, loadTeam, unauthorized } from '@/lib/outreach/server'
import { PARTNER_LISTS, isSharedCreatorEmail, partnerKeyCheck, partnerWriteError, withPartnerExtras } from '@/lib/outreach/partners-server'
import type { OutreachPartner, OutreachPartnerRow } from '@/lib/outreach/types'
import { RETENTION_DUE_SOON_DAYS } from '@/lib/outreach/youtube'
import { countryCode } from '@/lib/outreach/database'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const MAX_LIMIT = 200

const createSchema = z.record(z.unknown())

// GET /api/admin/outreach/partners: filters country, platform, niche, type,
// status (comma list), owner ('me', 'none' or a user id; members always
// themselves), q (name, company, email, id), deleted=1 (super admins).
// who=1 with country: "Who can get me creators in X", partners covering
// the country, most linked creators in that country first.
export async function GET(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}

  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).partners) {return NextResponse.json(NEEDS_PARTNERS_MIGRATION, { status: 409 })}
    const sp = request.nextUrl.searchParams
    const limit = Math.min(Math.max(Number(sp.get('limit')) || 50, 1), MAX_LIMIT)
    const offset = Math.max(Number(sp.get('offset')) || 0, 0)
    const ownerParam = sp.get('owner')
    // Members: their own partners only. Agents read all (no "me": an agent owns none).
    const owner = !caller.isAdmin && !caller.isAgent ? caller.userId : ownerParam === 'me' ? caller.userId : ownerParam || null
    const countryParam = countryCode(sp.get('country')) ?? ''
    const country = PARTNER_LISTS.countries.includes(countryParam) ? countryParam : null
    const platform = PARTNER_LISTS.platforms.includes(sp.get('platform') ?? '') ? sp.get('platform') : null
    const niche = PARTNER_LISTS.niches.includes(sp.get('niche') ?? '') ? sp.get('niche') : null
    const type = (PARTNER_TYPES as readonly string[]).includes(sp.get('type') ?? '') ? sp.get('type') : null
    const statuses = (sp.get('status') ?? '').split(',').filter((s) => (PARTNER_STATUSES as readonly string[]).includes(s))
    const deleted = sp.get('deleted') === '1' && caller.isSuperAdmin
    const q = (sp.get('q') ?? '').replace(/[,()%*\\"]/g, ' ').trim().slice(0, 100) || null

    // "Who can get me creators in X": order comes from SQL (linked creators).
    let order: Map<string, { linked: number; inCountry: number }> | null = null
    if (sp.get('who') === '1' && country) {
      const { data, error } = await supabase.rpc('outreach_partners_for_country', { p_country: country, p_owner: owner === 'none' ? null : owner })
      if (error) {throw error}
      order = new Map(((data ?? []) as { partner_id: string; linked_creators: number; linked_in_country: number }[])
        .map((r) => [r.partner_id, { linked: Number(r.linked_creators), inCountry: Number(r.linked_in_country) }]))
    }

    let query = supabase.from('outreach_partners').select('*', { count: 'exact' })
    if (owner === 'none') {query = query.is('owner_user_id', null)} else if (owner) {query = query.eq('owner_user_id', owner)}
    if (country) {query = query.contains('countries', [country])}
    if (platform) {query = query.contains('platforms', [platform])}
    if (niche) {query = query.contains('niches', [niche])}
    if (type) {query = query.eq('type', type)}
    if (statuses.length > 0) {query = query.in('status', statuses)}
    query = deleted ? query.not('deleted_at', 'is', null) : query.is('deleted_at', null)
    // retention_due=1: reaching 12 months without contact within 30 days (schema 17).
    if (sp.get('retention_due') === '1') {
      if (!(await outreachFeatures(supabase)).youtubeRefresh) {return NextResponse.json({ partners: [], total: 0 })}
      const { data: due, error: dueErr } = await supabase.rpc('outreach_retention_due_soon', { p_days: RETENTION_DUE_SOON_DAYS })
      if (dueErr) {throw dueErr}
      const ids = ((due as { partners?: { ids: string[] } }).partners?.ids ?? [])
      query = query.in('partner_id', ids.length ? ids : ['__none__'])
    }
    if (q) {query = query.or(['partner_id', 'name', 'company', 'email', 'notes', 'other_creators'].map((c) => `${c}.ilike.%${q}%`).join(','))}
    if (order) {
      const ids = [...order.keys()]
      if (ids.length === 0) {return NextResponse.json({ partners: [], total: 0 })}
      query = query.in('partner_id', ids)
    } else {
      query = query.order('follow_up_date', { ascending: true, nullsFirst: false }).order('created_at', { ascending: false }).range(offset, offset + limit - 1)
    }
    const { data, error, count } = await query
    if (error) {throw error}

    let rows: OutreachPartnerRow[] = await withPartnerExtras(supabase, (data ?? []) as OutreachPartner[])
    if (order) {
      const o = order
      rows = rows.map((r) => ({ ...r, linked_in_country: o.get(r.partner_id)?.inCountry ?? 0 }))
        .sort((a, b) => (b.linked_in_country ?? 0) - (a.linked_in_country ?? 0) || b.linked_creators - a.linked_creators || a.partner_id.localeCompare(b.partner_id))
      const total = rows.length
      return NextResponse.json({ partners: rows.slice(offset, offset + limit), total })
    }
    return NextResponse.json({ partners: rows, total: count ?? rows.length })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/partners' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// POST: add a partner. Members own what they add; admins pick the owner
// (default themselves). Duplicates (any lead, contact or partner with the
// same email, LinkedIn or website) and do-not-contact hits answer 409.
// One exception (schema 22): the email of the "Introduced by" creator, when
// the caller may reach that creator. A manager often writes from the
// creator's address, so the partner is added and linked to that creator
// ("Managed by") in one transaction; the creator keeps the email key.
export async function POST(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}

  try {
    const parsed = createSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const supabase = createServerSupabase()
    const features = await outreachFeatures(supabase)
    if (!features.partners) {return NextResponse.json(NEEDS_PARTNERS_MIGRATION, { status: 409 })}

    const { values, errors } = validatePartnerFields(parsed.data, PARTNER_LISTS, false)
    if (Object.keys(errors).length > 0) {return NextResponse.json({ error: 'Check the highlighted fields', fields: errors }, { status: 400 })}
    if (!caller.isAdmin) {values.owner_user_id = caller.userId}
    else if (!('owner_user_id' in values)) {values.owner_user_id = caller.userId}
    if (values.owner_user_id && !(await loadTeam(supabase)).some((t) => t.user_id === values.owner_user_id && t.is_active)) {
      return NextResponse.json({ error: 'Owner must be an active team member', fields: { owner_user_id: 'Pick an active team member' } }, { status: 400 })
    }

    const intro = typeof values.introduced_by === 'string' ? values.introduced_by : null
    const reachable = intro ? await leadAccess(supabase, caller, 'creator', intro) : false
    const shareWith = intro && reachable ? [intro] : []
    const check = await partnerKeyCheck(supabase, values, null, features.partnerSharedEmail ? shareWith : [])
    if (check.duplicates.length > 0) {
      const d = check.duplicates[0]
      if (!features.partnerSharedEmail && check.duplicates.every((x) => isSharedCreatorEmail(x, shareWith))) {
        return NextResponse.json({ ...NEEDS_PARTNER_SHARED_EMAIL_MIGRATION, duplicates: check.duplicates }, { status: 409 })
      }
      return NextResponse.json({ error: `Already used by ${d.lead_id || 'a removed record'}${d.owner_name ? `, owned by ${d.owner_name}` : ''}.`, code: 'outreach_duplicate', duplicates: check.duplicates }, { status: 409 })
    }
    if (check.dnc.length > 0) {
      return NextResponse.json({ error: 'This email, LinkedIn or website is on the do-not-contact list.', code: 'outreach_dnc', dnc: check.dnc }, { status: 409 })
    }

    if (check.shared.length > 0) {
      const { data, error } = await supabase.rpc('outreach_partner_add_linked', { p_fields: values, p_user_id: caller.userId, p_lead_ids: shareWith })
      if (error) {
        const answer = await partnerWriteError(supabase, error, values, null, shareWith)
        if (answer) {return answer}
        throw error
      }
      const result = data as { partner: OutreachPartner; linked: string[] }
      const [partner] = await withPartnerExtras(supabase, [result.partner])
      return NextResponse.json({
        message: `${partner.partner_id} added and linked to ${shareWith[0]}: same email as the creator`,
        partner, linked: result.linked, shared_email_with: shareWith,
      }, { status: 201 })
    }

    const { data, error } = await supabase.rpc('outreach_partner_save', { p_partner_id: null, p_fields: values, p_user_id: caller.userId })
    if (error) {
      const answer = await partnerWriteError(supabase, error, values, null)
      if (answer) {return answer}
      throw error
    }
    const [partner] = await withPartnerExtras(supabase, [data as OutreachPartner])
    return NextResponse.json({ message: `${partner.partner_id} added`, partner }, { status: 201 })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/partners' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
