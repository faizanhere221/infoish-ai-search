import { createServerSupabase } from '@/lib/db'
import { fetchAllRows } from '@/lib/outreach/server'
import {
  countryFromCode, hasSponsorSignal, karachiDay, karachiDayStartUtc, parseYouTubeChannel, parseYouTubeVideoId, ytRefreshCutoff,
  ytRunBudget, YT_MAX_LEADS_PER_RUN, YT_QUOTA_MIN_TO_START, YT_QUOTA_PER_DAY, YT_QUOTA_PER_RUN, type YtTarget,
} from '@/lib/outreach/youtube'
import { lookupChannels, lookupVideos, recentUploads, toChannelRaw, toVideo, YtStop, type YtCtx } from '@/lib/outreach/youtube-api'

type Supabase = ReturnType<typeof createServerSupabase>

// The YouTube refresh: hourly (GET /api/cron/youtube-refresh, from schema
// 19) and inside the daily retention job. Picks the leads that are due, asks
// the API, and (live) writes the results through outreach_yt_apply(). A dry
// run makes the same API calls and writes nothing. Every run of a Karachi
// day shares YT_QUOTA_PER_DAY (2,000 units), counted from
// outreach_retention_runs.youtube.quota_used.

export interface YtItem {
  lead_type: 'creator' | 'brand'
  lead_id: string
  result: 'ok' | 'not_found' | 'error'
  checked_on?: string
  target_id?: string
  error?: string
  raw?: unknown
  fields?: Record<string, unknown>
}

// What the refreshed videos said about sponsorships: YouTube's
// paid-promotion flag (paidProductPlacementDetails) and sponsor wording in
// descriptions (hasSponsorSignal()). Shown in the dry run.
export interface PaidPromotionStats {
  videos: number // videos read
  flag_returned: number // videos where YouTube returned the flag (true or false)
  flagged: number // flag true
  sponsor_text: number // sponsor wording in the description
  flag_only: number // flag true, no sponsor wording
  creators: number // creators with videos read
  creators_sponsoring: number // creators the refresh marks does_sponsorships
  creators_by_flag: number // ... of them with at least one flagged video
}

export interface RefreshSummary {
  skipped?: 'no_key' | 'counting' | 'daily_cap'
  quota_used_today?: number // before this run, all runs of the Karachi day
  daily_cap?: number
  paid_promotion?: PaidPromotionStats
  due_creators: number
  due_brands: number
  checked: number
  refreshed: number
  not_found: number
  errors: number
  unresolvable: number
  left_for_tomorrow: number
  quota_used: number
  stopped?: string
  applied?: { refreshed: number; not_found: number; errors: number; skipped: number }
}

interface StateRow {
  lead_type: 'creator' | 'brand'
  lead_id: string
  target_id: string | null
  last_ok_at: string | null
  last_checked_on: string | null
  not_found_days: number
  last_error: string | null
  cleared_reason: string | null
}

export interface Candidate {
  lead_type: 'creator' | 'brand'
  lead_id: string
  url: string | null
  yt_refreshed_at: string
  state: StateRow | undefined
}

