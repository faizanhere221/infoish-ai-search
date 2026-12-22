// YouTube refresh and retention rules: pure functions, no imports, so
// scripts/outreach-check.mjs tests them directly. The network calls live in
// youtube-api.ts, the writes in outreach_yt_apply() / outreach_retention()
// (supabase/outreach_field_sources_migration.sql, schema 17). Change both
// together.
//
// Rules (the "Safety rules for retention" + the schema 17 decisions):
// - Every field has a source: youtube_api (tagged in field_sources with the
//   time it was fetched), web (the browser finder, no tag) or manual (named
//   by an `edited` activity row, whatever its tag). Only youtube_api fields
//   are ever refreshed, cleared or replaced.
// - A lead is refreshed when its last good refresh (yt_refreshed_at) is
//   older than YT_REFRESH_AFTER_DAYS, or never refreshed, or a not-found
//   streak is running (checked once a Karachi day until it clears or
//   recovers).
// - No good refresh for YT_FAILING_AFTER_DAYS: urgent briefing line
//   "YouTube refresh failing: check key / quota".
// - A youtube_api field fetched YT_CLEAR_AFTER_DAYS ago or more is cleared
//   (never the lead, never a typed field). The channel URL / example video
//   URL stay so the next good refresh fills the fields again.
// - Everything is cleared after YT_NOT_FOUND_DAYS_TO_CLEAR separate days of
//   "channel / video not found". Quota, key, network and timeout errors
//   never count.
// - Only raw values are stored. Median views, views-to-subscribers and
//   engagement are calculated when read (ytMetrics(), and the SQL view
//   outreach_creators_v for sorting).

export const YT_REFRESH_AFTER_DAYS = 14
export const YT_FAILING_AFTER_DAYS = 25
export const YT_CLEAR_AFTER_DAYS = 30
export const YT_NOT_FOUND_DAYS_TO_CLEAR = 3
export const YT_RECENT_VIDEOS = 15 // uploads fetched per channel
export const YT_LONG_VIDEO_MIN_SECONDS = 181 // Shorts run up to 3 minutes
export const YT_QUOTA_PER_RUN = 2000 // units; YouTube's default daily quota is 10,000
export const YT_QUOTA_PER_DAY = 2000 // all runs of a Karachi day together (hourly refresh, daily job, dry runs)
export const YT_QUOTA_MIN_TO_START = 10 // a creator costs about 4 units: below this a run doesn't start
export const YT_HOURLY_TIME_MS = 40_000 // hourly refresh: inside the route's 60 s
export const YT_MAX_LEADS_PER_RUN = 300
export const RETENTION_MAX_CLEAR = 1000 // YouTube API field clears per run: oldest first, never a pause (they refill on the next refresh)
export const RETENTION_MAX_DELETE = 100
export const RETENTION_DUE_SOON_DAYS = 30 // briefing + retention_due=1: leads reaching 12 months within this many days

const DAY_MS = 24 * 60 * 60 * 1000

// Stored score fields: never written from API data any more (the spec's
// "no stored scores from API data"). A value a person typed stays.
export const YT_SCORE_COLUMNS = ['avg_views', 'engagement_pct'] as const
export const YT_SCORE_EXTRA_KEYS = [
  'views_to_subs_pct', 'avg_views_last10', 'uploads_last_30_days', 'days_since_last_upload', 'recent_video_titles',
] as const

// Fields the YouTube finder fills from the API (lists creators_new /
// creators_review and sponsor), tagged youtube_api on import. Mirrors
// outreach_youtube_source_fields() in SQL: change both.
export const YOUTUBE_SOURCE_FIELDS = {
  creator: [
    'name', 'profile_url', 'country', 'subscribers', 'avg_views', 'engagement_pct', 'does_sponsorships', 'sponsor_brands',
    'extra.views_to_subs_pct', 'extra.recent_video_titles', 'extra.uploads_last_30_days', 'extra.days_since_last_upload',
    'extra.avg_views_last10',
  ],
  brand: [
    'why_them', 'extra.creators', 'extra.creators_count', 'extra.example_video_url', 'extra.example_video_title',
    'extra.evidence', 'extra.sponsor_link',
  ],
} as const

