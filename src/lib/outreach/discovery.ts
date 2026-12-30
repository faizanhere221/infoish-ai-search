// Cuto as the main discovery source (schema 30,
// supabase/outreach_discovery_migration.sql). Pure rules, relative imports
// only: scripts/outreach-check.mjs imports this file with Node's type
// stripping.
//
// Cuto suggests creators and brands it found on public pages. It never opens
// YouTube, Instagram, TikTok, X or LinkedIn pages: a source on one of those
// hosts is refused (isPlatformHost(), mirrored by
// outreach_discovery_platform_host(): change both). Creator candidates wait
// in the team's Check queue for a person's platform check before they become
// Found leads; brand candidates go in at once (with their sourced signal, or
// waiting for the homepage fit check). The YouTube API job is a backup that
// runs only while fewer than 20 creator candidates wait.

import { domainsMatch, EVIDENCE_TYPES, isHttpsUrl, normDomain, platformFromUrl, validateSignal, type EvidenceType, type SignalValues } from './brand-signals.ts'

export const DISCOVERY_KINDS = ['creator', 'brand'] as const
export type DiscoveryKind = (typeof DISCOVERY_KINDS)[number]

/** Candidates one key may add per Karachi day, per kind (skipped rows don't count). */
export const DISCOVERY_CAP_PER_DAY: Record<DiscoveryKind, number> = { creator: 50, brand: 50 }
export const CANDIDATES_PER_REQUEST = 50
export const CHECK_CLAIM_MINUTES = 30
/** The YouTube API job runs only while fewer than this many creator candidates wait. */
export const BACKUP_THRESHOLD = 20
export const FEEDBACK_DAYS = 7
export const INACTIVE_DAYS = 30
export const WHY_FITS_MAX = 500
export const FLAGS_MAX = 300
export const SIGHTINGS_PER_CHECK = 10
/** Source of every lead a candidate becomes (lists creators_cuto / cuto, outreach_list_from_source()). */
export const DISCOVERY_SOURCE = 'cuto_discovery'

export const CANDIDATE_STATUSES = ['pending_check', 'passed', 'failed', 'added', 'signal_added', 'skipped'] as const
export type CandidateStatus = (typeof CANDIDATE_STATUSES)[number]

export const SKIP_REASONS = [
  'in_crm', 'email_in_crm', 'do_not_contact', 'previously_removed', 'previously_deleted', 'blocked', 'already_suggested', 'failed_before',
] as const
export type SkipReason = (typeof SKIP_REASONS)[number]
export const SKIP_REASON_LABELS: Record<SkipReason, string> = {
  in_crm: 'Already in the CRM',
  email_in_crm: 'The email is already in the CRM',
  do_not_contact: 'On the do-not-contact list',
  previously_removed: 'Removed from the CRM before (do not add again)',
  previously_deleted: 'A deleted lead holds it',
  blocked: 'Blocked from campaigns',
  already_suggested: 'Already waiting in the Check queue',
  failed_before: 'Failed the check in the last 12 months',
}

export const FAIL_REASONS = ['not_real_presenter', 'fake_engagement', 'inactive_30_days', 'off_niche', 'not_found_private', 'duplicate', 'other'] as const
export type FailReason = (typeof FAIL_REASONS)[number]
export const FAIL_REASON_LABELS: Record<FailReason, string> = {
  not_real_presenter: 'Not a real presenter',
  fake_engagement: 'Views or comments look fake',
  inactive_30_days: 'No upload in 30 days',
  off_niche: 'Not our niche',
  not_found_private: 'Channel not found or private',
  duplicate: 'Same creator as a lead we have',
  other: 'Other (see note)',
}

