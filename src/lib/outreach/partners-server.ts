import { NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { COUNTRIES, NICHES, PLATFORMS } from '@/utils/constants'
import { partnerDncKeys, partnerKeys, type PartnerLists } from '@/lib/outreach/rules'
import { countryCode } from '@/lib/outreach/database'
import { findDncHits, findDuplicates, loadTeam, mapDbError, teamNameMap, type OutreachCaller } from '@/lib/outreach/server'
import type { CreatorManager, DuplicateMatch, OutreachPartner, OutreachPartnerRow } from '@/lib/outreach/types'

type Supabase = ReturnType<typeof createServerSupabase>

// Partners (outreach_partners_migration.sql). Same access rules as leads:
// admins and super admins reach every partner; an outreach member reaches
// only the partners they own (anyone else's answers 404, like a missing
// one). Delete / restore: super admins only (checked in the routes).

export const PARTNER_LISTS: PartnerLists = {
  countries: COUNTRIES.map((c) => c.code),
  platforms: PLATFORMS.map((p) => p.id),
  niches: NICHES,
  countryCode,
}

export const partnerNotFound = () => NextResponse.json({ error: 'Partner not found' }, { status: 404 })

// The partner row when the caller may see it, else null (404 for the caller).
export async function partnerAccess(supabase: Supabase, caller: OutreachCaller, partnerId: string): Promise<OutreachPartner | null> {
  const { data, error } = await supabase.from('outreach_partners').select('*').eq('partner_id', partnerId).maybeSingle()
  if (error) {throw error}
  if (!data) {return null}
  const p = data as OutreachPartner
  if (caller.isAdmin) {return p}
  // Agents read every partner that isn't deleted (their scopes are read-only here).
  if (caller.isAgent) {return p.deleted_at ? null : p}
  return p.owner_user_id === caller.userId && !p.deleted_at ? p : null
}

// Adds linked creator counts and the DNC flag to a page of partners.
export async function withPartnerExtras(supabase: Supabase, partners: OutreachPartner[]): Promise<OutreachPartnerRow[]> {
  if (partners.length === 0) {return []}
  const ids = partners.map((p) => p.partner_id)
  const { data: links, error } = await supabase.from('outreach_partner_creators').select('partner_id').in('partner_id', ids)
  if (error) {throw error}
  const counts = new Map<string, number>()
  for (const l of links ?? []) {counts.set(l.partner_id as string, (counts.get(l.partner_id as string) ?? 0) + 1)}
  const keysBy = partners.map((p) => partnerDncKeys(p))
  const hits = await findDncHits(supabase, keysBy.flat())
  return partners.map((p, i) => ({
    ...p,
    linked_creators: counts.get(p.partner_id) ?? 0,
    dnc: keysBy[i].some((k) => hits.has(`${k.type}:${k.value}`)),
  }))
}

// Duplicates and DNC hits for a partner's keys, other than itself.
// shareWith: creator leads the partner is (or will be) linked to. Their
// email is no clash (schema 22, outreach_partner_shared_email_migration.sql):
// a manager often writes from the creator's own address. It comes back in
// `shared`; LinkedIn and website stay unique.
export async function partnerKeyCheck(
  supabase: Supabase,
  fields: { email?: unknown; linkedin?: unknown; website?: unknown },
  excludeId: string | null,
  shareWith: string[] = [],
): Promise<{ duplicates: DuplicateMatch[]; dnc: string[]; shared: DuplicateMatch[] }> {
  const keys = partnerKeys(fields)
  const dncKeys = partnerDncKeys(fields)
  const [dups, dnc] = await Promise.all([findDuplicates(supabase, keys), findDncHits(supabase, dncKeys)])
  const others = [...dups.values()].filter((d) => !(d.lead_type === 'partner' && d.lead_id === excludeId))
  const isShared = (d: DuplicateMatch) => isSharedCreatorEmail(d, shareWith)
  return { duplicates: others.filter((d) => !isShared(d)), dnc: [...dnc], shared: others.filter(isShared) }
}

// A creator lead's email that a partner linked to that creator may keep.
export function isSharedCreatorEmail(d: DuplicateMatch, shareWith: string[]): boolean {
  return d.key_type === 'email' && d.lead_type === 'creator' && !d.deleted && !d.contact_id && shareWith.includes(d.lead_id)
}

// The creator leads a partner is linked to (the email it may share).
export async function partnerLinkedLeadIds(supabase: Supabase, partnerId: string): Promise<string[]> {
  const { data, error } = await supabase.from('outreach_partner_creators').select('lead_id').eq('partner_id', partnerId)
  if (error) {throw error}
  return (data ?? []).map((r) => r.lead_id as string)
}

// One answer for a save / action error: duplicates name the holder, DNC and
// known codes read plainly, anything else is a 500 the caller reports.
export async function partnerWriteError(
  supabase: Supabase,
  error: { message?: string; code?: string; details?: string },
  fields: { email?: unknown; linkedin?: unknown; website?: unknown },
  excludeId: string | null,
  shareWith: string[] = [],
): Promise<NextResponse | null> {
  const mapped = mapDbError(error)
  if (!mapped) {return null}
  if (mapped.code === 'outreach_not_found') {return NextResponse.json({ error: 'Partner or creator not found' }, { status: 404 })}
  if (mapped.code === 'outreach_deleted') {return NextResponse.json({ error: 'This partner was deleted. A super admin restores it first.', code: mapped.code }, { status: 409 })}
  if (mapped.code === 'outreach_duplicate') {
    const { duplicates } = await partnerKeyCheck(supabase, fields, excludeId, shareWith)
    const first = duplicates[0]
    return NextResponse.json({
      error: first ? `Already used by ${first.lead_id || 'a removed record'}${first.owner_name ? `, owned by ${first.owner_name}` : ''}.` : mapped.message,
      code: mapped.code,
      duplicates,
    }, { status: 409 })
  }
  if (mapped.code === 'outreach_dnc') {return NextResponse.json({ error: 'This email, LinkedIn or website is on the do-not-contact list.', code: mapped.code }, { status: 409 })}
  return NextResponse.json({ error: mapped.message, code: mapped.code }, { status: mapped.status })
}

// "Managed by" for one creator lead. Members see the name and owner of a
// partner they don't own (owned_by_me false), never its details.
export async function loadCreatorManagers(supabase: Supabase, caller: OutreachCaller, leadId: string): Promise<CreatorManager[]> {
  const { data: links, error } = await supabase.from('outreach_partner_creators').select('partner_id').eq('lead_id', leadId)
  if (error) {throw error}
  const ids = (links ?? []).map((l) => l.partner_id as string)
  if (ids.length === 0) {return []}
  const { data: partners, error: pError } = await supabase
    .from('outreach_partners').select('partner_id, name, company, type, owner_user_id').in('partner_id', ids).is('deleted_at', null).order('name')
  if (pError) {throw pError}
  const names = teamNameMap(await loadTeam(supabase))
  return (partners ?? []).map((p) => ({
    partner_id: p.partner_id as string,
    name: p.name as string,
    company: (p.company as string | null) ?? null,
    type: p.type as string,
    owner_user_id: (p.owner_user_id as string | null) ?? null,
    owner_name: p.owner_user_id ? names.get(p.owner_user_id as string) ?? null : null,
    owned_by_me: caller.isAdmin || p.owner_user_id === caller.userId,
  }))
}
