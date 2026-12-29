// Agent 1 (posting), v1 = drafts only. The pure rules the app (the posts
// routes, the admin screens), the runner (agents/posting, the image copies
// this file and the two SEO files it imports) and scripts/posting-check.mjs
// share: channels and slots, the week plan, the queue room, the writing
// checks, the pricing check and the "approved to name" rule.
//
// Nothing here posts anything: a person copies an approved draft to
// LinkedIn and marks it posted with the URL.

import { bannedFound, SITE_BANNED_WORDS } from '../seo/values.ts'
import { pricingDrift } from '../seo/technical.ts'

// ── Channels, tracks, slots ─────────────────────────────────────────────────

export const POST_CHANNELS = ['linkedin_personal', 'linkedin_company'] as const
export type PostChannel = (typeof POST_CHANNELS)[number]

export const CHANNEL_LABELS: Record<PostChannel, string> = {
  linkedin_personal: 'LinkedIn (Faizan)',
  linkedin_company: 'LinkedIn (Infoishai page)',
}

export const POST_TRACKS = ['regular', 'product_hunt'] as const
export type PostTrack = (typeof POST_TRACKS)[number]

export const REGULAR_SLOTS = ['build_in_public', 'lesson', 'how_to', 'opinion', 'product_update', 'tip', 'tip_2'] as const
export const PH_SLOTS = ['ph_teaser_1', 'ph_teaser_2', 'ph_launching', 'ph_launch_day', 'ph_launch_day_company', 'ph_thanks'] as const
export type RegularSlot = (typeof REGULAR_SLOTS)[number]
export type PhSlot = (typeof PH_SLOTS)[number]
export type PostSlot = RegularSlot | PhSlot

export const SLOT_LABELS: Record<PostSlot, string> = {
  build_in_public: 'Build in public',
  lesson: 'Lesson from running creator campaigns',
  how_to: 'How-to for brands or creators',
  opinion: 'Opinion or news take',
  product_update: 'Product update',
  tip: 'Creator or brand tip',
  tip_2: 'Creator or brand tip (no product update this week)',
  ph_teaser_1: 'Product Hunt teaser',
  ph_teaser_2: 'Product Hunt teaser (company)',
  ph_launching: 'What we are launching',
  ph_launch_day: 'Launch day',
  ph_launch_day_company: 'Launch day (company)',
  ph_thanks: 'Thank you',
}

export const QUEUE_CAP_POST_DRAFTS = 6
export const PH_WINDOW_DAYS_BEFORE = 14
// Personal LinkedIn 3-4 a week, company page 2 a week (Faizan, 2026-12-29).
export const WEEKLY_TARGET: Record<PostChannel, number> = { linkedin_personal: 4, linkedin_company: 2 }

interface SlotSpec { slot: PostSlot; channel: PostChannel; track: PostTrack; day: number; time: string }

// day = 0 (Monday) .. 6 (Sunday) of the planned week; time = HH:MM Karachi.
// 18:00 PKT is 13:00 in London and 08:00 in New York, when the US / UK
// audience is reading.
const REGULAR_PLAN: readonly SlotSpec[] = [
  { slot: 'build_in_public', channel: 'linkedin_personal', track: 'regular', day: 0, time: '18:00' },
  { slot: 'lesson', channel: 'linkedin_personal', track: 'regular', day: 2, time: '18:00' },
  { slot: 'how_to', channel: 'linkedin_personal', track: 'regular', day: 3, time: '18:00' },
  { slot: 'opinion', channel: 'linkedin_personal', track: 'regular', day: 4, time: '18:00' },
  { slot: 'product_update', channel: 'linkedin_company', track: 'regular', day: 1, time: '19:00' },
  { slot: 'tip', channel: 'linkedin_company', track: 'regular', day: 4, time: '19:00' },
]