/** Where Cuto found a creator's business email (its discovery playbook). */
export const CANDIDATE_EMAIL_SOURCES = ['own_website', 'link_page', 'own_site_business_line'] as const
export type CandidateEmailSource = (typeof CANDIDATE_EMAIL_SOURCES)[number]
export const CANDIDATE_EMAIL_SOURCE_LABELS: Record<CandidateEmailSource, string> = {
  own_website: 'Own website', link_page: 'Link page', own_site_business_line: 'Business line on own site',
}

/** Signals a brand candidate may carry. sponsors_creators (sightings only) and competitor_of never. */
export const CANDIDATE_SIGNAL_KINDS = ['funding', 'launch', 'yc', 'ai_saas_fit'] as const

// ─── Hosts ───────────────────────────────────────────────────────────────────

const PLATFORM_HOST = /(^|\.)(youtube\.com|youtu\.be|instagram\.com|instagr\.am|tiktok\.com|x\.com|twitter\.com|t\.co|linkedin\.com|lnkd\.in)$/

/** A URL on a platform Cuto never opens. Mirrors outreach_discovery_platform_host(). */
export function isPlatformHost(url: string | null | undefined): boolean {
  return PLATFORM_HOST.test(normDomain(url) ?? '')
}

export type CandidatePlatform = 'youtube' | 'instagram' | 'tiktok' | 'twitter' | 'linkedin'

/**
 * The platform of a creator's channel or profile URL, or null when it is not
 * one (a video, a post, a search page). YouTube: /@handle, /channel/UC...,
 * /c/name, /user/name. Instagram and X: /name. TikTok: /@name. LinkedIn: /in/name.
 */
export function channelPlatform(url: string): CandidatePlatform | null {
  if (!isHttpsUrl(url)) {return null}
  const u = new URL(url.trim())
  const path = u.pathname.replace(/\/+$/, '')
  const seg = path.split('/').filter(Boolean)
  const p = platformFromUrl(url)
  if (p === 'youtube') {
    if (/^youtu\.be$/i.test(u.hostname.replace(/^www\./, ''))) {return null}
    if (seg.length >= 1 && /^@[\w.-]{2,}$/.test(seg[0])) {return 'youtube'}
    if (seg.length >= 2 && ['channel', 'c', 'user'].includes(seg[0])) {return 'youtube'}
    return null
  }
  if (p === 'tiktok') {return seg.length >= 1 && /^@[\w.-]{2,}$/.test(seg[0]) && seg.length === 1 ? 'tiktok' : null}
  if (p === 'instagram') {
    return seg.length === 1 && /^[\w.]{1,30}$/.test(seg[0]) && !['p', 'reel', 'reels', 'explore', 'stories', 'tv'].includes(seg[0]) ? 'instagram' : null
  }
  if (p === 'twitter') {
    return seg.length === 1 && /^\w{1,15}$/.test(seg[0]) && !['home', 'search', 'explore', 'i', 'hashtag', 'intent', 'share'].includes(seg[0].toLowerCase()) ? 'twitter' : null
  }
  if (p === 'linkedin') {return seg.length === 2 && seg[0] === 'in' ? 'linkedin' : null}
  return null
}

// ─── Text ────────────────────────────────────────────────────────────────────

const EMAIL_IN_TEXT = /[^\s@<>()]+@[^\s@<>()]+\.[a-z]{2,}/i
const PHONE_IN_TEXT = /(?:\+|\b)\d[\d\s().-]{7,}\d\b/
const EMAIL_RE = /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[a-z]{2,}$/i
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

function isDate(v: string): boolean {
  if (!DATE_RE.test(v)) {return false}
  const t = Date.parse(`${v}T00:00:00Z`)
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === v
}

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)

/** Why a free-text field from Cuto can't be stored: no email addresses, no phone numbers. */
function personalInText(v: string): string | null {
  if (EMAIL_IN_TEXT.test(v)) {return 'No email addresses here (a creator email goes in the email field).'}
  // A run of 9+ digits with phone punctuation; dates (2026-12-30) are not phones.
  const phone = (v.match(new RegExp(PHONE_IN_TEXT.source, 'g')) ?? [])
    .some((m) => m.replace(/\D/g, '').length >= 9 && !/^\d{4}-\d{2}-\d{2}$/.test(m.trim()))
  if (phone) {return 'No phone numbers.'}
  return null
}

