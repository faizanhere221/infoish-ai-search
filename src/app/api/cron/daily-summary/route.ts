import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError, captureMessage } from '@/lib/error-tracking'
import { isAuthorizedCronRequest } from '@/lib/cron-auth'
import { sendEmail } from '@/lib/email/send'
import { dailySummaryTemplate } from '@/lib/email/templates/dailySummary'
import { signUnsubscribeToken } from '@/lib/email/unsubscribeToken'
import { processPendingFounderEmails } from '@/lib/founder-emails'
import { legacyRetentionDryRun, retentionSummary, runRetentionJob } from '@/lib/outreach/retention'
import { runQueueExpiry } from '@/lib/queue/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'
// The YouTube refresh inside the retention step needs up to ~30 s.
export const maxDuration = 60

const APP_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://infoishai.com'
const USER_BATCH_LIMIT = 200
const MAX_ITEMS_PER_EMAIL = 10

// GET /api/cron/daily-summary — the one cron route on Vercel's own
// schedule (vercel.json; Hobby plan allows once/day). One email per user
// with 'info'-priority notifications from the last 24h plus their current
// overdue counts (payments due past their date, drafts past draft_due) —
// not the 'action' events already covered by immediate email.
export async function GET(request: NextRequest) {
  if (!isAuthorizedCronRequest(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const supabase = createServerSupabase()
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
    const today = new Date().toISOString().slice(0, 10)

    const { data: infoNotifications, error } = await supabase
      .from('notifications')
      .select('user_id, title, content')
      .eq('priority', 'info')
      .gte('created_at', since)
      .is('archived_at', null)

    if (error) {
      captureError(error, { route: 'GET /api/cron/daily-summary' })
      return NextResponse.json({ error: 'Failed to load notifications' }, { status: 500 })
    }

    const itemsByUser = new Map<string, { title: string; content: string }[]>()
    for (const n of infoNotifications ?? []) {
      const list = itemsByUser.get(n.user_id) ?? []
      if (list.length < MAX_ITEMS_PER_EMAIL) {list.push({ title: n.title, content: n.content })}
      itemsByUser.set(n.user_id, list)
    }

    const now = new Date()
    const { data: overduePayments } = await supabase
      .from('creator_payments')
      .select('campaign_creator_id')
      .eq('status', 'due')
      .lt('due_date', now.toISOString().slice(0, 10))
    const overdueCampaignCreatorIds = [...new Set((overduePayments ?? []).map((p) => p.campaign_creator_id))]

    const overdueCountByBrandUser = new Map<string, number>()
    if (overdueCampaignCreatorIds.length > 0) {
      const { data: rows } = await supabase
        .from('campaign_creators')
        .select('id, campaign_id')
        .in('id', overdueCampaignCreatorIds)
      const campaignIds = [...new Set((rows ?? []).map((r) => r.campaign_id))]
      const { data: campaigns } = campaignIds.length > 0
        ? await supabase.from('campaigns').select('id, brand_id').in('id', campaignIds)
        : { data: [] }
      const brandIdByCampaign = new Map((campaigns ?? []).map((c) => [c.id, c.brand_id]))

      for (const row of rows ?? []) {
        const brandId = brandIdByCampaign.get(row.campaign_id)
        if (!brandId) {continue}
        const { data: brand } = await supabase.from('brands').select('user_id').eq('id', brandId).single()
        if (!brand?.user_id) {continue}
        overdueCountByBrandUser.set(brand.user_id, (overdueCountByBrandUser.get(brand.user_id) ?? 0) + 1)
      }
    }

    const allUserIds = new Set([...itemsByUser.keys(), ...overdueCountByBrandUser.keys()])
    const userIdsToProcess = [...allUserIds].slice(0, USER_BATCH_LIMIT)

    let sent = 0
    for (const userId of userIdsToProcess) {
      const items = itemsByUser.get(userId) ?? []
      const overdueCount = overdueCountByBrandUser.get(userId) ?? 0
      if (items.length === 0 && overdueCount === 0) {continue}

      const { data: user } = await supabase.from('users').select('email, email_preferences').eq('id', userId).single()
      if (!user?.email) {continue}
      const prefs = (user.email_preferences ?? {}) as Record<string, boolean>
      if (prefs.daily_summary === false) {continue}

      const unsubscribeUrl = `${APP_URL}/api/email/unsubscribe?token=${signUnsubscribeToken(userId, 'daily_summary')}`
      const template = dailySummaryTemplate({
        items,
        overdueCount,
        dashboardUrl: `${APP_URL}/dashboard`,
        manageSettingsUrl: `${APP_URL}/settings`,
        unsubscribeUrl,
      })

      const result = await sendEmail({
        to: user.email,
        subject: template.subject,
        html: template.html,
        text: template.text,
        category: 'daily_summary',
        template: 'daily_summary',
        idempotencyKey: `daily_summary:${userId}:${today}`,
        userId,
        deferrable: true,
        unsubscribeUrl,
      })
      if (result.sent) {sent += 1}
    }

    // Founder emails held back by yesterday's quota go out now, after the
    // summaries, with whatever quota is left.
    const founderEmails = await processPendingFounderEmails(supabase)

    // Outreach leads followed up 7+ days ago with no reply → no_reply. Runs
    // here because Vercel Hobby allows one daily cron. A failure is reported
    // but doesn't fail the summary run.
    let outreachNoReply: number | null = null
    const { data: noReplyCount, error: noReplyError } = await supabase.rpc('outreach_mark_no_reply')
    if (noReplyError) {
      captureError(noReplyError, { route: 'GET /api/cron/daily-summary', step: 'outreach_mark_no_reply' })
    } else {
      outreachNoReply = Number(noReplyCount ?? 0)
    }

    // Outreach data retention (privacy policy): the YouTube refresh, YouTube
    // clears after 3 not-found days, soft delete at 24 months without
    // contact, hard delete of rows soft-deleted 30+ days ago, with per-run
    // caps (over a cap: paused, nothing written). Counting only unless
    // OUTREACH_RETENTION_LIVE=1 AND the Team page switch is on AND the first
    // manual run is done (runRetentionJob). A failure is reported but
    // doesn't fail the summary run.
    let outreachRetention: unknown = null
    const retention = await runRetentionJob(supabase, { trigger: 'cron', timeMs: 30_000 })
    if (retention.ok) {
      outreachRetention = { live: retention.result.live, paused: retention.result.retention.paused, run_id: retention.result.run_id }
      captureMessage(`Outreach retention (${retentionSummary(retention.result)})`, 'info', {
        route: 'GET /api/cron/daily-summary', step: 'outreach_retention', run_id: retention.result.run_id,
      })
    } else if (retention.reason === 'needs_migration') {
      // Before schema 16: the old rules as a dry run only.
      const legacy = await legacyRetentionDryRun(supabase)
      outreachRetention = legacy.ok ? { legacy: true, counts: legacy.counts } : 'needs_migration'
      captureMessage('Outreach retention counting only: run supabase/outreach_youtube_refresh_migration.sql', 'warning', {
        route: 'GET /api/cron/daily-summary', step: 'outreach_retention',
      })
    } else {
      captureError(retention.error, { route: 'GET /api/cron/daily-summary', step: 'outreach_retention' })
    }

    // Discovery (schema 30): Cuto's suggestions that never became leads
    // (skipped, failed) go after 12 months. Not tied to the retention
    // switch: these rows are our own suggestion log, not leads. A missing
    // function (before the migration) or a failure doesn't fail the run.
    let discoveryRemoved: number | null = null
    const { data: discoveryCount, error: discoveryError } = await supabase.rpc('outreach_discovery_retention')
    if (discoveryError) {
      if (discoveryError.code !== 'PGRST202' && discoveryError.code !== '42883') {
        captureError(discoveryError, { route: 'GET /api/cron/daily-summary', step: 'outreach_discovery_retention' })
      }
    } else {
      discoveryRemoved = Number(discoveryCount ?? 0)
    }

    // Approval queue expiry (v4.1 section 3): Tier 1 proposals past 14 days,
    // briefs past 21 days, creator replies deferred at 72 hours then closed
    // when low value. Nothing is sent or published. A failure is reported
    // but doesn't fail the summary run.
    let queueExpiry: unknown = null
    try {
      queueExpiry = await runQueueExpiry(supabase)
    } catch (err) {
      captureError(err, { route: 'GET /api/cron/daily-summary', step: 'queue_expiry' })
    }

    return NextResponse.json({ usersConsidered: userIdsToProcess.length, summariesSent: sent, founderEmails, outreachNoReply, outreachRetention, discoveryRemoved, queueExpiry })
  } catch (error) {
    captureError(error, { route: 'GET /api/cron/daily-summary' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