// {field: {src: youtube_api, at}} for each YouTube field the row has a value
// for: what an import from the finder's lists gets. Mirrors
// outreach_tag_youtube_fields() in SQL.
export function tagYouTubeFields(leadType: 'creator' | 'brand', row: Record<string, unknown>, at: string): FieldSources {
  const extra = row.extra && typeof row.extra === 'object' ? (row.extra as Record<string, unknown>) : {}
  const has = (v: unknown) => v !== null && v !== undefined && v !== ''
  const out: FieldSources = {}
  for (const f of YOUTUBE_SOURCE_FIELDS[leadType]) {
    if (!(f.startsWith('extra.') ? has(extra[f.slice(6)]) : has(row[f]))) {continue}
    // The finder writes the channel's own country as an ISO code; "Unknown
    // (searched USA)" and the like are the search region: web.
    if (leadType === 'creator' && f === 'country' && !/^[A-Z]{2}$/.test(String(row.country))) {continue}
    out[f] = { src: 'youtube_api', at }
  }
  return out
}

// What a good refresh fetches again (their "at" moves forward). The rest of
// the youtube_api fields are never re-fetched and clear at 30 days.
export const YT_REFETCHED_FIELDS = {
  creator: ['name', 'profile_url', 'subscribers', 'country', 'does_sponsorships'],
  brand: ['extra.example_video_url', 'extra.example_video_title'],
} as const

// Kept by the 30-day clear: the next good refresh needs them. Cleared only
// by the not-found rule.
export const YT_IDENTIFIER_FIELDS = ['profile_url', 'extra.example_video_url'] as const

export type FieldSource = 'youtube_api' | 'web' | 'manual'
export type FieldSources = Record<string, { src?: string; at?: string | null } | undefined>

// The source of each field with a value: typed → manual, tagged → youtube_api,
// else web.
export function resolveFieldSources(
  row: Record<string, unknown>, sources: FieldSources | null | undefined, typed: readonly string[],
): Record<string, FieldSource> {
  const out: Record<string, FieldSource> = {}
  const has = (v: unknown) => v !== null && v !== undefined && v !== ''
  const fields = Object.keys(row).filter((k) => !SOURCE_SKIP.has(k) && k !== 'extra' && has(row[k]))
  const extra = row.extra && typeof row.extra === 'object' ? (row.extra as Record<string, unknown>) : {}
  fields.push(...Object.keys(extra).filter((k) => has(extra[k])).map((k) => `extra.${k}`))
  for (const f of fields) {
    out[f] = typed.includes(f) ? 'manual' : sources?.[f]?.src === 'youtube_api' ? 'youtube_api' : 'web'
  }
  return out
}
const SOURCE_SKIP = new Set([
  'lead_id', 'status', 'owner_user_id', 'assigned_at', 'assigned_by', 'created_at', 'updated_at', 'created_by', 'deleted_at',
  'deleted_by', 'last_activity_at', 'field_sources', 'extra_text', 'email_norm', 'profile_url_norm', 'domain_norm',
  'yt_fetched_at', 'yt_cleared_at', 'yt_refreshed_at', 'list', 'source',
])

// The 30-day clear for one lead, mirrored from outreach_yt_clear_fields():
// youtube_api fields fetched before the cutoff (the later of "at" and the
// day the rules started), never typed, never the identifiers.
export function ytFieldsToClear(
  sources: FieldSources | null | undefined, typed: readonly string[], now: Date = new Date(), rulesStart: Date | null = null,
): string[] {
  const cutoff = now.getTime() - YT_CLEAR_AFTER_DAYS * DAY_MS
  const start = rulesStart?.getTime() ?? -Infinity
  return Object.entries(sources ?? {})
    .filter(([k, v]) => {
      if (v?.src !== 'youtube_api' || (YT_IDENTIFIER_FIELDS as readonly string[]).includes(k) || typed.includes(k)) {return false}
      const at = v.at ? Date.parse(v.at) : -Infinity
      return Math.max(Number.isFinite(at) ? at : -Infinity, start) < cutoff
    })
    .map(([k]) => k)
    .sort()
}