/** Cuto's red flags: a string or a list of strings, joined "; ", at most 300 characters. */
export function flagsText(v: unknown): { value: string | null; error: string | null } {
  const parts = Array.isArray(v) ? v.map(text).filter(Boolean) : text(v) ? [text(v)] : []
  if (parts.length === 0) {return { value: null, error: null }}
  const joined = parts.join('; ')
  if (joined.length > FLAGS_MAX) {return { value: null, error: `Red flags: at most ${FLAGS_MAX} characters in all.` }}
  const personal = personalInText(joined)
  return personal ? { value: null, error: personal } : { value: joined, error: null }
}

function checkSource(url: string, field: string, errors: Record<string, string>, what: string): void {
  if (!isHttpsUrl(url)) {errors[field] = `Add the public https page ${what}.`}
  else if (isPlatformHost(url)) {errors[field] = 'Never a YouTube, Instagram, TikTok, X or LinkedIn page: use the page outside the platform where you found it.'}
}

// ─── Candidates ──────────────────────────────────────────────────────────────

export interface CreatorCandidateValues {
  channel_url: string
  platform: CandidatePlatform
  name: string | null
  niche: string
  brief_id: string | null
  request_id: string | null
  why_fits: string
  source_url: string
  email: string | null
  email_found_on: CandidateEmailSource | null
  email_found_url: string | null
  flags: string | null
  big_creator: boolean
}

/** One creator candidate from Cuto. `niches` = NICHES (the route passes it). */
export function validateCreatorCandidate(input: unknown, niches: readonly string[]): { values: CreatorCandidateValues | null; errors: Record<string, string> } {
  const errors: Record<string, string> = {}
  const p = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>
  const channel = text(p.channel_url)
  const platform = channelPlatform(channel)
  if (!platform) {errors.channel_url = 'The creator\'s channel or profile URL (youtube.com/@name, instagram.com/name, tiktok.com/@name, x.com/name, linkedin.com/in/name), not a video or post.'}
  const name = text(p.name)
  if (name.length > 255) {errors.name = 'At most 255 characters.'}
  const niche = text(p.niche)
  if (!niches.includes(niche)) {errors.niche = 'Pick one of the niches the packet lists.'}
  const brief = text(p.brief_id) || null
  const request = text(p.request_id) || null
  if (brief && brief.length > 64) {errors.brief_id = 'Not a brief id.'}
  if (request && request.length > 64) {errors.request_id = 'Not a creator request id.'}
  const why = text(p.why_fits)
  if (!why) {errors.why_fits = 'Say in a sentence or two why the creator fits.'}
  else if (why.length > WHY_FITS_MAX) {errors.why_fits = `At most ${WHY_FITS_MAX} characters.`}
  else {const bad = personalInText(why); if (bad) {errors.why_fits = bad}}
  const source = text(p.source_url)
  checkSource(source, 'source_url', errors, 'where you found the creator')

  const email = text(p.email) || null
  let on: CandidateEmailSource | null = null
  let foundUrl: string | null = null
  if (email) {
    if (!EMAIL_RE.test(email) || email.length > 255) {errors.email = 'Not an email address.'}
    on = (CANDIDATE_EMAIL_SOURCES as readonly string[]).includes(text(p.email_found_on)) ? (text(p.email_found_on) as CandidateEmailSource) : null
    if (!on) {errors.email_found_on = `Where you found the email: ${CANDIDATE_EMAIL_SOURCES.join(', ')}.`}
    foundUrl = text(p.email_found_url) || null
    checkSource(foundUrl ?? '', 'email_found_url', errors, 'that shows the email')
  } else if (text(p.email_found_on) || text(p.email_found_url)) {
    errors.email = 'Add the email, or leave out where it was found.'
  }
  if (p.phone !== undefined || p.phone_number !== undefined) {errors.phone = 'Never send phone numbers.'}
  const flags = flagsText(p.flags)
  if (flags.error) {errors.flags = flags.error}
  if (p.big_creator !== undefined && typeof p.big_creator !== 'boolean') {errors.big_creator = 'true or false.'}

  if (Object.keys(errors).length > 0 || !platform) {return { values: null, errors }}
  return {
    values: {
      channel_url: channel, platform, name: name || null, niche, brief_id: brief, request_id: request, why_fits: why, source_url: source,
      email, email_found_on: on, email_found_url: foundUrl, flags: flags.value, big_creator: p.big_creator === true,
    },
    errors,
  }
}

