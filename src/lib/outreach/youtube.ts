// YouTube refresh and retention rules: pure functions, no imports, so
// scripts/outreach-check.mjs tests them directly. The network calls live in
// youtube-api.ts, the writes in outreach_yt_apply() / outreach_retention()
// (supabase/outreach_youtube_refresh_migration.sql). Change both together.
//
// Rules (the "Safety rules for retention"):
// - A lead's YouTube data is refreshed when its last good fetch is older
//   than YT_REFRESH_AFTER_DAYS, or never refreshed, or a not-found streak is
//   running (checked once a Karachi day until it clears or recovers).
// - Fields are cleared ONLY after YT_NOT_FOUND_DAYS_TO_CLEAR separate days
//   of "channel / video not found". Quota, key, network and timeout errors
//   never count.
// - No good refresh for YT_HIDE_AFTER_DAYS: the fields are hidden on screen,
//   not cleared.
// - Only raw values are stored. Median views, views-to-subscribers and
//   engagement are calculated here when read (ytMetrics()).

export const YT_REFRESH_AFTER_DAYS = 14
export const YT_HIDE_AFTER_DAYS = 30
export const YT_NOT_FOUND_DAYS_TO_CLEAR = 3
export const YT_RECENT_VIDEOS = 15 // uploads fetched per channel
export const YT_LONG_VIDEO_MIN_SECONDS = 181 // Shorts run up to 3 minutes
export const YT_QUOTA_PER_RUN = 2000 // units; YouTube's default daily quota is 10,000
export const YT_MAX_LEADS_PER_RUN = 300
export const RETENTION_MAX_CLEAR = 25
export const RETENTION_MAX_DELETE = 100
export const RETENTION_DUE_SOON_DAYS = 30 // briefing + retention_due=1: leads reaching 12 months within this many days

const DAY_MS = 24 * 60 * 60 * 1000

// Stored score fields: never written from API data any more (the spec's
// "no stored scores from API data"). A value a person typed stays.
export const YT_SCORE_COLUMNS = ['avg_views', 'engagement_pct'] as const
export const YT_SCORE_EXTRA_KEYS = [
  'views_to_subs_pct', 'avg_views_last10', 'uploads_last_30_days', 'days_since_last_upload', 'recent_video_titles',
] as const

// Fields hidden on screen once the data is stale (YT_HIDE_AFTER_DAYS without
// a good refresh). Name and profile link stay so the lead can still be worked.
export const YT_HIDDEN_FIELDS = {
  creator: ['country', 'subscribers', 'avg_views', 'engagement_pct', 'does_sponsorships', 'sponsor_brands'],
  brand: ['why_them'],
} as const
export const YT_HIDDEN_EXTRA_KEYS = {
  creator: ['views_to_subs_pct', 'recent_video_titles', 'uploads_last_30_days', 'days_since_last_upload', 'avg_views_last10'],
  brand: ['creators', 'creators_count', 'example_video_title', 'evidence', 'sponsor_link'],
} as const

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

// ISO country code from the API → the CRM's country name (COUNTRIES in
// src/utils/constants.ts); other codes are kept as the code.
const COUNTRY_NAMES: Record<string, string> = {
  US: 'United States', CA: 'Canada', GB: 'United Kingdom', AU: 'Australia', DE: 'Germany',
  NL: 'Netherlands', IN: 'India', PK: 'Pakistan', SG: 'Singapore',
}
export function countryFromCode(code: string | null | undefined): string | null {
  if (!code) {return null}
  const c = code.trim().toUpperCase()
  return COUNTRY_NAMES[c] ?? (/^[A-Z]{2}$/.test(c) ? c : null)
}

export function daysSince(iso: string | null | undefined, now: Date = new Date()): number | null {
  if (!iso) {return null}
  const t = Date.parse(iso)
  return Number.isFinite(t) ? (now.getTime() - t) / DAY_MS : null
}

// Stale = YouTube data still there (not cleared) and no good fetch for
// YT_HIDE_AFTER_DAYS.
export function isYouTubeStale(row: { yt_fetched_at?: string | null; yt_cleared_at?: string | null }, now: Date = new Date()): boolean {
  if (row.yt_cleared_at || !row.yt_fetched_at) {return false}
  const d = daysSince(row.yt_fetched_at, now)
  return d !== null && d > YT_HIDE_AFTER_DAYS
}

export function ytHideCutoff(now: Date = new Date()): Date {
  return new Date(now.getTime() - YT_HIDE_AFTER_DAYS * DAY_MS)
}

export function ytRefreshCutoff(now: Date = new Date()): Date {
  return new Date(now.getTime() - YT_REFRESH_AFTER_DAYS * DAY_MS)
}

// A copy of the row with stale YouTube fields blanked and yt_hidden = true.
// Display only: the database keeps the values.
export function hideStaleYouTube<T extends { yt_fetched_at?: string | null; yt_cleared_at?: string | null; extra?: Record<string, unknown> | null }>(
  row: T, leadType: 'creator' | 'brand', now: Date = new Date(),
): T & { yt_hidden?: boolean } {
  if (!isYouTubeStale(row, now)) {return row}
  const out: Record<string, unknown> = { ...row, yt_hidden: true }
  for (const f of YT_HIDDEN_FIELDS[leadType]) {if (f in out) {out[f] = null}}
  if (row.extra && typeof row.extra === 'object') {
    const extra = { ...row.extra }
    for (const k of YT_HIDDEN_EXTRA_KEYS[leadType]) {delete extra[k]}
    out.extra = extra
  }
  return out as T & { yt_hidden?: boolean }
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
