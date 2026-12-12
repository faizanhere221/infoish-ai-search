import { createServerSupabase } from '@/lib/db'
import { isMissingSchema } from '@/lib/outreach/schema'

type Supabase = ReturnType<typeof createServerSupabase>

// Outreach data retention: the rules the Privacy Policy promises, run daily
// by outreach_retention() (latest: supabase/outreach_retention_v2_migration.sql)
// from /api/cron/daily-summary. The SQL is the source of truth; these mirror
// its constants for the docs and logs. Change both together.
// Removed leads keep their activity rows, unlinked (lead_id null) and pointed
// at a tombstone, so dashboard counts don't change. At the YouTube clear,
// contacted creators keep their email and socials; only never-contacted ones
// lose description emails and socials.
export const RETENTION_YOUTUBE_DAYS = 28 // YouTube API data cleared (YouTube's rule: 30)
export const RETENTION_NO_CONTACT_MONTHS = 12 // lead deleted after this long with no contact
export const RETENTION_SOFT_DELETED_DAYS = 30 // soft-deleted lead / removed contact deleted for good

// What the YouTube clear (rule a) empties, mirrored from outreach_retention()
// in outreach_partners_migration.sql (its latest version). A field a person
// typed (an `edited` activity row names it) is kept. Change both together.
export const RETENTION_YOUTUBE_FIELDS = {
  creators: [
    'name', 'profile_url', 'country', 'subscribers', 'avg_views', 'engagement_pct', 'does_sponsorships', 'sponsor_brands',
    'extra: views_to_subs_pct, recent_video_titles, uploads_last_30_days, days_since_last_upload, avg_views_last10, fetched_at',
  ],
  creators_never_contacted_also: ['email', 'instagram', 'x', 'linkedin', 'tiktok', 'website'],
  brands: ['why_them', 'extra: creators, creators_count, example_video_url, example_video_title, evidence, sponsor_link, first_seen, fetched_at'],
  deleted_whole: 'a creator never contacted with nothing typed by a person',
} as const

export interface RetentionCounts {
  dry_run: boolean
  creators: {
    youtube_cleared: number
    youtube_deleted: number
    stale_deleted: number
    soft_deleted_deleted: number
  }
  brands: {
    youtube_cleared: number
    stale_deleted: number
    soft_deleted_deleted: number
    contacts_stale_deleted: number
    contacts_removed_deleted: number
  }
  // outreach_partners_migration.sql: no contact for 12 months (Active partner
  // and Paused exempt), soft-deleted 30+ days.
  partners?: { stale_deleted: number; soft_deleted_deleted: number }
  partners_deleted?: number
  dnc_entries_kept: number
  // outreach_retention_v2_migration.sql: activity rows unlinked (kept for
  // the stats), keys kept as SHA-256 hashes, hashes past 12 months dropped.
  // outreach_fingerprint_migration.sql: hashes only for contacted leads /
  // contacts, and every hash goes at 12 months (no DNC exception).
  activity_unlinked?: number
  key_hashes_written?: number
  key_hashes_expired?: number
}

export type RetentionResult =
  | { ok: true; counts: RetentionCounts }
  | { ok: false; reason: 'needs_migration' | 'failed'; error?: unknown }

// The job changes data only when OUTREACH_RETENTION_LIVE=1. Anything else
// is a dry run: counts what it would do, writes nothing.
export function retentionIsLive(): boolean {
  return process.env.OUTREACH_RETENTION_LIVE === '1'
}

export async function runOutreachRetention(supabase: Supabase, dryRun: boolean): Promise<RetentionResult> {
  const { data, error } = await supabase.rpc('outreach_retention', { p_dry_run: dryRun })
  if (error) {
    return { ok: false, reason: isMissingSchema(error) ? 'needs_migration' : 'failed', error }
  }
  return { ok: true, counts: data as RetentionCounts }
}

// One line for logs: "dry run: creators 12 cleared, 30 deleted (YouTube) ..."
export function retentionSummary(c: RetentionCounts): string {
  return [
    c.dry_run ? 'dry run' : 'live',
    `creators: YouTube data cleared ${c.creators.youtube_cleared}, deleted (YouTube, never contacted) ${c.creators.youtube_deleted}, ` +
      `deleted (no contact ${RETENTION_NO_CONTACT_MONTHS} months) ${c.creators.stale_deleted}, deleted (soft-deleted ${RETENTION_SOFT_DELETED_DAYS}+ days) ${c.creators.soft_deleted_deleted}`,
    `brands: YouTube data cleared ${c.brands.youtube_cleared}, deleted (no contact) ${c.brands.stale_deleted}, ` +
      `deleted (soft-deleted) ${c.brands.soft_deleted_deleted}, contacts deleted (no contact) ${c.brands.contacts_stale_deleted}, ` +
      `contacts deleted (removed) ${c.brands.contacts_removed_deleted}`,
    ...(c.partners ? [`partners: deleted (no contact ${RETENTION_NO_CONTACT_MONTHS} months, not active or paused) ${c.partners.stale_deleted}, deleted (soft-deleted) ${c.partners.soft_deleted_deleted}`] : []),
    `activity rows unlinked ${c.activity_unlinked ?? 0}`,
    ...(c.dry_run ? [] : [`key hashes written ${c.key_hashes_written ?? 0}`]),
    `key hashes expired ${c.key_hashes_expired ?? 0}`,
    `do-not-contact entries kept ${c.dnc_entries_kept}`,
  ].join('; ')
}