export interface BrandCandidateValues {
  company: string
  domain: string
  why_fits: string
  source_url: string
  signal: SignalValues | null
}

/** One brand candidate from Cuto: company, domain, why it fits, the source, and an optional sourced signal. */
export function validateBrandCandidate(input: unknown, today: string): { values: BrandCandidateValues | null; errors: Record<string, string> } {
  const errors: Record<string, string> = {}
  const p = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>
  const company = text(p.company)
  if (!company) {errors.company = 'Add the company name.'}
  else if (company.length > 255) {errors.company = 'At most 255 characters.'}
  const domain = normDomain(text(p.domain))
  if (!domain || !domain.includes('.') || /[^a-z0-9.-]/.test(domain)) {errors.domain = "The brand's own website domain (example.com)."}
  else if (isPlatformHost(`https://${domain}`)) {errors.domain = "The brand's own domain, not a social profile."}
  const why = text(p.why_fits)
  if (!why) {errors.why_fits = 'Say in a sentence or two why the brand fits.'}
  else if (why.length > WHY_FITS_MAX) {errors.why_fits = `At most ${WHY_FITS_MAX} characters.`}
  else {const bad = personalInText(why); if (bad) {errors.why_fits = bad}}
  const source = text(p.source_url)
  checkSource(source, 'source_url', errors, 'where you found the brand')
  if (p.email !== undefined || p.contact_email !== undefined) {errors.email = 'No emails on brand candidates: contacts come from Apollo.'}
  if (p.phone !== undefined) {errors.phone = 'Never send phone numbers.'}

  let signal: SignalValues | null = null
  if (p.signal !== undefined && p.signal !== null) {
    const s = p.signal as Record<string, unknown>
    if (!(CANDIDATE_SIGNAL_KINDS as readonly string[]).includes(text(s?.kind))) {
      errors['signal.kind'] = `A signal is one of: ${CANDIDATE_SIGNAL_KINDS.join(', ')}. Sponsorships go in as sightings.`
    } else {
      const v = validateSignal(s, today)
      for (const [k, msg] of Object.entries(v.errors)) {errors[`signal.${k}`] = msg}
      if (v.values) {
        if (isPlatformHost(v.values.source_url)) {
          errors['signal.source_url'] = 'Never a YouTube, Instagram, TikTok, X or LinkedIn page.'
        } else if (v.values.kind === 'ai_saas_fit' && domain && !domainsMatch(v.values.source_url, domain)) {
          errors['signal.source_url'] = "A fit signal comes from the brand's own site."
        } else {
          const bad = personalInText(v.values.evidence)
          if (bad) {errors['signal.evidence'] = bad} else {signal = v.values}
        }
      }
    }
  }
  if (Object.keys(errors).length > 0 || !domain) {return { values: null, errors }}
  return { values: { company, domain, why_fits: why, source_url: source, signal }, errors }
}

// ─── The platform check ──────────────────────────────────────────────────────

export interface CheckSighting {
  brand_name: string
  brand_domain: string
  content_url: string
  platform: string
  seen_on: string
  evidence_type: EvidenceType
  note: string | null
}

