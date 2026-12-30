import { createServerSupabase } from '@/lib/db'

type Supabase = ReturnType<typeof createServerSupabase>

// Which outreach migrations ran. supabase/outreach_contacts_lists_migration.sql
// adds outreach_schema_version() = 2 (rolling mailbox window, brand
// contacts, lists, Apollo import). Before it runs, routes keep the old
// paths and new features answer 409 "run the migration", never 500.
// One cheap RPC per request; no in-memory cache (serverless).
export async function outreachSchemaVersion(supabase: Supabase): Promise<number> {
  const { data, error } = await supabase.rpc('outreach_schema_version')
  if (error) {return 1}
  return typeof data === 'number' ? data : Number(data) || 1
}

export interface OutreachFeatures {
  contacts: boolean
  lists: boolean
  mailboxWindow: boolean
  // outreach_contact_soft_delete_migration.sql (version 3): removing a
  // contact is a soft delete, restorable by admins
  contactRemoval: boolean
  // outreach_followups_migration.sql (version 4): mailbox webmail URL and
  // the subject / first line on "Mark contacted"
  followUps: boolean
  // outreach_assignment_migration.sql (version 5): assigned_at/by,
  // last_activity_at (stale), outreach_assign_leads(), owner stats, default
  // owner rules
  assignment: boolean
  // outreach_claim_migration.sql (version 6): members "Claim next N"
  claim: boolean
  // outreach_retention_migration.sql (version 7): yt_fetched_at / yt_cleared_at
  // (the yt_due=1 filter, the daily briefing's YouTube line)
  retention: boolean
  // outreach_purge_migration.sql (version 8): super admins permanently
  // delete soft-deleted brands so they import again
  purge: boolean
  // outreach_import_batches_migration.sql (version 11): Apollo import list
  // choice, fingerprints in the preview, one bad row never fails the batch
  importBatches: boolean
  // outreach_partners_migration.sql (version 12): the Partners tab
  partners: boolean
  // outreach_agents_migration.sql (version 13): agent role + keys, approvals,
  // agent runs, learnings, mailbox agent settings
  agents: boolean
  // outreach_contact_role_tag_migration.sql (version 14): role_tag on brand
  // contacts (decision maker / marketing / partnerships / unknown)
  contactRoleTag: boolean
  // outreach_rate_formats_migration.sql (version 15): rate formats quote and
  // repost (before it, they are saved as "other" with the label in the note)
  rateFormats: boolean
  // outreach_youtube_refresh_migration.sql (version 16) AND
  // outreach_field_sources_migration.sql (version 17): YouTube refresh,
  // field sources, the 30-day clear, the metrics view, retention caps / log /
  // runs, the Team page kill switch, Backup CSV. Needs both (17).
  youtubeRefresh: boolean
  // outreach_youtube_hourly_migration.sql (version 19): the hourly YouTube
  // refresh (run trigger 'refresh', 2,000 units a day in all) and the
  // outreach-check test-data cleanup.
  hourlyRefresh: boolean
  // outreach_retention_backlog_migration.sql (version 20): hard deletes take
  // the oldest 100 per run and carry the rest over (no pause); only 12-month
  // soft deletes over 100 pause, and a pause holds back those alone.
  retentionCarryOver: boolean
  // outreach_brand_contacts_import_migration.sql (version 21): the Brand
  // contacts import (outreach_import_brand_contacts()).
  brandContactsImport: boolean
  // outreach_partner_shared_email_migration.sql (version 22): a partner may
  // keep the email of a creator lead it is linked to (a manager writing from
  // the creator's address); outreach_partner_add_linked().
  partnerSharedEmail: boolean
  // outreach_vetting_migration.sql (version 23): the creator vetting
  // checklist (creator_vetting); shortlists take only vetted creators.
  vetting: boolean
  // outreach_creator_block_migration.sql (version 24): admins block creators
  // from campaigns (creator_blocks); separate from do-not-contact.
  creatorBlock: boolean
  // outreach_brand_signals_migration.sql (version 25): brand signals with a
  // source URL and date, brand sightings, the "top brands to contact" list.
  brandSignals: boolean
  sightingCap: boolean
  briefs: boolean
  // outreach_brief_budget_basis_migration.sql (version 28): budget_basis on
  // briefs (per_creator / total).
  budgetBasis: boolean
  // outreach_sending_migration.sql (version 29): email sending in
  // approve-each mode (outreach_sends, the claim, fit checks).
  sending: boolean
  // outreach_discovery_migration.sql (version 30): Cuto's discovery
  // candidates, the Check queue, creator requests, the creator first email.
  discovery: boolean
}

export const NEEDS_DISCOVERY_MIGRATION = {
  error: 'Run supabase/outreach_discovery_migration.sql in the Supabase SQL Editor first.',
  code: 'outreach_needs_migration',
}

export const NEEDS_SENDING_MIGRATION = {
  error: 'Run supabase/outreach_sending_migration.sql in the Supabase SQL Editor first.',
  code: 'outreach_needs_migration',
}

export const NEEDS_BUDGET_BASIS_MIGRATION = {
  error: 'Run supabase/outreach_brief_budget_basis_migration.sql in the Supabase SQL Editor first: until then every brief is per creator.',
  code: 'outreach_needs_migration',
}