// Days from the launch date. Product Hunt days start at 00:01 Pacific
// (13:01 PKT), so launch-day posts go out after that.
const PH_PLAN: readonly (Omit<SlotSpec, 'day'> & { offset: number })[] = [
  { slot: 'ph_teaser_1', channel: 'linkedin_personal', track: 'product_hunt', offset: -12, time: '18:00' },
  { slot: 'ph_teaser_2', channel: 'linkedin_company', track: 'product_hunt', offset: -6, time: '19:00' },
  { slot: 'ph_launching', channel: 'linkedin_personal', track: 'product_hunt', offset: -2, time: '18:00' },
  { slot: 'ph_launch_day', channel: 'linkedin_personal', track: 'product_hunt', offset: 0, time: '14:00' },
  { slot: 'ph_launch_day_company', channel: 'linkedin_company', track: 'product_hunt', offset: 0, time: '14:30' },
  { slot: 'ph_thanks', channel: 'linkedin_personal', track: 'product_hunt', offset: 1, time: '18:00' },
]

// In a week with Product Hunt posts, these regular slots give way first, so
// a channel never goes over its weekly count.
const GIVE_WAY: Record<PostChannel, RegularSlot[]> = {
  linkedin_personal: ['opinion', 'how_to', 'lesson', 'build_in_public'],
  linkedin_company: ['tip', 'tip_2', 'product_update'],
}

// ── Dates (Asia/Karachi, UTC+5, no DST) ─────────────────────────────────────

const KARACHI_OFFSET_MS = 5 * 3600_000
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export function isIsoDate(s: unknown): s is string {
  if (typeof s !== 'string' || !DATE_RE.test(s)) {return false}
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

export function karachiDate(now: Date): string {
  return new Date(now.getTime() + KARACHI_OFFSET_MS).toISOString().slice(0, 10)
}

/** Monday of the Karachi week holding `date` (YYYY-MM-DD). */
export function mondayOf(date: string): string {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay() // 0 = Sunday
  return addDays(date, -((dow + 6) % 7))
}

export function isMonday(date: string): boolean {
  return isIsoDate(date) && new Date(`${date}T00:00:00Z`).getUTCDay() === 1
}

/** The week the Sunday run drafts: the Monday after today (Karachi). */
export function nextWeekOf(now: Date): string {
  return addDays(mondayOf(karachiDate(now)), 7)
}

/** The week whose notes the run reads: the current Karachi week. */
export function currentWeekOf(now: Date): string {
  return mondayOf(karachiDate(now))
}

/** ISO timestamp with the Karachi offset, e.g. 2027-01-04T18:00:00+05:00. */
export function karachiAt(date: string, time: string): string {
  return `${date}T${time}:00+05:00`
}

export function daysBetween(a: string, b: string): number {
  return Math.round((new Date(`${b}T00:00:00Z`).getTime() - new Date(`${a}T00:00:00Z`).getTime()) / 86_400_000)
}

// ── The week plan ───────────────────────────────────────────────────────────

export interface PlannedSlot {
  slot: PostSlot
  channel: PostChannel
  track: PostTrack
  date: string
  suggested_at: string
}

export interface PlanInput {
  weekOf: string // Monday
  launchDate: string | null // posting_launch_date, empty = no Product Hunt track
  hasOpinionTopic: boolean // the notes give a topic for the opinion post
  hasPublicShipped: boolean // a feature ticked public and not used yet
}

/** True while `date` falls in the Product Hunt window (14 days before to the day after launch). */
export function inLaunchWindow(date: string, launchDate: string | null): boolean {
  if (!launchDate || !isIsoDate(launchDate)) {return false}
  const d = daysBetween(launchDate, date)
  return d >= -PH_WINDOW_DAYS_BEFORE && d <= 1
}

/**
 * Every slot of the week, in priority order (Product Hunt, then personal,
 * then company). The opinion post needs a topic in the notes, else it is
 * left out; with no public feature shipped (ticked and not used yet) the
 * company product update becomes a second tip (tip_2) on its day.
 */
export function planWeek(input: PlanInput): PlannedSlot[] {
  const { weekOf } = input
  const at = (date: string, time: string) => karachiAt(date, time)
  const ph: PlannedSlot[] = []
  if (input.launchDate && isIsoDate(input.launchDate)) {
    for (const p of PH_PLAN) {
      const date = addDays(input.launchDate, p.offset)
      const d = daysBetween(weekOf, date)
      if (d >= 0 && d <= 6) {ph.push({ slot: p.slot, channel: p.channel, track: p.track, date, suggested_at: at(date, p.time) })}
    }
  }
  const regular: PlannedSlot[] = []
  for (const r of REGULAR_PLAN) {
    if (r.slot === 'opinion' && !input.hasOpinionTopic) {continue}
    const slot: PostSlot = r.slot === 'product_update' && !input.hasPublicShipped ? 'tip_2' : r.slot
    const date = addDays(weekOf, r.day)
    regular.push({ slot, channel: r.channel, track: r.track, date, suggested_at: at(date, r.time) })
  }
  // Product Hunt posts replace regular ones on the same channel.
  for (const channel of POST_CHANNELS) {
    let over = ph.filter((p) => p.channel === channel).length + regular.filter((r) => r.channel === channel).length - WEEKLY_TARGET[channel]
    for (const slot of GIVE_WAY[channel]) {
      if (over <= 0) {break}
      const i = regular.findIndex((r) => r.channel === channel && r.slot === slot)
      if (i >= 0) {regular.splice(i, 1); over -= 1}
    }
  }
  const personal = regular.filter((r) => r.channel === 'linkedin_personal')
  const company = regular.filter((r) => r.channel === 'linkedin_company')
  return [...ph, ...personal, ...company]
}

/**
 * The slots this run drafts: the plan minus slots already drafted for the
 * week, cut to the room left under the cap of 6 pending post drafts.
 */
export function slotsToDraft(plan: PlannedSlot[], existing: readonly string[], pending: number, cap = QUEUE_CAP_POST_DRAFTS): PlannedSlot[] {
  const room = Math.max(0, cap - pending)
  return plan.filter((p) => !existing.includes(`${p.channel}:${p.slot}`)).slice(0, room)
}

export function queueRoom(pending: number, cap = QUEUE_CAP_POST_DRAFTS): number {
  return Math.max(0, cap - pending)
}

// ── Writing checks ──────────────────────────────────────────────────────────

// The playbook list (docs/playbook.md "Writing replies"), the same as the site's.
export const POST_BANNED_WORDS = SITE_BANNED_WORDS

export const WORD_LIMITS: Record<PostChannel, { min: number; max: number }> = {
  linkedin_personal: { min: 60, max: 300 },
  linkedin_company: { min: 30, max: 200 },
}
export const LINKEDIN_MAX_CHARS = 3000
export const MAX_HASHTAGS = 3
export const MAX_EMOJI = 3

// Links a post may carry: our own site, and Product Hunt on the launch track.
const OWN_HOSTS = ['infoishai.com', 'www.infoishai.com']
const PH_HOSTS = ['producthunt.com', 'www.producthunt.com']

export function wordCount(text: string): number {
  return (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) ?? []).length
}