export interface PassValues {
  name: string | null
  first_name: string | null
  country: string | null
  email: string | null
  email_found_on: string | null
  email_found_url: string | null
  last_upload_on: string
  noted_video_url: string
  noted_video_title: string
  presenter_real: true
  fake_engagement: false
  niche_fit: true
  note: string | null
  sightings: CheckSighting[]
}

/** Email sources a person may pick at the check: Cuto's three and the step 3 ones (About page, website). */
export const CHECK_EMAIL_SOURCES = ['own_website', 'link_page', 'own_site_business_line', 'about_page', 'website'] as const

/**
 * What a person saw on the platform page, to pass a candidate. A pass needs
 * a real presenter, views and comments that look real, the niche, an upload
 * in the last 30 days and a noted video on the creator's platform (link and
 * title as shown: the creator first email opens with it). Anything else is a
 * fail with its reason.
 */
export function validatePass(input: unknown, platform: string, today: string): { values: PassValues | null; errors: Record<string, string> } {
  const errors: Record<string, string> = {}
  const p = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>
  if (p.presenter_real !== true) {errors.presenter_real = 'Not a real presenter: fail it instead.'}
  if (p.fake_engagement !== false) {errors.fake_engagement = 'Views or comments look fake: fail it instead.'}
  if (p.niche_fit !== true) {errors.niche_fit = 'Not our niche: fail it instead.'}
  const last = text(p.last_upload_on)
  if (!isDate(last)) {errors.last_upload_on = 'The date of the last upload (YYYY-MM-DD).'}
  else if (last > today) {errors.last_upload_on = 'The date is in the future.'}
  else if (daysBetween(last, today) >= INACTIVE_DAYS) {errors.last_upload_on = `No upload in ${INACTIVE_DAYS} days: fail it as inactive.`}
  const video = text(p.noted_video_url)
  if (!isHttpsUrl(video)) {errors.noted_video_url = 'The https link of one recent video or post you watched.'}
  else if (platformFromUrl(video) !== platform) {errors.noted_video_url = 'A video or post on the creator\'s own platform.'}
  else if (channelPlatform(video)) {errors.noted_video_url = 'A video or post, not the channel page.'}
  const title = text(p.noted_video_title).replace(/\s+/g, ' ')
  if (!title) {errors.noted_video_title = 'The title as the page shows it (the first email opens with it).'}
  else if (title.length > 150) {errors.noted_video_title = 'At most 150 characters.'}
  const name = text(p.name)
  if (name.length > 255) {errors.name = 'At most 255 characters.'}
  const first = text(p.first_name)
  if (first.length > 60 || /\s{2,}|[@<>]/.test(first)) {errors.first_name = 'The presenter\'s first name, at most 60 characters.'}
  const country = text(p.country)
  if (country.length > 100) {errors.country = 'At most 100 characters.'}

  const email = text(p.email) || null
  let on: string | null = null
  let foundUrl: string | null = null
  if (email) {
    if (!EMAIL_RE.test(email) || email.length > 255) {errors.email = 'Not an email address.'}
    on = (CHECK_EMAIL_SOURCES as readonly string[]).includes(text(p.email_found_on)) ? text(p.email_found_on) : null
    if (!on) {errors.email_found_on = 'Where the email was found.'}
    foundUrl = text(p.email_found_url) || null
    checkSource(foundUrl ?? '', 'email_found_url', errors, 'that shows the email')
  }
  const note = text(p.note)
  if (note.length > 500) {errors.note = 'At most 500 characters.'}

  const sightings: CheckSighting[] = []
  const list = Array.isArray(p.sightings) ? p.sightings : []
  if (list.length > SIGHTINGS_PER_CHECK) {errors.sightings = `At most ${SIGHTINGS_PER_CHECK} sightings.`}
  list.slice(0, SIGHTINGS_PER_CHECK).forEach((raw, i) => {
    const s = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    const bn = text(s.brand_name)
    const bd = normDomain(text(s.brand_domain))
    const url = text(s.content_url)
    const seen = text(s.seen_on) || today
    const ev = text(s.evidence_type)
    if (!bn || bn.length > 255) {errors[`sightings.${i}.brand_name`] = 'The brand name as the video shows it.'}
    if (!bd || !bd.includes('.') || /[^a-z0-9.-]/.test(bd)) {errors[`sightings.${i}.brand_domain`] = "The brand's domain (example.com)."}
    if (!isHttpsUrl(url)) {errors[`sightings.${i}.content_url`] = 'The https link of the video or post.'}
    if (!isDate(seen) || seen > today) {errors[`sightings.${i}.seen_on`] = 'The date you checked it.'}
    if (!(EVIDENCE_TYPES as readonly string[]).includes(ev)) {errors[`sightings.${i}.evidence_type`] = 'What the page shows.'}
    const sn = text(s.note)
    if (sn.length > 500) {errors[`sightings.${i}.note`] = 'At most 500 characters.'}
    if (bn && bd && isHttpsUrl(url) && (EVIDENCE_TYPES as readonly string[]).includes(ev)) {
      sightings.push({ brand_name: bn, brand_domain: bd, content_url: url, platform: platformFromUrl(url), seen_on: seen, evidence_type: ev as EvidenceType, note: sn || null })
    }
  })

  if (Object.keys(errors).length > 0) {return { values: null, errors }}
  return {
    values: {
      name: name || null, first_name: first || null, country: country || null, email, email_found_on: on, email_found_url: foundUrl,
      last_upload_on: last, noted_video_url: video, noted_video_title: title, presenter_real: true, fake_engagement: false, niche_fit: true,
      note: note || null, sightings,
    },
    errors,
  }
}