// "YouTube refresh failing": no good refresh for YT_FAILING_AFTER_DAYS. Data
// already in the CRM when the rules started counts from that day. null when
// nothing can be failing yet.
export function ytFailingCutoff(now: Date = new Date(), rulesStart: Date | null = null): Date | null {
  const cutoff = new Date(now.getTime() - YT_FAILING_AFTER_DAYS * DAY_MS)
  return rulesStart && rulesStart > cutoff ? null : cutoff
}

// A sponsor mention in a video description: does_sponsorships is re-derived
// from the refreshed videos (this, or YouTube's own paid-promotion flag).
const SPONSOR_PATTERNS = [
  /\bsponsored by\b/i, /\bthis video is sponsored\b/i, /\bfor sponsoring (this|today'?s) video\b/i,
  /\bpaid promotion\b/i, /\bpaid partnership\b/i, /#sponsored\b/i,
]
export function hasSponsorSignal(description: string | null | undefined): boolean {
  return !!description && SPONSOR_PATTERNS.some((p) => p.test(description))
}

export type YtTarget =
  | { kind: 'id'; value: string }
  | { kind: 'handle'; value: string }
  | { kind: 'user'; value: string }

// The channel a profile URL points to. /c/<custom> URLs can only be resolved
// by search (100 quota units), so they return null: never refreshed, never
// cleared, hidden after 30 days and listed in the briefing.
export function parseYouTubeChannel(url: string | null | undefined): YtTarget | null {
  if (!url) {return null}
  let u: URL
  try {
    u = new URL(/^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`)
  } catch {
    return null
  }
  const host = u.hostname.toLowerCase().replace(/^(www\.|m\.)/, '')
  if (host !== 'youtube.com') {return null}
  const parts = u.pathname.split('/').filter(Boolean)
  if (parts.length === 0) {return null}
  const first = decodeURIComponent(parts[0])
  if (first.startsWith('@') && first.length > 1) {return { kind: 'handle', value: first }}
  if (first === 'channel' && parts[1] && /^UC[\w-]{22}$/.test(parts[1])) {return { kind: 'id', value: parts[1] }}
  if (first === 'user' && parts[1]) {return { kind: 'user', value: decodeURIComponent(parts[1]) }}
  return null
}

export function parseYouTubeVideoId(url: string | null | undefined): string | null {
  if (!url) {return null}
  let u: URL
  try {
    u = new URL(/^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`)
  } catch {
    return null
  }
  const host = u.hostname.toLowerCase().replace(/^(www\.|m\.)/, '')
  let id: string | null = null
  if (host === 'youtu.be') {id = u.pathname.split('/').filter(Boolean)[0] ?? null}
  else if (host === 'youtube.com') {
    const parts = u.pathname.split('/').filter(Boolean)
    if (parts[0] === 'watch') {id = u.searchParams.get('v')}
    else if (['shorts', 'live', 'embed'].includes(parts[0] ?? '')) {id = parts[1] ?? null}
  }
  return id && /^[\w-]{11}$/.test(id) ? id : null
}

// ISO 8601 duration (PT1H2M3S) → seconds. null when it doesn't parse.
export function parseIsoDuration(s: string | null | undefined): number | null {
  if (!s) {return null}
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(s)
  if (!m) {return null}
  const [, d, h, min, sec] = m
  return (Number(d ?? 0) * 86400) + (Number(h ?? 0) * 3600) + (Number(min ?? 0) * 60) + Number(sec ?? 0)
}

// What the refresh stores per video: raw API values only.
export interface YtVideo {
  id: string
  title: string
  published_at: string
  duration_s: number | null
  views: number | null
  likes: number | null
  comments: number | null
  paid_promotion?: boolean | null // YouTube's paidProductPlacementDetails flag
}

export interface YtChannelRaw {
  channel_id: string
  title: string
  country: string | null
  subscribers: number | null // null when the channel hides it
  views: number | null
  video_count: number | null
  videos: YtVideo[]
  fetched_at: string
}

export interface YtMetrics {
  median_views_last10: number | null
  avg_views_last10: number | null
  views_to_subs_pct: number | null
  engagement_pct: number | null
  uploads_last_30_days: number
  days_since_last_upload: number | null
  long_videos: number
}

function median(values: number[]): number | null {
  if (values.length === 0) {return null}
  const s = [...values].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2)
}

