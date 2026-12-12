import {
  classifyYouTubeError, parseIsoDuration, YT_RECENT_VIDEOS,
  type YtChannelRaw, type YtErrorKind, type YtTarget, type YtVideo,
} from '@/lib/outreach/youtube'

// YouTube Data API v3 calls for the daily refresh. Read-only, API key only
// (YOUTUBE_API_KEY), no OAuth. Every call costs 1 quota unit (channels.list,
// playlistItems.list, videos.list); the run stops at its unit budget.
// Never reads contact details: only channel title, country, counts and
// video titles / counts / dates / durations / paid-promotion flag. Video
// descriptions are read for a sponsor mention (does_sponsorships) and never
// stored.

const API = 'https://www.googleapis.com/youtube/v3'
const TIMEOUT_MS = 10_000

// Stops the whole run: quota gone, key bad, budget or time used up.
export class YtStop extends Error {
  constructor(public kind: 'quota' | 'key' | 'budget' | 'time', message: string) {
    super(message)
  }
}

export interface YtCtx {
  key: string
  units: number
  budget: number
  deadline: number // Date.now() limit
}

type CallResult = { ok: true; json: Record<string, unknown> } | { ok: false; kind: YtErrorKind; status: number; reason: string }

async function call(ctx: YtCtx, path: string, params: Record<string, string>): Promise<CallResult> {
  if (Date.now() > ctx.deadline) {throw new YtStop('time', 'time budget used')}
  if (ctx.units + 1 > ctx.budget) {throw new YtStop('budget', `quota budget of ${ctx.budget} units used`)}
  ctx.units += 1
  const url = `${API}/${path}?${new URLSearchParams({ ...params, key: ctx.key })}`
  let res: Response
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), cache: 'no-store' })
  } catch (err) {
    return { ok: false, kind: 'error', status: 0, reason: err instanceof Error && err.name === 'TimeoutError' ? 'timeout' : 'network' }
  }
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (res.ok) {return { ok: true, json }}
  const errObj = (json.error ?? {}) as { errors?: { reason?: string }[] }
  const reason = errObj.errors?.[0]?.reason ?? `http_${res.status}`
  const kind = classifyYouTubeError(res.status, reason)
  if (kind === 'quota') {throw new YtStop('quota', `YouTube quota: ${reason}`)}
  if (kind === 'key') {throw new YtStop('key', `YouTube API key: ${reason}`)}
  return { ok: false, kind, status: res.status, reason }
}

const num = (v: unknown): number | null => (typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : typeof v === 'number' ? v : null)

interface ApiChannel {
  id: string
  snippet?: { title?: string; country?: string }
  statistics?: { subscriberCount?: string; hiddenSubscriberCount?: boolean; viewCount?: string; videoCount?: string }
  contentDetails?: { relatedPlaylists?: { uploads?: string } }
}

export type ChannelLookup =
  | { result: 'found'; channel: ApiChannel }
  | { result: 'not_found' }
  | { result: 'error'; reason: string }

const CHANNEL_PARTS = 'snippet,statistics,contentDetails'

// Channel ids in batches of 50; handles and usernames one call each.
export async function lookupChannels(ctx: YtCtx, targets: Map<string, YtTarget>): Promise<Map<string, ChannelLookup>> {
  const out = new Map<string, ChannelLookup>()
  const byId = [...targets.entries()].filter(([, t]) => t.kind === 'id')
  for (let i = 0; i < byId.length; i += 50) {
    const chunk = byId.slice(i, i + 50)
    const r = await call(ctx, 'channels', { part: CHANNEL_PARTS, id: chunk.map(([, t]) => t.value).join(','), maxResults: '50' })
    if (!r.ok) {
      for (const [lead] of chunk) {out.set(lead, { result: 'error', reason: r.reason })}
      continue
    }
    const found = new Map(((r.json.items ?? []) as ApiChannel[]).map((c) => [c.id, c]))
    for (const [lead, t] of chunk) {
      const c = found.get(t.value)
      out.set(lead, c ? { result: 'found', channel: c } : { result: 'not_found' })
    }
  }
  for (const [lead, t] of targets) {
    if (t.kind === 'id') {continue}
    const r = await call(ctx, 'channels', { part: CHANNEL_PARTS, [t.kind === 'handle' ? 'forHandle' : 'forUsername']: t.value })
    if (!r.ok) {out.set(lead, { result: 'error', reason: r.reason }); continue}
    const c = ((r.json.items ?? []) as ApiChannel[])[0]
    out.set(lead, c ? { result: 'found', channel: c } : { result: 'not_found' })
  }
  return out
}