// Leads due today: leads with YouTube data (yt_refreshed_at set), never
// refreshed, a not-found streak or an error to retry, or the last good
// refresh older than YT_REFRESH_AFTER_DAYS. A lead already checked today
// waits for tomorrow ("separate days"). A lead cleared after 3 not-found
// days is not checked again; one cleared at 30 days is (its fields fill
// again on the next good refresh).
export async function dueYouTubeLeads(supabase: Supabase, now: Date = new Date()): Promise<Candidate[]> {
  const [creators, brands, states] = await Promise.all([
    fetchAllRows<{ lead_id: string; profile_url: string | null; yt_refreshed_at: string }>(
      (from, to) => supabase.from('outreach_creators').select('lead_id, profile_url, yt_refreshed_at')
        .is('deleted_at', null).not('yt_refreshed_at', 'is', null).order('lead_id').range(from, to),
      50_000,
    ),
    fetchAllRows<{ lead_id: string; extra: Record<string, unknown> | null; yt_refreshed_at: string }>(
      (from, to) => supabase.from('outreach_brands').select('lead_id, extra, yt_refreshed_at')
        .is('deleted_at', null).not('yt_refreshed_at', 'is', null).order('lead_id').range(from, to),
      50_000,
    ),
    fetchAllRows<StateRow>(
      (from, to) => supabase.from('outreach_yt_state')
        .select('lead_type, lead_id, target_id, last_ok_at, last_checked_on, not_found_days, last_error, cleared_reason').order('lead_id').range(from, to),
      100_000,
    ),
  ])
  const stateMap = new Map(states.map((s) => [`${s.lead_type}:${s.lead_id}`, s]))
  const today = karachiDay(now)
  const cutoff = ytRefreshCutoff(now).getTime()
  const all: Candidate[] = [
    ...creators.map((c) => ({ lead_type: 'creator' as const, lead_id: c.lead_id, url: c.profile_url, yt_refreshed_at: c.yt_refreshed_at, state: stateMap.get(`creator:${c.lead_id}`) })),
    ...brands.map((b) => {
      const v = b.extra?.example_video_url
      return { lead_type: 'brand' as const, lead_id: b.lead_id, url: typeof v === 'string' ? v : null, yt_refreshed_at: b.yt_refreshed_at, state: stateMap.get(`brand:${b.lead_id}`) }
    }),
  ]
  const due = all.filter((c) => {
    const s = c.state
    if (s?.last_checked_on === today || s?.cleared_reason === 'not_found') {return false}
    return !s?.last_ok_at || s.not_found_days > 0 || !!s.last_error || Date.parse(c.yt_refreshed_at) < cutoff
  })
  const rank = (c: Candidate) => ((c.state?.not_found_days ?? 0) > 0 ? 0 : !c.state?.last_ok_at ? 1 : 2)
  return due.sort((a, b) => rank(a) - rank(b) || Date.parse(a.yt_refreshed_at) - Date.parse(b.yt_refreshed_at) || a.lead_id.localeCompare(b.lead_id))
}

async function pool<T>(items: T[], size: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) {
      const item = items[i++]
      await fn(item)
    }
  })
  await Promise.all(workers)
}

function emptyPaidStats(): PaidPromotionStats {
  return { videos: 0, flag_returned: 0, flagged: 0, sponsor_text: 0, flag_only: 0, creators: 0, creators_sponsoring: 0, creators_by_flag: 0 }
}