const round1 = (n: number) => Math.round(n * 10) / 10

// Calculated when read, never stored. Last 10 long videos (Shorts left out;
// a video with no duration counts as long).
export function ytMetrics(raw: Pick<YtChannelRaw, 'videos' | 'subscribers'> | null | undefined, now: Date = new Date()): YtMetrics | null {
  if (!raw || !Array.isArray(raw.videos)) {return null}
  const videos = [...raw.videos].sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at))
  const long = videos.filter((v) => v.duration_s === null || v.duration_s >= YT_LONG_VIDEO_MIN_SECONDS).slice(0, 10)
  const views = long.map((v) => v.views).filter((n): n is number => typeof n === 'number')
  const med = median(views)
  const avg = views.length ? Math.round(views.reduce((a, b) => a + b, 0) / views.length) : null
  const engaged = long.filter((v) => typeof v.views === 'number' && v.views > 0 && (typeof v.likes === 'number' || typeof v.comments === 'number'))
  const engViews = engaged.reduce((a, v) => a + (v.views ?? 0), 0)
  const engActs = engaged.reduce((a, v) => a + (v.likes ?? 0) + (v.comments ?? 0), 0)
  const latest = videos[0] ? Date.parse(videos[0].published_at) : NaN
  return {
    median_views_last10: med,
    avg_views_last10: avg,
    views_to_subs_pct: med !== null && raw.subscribers ? round1((med / raw.subscribers) * 100) : null,
    engagement_pct: engViews > 0 ? round1((engActs / engViews) * 100) : null,
    uploads_last_30_days: videos.filter((v) => now.getTime() - Date.parse(v.published_at) <= 30 * DAY_MS).length,
    days_since_last_upload: Number.isFinite(latest) ? Math.max(0, Math.floor((now.getTime() - latest) / DAY_MS)) : null,
    long_videos: long.length,
  }
}

// YouTube answers a failed call with { error: { code, errors: [{ reason }] } }.
// 'quota' and 'key' stop the whole run (nothing else will work today);
// 'error' skips the batch. None of them ever counts as "not found".
export type YtErrorKind = 'quota' | 'key' | 'error'
export function classifyYouTubeError(status: number, reason: string | null | undefined): YtErrorKind {
  const r = (reason ?? '').toLowerCase()
  if (['quotaexceeded', 'dailylimitexceeded', 'ratelimitexceeded', 'userratelimitexceeded'].includes(r)) {return 'quota'}
  if (['keyinvalid', 'keyexpired', 'accessnotconfigured', 'ipreferblocked'].includes(r)) {return 'key'}
  if (status === 400 && r === 'badrequest') {return 'key'}
  return 'error'
}

// The channel's country from the API, stored as the ISO code ("US"), like
// every country in the CRM (screens show the name, countryName() in
// database.ts). Anything that is not a two-letter code is dropped.
export function countryFromCode(code: string | null | undefined): string | null {
  if (!code) {return null}
  const c = code.trim().toUpperCase()
  return /^[A-Z]{2}$/.test(c) ? c : null
}

export function daysSince(iso: string | null | undefined, now: Date = new Date()): number | null {
  if (!iso) {return null}
  const t = Date.parse(iso)
  return Number.isFinite(t) ? (now.getTime() - t) / DAY_MS : null
}

export function ytRefreshCutoff(now: Date = new Date()): Date {
  return new Date(now.getTime() - YT_REFRESH_AFTER_DAYS * DAY_MS)
}