export const NEEDS_BRIEFS_MIGRATION = {
  error: 'Run supabase/outreach_briefs_migration.sql in the Supabase SQL Editor first.',
  code: 'outreach_needs_migration',
}

export const NEEDS_SIGHTING_CAP_MIGRATION = {
  error: 'Run supabase/outreach_sighting_cap_migration.sql in the Supabase SQL Editor first: until then Cuto records sightings only for brands already in the CRM.',
  code: 'outreach_needs_migration',
}

export const NEEDS_BRAND_SIGNALS_MIGRATION = {
  error: 'Run supabase/outreach_brand_signals_migration.sql in the Supabase SQL Editor first.',
  code: 'outreach_needs_migration',
}

export const NEEDS_CREATOR_BLOCK_MIGRATION = {
  error: 'Run supabase/outreach_creator_block_migration.sql in the Supabase SQL Editor first.',
  code: 'outreach_needs_migration',
}

export const NEEDS_VETTING_MIGRATION = {
  error: 'Run supabase/outreach_vetting_migration.sql in the Supabase SQL Editor first.',
  code: 'outreach_needs_migration',
}

export const NEEDS_BRAND_CONTACTS_IMPORT_MIGRATION = {
  error: 'Run supabase/outreach_brand_contacts_import_migration.sql in the Supabase SQL Editor first.',
  code: 'outreach_needs_migration',
}

export const NEEDS_PARTNER_SHARED_EMAIL_MIGRATION = {
  error: 'Run supabase/outreach_partner_shared_email_migration.sql in the Supabase SQL Editor first.',
  code: 'outreach_needs_migration',
}

export const NEEDS_HOURLY_REFRESH_MIGRATION = {
  error: 'Run supabase/outreach_youtube_hourly_migration.sql in the Supabase SQL Editor first.',
  code: 'outreach_needs_migration',
}

export const NEEDS_YOUTUBE_REFRESH_MIGRATION = {
  error: 'Run supabase/outreach_youtube_refresh_migration.sql, then supabase/outreach_field_sources_migration.sql, in the Supabase SQL Editor first.',
  code: 'outreach_needs_migration',
}

export async function outreachFeatures(supabase: Supabase): Promise<OutreachFeatures> {
  const v = await outreachSchemaVersion(supabase)
  return {
    contacts: v >= 2, lists: v >= 2, mailboxWindow: v >= 2, contactRemoval: v >= 3, followUps: v >= 4, assignment: v >= 5, claim: v >= 6, retention: v >= 7, purge: v >= 8, importBatches: v >= 11, partners: v >= 12, agents: v >= 13, contactRoleTag: v >= 14, rateFormats: v >= 15, youtubeRefresh: v >= 17, hourlyRefresh: v >= 19, retentionCarryOver: v >= 20, brandContactsImport: v >= 21, partnerSharedEmail: v >= 22, vetting: v >= 23, creatorBlock: v >= 24, brandSignals: v >= 25, sightingCap: v >= 26, briefs: v >= 27, budgetBasis: v >= 28, sending: v >= 29, discovery: v >= 30,
  }
}

export const NEEDS_ROLE_TAG_MIGRATION = {
  error: 'Run supabase/outreach_contact_role_tag_migration.sql in the Supabase SQL Editor first.',
  code: 'outreach_needs_migration',
}

export const NEEDS_AGENTS_MIGRATION = {
  error: 'Run supabase/outreach_agents_migration.sql in the Supabase SQL Editor first.',
  code: 'outreach_needs_migration',
}

export const NEEDS_PARTNERS_MIGRATION = {
  error: 'Run supabase/outreach_partners_migration.sql in the Supabase SQL Editor first.',
  code: 'outreach_needs_migration',
}

export const NEEDS_IMPORT_BATCHES_MIGRATION = {
  error: 'Run supabase/outreach_import_batches_migration.sql in the Supabase SQL Editor first.',
  code: 'outreach_needs_migration',
}

export const NEEDS_PURGE_MIGRATION = {
  error: 'Run supabase/outreach_purge_migration.sql in the Supabase SQL Editor first.',
  code: 'outreach_needs_migration',
}

export const NEEDS_CLAIM_MIGRATION = {
  error: 'Run supabase/outreach_claim_migration.sql in the Supabase SQL Editor first.',
  code: 'outreach_needs_migration',
}

export const NEEDS_ASSIGNMENT_MIGRATION = {
  error: 'Run supabase/outreach_assignment_migration.sql in the Supabase SQL Editor first.',
  code: 'outreach_needs_migration',
}

// PostgREST: function or column not there yet (the migration hasn't run).
export function isMissingSchema(error: { code?: string } | null | undefined): boolean {
  return !!error && ['PGRST202', 'PGRST204', 'PGRST205', '42883', '42703', '42P01'].includes(error.code ?? '')
}

export const NEEDS_FOLLOWUPS_MIGRATION = {
  error: 'Run supabase/outreach_followups_migration.sql in the Supabase SQL Editor first.',
  code: 'outreach_needs_migration',
}

export const NEEDS_MIGRATION = {
  error: 'Run supabase/outreach_contacts_lists_migration.sql in the Supabase SQL Editor first.',
  code: 'outreach_needs_migration',
}