interface ApiVideo {
  id: string
  snippet?: { title?: string; description?: string; publishedAt?: string; channelTitle?: string; channelId?: string }
  statistics?: { viewCount?: string; likeCount?: string; commentCount?: string }
  contentDetails?: { duration?: string }
  paidProductPlacementDetails?: { hasPaidProductPlacement?: boolean }
}

// The latest uploads of a channel: playlist ids first, then one videos.list
// call per 50 ids. An uploads playlist that doesn't exist (no uploads) gives
// no videos; it is never a "not found" for the channel.
export async function recentUploads(ctx: YtCtx, uploadsPlaylist: string | undefined): Promise<{ ok: true; ids: string[] } | { ok: false; reason: string }> {
  if (!uploadsPlaylist) {return { ok: true, ids: [] }}
  const r = await call(ctx, 'playlistItems', { part: 'contentDetails', playlistId: uploadsPlaylist, maxResults: String(YT_RECENT_VIDEOS) })
  if (!r.ok) {return r.status === 404 ? { ok: true, ids: [] } : { ok: false, reason: r.reason }}
  const items = (r.json.items ?? []) as { contentDetails?: { videoId?: string } }[]
  return { ok: true, ids: items.map((i) => i.contentDetails?.videoId).filter((v): v is string => !!v) }
}

export async function lookupVideos(ctx: YtCtx, ids: string[]): Promise<{ videos: Map<string, ApiVideo>; failed: Set<string> }> {
  const videos = new Map<string, ApiVideo>()
  const failed = new Set<string>()
  const unique = [...new Set(ids)]
  for (let i = 0; i < unique.length; i += 50) {
    const chunk = unique.slice(i, i + 50)
    const r = await call(ctx, 'videos', { part: 'snippet,statistics,contentDetails,paidProductPlacementDetails', id: chunk.join(','), maxResults: '50' })
    if (!r.ok) {chunk.forEach((id) => failed.add(id)); continue}
    for (const v of (r.json.items ?? []) as ApiVideo[]) {videos.set(v.id, v)}
  }
  return { videos, failed }
}

export function toVideo(v: ApiVideo): YtVideo {
  return {
    id: v.id,
    title: v.snippet?.title ?? '',
    published_at: v.snippet?.publishedAt ?? '',
    duration_s: parseIsoDuration(v.contentDetails?.duration),
    views: num(v.statistics?.viewCount),
    likes: num(v.statistics?.likeCount),
    comments: num(v.statistics?.commentCount),
    paid_promotion: typeof v.paidProductPlacementDetails?.hasPaidProductPlacement === 'boolean' ? v.paidProductPlacementDetails.hasPaidProductPlacement : null,
  }
}

export function toChannelRaw(c: ApiChannel, videos: YtVideo[]): YtChannelRaw {
  return {
    channel_id: c.id,
    title: c.snippet?.title ?? '',
    country: c.snippet?.country ?? null,
    subscribers: c.statistics?.hiddenSubscriberCount ? null : num(c.statistics?.subscriberCount),
    views: num(c.statistics?.viewCount),
    video_count: num(c.statistics?.videoCount),
    videos,
    fetched_at: new Date().toISOString(),
  }
}

export type { ApiChannel, ApiVideo }