export function validateFail(input: unknown): { values: { reason: FailReason; note: string | null } | null; errors: Record<string, string> } {
  const errors: Record<string, string> = {}
  const p = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>
  const reason = text(p.reason)
  if (!(FAIL_REASONS as readonly string[]).includes(reason)) {errors.reason = 'Pick why it failed.'}
  const note = text(p.note)
  if (note.length > 500) {errors.note = 'At most 500 characters.'}
  if (reason === 'other' && !note) {errors.note = 'Say why in the note.'}
  if (Object.keys(errors).length > 0) {return { values: null, errors }}
  return { values: { reason: reason as FailReason, note: note || null }, errors }
}

/** Who owns a passed creator lead: the big-creator owner for a big creator (when set), else the person who checked it. */
export function passOwner(bigCreator: boolean, checkerId: string, bigCreatorOwner: string | null): { owner: string | null; error: string | null } {
  if (!bigCreator) {return { owner: checkerId, error: null }}
  if (!bigCreatorOwner) {return { owner: null, error: 'Big creators go to the big creator owner: set "Big creators from Cuto go to" on the Team page first.' }}
  return { owner: bigCreatorOwner, error: null }
}

/** Whether the YouTube API backup job should run now. */
export function backupNeeded(pendingChecks: number): boolean {
  return pendingChecks < BACKUP_THRESHOLD
}

// ─── Feedback for Cuto ───────────────────────────────────────────────────────

export const OUTCOMES = ['skipped', 'pending', 'failed', 'passed', 'added', 'contacted', 'replied', 'not_a_fit', 'removed'] as const
export type Outcome = (typeof OUTCOMES)[number]

export interface CandidateForOutcome {
  kind: DiscoveryKind
  status: CandidateStatus
  skip_reason: string | null
  fail_reason: string | null
}
export interface LeadForOutcome { status: string; deleted_at: string | null; fit_outcome?: string | null }

