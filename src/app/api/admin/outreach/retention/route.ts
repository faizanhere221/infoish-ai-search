import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireSuperAdmin } from '@/lib/admin-auth'
import { logAdminAction } from '@/lib/admin-action'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import {
  backupIsFresh, legacyRetentionDryRun, loadRetentionMode, RETENTION_BACKUP_MAX_AGE_HOURS, RETENTION_SETTING_KEYS,
  RETENTION_YOUTUBE_FIELDS, retentionDryCounts, runRetentionJob, setRetentionSetting, type RetentionOutcome,
} from '@/lib/outreach/retention'
import { NEEDS_HOURLY_REFRESH_MIGRATION, NEEDS_YOUTUBE_REFRESH_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { tagYouTubeFields } from '@/lib/outreach/youtube'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'
export const maxDuration = 60

function failed(outcome: Extract<RetentionOutcome, { ok: false }>, route: string) {
  if (outcome.reason === 'needs_migration') {return NextResponse.json(NEEDS_YOUTUBE_REFRESH_MIGRATION, { status: 409 })}
  captureError(outcome.error, { route })
  return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
}

// GET /api/admin/outreach/retention (super admin): a dry run of the daily
// job. Writes no lead data (one outreach_retention_runs row records it).
// ?youtube=1 also asks the YouTube API what the refresh would do (uses
// quota). Returns the mode, what would be cleared / soft-deleted /
// hard-deleted, the hard-delete backlog summary and the last 10 runs.
export async function GET(request: NextRequest) {
  const denied = requireSuperAdmin(request)
  if (denied) {return denied}
  try {
    const supabase = createServerSupabase()
    const features = await outreachFeatures(supabase)
    if (!features.youtubeRefresh) {
      const legacy = await legacyRetentionDryRun(supabase)
      if (!legacy.ok) {
        captureError(legacy.error, { route: 'GET /api/admin/outreach/retention' })
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
      }
      return NextResponse.json({ legacy: true, retention: legacy.counts, live: false, ...NEEDS_YOUTUBE_REFRESH_MIGRATION })
    }
    const youtube = request.nextUrl.searchParams.get('youtube') === '1'
    const outcome = await runRetentionJob(supabase, { trigger: 'dry', youtube, timeMs: 45_000 })
    if (!outcome.ok) {return failed(outcome, 'GET /api/admin/outreach/retention')}
    const { data: runs } = await supabase.from('outreach_retention_runs')
      .select('id, trigger, mode, paused, pause_reasons, counts, youtube, before_counts, after_counts, error, started_at, finished_at')
      .order('started_at', { ascending: false }).limit(10)
    return NextResponse.json({ ...outcome.result, youtube_fields: RETENTION_YOUTUBE_FIELDS, runs: runs ?? [], carry_over: features.retentionCarryOver })
  } catch (error) {
    captureError(error, { route: 'GET /api/admin/outreach/retention' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

const postSchema = z.discriminatedUnion('action', [
  // The manual run. backlog_total = the hard-delete total the super admin
  // reviewed (GET); a different number now means review again.
  z.object({ action: z.literal('run'), confirm: z.literal('RUN'), backlog_total: z.number().int().min(0) }),
  // outreach-check only: up to 10 leads whose source is 'outreach-check'.
  z.object({
    action: z.literal('test'),
    lead_ids: z.array(z.string().regex(/^[CBP]-\d+$/)).min(1).max(10),
    not_found_days: z.number().int().min(0).max(5).default(0),
    now_offset_days: z.number().int().min(0).max(800).default(0),
    // Tag the leads' YouTube fields as a finder import would (at = now), so
    // the test leads (added by hand, list manual) have youtube_api fields.
    tag_youtube: z.boolean().default(false),
  }),
  // outreach-check only: delete every row whose source is 'outreach-check'
  // (leads, partners) for good, with their Database entries, rates and
  // partner links, and every @outreach-check.invalid mailbox. Real leads
  // are never touched (checked in SQL too).
  z.object({ action: z.literal('cleanup_test'), confirm: z.literal('outreach-check') }),
])

// Delete outreach-check test data for good: Database entries, rates and
// partner links first (outreach_test_cleanup_prepare(), source checked in
// SQL), then the retention test run 31 days ahead, 100 ids at a time (its
// delete cap), so keys, contacts and YouTube state go the usual way, then
// the test mailboxes (@outreach-check.invalid).
async function cleanupTestData(supabase: ReturnType<typeof createServerSupabase>, userId: string | null) {
  const [c, b, p] = await Promise.all([
    supabase.from('outreach_creators').select('lead_id').eq('source', 'outreach-check').limit(5000),
    supabase.from('outreach_brands').select('lead_id').eq('source', 'outreach-check').limit(5000),
    supabase.from('outreach_partners').select('partner_id').eq('source', 'outreach-check').limit(5000),
  ])
  for (const r of [c, b, p]) {if (r.error) {throw r.error}}
  const leadIds = [...(c.data ?? []).map((r) => r.lead_id as string), ...(b.data ?? []).map((r) => r.lead_id as string)]
  const partnerIds = (p.data ?? []).map((r) => r.partner_id as string)
  const all = [...leadIds, ...partnerIds]
  // Counted before anything goes: rates leave with their Database entry and
  // contacts with their brand (cascade), so the job's own counts miss them.
  const countIn = async (table: string, ids: string[]) => {
    let n = 0
    for (let i = 0; i < ids.length; i += 200) {
      const { count, error } = await supabase.from(table).select('lead_id', { count: 'exact', head: true }).in('lead_id', ids.slice(i, i + 200))
      if (error) {throw error}
      n += count ?? 0
    }
    return n
  }
  const creatorIds = leadIds.filter((id) => id.startsWith('C-'))
  const brandIds = leadIds.filter((id) => id.startsWith('B-'))
  const [rates, brandContacts] = await Promise.all([countIn('outreach_creator_rates', creatorIds), countIn('outreach_brand_contacts', brandIds)])
  const prepared = { creators: 0, brands: 0, partners: 0, database_entries_removed: 0, partner_links_removed: 0, soft_deleted: 0 }
  for (let i = 0; i < all.length; i += 500) {
    const { data, error } = await supabase.rpc('outreach_test_cleanup_prepare', { p_lead_ids: all.slice(i, i + 500), p_user_id: userId })
    if (error) {throw error}
    const d = data as typeof prepared
    for (const k of Object.keys(prepared) as (keyof typeof prepared)[]) {prepared[k] += Number(d[k] ?? 0)}
  }
  const deleted = { creators: 0, brands: 0, contacts: 0, partners: 0 }
  let kept = 0
  for (let i = 0; i < all.length; i += 100) {
    const chunk = all.slice(i, i + 100)
    const outcome = await runRetentionJob(supabase, {
      trigger: 'test', startedBy: userId, testNowOffsetDays: 31,
      testLeads: chunk.filter((id) => !id.startsWith('P-')).map((id) => ({ lead_type: id.startsWith('C-') ? 'creator' as const : 'brand' as const, lead_id: id })),
      testPartnerIds: chunk.filter((id) => id.startsWith('P-')),
    })
    if (!outcome.ok) {return { ok: false as const, outcome }}
    const h = outcome.result.retention.hard_deleted
    deleted.creators += h.creators; deleted.brands += h.brands; deleted.contacts += h.contacts; deleted.partners += h.partners
    const k = outcome.result.retention.kept_needs_review
    kept += k.creators_in_database + k.creators_partner_linked + k.brands_in_database
  }
  // Brand contacts: the ones removed on their own plus the ones deleted with their brand.
  if (deleted.brands === brandIds.length) {deleted.contacts = Math.max(deleted.contacts, brandContacts)}
  // The test mailboxes outreach-check makes (<tag>@outreach-check.invalid; .invalid
  // is a reserved name, so no real mailbox has it). Every reference to a
  // mailbox is ON DELETE SET NULL, so whatever a test lead left keeps its row.
  const mb = await supabase.from('outreach_mailboxes').delete().like('address', '%@outreach-check.invalid').select('id')
  if (mb.error) {throw mb.error}
  return {
    ok: true as const, found: { leads: leadIds.length, partners: partnerIds.length, rates, brand_contacts: brandContacts }, prepared,
    deleted: { ...deleted, mailboxes: (mb.data ?? []).length }, kept_needs_review: kept,
  }
}

// POST (super admin): { action: 'run', confirm: 'RUN', backlog_total } runs
// the job by hand: needs OUTREACH_RETENTION_LIVE=1, the switch on, and the
// creators and brands Backup CSV downloaded in the last 24 hours. Hard
// deletes go in steps of 100 until the backlog is done; returns before /
// after counts. The first one lets the cron go live.
// { action: 'test', lead_ids, not_found_days, now_offset_days } runs the
// rules on outreach-check test leads only (scripts/outreach-check.mjs).
export async function POST(request: NextRequest) {
  const denied = requireSuperAdmin(request)
  if (denied) {return denied}
  const userId = request.headers.get('x-user-id')
  try {
    const parsed = postSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid request', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).youtubeRefresh) {return NextResponse.json(NEEDS_YOUTUBE_REFRESH_MIGRATION, { status: 409 })}

    if (parsed.data.action === 'cleanup_test') {
      if (!(await outreachFeatures(supabase)).hourlyRefresh) {return NextResponse.json(NEEDS_HOURLY_REFRESH_MIGRATION, { status: 409 })}
      const r = await cleanupTestData(supabase, userId)
      if (!r.ok) {return failed(r.outcome, 'POST /api/admin/outreach/retention')}
      logAdminAction({
        request, adminId: userId, action: 'outreach_test_data_deleted', targetType: 'outreach_retention', targetId: 'outreach-check',
        reason: 'outreach-check cleanup', after: { found: r.found, deleted: r.deleted, kept_needs_review: r.kept_needs_review },
      })
      return NextResponse.json(r)
    }

    if (parsed.data.action === 'test') {
      const ids = parsed.data.lead_ids
      const creators = ids.filter((i) => i.startsWith('C-'))
      const brands = ids.filter((i) => i.startsWith('B-'))
      const partnerIds = ids.filter((i) => i.startsWith('P-'))
      const [c, b, p] = await Promise.all([
        creators.length ? supabase.from('outreach_creators').select('*').in('lead_id', creators) : Promise.resolve({ data: [], error: null }),
        brands.length ? supabase.from('outreach_brands').select('*').in('lead_id', brands) : Promise.resolve({ data: [], error: null }),
        partnerIds.length ? supabase.from('outreach_partners').select('partner_id, source').in('partner_id', partnerIds) : Promise.resolve({ data: [], error: null }),
      ])
      if (p.error) {throw p.error}
      if (c.error) {throw c.error}
      if (b.error) {throw b.error}
      const found = [...(c.data ?? []), ...(b.data ?? [])] as ({ lead_id: string; source: string | null } & Record<string, unknown>)[]
      const partners = (p.data ?? []) as { partner_id: string; source: string | null }[]
      if (found.length + partners.length !== ids.length || [...found, ...partners].some((r) => r.source !== 'outreach-check')) {
        return NextResponse.json({ error: 'Test runs work only on outreach-check test leads' }, { status: 403 })
      }
      if (parsed.data.tag_youtube) {
        const at = new Date().toISOString()
        for (const row of found) {
          const type = row.lead_id.startsWith('C-') ? 'creator' as const : 'brand' as const
          const { error } = await supabase.from(type === 'creator' ? 'outreach_creators' : 'outreach_brands')
            .update({ field_sources: tagYouTubeFields(type, row, at), yt_refreshed_at: at }).eq('lead_id', row.lead_id)
          if (error) {throw error}
        }
      }
      const outcome = await runRetentionJob(supabase, {
        trigger: 'test', startedBy: userId,
        testLeads: ids.filter((id) => !id.startsWith('P-')).map((id) => ({ lead_type: id.startsWith('C-') ? 'creator' as const : 'brand' as const, lead_id: id })),
        testPartnerIds: partnerIds,
        testNotFoundDays: parsed.data.not_found_days, testNowOffsetDays: parsed.data.now_offset_days,
      })
      if (!outcome.ok) {return failed(outcome, 'POST /api/admin/outreach/retention')}
      return NextResponse.json(outcome.result)
    }

    const mode = await loadRetentionMode(supabase)
    if (!mode.env_live) {
      return NextResponse.json({ error: 'Retention is counting only: OUTREACH_RETENTION_LIVE is not 1 on the server.', code: 'retention_env_off' }, { status: 409 })
    }
    if (!mode.switch_on) {
      return NextResponse.json({ error: 'Turn the retention switch on first (Team page).', code: 'retention_switch_off' }, { status: 409 })
    }
    if (!backupIsFresh(mode)) {
      return NextResponse.json({
        error: `Download the creators and brands Backup CSV first (within ${RETENTION_BACKUP_MAX_AGE_HOURS} hours of the run).`,
        code: 'retention_backup_missing', backup: mode.backup,
      }, { status: 409 })
    }
    const dry = await retentionDryCounts(supabase)
    if (dry.hard_delete_total !== parsed.data.backlog_total) {
      return NextResponse.json({
        error: `The backlog changed: ${dry.hard_delete_total} rows now, ${parsed.data.backlog_total} reviewed. Review it again.`,
        code: 'retention_backlog_changed', hard_delete_total: dry.hard_delete_total,
      }, { status: 409 })
    }
    const outcome = await runRetentionJob(supabase, { trigger: 'manual', startedBy: userId, timeMs: 25_000 })
    if (!outcome.ok) {return failed(outcome, 'POST /api/admin/outreach/retention')}
    const r = outcome.result
    logAdminAction({
      request, adminId: userId, action: 'outreach_retention_manual_run', targetType: 'outreach_retention', targetId: r.run_id ?? 'run',
      reason: 'manual retention run', before: r.before ?? null,
      after: { ...(r.after ?? {}), paused: r.retention.paused, cleared: r.retention.cleared, soft_deleted: r.retention.soft_deleted, hard_deleted: r.retention.hard_deleted },
    })
    return NextResponse.json(r)
  } catch (error) {
    captureError(error, { route: 'POST /api/admin/outreach/retention' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

const patchSchema = z.object({ switch_on: z.boolean() })

// PATCH (super admin): { switch_on } the kill switch. Off takes effect on
// the next run (read on every run); live also needs OUTREACH_RETENTION_LIVE=1.
export async function PATCH(request: NextRequest) {
  const denied = requireSuperAdmin(request)
  if (denied) {return denied}
  const userId = request.headers.get('x-user-id')
  try {
    const parsed = patchSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Send switch_on: true or false' }, { status: 400 })}
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).youtubeRefresh) {return NextResponse.json(NEEDS_YOUTUBE_REFRESH_MIGRATION, { status: 409 })}
    const before = await loadRetentionMode(supabase)
    await setRetentionSetting(supabase, RETENTION_SETTING_KEYS.switch, parsed.data.switch_on, userId)
    const mode = await loadRetentionMode(supabase)
    logAdminAction({
      request, adminId: userId, action: 'outreach_retention_switch', targetType: 'outreach_settings', targetId: RETENTION_SETTING_KEYS.switch,
      reason: parsed.data.switch_on ? 'switch on' : 'switch off', before: { switch_on: before.switch_on }, after: { switch_on: mode.switch_on },
    })
    return NextResponse.json({ message: parsed.data.switch_on ? 'Retention switch on' : 'Retention switch off', mode })
  } catch (error) {
    captureError(error, { route: 'PATCH /api/admin/outreach/retention' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