/** Negative contractions are fine (playbook): "can't" is not "can". */
function withoutNegativeContractions(text: string): string {
  return text.replace(/\b(can|won|don|isn|aren|wasn|weren|didn|doesn|hasn|haven|couldn|wouldn|shouldn)['’]t\b/gi, ' not ')
}

export function bannedInPost(text: string): string[] {
  return bannedFound(withoutNegativeContractions(text), POST_BANNED_WORDS)
}

/** Em dashes, en dashes, and a hyphen standing in for one (" - "). */
export function hasDash(text: string): boolean {
  // Same-line spaces only, so a "- item" list line is not a dash.
  return /[\u2014\u2013\u2012\u2015]/.test(text) || /\S[ \t]+-{1,2}[ \t]+\S/.test(text)
}

// Fee claims about us that the approved wording never makes.
const NO_FEE_RE = /\b(?:no|zero|without)\s+(?:\w+\s+)?fees?\b|\bfee[- ]free\b|\bcommission[- ]free\b|\b0\s?%\s*(?:fee|commission)/i
const OURS_RE = /\b(?:infoishai|we|our|us)\b/i

export interface PricingProblem { rule: string; snippet: string }

/**
 * Pricing wording that breaks the approved lines: the SEO agent's
 * pricingDrift() (no "no platform fees", no escrow, a fee other than 10%,
 * a minimum other than $100), plus "no fees" / "fee-free" in a sentence
 * about us (the managed service has a fee).
 */
export function pricingProblems(text: string): PricingProblem[] {
  const out: PricingProblem[] = pricingDrift(text).map((h) => ({ rule: h.rule, snippet: h.snippet }))
  for (const raw of text.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/)) {
    const s = raw.trim()
    if (s && OURS_RE.test(s) && NO_FEE_RE.test(s) && !out.some((o) => o.snippet === s.slice(0, 200))) {
      out.push({ rule: 'no_fees_claim', snippet: s.slice(0, 200) })
    }
  }
  return out
}

export function linksIn(text: string): string[] {
  return text.match(/\bhttps?:\/\/[^\s)<>"']+|\b(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|io|ai|co|net|org|me|so|app|dev)(?:\/[^\s)<>"']*)?/gi) ?? []
}

function hostOf(link: string): string | null {
  try {
    return new URL(/^https?:\/\//i.test(link) ? link : `https://${link}`).hostname.toLowerCase()
  } catch {
    return null
  }
}

export function emojiCount(text: string): number {
  return (text.match(/\p{Extended_Pictographic}/gu) ?? []).length
}

export interface PostCheck { ok: boolean; problems: string[] }

/**
 * Every hard rule a draft must pass before it reaches Approvals (the runner
 * checks first and redrafts once; the server checks again and refuses).
 * Names are checked separately (unapprovedNames), on the server.
 */
export function checkPostText(text: string, channel: PostChannel, track: PostTrack = 'regular'): PostCheck {
  const problems: string[] = []
  const t = text.trim()
  if (!t) {return { ok: false, problems: ['empty text'] }}
  if (t.length > LINKEDIN_MAX_CHARS) {problems.push(`over ${LINKEDIN_MAX_CHARS} characters (${t.length})`)}
  const words = wordCount(t)
  const lim = WORD_LIMITS[channel]
  if (words < lim.min || words > lim.max) {problems.push(`${words} words (${lim.min} to ${lim.max} for this channel)`)}
  if (hasDash(t)) {problems.push('no em or en dashes (use a comma or a full stop)')}
  const banned = bannedInPost(t)
  if (banned.length) {problems.push(`banned words: ${banned.join(', ')}`)}
  for (const p of pricingProblems(t)) {problems.push(`pricing wording (${p.rule}): "${p.snippet}"`)}
  const allowed = track === 'product_hunt' ? [...OWN_HOSTS, ...PH_HOSTS] : OWN_HOSTS
  for (const l of linksIn(t)) {
    const h = hostOf(l)
    if (!h || !allowed.includes(h)) {problems.push(`link not allowed: ${l} (only infoishai.com${track === 'product_hunt' ? ' and producthunt.com' : ''})`)}
  }
  const tags = (t.match(/(^|\s)#[\p{L}\p{N}_]+/gu) ?? []).length
  if (tags > MAX_HASHTAGS) {problems.push(`${tags} hashtags (at most ${MAX_HASHTAGS})`)}
  const emoji = emojiCount(t)
  if (emoji > MAX_EMOJI) {problems.push(`${emoji} emoji (at most ${MAX_EMOJI})`)}
  if (/(^|\s)@[\p{L}\p{N}_]{2,}/u.test(t)) {problems.push('no @mentions (tag people by hand when you post)')}
  return { ok: problems.length === 0, problems }
}

// ── Approved to name ────────────────────────────────────────────────────────

export interface KnownName { name: string; kind: string; ref?: string }
export interface ApprovedName { name: string; aliases?: readonly string[] }

// Words a known name may equal that are never a reason to refuse a post:
// our own names, the platforms, the countries and plain words some leads
// carry as a name. Matching is exact on the whole name, so "Acme Labs" is
// still caught when "Labs" is listed here.
export const NAME_STOP_WORDS = new Set([
  'infoishai', 'faizan', 'faizan islam', 'farhan', 'farhan islam', 'infoishai ltd',
  'youtube', 'linkedin', 'twitter', 'x', 'tiktok', 'instagram', 'product hunt', 'producthunt', 'google', 'wise', 'payoneer',
  'usa', 'us', 'uk', 'canada', 'india', 'pakistan', 'australia', 'germany', 'netherlands', 'singapore', 'europe',
  'ai', 'tech', 'saas', 'creator', 'creators', 'brand', 'brands', 'agency', 'studio', 'labs', 'media', 'the', 'team',
  'home', 'hello', 'info', 'contact', 'admin', 'support', 'unknown', 'test', 'none', 'n a',
])

/**
 * A brand contact's name as a post would write it. outreach_brand_contacts
 * keeps first_name / last_name (its old name column was dropped by
 * outreach_contacts_lists_migration.sql). Either part alone is the name when
 * the other is empty; both empty = no name.
 */
export function contactFullName(first: string | null | undefined, last: string | null | undefined): string | null {
  const full = [first, last].map((s) => (s ?? '').trim()).filter(Boolean).join(' ')
  return full || null
}

const MIN_NAME_CHARS = 3
const MAX_NAME_TOKENS = 6

/** Lower case, accents dropped, everything but letters and digits a single space. */
export function normName(s: string): string {
  return s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

/** The name forms to look for: the name itself, and a domain's first label ("acme.io" → "acme"). */
export function nameForms(name: string): string[] {
  const out = new Set<string>()
  const raw = name.trim()
  const n = normName(raw)
  if (n) {out.add(n)}
  const dom = raw.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0]
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(dom)) {
    const stem = normName(dom.split('.')[0])
    if (stem.length >= 4) {out.add(stem)}
  }
  return [...out].filter((f) => f.length >= MIN_NAME_CHARS && !NAME_STOP_WORDS.has(f) && f.split(' ').length <= MAX_NAME_TOKENS)
}

/** Every run of 1..6 words in the text, normalised the same way as names. */
function textGrams(text: string): Set<string> {
  const tokens = normName(text).split(' ').filter(Boolean)
  const grams = new Set<string>()
  for (let i = 0; i < tokens.length; i++) {
    for (let n = 1; n <= MAX_NAME_TOKENS && i + n <= tokens.length; n++) {grams.add(tokens.slice(i, i + n).join(' '))}
  }
  return grams
}

export interface NameHit { name: string; kind: string; ref?: string; matched: string }

/**
 * Names the text mentions that nobody approved for posts. A known name is
 * any creator, brand, partner or person the CRM or the marketplace holds;
 * an approved one is an active row in post_name_approvals (name or alias).
 * A form that is approved anywhere is fine wherever it appears.
 */
export function unapprovedNames(text: string, known: readonly KnownName[], approved: readonly ApprovedName[]): NameHit[] {
  const grams = textGrams(text)
  const ok = new Set<string>()
  for (const a of approved) {
    for (const f of [a.name, ...(a.aliases ?? [])]) {for (const form of nameForms(f)) {ok.add(form)}}
  }
  const hits = new Map<string, NameHit>()
  for (const k of known) {
    for (const form of nameForms(k.name)) {
      if (grams.has(form) && !ok.has(form) && !hits.has(form)) {hits.set(form, { name: k.name, kind: k.kind, ref: k.ref, matched: form })}
    }
  }
  return [...hits.values()]
}

/** Plain-language problem lines for name hits (no lead ids). */
export function nameProblems(hits: readonly NameHit[]): string[] {
  return hits.map((h) => `names a ${h.kind} not approved to name: "${h.name}"`)
}

// ── Facts ───────────────────────────────────────────────────────────────────

export interface PostFact { id: string; kind: string; text: string; source: string }

// General advice with no claims about Infoishai: what a tip or how-to cites
// when no other fact fits. Never limited per week.
export const ADVICE_FACT_ID = 'advice:general'
export const ADVICE_FACT_TEXT = 'General advice for brands or creators. No claims about Infoishai: no numbers, features, results or names.'

/** The first sentence of a post (first line or up to the first . ! ?), trimmed to 300 characters. */
export function firstSentence(text: string): string {
  const firstLine = text.trim().split(/\n+/)[0] ?? ''
  const m = firstLine.match(/^.*?[.!?](?=\s|$)/)
  return (m ? m[0] : firstLine).trim().slice(0, 300)
}

/** Fact ids a draft cites that the context did not give. */
export function unknownFactRefs(refs: readonly string[], facts: readonly PostFact[]): string[] {
  const ids = new Set(facts.map((f) => f.id))
  return refs.filter((r) => !ids.has(r))
}

// ── Mark posted ─────────────────────────────────────────────────────────────

/** A LinkedIn post URL: https, linkedin.com, a post / activity / pulse path. */
export function isLinkedInPostUrl(raw: string): boolean {
  let u: URL
  try {
    u = new URL(raw.trim())
  } catch {
    return false
  }
  if (u.protocol !== 'https:') {return false}
  if (!['linkedin.com', 'www.linkedin.com'].includes(u.hostname.toLowerCase())) {return false}
  return /^\/(posts\/|feed\/update\/|pulse\/|company\/[^/]+\/posts)/.test(u.pathname)
}

/** The approvals dedupe key of one draft version. */
export function postDedupeKey(weekOf: string, channel: PostChannel, slot: PostSlot, version = 1): string {
  return `post:${weekOf}:${channel}:${slot}:v${version}`
}

export function isPostChannel(s: unknown): s is PostChannel {
  return typeof s === 'string' && (POST_CHANNELS as readonly string[]).includes(s)
}

export function isPostSlot(s: unknown): s is PostSlot {
  return typeof s === 'string' && ((REGULAR_SLOTS as readonly string[]).includes(s) || (PH_SLOTS as readonly string[]).includes(s))
}

export function trackOfSlot(slot: PostSlot): PostTrack {
  return slot.startsWith('ph_') ? 'product_hunt' : 'regular'
}

/** Which channel a slot belongs to (fixed by the plan). */
export function channelOfSlot(slot: PostSlot): PostChannel {
  if (slot === 'tip_2') {return 'linkedin_company'}
  const r = REGULAR_PLAN.find((p) => p.slot === slot) ?? PH_PLAN.find((p) => p.slot === slot)
  return r ? r.channel : 'linkedin_personal'
}

// ── Cuto's briefing (docs/cuto-schema.md, schema 1.2) ──────────────────────

export interface CutoPostRow {
  id: string
  channel: PostChannel
  slot: PostSlot
  status: 'pending' | 'redo' | 'approved' | 'rejected' | 'posted'
  suggested_at: string
  week_of: string
}

export interface CutoPostsSection {
  pending: number
  redo: number
  approved_not_posted: number
  to_post: { id: string; channel: PostChannel; channel_label: string; slot_label: string; suggested_at: string; overdue: boolean; admin_link: string }[]
  posted_this_week: Record<PostChannel, number>
  targets: Record<PostChannel, number>
  launch: { date: string; days_to_launch: number; launch_track_on: boolean } | null
  admin_link: string
}

/**
 * The posts part of Cuto's packet. Information only (Cuto's report does not
 * cover it): post drafts waiting in Approvals are also ordinary decisions.
 * to_post = approved and not posted, suggested for the briefing day or
 * earlier (overdue), oldest first. No post text: it stays in the admin.
 */
export function cutoPostsSection(rows: readonly CutoPostRow[], date: string, launchDate: string | null, base: string): CutoPostsSection {
  const week = mondayOf(date)
  const link = `${base}/admin/posts`
  const posted = { linkedin_personal: 0, linkedin_company: 0 } as Record<PostChannel, number>
  for (const r of rows) {if (r.status === 'posted' && r.week_of === week) {posted[r.channel] += 1}}
  const toPost = rows
    .filter((r) => r.status === 'approved' && karachiDate(new Date(r.suggested_at)) <= date)
    .sort((a, b) => a.suggested_at.localeCompare(b.suggested_at))
    .map((r) => ({
      id: r.id, channel: r.channel, channel_label: CHANNEL_LABELS[r.channel], slot_label: SLOT_LABELS[r.slot] ?? r.slot,
      suggested_at: new Date(r.suggested_at).toISOString(), overdue: karachiDate(new Date(r.suggested_at)) < date, admin_link: link,
    }))
  return {
    pending: rows.filter((r) => r.status === 'pending').length,
    redo: rows.filter((r) => r.status === 'redo').length,
    approved_not_posted: rows.filter((r) => r.status === 'approved').length,
    to_post: toPost,
    posted_this_week: posted,
    targets: { ...WEEKLY_TARGET },
    launch: launchDate && isIsoDate(launchDate)
      ? { date: launchDate, days_to_launch: daysBetween(date, launchDate), launch_track_on: inLaunchWindow(date, launchDate) }
      : null,
    admin_link: link,
  }
}