/** One suggestion's outcome so far: skipped / pending / failed (with the reason), then what the lead did. */
export function candidateOutcome(c: CandidateForOutcome, lead: LeadForOutcome | null): { outcome: Outcome; reason: string | null } {
  if (c.status === 'skipped') {return { outcome: 'skipped', reason: c.skip_reason }}
  if (c.status === 'pending_check') {return { outcome: 'pending', reason: null }}
  if (c.status === 'failed') {return { outcome: 'failed', reason: c.fail_reason }}
  if (!lead || lead.deleted_at) {return { outcome: 'removed', reason: null }}
  const s = lead.status
  if (['replied', 'signed_up', 'call_booked', 'won'].includes(s)) {return { outcome: 'replied', reason: null }}
  if (['not_interested', 'opted_out'].includes(s)) {return { outcome: 'not_a_fit', reason: s }}
  if (c.kind === 'brand' && lead.fit_outcome === 'not_fit') {return { outcome: 'not_a_fit', reason: 'fit_check' }}
  if (['contacted', 'followed_up', 'no_reply', 'bounced'].includes(s)) {return { outcome: 'contacted', reason: s === 'bounced' ? 'bounced' : null }}
  return { outcome: c.kind === 'creator' ? 'passed' : 'added', reason: c.status === 'signal_added' ? 'signal_added' : null }
}

export interface FeedbackRow { kind: DiscoveryKind; niche: string | null; outcome: Outcome; reason: string | null }

/** Totals by kind and outcome, failure and skip reasons, and the share passed per niche (creators checked). */
export function feedbackTotals(rows: FeedbackRow[]) {
  const byKind: Record<DiscoveryKind, Record<string, number>> = { creator: {}, brand: {} }
  const reasons: Record<DiscoveryKind, Record<string, number>> = { creator: {}, brand: {} }
  const niches = new Map<string, { checked: number; passed: number }>()
  const passedLike: Outcome[] = ['passed', 'contacted', 'replied', 'not_a_fit', 'removed']
  for (const r of rows) {
    byKind[r.kind][r.outcome] = (byKind[r.kind][r.outcome] ?? 0) + 1
    if (r.reason && (r.outcome === 'failed' || r.outcome === 'skipped' || r.outcome === 'not_a_fit')) {
      const k = `${r.outcome}:${r.reason}`
      reasons[r.kind][k] = (reasons[r.kind][k] ?? 0) + 1
    }
    if (r.kind === 'creator' && r.niche && r.outcome !== 'skipped' && r.outcome !== 'pending') {
      const n = niches.get(r.niche) ?? { checked: 0, passed: 0 }
      n.checked += 1
      if (passedLike.includes(r.outcome)) {n.passed += 1}
      niches.set(r.niche, n)
    }
  }
  return {
    by_kind: byKind,
    reasons,
    niches: [...niches.entries()].map(([niche, n]) => ({ niche, checked: n.checked, passed: n.passed, pass_pct: Math.round((n.passed * 100) / n.checked) }))
      .sort((a, b) => b.checked - a.checked || a.niche.localeCompare(b.niche)),
  }
}

/** A suggestion as the packet reads it: what Cuto sent and where it stands. */
export interface FeedbackCandidate extends CandidateForOutcome {
  id: string
  niche: string | null
  channel_url: string | null
  domain: string | null
  creator_lead_id: string | null
  brand_lead_id: string | null
  submitted_on: string
}

export const FEEDBACK_ITEMS_MAX = 100

/**
 * The packet's feedback on the last FEEDBACK_DAYS days of suggestions: one
 * line per suggestion (newest first, FEEDBACK_ITEMS_MAX at most) with its
 * outcome, and the totals. leads maps a lead id to its status; fit maps a
 * brand lead id to its latest fit check outcome.
 */