async function checkCreators(ctx: YtCtx, leads: Candidate[], today: string, paid: PaidPromotionStats): Promise<YtItem[]> {
  const items: YtItem[] = []
  const targets = new Map<string, YtTarget>()
  for (const c of leads) {
    const t: YtTarget | null = c.state?.target_id ? { kind: 'id', value: c.state.target_id } : parseYouTubeChannel(c.url)
    if (t) {targets.set(c.lead_id, t)}
    else {items.push({ lead_type: 'creator', lead_id: c.lead_id, result: 'error', checked_on: today, error: 'unresolvable_url' })}
  }
  const channels = await lookupChannels(ctx, targets)
  const found: { lead_id: string; channel: Parameters<typeof toChannelRaw>[0]; ids: string[] }[] = []
  let stop: unknown = null
  await pool([...channels.entries()], 6, async ([lead_id, r]) => {
    if (stop) {return}
    if (r.result === 'not_found') {
      items.push({ lead_type: 'creator', lead_id, result: 'not_found', checked_on: today })
      return
    }
    if (r.result === 'error') {
      items.push({ lead_type: 'creator', lead_id, result: 'error', checked_on: today, error: r.reason })
      return
    }
    try {
      const up = await recentUploads(ctx, r.channel.contentDetails?.relatedPlaylists?.uploads)
      if (!up.ok) {items.push({ lead_type: 'creator', lead_id, result: 'error', checked_on: today, error: up.reason }); return}
      found.push({ lead_id, channel: r.channel, ids: up.ids })
    } catch (err) {
      stop = err
    }
  })
  // A stop mid-way: the channels already looked up get their videos below
  // only if there is budget; anything unfinished is simply not written.
  const { videos, failed } = await lookupVideos(ctx, found.flatMap((f) => f.ids))
  for (const f of found) {
    if (f.ids.some((id) => failed.has(id))) {
      items.push({ lead_type: 'creator', lead_id: f.lead_id, result: 'error', checked_on: today, error: 'videos_failed' })
      continue
    }
    const vids = f.ids.flatMap((id) => {
      const v = videos.get(id)
      return v ? [toVideo(v)] : []
    })
    const raw = toChannelRaw(f.channel, vids)
    // does_sponsorships, re-derived from the refreshed videos: YouTube's
    // paid-promotion flag or a sponsor mention in a description.
    let byFlag = false
    let sponsors = false
    for (const id of f.ids) {
      const v = videos.get(id)
      if (!v) {continue}
      const flag = v.paidProductPlacementDetails?.hasPaidProductPlacement
      const text = hasSponsorSignal(v.snippet?.description)
      paid.videos++
      if (typeof flag === 'boolean') {paid.flag_returned++}
      if (flag === true) {paid.flagged++; byFlag = true}
      if (text) {paid.sponsor_text++}
      if (flag === true && !text) {paid.flag_only++}
      if (flag === true || text) {sponsors = true}
    }
    if (vids.length) {
      paid.creators++
      if (sponsors) {paid.creators_sponsoring++}
      if (byFlag) {paid.creators_by_flag++}
    }
    items.push({
      lead_type: 'creator', lead_id: f.lead_id, result: 'ok', checked_on: today, target_id: raw.channel_id, raw,
      fields: {
        name: raw.title || undefined,
        ...(raw.subscribers !== null ? { subscribers: raw.subscribers } : {}),
        ...(countryFromCode(raw.country) ? { country: countryFromCode(raw.country) } : {}),
        ...(vids.length ? { does_sponsorships: sponsors } : {}),
      },
    })
  }
  if (stop) {throw Object.assign(stop as Error, { partial: items })}
  return items
}

async function checkBrands(ctx: YtCtx, leads: Candidate[], today: string): Promise<YtItem[]> {
  const items: YtItem[] = []
  const ids = new Map<string, string>()
  for (const b of leads) {
    const id = b.state?.target_id ?? parseYouTubeVideoId(b.url)
    if (id) {ids.set(b.lead_id, id)}
    else {items.push({ lead_type: 'brand', lead_id: b.lead_id, result: 'error', checked_on: today, error: 'no_example_video' })}
  }
  const { videos, failed } = await lookupVideos(ctx, [...ids.values()])
  for (const [lead_id, vid] of ids) {
    if (failed.has(vid)) {items.push({ lead_type: 'brand', lead_id, result: 'error', checked_on: today, error: 'videos_failed' }); continue}
    const v = videos.get(vid)
    if (!v) {items.push({ lead_type: 'brand', lead_id, result: 'not_found', checked_on: today, target_id: vid }); continue}
    const raw = { ...toVideo(v), channel_id: v.snippet?.channelId ?? null, channel_title: v.snippet?.channelTitle ?? null, fetched_at: new Date().toISOString() }
    items.push({ lead_type: 'brand', lead_id, result: 'ok', checked_on: today, target_id: vid, raw, fields: { example_video_title: raw.title || undefined } })
  }
  return items
}

// Units spent today (Karachi day) by every run: hourly, daily, manual, dry
// runs with the API. The current run's own row has no youtube yet.
export async function youtubeQuotaUsedToday(supabase: Supabase, now: Date = new Date()): Promise<number> {
  const { data, error } = await supabase.from('outreach_retention_runs').select('youtube')
    .gte('started_at', karachiDayStartUtc(now).toISOString()).not('youtube', 'is', null).limit(1000)
  if (error) {throw error}
  return (data ?? []).reduce((sum, r) => {
    const q = Number((r.youtube as { quota_used?: unknown } | null)?.quota_used)
    return sum + (Number.isFinite(q) && q > 0 ? q : 0)
  }, 0)
}