// The refresh state of one lead, as the due rule reads it.
export interface YtDueState {
  target_id: string | null
  last_ok_at: string | null
  last_checked_on: string | null
  not_found_days: number
  last_error: string | null
  cleared_reason: string | null
}

// The error a brand gets when its extra.example_video_url is empty or not a
// video link: nothing to look up.
export const YT_NOTHING_TO_LOOK_UP = 'no_example_video'

// A brand recorded as "nothing to look up" whose link still gives no video
// id. It stays out of the due list until its example video link is added or
// changed to a video, and out of "YouTube refresh failing" (the briefing
// lists it under "can't check"). Its YouTube API fields still clear at 30
// days (outreach_retention() reads field_sources only).
export function ytNothingToLookUp(leadType: 'creator' | 'brand', url: string | null | undefined, state: YtDueState | null | undefined): boolean {
  return leadType === 'brand' && state?.last_error === YT_NOTHING_TO_LOOK_UP && !state.target_id && !parseYouTubeVideoId(url)
}

// Due today: never refreshed, a not-found streak or an error to retry, or the
// last good refresh older than YT_REFRESH_AFTER_DAYS. Checked once a Karachi
// day ("separate days"). A lead cleared after 3 not-found days is not
// checked again, nor a brand with nothing to look up.
export function ytIsDue(
  c: { lead_type: 'creator' | 'brand'; url: string | null; yt_refreshed_at: string; state?: YtDueState | null },
  now: Date = new Date(),
): boolean {
  const s = c.state
  if (s?.last_checked_on === karachiDay(now) || s?.cleared_reason === 'not_found') {return false}
  if (ytNothingToLookUp(c.lead_type, c.url, s)) {return false}
  return !s?.last_ok_at || s.not_found_days > 0 || !!s.last_error || Date.parse(c.yt_refreshed_at) < ytRefreshCutoff(now).getTime()
}

// Rows the stored-score rule strips from a YouTube finder import before it is
// written (lists creators_new / creators_review): the raw counts stay.
export function stripStoredScores<T extends Record<string, unknown>>(row: T): T {
  const out: Record<string, unknown> = { ...row }
  for (const f of YT_SCORE_COLUMNS) {delete out[f]}
  if (out.extra && typeof out.extra === 'object') {
    const extra = { ...(out.extra as Record<string, unknown>) }
    for (const k of YT_SCORE_EXTRA_KEYS) {if (k !== 'recent_video_titles') {delete extra[k]}}
    out.extra = extra
  }
  return out as T
}

// The Karachi day (YYYY-MM-DD) for the not-found streak: "separate days"
// are Karachi days, like every other "today" in the CRM.
export function karachiDay(now: Date = new Date()): string {
  return new Date(now.getTime() + 5 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

// Karachi midnight of the day `now` falls in, as a UTC instant.
export function karachiDayStartUtc(now: Date = new Date()): Date {
  return new Date(`${karachiDay(now)}T00:00:00+05:00`)
}

// Units this run may spend: the per-run cap, never past the daily cap.
export function ytRunBudget(usedToday: number, perRun: number = YT_QUOTA_PER_RUN): number {
  return Math.max(0, Math.min(perRun, YT_QUOTA_PER_DAY - Math.max(0, usedToday)))
}

// Hours of hourly runs and days to refresh `due` leads at the measured
// cost per lead and leads per run (the summary's own numbers).
export function ytRefreshEta(due: number, unitsPerLead: number, leadsPerRun: number): { runs: number; days: number } {
  if (due <= 0) {return { runs: 0, days: 0 }}
  const perDayByQuota = Math.max(1, Math.floor(YT_QUOTA_PER_DAY / Math.max(0.1, unitsPerLead)))
  const perDayByTime = Math.max(1, leadsPerRun) * 24
  return { runs: Math.ceil(due / Math.max(1, leadsPerRun)), days: Math.ceil(due / Math.min(perDayByQuota, perDayByTime)) }
}