export function discoveryFeedback(
  candidates: FeedbackCandidate[],
  leads: Map<string, LeadForOutcome>,
  fit: Map<string, string>,
) {
  const rows = candidates.map((c) => {
    const leadId = c.kind === 'creator' ? c.creator_lead_id : c.brand_lead_id
    const lead = leadId ? leads.get(leadId) ?? null : null
    const withFit = lead && c.kind === 'brand' && leadId ? { ...lead, fit_outcome: fit.get(leadId) ?? null } : lead
    const { outcome, reason } = candidateOutcome(c, withFit)
    return { id: c.id, kind: c.kind, submitted_on: c.submitted_on, ref: c.kind === 'creator' ? c.channel_url : c.domain, niche: c.niche, outcome, reason, lead_id: leadId }
  }).sort((a, b) => b.submitted_on.localeCompare(a.submitted_on) || a.id.localeCompare(b.id))
  return {
    days: FEEDBACK_DAYS,
    total: rows.length,
    totals: feedbackTotals(rows.map((r) => ({ kind: r.kind, niche: r.niche, outcome: r.outcome, reason: r.reason }))),
    items: rows.slice(0, FEEDBACK_ITEMS_MAX),
  }
}

// ─── Creator requests ────────────────────────────────────────────────────────

export const REQUEST_STATUSES = ['open', 'filled', 'closed'] as const
export const REQUEST_PLATFORMS = ['youtube', 'linkedin', 'twitter', 'tiktok', 'instagram'] as const

export interface RequestValues {
  platforms: string[]
  niches: string[]
  countries: string[]
  sub_range: string | null
  face_to_camera: boolean | null
  needed: number
  note: string | null
}

const strList = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.map(text).filter(Boolean))] : [])

/** A creator request: what a brand needs. Countries as ISO codes (the route converts names). */
export function validateRequest(input: unknown, niches: readonly string[]): { values: RequestValues | null; errors: Record<string, string> } {
  const errors: Record<string, string> = {}
  const p = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>
  const platforms = strList(p.platforms)
  if (platforms.some((x) => !(REQUEST_PLATFORMS as readonly string[]).includes(x))) {errors.platforms = 'Pick platforms from the list.'}
  const ns = strList(p.niches)
  if (ns.some((x) => !niches.includes(x))) {errors.niches = 'Pick niches from the list.'}
  const countries = strList(p.countries).map((c) => c.toUpperCase())
  if (countries.some((c) => !/^[A-Z]{2}$/.test(c))) {errors.countries = 'Countries as two-letter codes (US, GB).'}
  if (ns.length === 0 && countries.length === 0) {errors.niches = 'Add a niche or a market.'}
  const sub = text(p.sub_range)
  if (sub.length > 60) {errors.sub_range = 'At most 60 characters.'}
  const ftc = p.face_to_camera === true ? true : p.face_to_camera === false ? false : null
  const needed = Number(p.needed)
  if (!Number.isInteger(needed) || needed < 1 || needed > 50) {errors.needed = 'How many creators: 1 to 50.'}
  const note = text(p.note)
  if (note.length > 500) {errors.note = 'At most 500 characters.'}
  if (Object.keys(errors).length > 0) {return { values: null, errors }}
  return { values: { platforms, niches: ns, countries, sub_range: sub || null, face_to_camera: ftc, needed, note: note || null }, errors }
}

export interface BriefForRequest {
  platforms: string[] | null
  niches: string[] | null
  countries: string[] | null
  creators_wanted: number | null
}

/** A request pre-filled from a brief: its platforms, niches and markets, as many creators as it wants (default 5). */
export function requestFromBrief(b: BriefForRequest, missing?: number): Omit<RequestValues, 'note'> {
  return {
    platforms: [...(b.platforms ?? [])].filter((x) => (REQUEST_PLATFORMS as readonly string[]).includes(x)),
    niches: [...(b.niches ?? [])],
    countries: [...(b.countries ?? [])],
    sub_range: null,
    face_to_camera: null,
    needed: Math.min(50, Math.max(1, missing ?? b.creators_wanted ?? 5)),
  }
}
