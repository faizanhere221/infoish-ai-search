import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { mergeAudienceCountries, rateForSchema, validateDbItem } from '@/lib/outreach/database'
import { NEEDS_VETTING_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { saveContact } from '@/lib/outreach/contacts'
import { isSharedCreatorEmail, partnerKeyCheck } from '@/lib/outreach/partners-server'
import { applyInterestedRule, findDuplicates, loadTeam, mapDbError } from '@/lib/outreach/server'
import type { ApprovalRow } from '@/lib/outreach/approvals'

type Supabase = ReturnType<typeof createServerSupabase>

// Applies an approved CRM change (status_change, opt_out, database_update,
// partner_link) as the approving admin, through the same SQL functions the
// routes use: outreach_log_action() (DNC, contacts, activity row, undo),
// outreach_db_add / update / item(), outreach_partner_save / link(), and a
// plain outreach_dnc insert for an opt-out from an unknown sender (the DNC
// route does the same). The activity rows carry the admin's id: the agent
// proposed, the admin did it.
//
// Throws ApplyError with a user-facing message; the decision route puts the
// item back to pending with that message, so nothing is half-decided.

export class ApplyError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function dbFail(error: { message?: string; code?: string; details?: string }, fallback: string): never {
  const mapped = mapDbError(error)
  if (mapped) {throw new ApplyError(mapped.status, mapped.message)}
  captureError(error, { step: 'approval apply' })
  throw new ApplyError(500, fallback)
}

async function leadStatus(supabase: Supabase, leadType: 'creator' | 'brand', leadId: string): Promise<{ status: string; deleted: boolean } | null> {
  const { data, error } = await supabase.from(leadType === 'creator' ? 'outreach_creators' : 'outreach_brands')
    .select('status, deleted_at').eq('lead_id', leadId).maybeSingle()
  if (error) {throw error}
  return data ? { status: data.status as string, deleted: !!data.deleted_at } : null
}

// The sender of a brand matched only by its domain becomes a contact of that
// brand first (same rules as adding one by hand: duplicates, DNC). A contact
// with that email added since the item was made is reused.
async function ensureNewContact(supabase: Supabase, leadId: string, fields: Record<string, unknown>, adminId: string): Promise<{ id: string; created: boolean }> {
  const email = String(fields.email ?? '')
  const { data: existing, error } = await supabase.from('outreach_brand_contacts')
    .select('id').eq('lead_id', leadId).eq('email', email).is('deleted_at', null).limit(1).maybeSingle()
  if (error) {throw error}
  if (existing) {return { id: existing.id as string, created: false }}
  const caller = { userId: adminId, role: 'admin', isAdmin: true, isSuperAdmin: false, isAgent: false, agentName: null, agentKeyId: null }
  // Before outreach_contact_role_tag_migration.sql the contact has no role.
  const { role_tag: roleTag, ...rest } = fields
  const toSave = (await outreachFeatures(supabase)).contactRoleTag && roleTag !== undefined ? { ...rest, role_tag: roleTag } : rest
  const outcome = await saveContact(supabase, caller, leadId, null, toSave, 'approval apply new contact')
  const body = outcome.body as { error?: string; contact?: { id?: string } }
  if (outcome.status >= 300 || !body.contact?.id) {
    throw new ApplyError(outcome.status >= 300 ? outcome.status : 500, `Could not add the contact: ${body.error ?? 'unknown error'}`)
  }
  return { id: body.contact.id, created: true }
}

// A creator matched by thread wrote from an address the CRM lacks. The
// address becomes the main email when the lead has none (it then claims its
// duplicate key like any email); otherwise it goes in extra.alt_emails and
// the main email stays. Written through outreach_edit_lead(), logged as
// 'edited'. Refused when another lead or contact already holds the address.
async function addCreatorEmail(supabase: Supabase, leadId: string, email: string, adminId: string): Promise<{ added: 'main' | 'alt' | null }> {
  const { data: lead, error } = await supabase.from('outreach_creators').select('email, email_norm, extra').eq('lead_id', leadId).maybeSingle()
  if (error) {throw error}
  if (!lead) {throw new ApplyError(404, `${leadId} no longer exists.`)}
  const extra = (lead.extra && typeof lead.extra === 'object' && !Array.isArray(lead.extra) ? lead.extra : {}) as Record<string, unknown>
  const alts = Array.isArray(extra.alt_emails) ? (extra.alt_emails as unknown[]).filter((v): v is string => typeof v === 'string') : []
  if (lead.email_norm === email || (lead.email ?? '').toLowerCase() === email || alts.includes(email)) {return { added: null }}

  const dup = (await findDuplicates(supabase, [{ type: 'email', value: email }])).get(`email:${email}`)
  if (dup && dup.lead_id !== leadId) {
    throw new ApplyError(409, `${email} already belongs to ${dup.lead_id || 'a removed record'}${dup.owner_name ? ` (owned by ${dup.owner_name})` : ''}. Check the match before approving.`)
  }
  const updates = lead.email ? { extra: { ...extra, alt_emails: [...alts, email] } } : { email }
  const { error: editError } = await supabase.rpc('outreach_edit_lead', { p_lead_type: 'creator', p_lead_id: leadId, p_user_id: adminId, p_updates: updates })
  if (editError) {dbFail(editError, 'Could not add the email to the creator.')}
  return { added: lead.email ? 'alt' : 'main' }
}

// "replied" never moves a lead back from a further step.
const PAST_REPLIED = ['replied', 'signed_up', 'call_booked', 'won']

async function logAction(supabase: Supabase, item: ApprovalRow, action: string, adminId: string): Promise<Record<string, unknown>> {
  const leadType = item.lead_type as 'creator' | 'brand'
  const leadId = item.lead_id as string
  let contactId = typeof item.payload.contact_id === 'string' ? item.payload.contact_id : null
  const current = await leadStatus(supabase, leadType, leadId)
  if (!current) {throw new ApplyError(404, `${leadId} no longer exists.`)}
  if (current.deleted) {throw new ApplyError(409, `${leadId} was deleted. Restore it first.`)}
  // Matched by thread: the sender's address goes on the creator first.
  let emailAdded: { email: string; added: 'main' | 'alt' | null } | null = null
  const addEmail = typeof item.payload.add_email === 'string' ? item.payload.add_email : null
  if (leadType === 'creator' && addEmail) {
    emailAdded = { email: addEmail, ...(await addCreatorEmail(supabase, leadId, addEmail, adminId)) }
    // An extra email is not a lead key, so an opt-out lists it on its own.
    if (action === 'opted_out' && emailAdded.added === 'alt') {await addDnc(supabase, addEmail, adminId, item.id)}
  }
  const emailPart = emailAdded?.added ? { email_added: emailAdded } : {}
  if (action === 'replied' && PAST_REPLIED.includes(current.status) && !contactId && !item.payload.new_contact) {
    return { already: true, status: current.status, ...emailPart }
  }
  let contactAdded: string | null = null
  const newContact = item.payload.new_contact
  if (leadType === 'brand' && !contactId && newContact && typeof newContact === 'object' && !Array.isArray(newContact)) {
    const c = await ensureNewContact(supabase, leadId, newContact as Record<string, unknown>, adminId)
    contactId = c.id
    if (c.created) {contactAdded = c.id}
  }
  // Already there (a person did it first): nothing to do.
  if (current.status === action && !contactId) {return { already: true, status: action, ...emailPart }}

  const { data, error } = await supabase.rpc('outreach_log_action', {
    p_lead_type: leadType,
    p_lead_id: leadId,
    p_user_id: adminId,
    p_action: action,
    p_mailbox_id: null,
    p_channel: null,
    ...(contactId ? { p_contact_id: contactId } : {}),
  })
  if (error) {
    // The contact stays (a real person who wrote to us); the item goes back
    // to pending with the reason and its next approval reuses the contact.
    dbFail(error, 'Could not change the status.')
  }
  // Interested leads move to the Interested owner, as from the action route.
  try {
    if ((await outreachFeatures(supabase)).assignment) {await applyInterestedRule(supabase, leadType, [leadId], action, adminId)}
  } catch (ruleError) {
    captureError(ruleError, { step: 'approval apply interested rule', leadId })
  }
  return { activity: data, ...(contactAdded ? { contact_added: contactAdded } : {}), ...(contactId ? { contact_id: contactId } : {}), ...emailPart }
}

async function addDnc(supabase: Supabase, email: string, adminId: string, approvalId: string): Promise<Record<string, unknown>> {
  const { data, error } = await supabase
    .from('outreach_dnc')
    .insert({ key_type: 'email', key_value: email, reason: 'opted_out', note: `Opt-out reply (approval ${approvalId})`, created_by: adminId })
    .select('id').single()
  if (error) {
    if (error.code === '23505') {return { already: true }}
    dbFail(error, 'Could not add to the do-not-contact list.')
  }
  return { dnc_id: data.id }
}

const LIST_FIELDS = ['payment_methods', 'audience_countries', 'audience_languages', 'past_collabs', 'tags']

async function updateDatabase(supabase: Supabase, item: ApprovalRow, adminId: string): Promise<Record<string, unknown>> {
  const leadId = item.lead_id as string
  const fields = { ...((item.payload.fields as Record<string, unknown> | undefined) ?? {}) }
  const rates = (item.payload.rates as Record<string, unknown>[] | undefined) ?? []

  const { data: added, error: addError } = await supabase.rpc('outreach_db_add', {
    p_lead_type: 'creator', p_lead_id: leadId, p_user_id: adminId, p_status: null,
  })
  if (addError) {dbFail(addError, 'Could not add the creator to the Database.')}

  // Never wipe what people typed: lists are merged, notes appended.
  const { data: entry, error: eError } = await supabase.from('outreach_creator_db').select('*').eq('lead_id', leadId).maybeSingle()
  if (eError) {throw eError}
  // Agent flags (persona) become tags.
  const flags = Array.isArray(item.payload.quality_flags) ? item.payload.quality_flags.map(String) : []
  if (flags.length) {fields.tags = [...((fields.tags as string[] | undefined) ?? []), ...flags]}
  // Countries: vaguer data never replaces percentages.
  if (Array.isArray(fields.audience_countries)) {
    const merged = mergeAudienceCountries((entry?.audience_countries as string[] | null) ?? [], fields.audience_countries as string[])
    if (merged) {fields.audience_countries = merged} else {delete fields.audience_countries}
  }
  for (const k of LIST_FIELDS) {
    if (k === 'audience_countries') {continue}
    const existing = (entry?.[k] as string[] | null) ?? []
    if (Array.isArray(fields[k]) && existing.length > 0) {
      const seen = new Set(existing.map((v) => v.toLowerCase()))
      fields[k] = [...existing, ...(fields[k] as string[]).filter((v) => !seen.has(v.toLowerCase()))]
    }
  }
  if (typeof fields.notes === 'string' && fields.notes) {
    const stamp = new Date().toISOString().slice(0, 10)
    const prev = typeof entry?.notes === 'string' && entry.notes ? `${entry.notes}\n\n` : ''
    fields.notes = `${prev}${stamp} (from reply, agent): ${fields.notes}`.slice(0, 20_000)
  }
  let updated = false
  if (Object.keys(fields).length > 0) {
    const { error } = await supabase.rpc('outreach_db_update', { p_lead_type: 'creator', p_lead_id: leadId, p_user_id: adminId, p_fields: fields })
    if (error) {dbFail(error, 'Could not save the Database fields.')}
    updated = true
  }

  // Rates: skip one that is already there (same platform, format, price, currency).
  const { data: existingRates, error: rError } = await supabase.from('outreach_creator_rates').select('platform, format, price, currency').eq('lead_id', leadId)
  if (rError) {throw rError}
  const have = new Set((existingRates ?? []).map((r) => `${r.platform}|${r.format}|${Number(r.price)}|${r.currency}`))
  const v15 = rates.length > 0 && (await outreachFeatures(supabase)).rateFormats
  let ratesAdded = 0
  for (const raw of rates) {
    const checked = validateDbItem('rates', raw, false)
    if (Object.keys(checked.errors).length > 0) {throw new ApplyError(400, `Rate: ${Object.values(checked.errors)[0]}`)}
    const values = rateForSchema(checked.values, v15)
    const key = `${values.platform}|${values.format}|${Number(values.price)}|${values.currency ?? 'USD'}`
    if (have.has(key)) {continue}
    const { error } = await supabase.rpc('outreach_db_item', {
      p_lead_type: 'creator', p_lead_id: leadId, p_user_id: adminId, p_kind: 'rate', p_item_id: null, p_row: values,
    })
    if (error) {dbFail(error, 'Could not save a rate.')}
    have.add(key)
    ratesAdded++
  }

  // A vetting check read off the creator's analytics: saved as the approving
  // admin, once per approval (a retried apply answers the same row).
  let vettingId: string | null = null
  if (item.payload.vetting && typeof item.payload.vetting === 'object') {
    if (!(await outreachFeatures(supabase)).vetting) {throw new ApplyError(409, NEEDS_VETTING_MIGRATION.error)}
    const { data: v, error } = await supabase.rpc('outreach_vetting_add', {
      p_lead_id: leadId, p_user_id: adminId, p_row: item.payload.vetting, p_approval_id: item.id,
    })
    if (error) {dbFail(error, 'Could not save the vetting check.')}
    vettingId = (v as { id?: string } | null)?.id ?? null
  }
  return { db: added, fields_updated: updated, rates_added: ratesAdded, ...(vettingId ? { vetting_id: vettingId } : {}) }
}

async function linkPartner(supabase: Supabase, item: ApprovalRow, adminId: string): Promise<Record<string, unknown>> {
  if (!(await outreachFeatures(supabase)).partners) {throw new ApplyError(409, 'Run supabase/outreach_partners_migration.sql first.')}
  let partnerId = typeof item.payload.partner_id === 'string' ? item.payload.partner_id : null
  let created = false
  if (partnerId) {
    const { data, error } = await supabase.from('outreach_partners').select('partner_id, deleted_at').eq('partner_id', partnerId).maybeSingle()
    if (error) {throw error}
    if (!data || data.deleted_at) {throw new ApplyError(404, `${partnerId} no longer exists.`)}
  } else {
    const values = { ...((item.payload.partner as Record<string, unknown> | undefined) ?? {}) }
    // The approving admin owns the new partner (when on the team).
    if ((await loadTeam(supabase)).some((t) => t.user_id === adminId && t.is_active)) {values.owner_user_id = adminId}
    // A manager often writes from the creator's own address: the email of a
    // creator this item links is no clash (schema 22). The partner is added
    // and linked in one transaction; the creator keeps the email key.
    const leadIds = ((item.payload.lead_ids as string[] | undefined) ?? []).filter((id) => typeof id === 'string')
    const sharedOk = (await outreachFeatures(supabase)).partnerSharedEmail
    const check = await partnerKeyCheck(supabase, values, null, sharedOk ? leadIds : [])
    if (check.duplicates.length > 0) {
      const d = check.duplicates[0]
      if (!sharedOk && check.duplicates.every((x) => isSharedCreatorEmail(x, leadIds))) {
        throw new ApplyError(409, `This partner has the same email as ${d.lead_id}. Run supabase/outreach_partner_shared_email_migration.sql to save it and keep the link.`)
      }
      throw new ApplyError(409, `This email, LinkedIn or website is already used by ${d.lead_id || 'a removed record'}${d.owner_name ? ` (owned by ${d.owner_name})` : ''}. Link that record instead.`)
    }
    if (check.dnc.length > 0) {throw new ApplyError(409, 'This email, LinkedIn or website is on the do-not-contact list.')}
    if (check.shared.length > 0) {
      const { data, error } = await supabase.rpc('outreach_partner_add_linked', { p_fields: values, p_user_id: adminId, p_lead_ids: leadIds })
      if (error) {dbFail(error, 'Could not add the partner.')}
      const result = data as { partner: { partner_id: string }; linked: string[] }
      return { partner_id: result.partner.partner_id, created: true, linked: result.linked, shared_email_with: check.shared.map((d) => d.lead_id) }
    }
    const { data, error } = await supabase.rpc('outreach_partner_save', { p_partner_id: null, p_fields: values, p_user_id: adminId })
    if (error) {dbFail(error, 'Could not add the partner.')}
    partnerId = (data as { partner_id: string }).partner_id
    created = true
  }
  const linked: string[] = []
  for (const leadId of (item.payload.lead_ids as string[] | undefined) ?? []) {
    const { data, error } = await supabase.rpc('outreach_partner_link', { p_partner_id: partnerId, p_lead_id: leadId, p_link: true, p_user_id: adminId })
    if (error) {dbFail(error, `Could not link ${leadId}.`)}
    if (data === true) {linked.push(leadId)}
  }
  return { partner_id: partnerId, created, linked }
}

export async function applyApproval(supabase: Supabase, item: ApprovalRow, adminId: string): Promise<Record<string, unknown>> {
  switch (item.type) {
    case 'status_change':
      return logAction(supabase, item, String(item.payload.action), adminId)
    case 'opt_out': {
      if (item.lead_id) {return logAction(supabase, item, 'opted_out', adminId)}
      const dnc = item.payload.dnc as { value: string } | undefined
      if (!dnc?.value) {throw new ApplyError(400, 'No email to add to the do-not-contact list.')}
      return addDnc(supabase, dnc.value, adminId, item.id)
    }
    case 'database_update':
      return updateDatabase(supabase, item, adminId)
    case 'partner_link':
      return linkPartner(supabase, item, adminId)
    default:
      return {}
  }
}