export async function refreshYouTube(
  supabase: Supabase,
  opts: { dryRun: boolean; runId: string; budget?: number; maxLeads?: number; timeMs?: number; now?: Date; due?: Candidate[] },
): Promise<RefreshSummary> {
  const now = opts.now ?? new Date()
  const due = opts.due ?? await dueYouTubeLeads(supabase, now)
  const summary: RefreshSummary = {
    due_creators: due.filter((d) => d.lead_type === 'creator').length,
    due_brands: due.filter((d) => d.lead_type === 'brand').length,
    checked: 0, refreshed: 0, not_found: 0, errors: 0, unresolvable: 0, left_for_tomorrow: 0, quota_used: 0,
  }
  const key = process.env.YOUTUBE_API_KEY
  if (!key) {return { ...summary, skipped: 'no_key', left_for_tomorrow: due.length }}

  // 2,000 units a day across all runs.
  const usedToday = await youtubeQuotaUsedToday(supabase, now)
  const budget = ytRunBudget(usedToday, opts.budget ?? YT_QUOTA_PER_RUN)
  summary.quota_used_today = usedToday
  summary.daily_cap = YT_QUOTA_PER_DAY
  if (budget < YT_QUOTA_MIN_TO_START) {return { ...summary, skipped: 'daily_cap', left_for_tomorrow: due.length }}

  const ctx: YtCtx = { key, units: 0, budget, deadline: Date.now() + (opts.timeMs ?? 30_000) }
  const today = karachiDay(now)
  const picked = due.slice(0, opts.maxLeads ?? YT_MAX_LEADS_PER_RUN)
  const items: YtItem[] = []
  const paid = emptyPaidStats()
  summary.paid_promotion = paid
  try {
    // 50 creators at a time, so a stop leaves whole batches done.
    const creators = picked.filter((p) => p.lead_type === 'creator')
    for (let i = 0; i < creators.length; i += 50) {
      items.push(...(await checkCreators(ctx, creators.slice(i, i + 50), today, paid)))
    }
    items.push(...(await checkBrands(ctx, picked.filter((p) => p.lead_type === 'brand'), today)))
  } catch (err) {
    const partial = (err as { partial?: YtItem[] }).partial
    if (partial) {items.push(...partial)}
    if (err instanceof YtStop) {summary.stopped = err.message}
    else {throw err}
  }

  summary.quota_used = ctx.units
  summary.checked = items.length
  summary.refreshed = items.filter((i) => i.result === 'ok').length
  summary.not_found = items.filter((i) => i.result === 'not_found').length
  summary.unresolvable = items.filter((i) => i.error === 'unresolvable_url' || i.error === 'no_example_video').length
  summary.errors = items.filter((i) => i.result === 'error').length - summary.unresolvable
  summary.left_for_tomorrow = due.length - items.length

  if (!opts.dryRun && items.length) {
    const applied = { refreshed: 0, not_found: 0, errors: 0, skipped: 0 }
    for (let i = 0; i < items.length; i += 100) {
      const { data, error } = await supabase.rpc('outreach_yt_apply', { p_run_id: opts.runId, p_items: items.slice(i, i + 100) })
      if (error) {throw error}
      const d = data as typeof applied
      applied.refreshed += d.refreshed; applied.not_found += d.not_found; applied.errors += d.errors; applied.skipped += d.skipped
    }
    summary.applied = applied
  }
  return summary
}

// Test only (route-guarded to outreach-check leads): record "not found" for
// the given leads on each of the given Karachi days, no API call.
export async function simulateNotFound(supabase: Supabase, runId: string, leads: { lead_type: 'creator' | 'brand'; lead_id: string }[], days: string[]) {
  for (const day of days) {
    const { error } = await supabase.rpc('outreach_yt_apply', {
      p_run_id: runId, p_items: leads.map((l) => ({ ...l, result: 'not_found', checked_on: day })),
    })
    if (error) {throw error}
  }
}
