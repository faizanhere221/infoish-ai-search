import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { getExcludedCreatorUserIdsList } from '@/lib/creators/visibility'
import { COUNTRIES, PLATFORMS } from '@/utils/constants'
import {
  ADVICE_FACT_ID, ADVICE_FACT_TEXT, addDays, contactFullName, currentWeekOf, firstSentence, isIsoDate, nameProblems, nextWeekOf, planWeek, QUEUE_CAP_POST_DRAFTS,
  queueRoom, slotsToDraft, unapprovedNames, type ApprovedName, type KnownName, type NameHit, type PlannedSlot, type PostChannel,
  type PostFact, type PostSlot,
} from '@/lib/posts/rules'

type Supabase = ReturnType<typeof createServerSupabase>

// Agent 1 (posting), the server part. Routes live under /api/admin/posts/*:
// middleware limits /api/admin/* to staff with a live role (outreach
// members get a 403 here) and checks agent keys (scope posts:draft in
// src/lib/agent-access.ts) on every request. Nothing here posts anything.

export interface PostsCaller {
  userId: string
  isAdmin: boolean
  isSuperAdmin: boolean
  isAgent: boolean
  agentName: string | null
  agentKeyId: string | null
}

export function getPostsCaller(request: NextRequest): PostsCaller | null {
  const userId = request.headers.get('x-user-id')
  const role = request.headers.get('x-user-role') ?? ''
  if (!userId || !['admin', 'super_admin', 'agent'].includes(role)) {return null}
  const isAgent = role === 'agent'
  return {
    userId,
    isAdmin: role === 'admin' || role === 'super_admin',
    isSuperAdmin: role === 'super_admin',
    isAgent,
    agentName: isAgent ? request.headers.get('x-agent-name') : null,
    agentKeyId: isAgent ? request.headers.get('x-agent-key-id') : null,
  }
}

export const isPostingAgent = (c: PostsCaller) => c.isAgent && c.agentName === 'posting'
export const postsUnauthorized = () => NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
export const postsAdminOnly = () => NextResponse.json({ error: 'Admin access required' }, { status: 403 })
export const postsSuperAdminOnly = () => NextResponse.json({ error: 'Super admin access required' }, { status: 403 })
export const postsAgentOnly = () => NextResponse.json({ error: 'Only the posting agent key does this' }, { status: 403 })

export const NEEDS_POSTING_MIGRATION = {
  error: 'Run supabase/posting_agent_migration.sql in the Supabase SQL Editor first.',
  code: 'posting_migration_needed',
}

/** 0 until supabase/posting_agent_migration.sql has run. */
export async function postingSchemaVersion(supabase: Supabase): Promise<number> {
  const { data, error } = await supabase.rpc('posting_schema_version')
  if (error) {return 0}
  return typeof data === 'number' ? data : Number(data) || 0
}

/** The 409 answer when the migration has not run, else null. */
export async function needsPostingMigration(supabase: Supabase): Promise<NextResponse | null> {
  return (await postingSchemaVersion(supabase)) >= 1 ? null : NextResponse.json(NEEDS_POSTING_MIGRATION, { status: 409 })
}

// ── Settings (outreach_settings, no migration needed for a key) ─────────────

export const POSTING_SETTING_KEYS = { launchDate: 'posting_launch_date', enabled: 'posting_enabled' } as const

export interface PostingSettings { launch_date: string | null; enabled: boolean }

export async function readPostingSettings(supabase: Supabase): Promise<PostingSettings> {
  const { data, error } = await supabase.from('outreach_settings').select('key, value').in('key', Object.values(POSTING_SETTING_KEYS))
  if (error) {throw error}
  const map = new Map((data ?? []).map((r: { key: string; value: unknown }) => [r.key, r.value]))
  const launch = map.get(POSTING_SETTING_KEYS.launchDate)
  const enabled = map.get(POSTING_SETTING_KEYS.enabled)
  return {
    launch_date: typeof launch === 'string' && isIsoDate(launch) ? launch : null,
    // On unless a super admin switched it off.
    enabled: enabled !== false,
  }
}

// ── Names ───────────────────────────────────────────────────────────────────

const PAGE = 1000
const MAX_PAGES = 100

// PostgREST answers at most 1,000 rows: read every page.
async function allRows<T>(supabase: Supabase, table: string, cols: string): Promise<T[]> {
  const out: T[] = []
  for (let page = 0; page < MAX_PAGES; page++) {
    const { data, error } = await supabase.from(table).select(cols).order('created_at', { ascending: true })
      .range(page * PAGE, page * PAGE + PAGE - 1)
    if (error) {throw error}
    const rows = (data ?? []) as unknown as T[]
    out.push(...rows)
    if (rows.length < PAGE) {break}
  }
  return out
}

/**
 * Every creator, brand, partner and contact name we hold: CRM leads (deleted
 * ones too), brand contacts, partners, marketplace creators and brands. The
 * list never leaves the server.
 */
export async function loadKnownNames(supabase: Supabase): Promise<KnownName[]> {
  const [leadsC, leadsB, contacts, partners, creators, brands] = await Promise.all([
    allRows<{ lead_id: string; name: string | null }>(supabase, 'outreach_creators', 'lead_id, name'),
    allRows<{ lead_id: string; company: string | null; domain: string | null; website: string | null }>(supabase, 'outreach_brands', 'lead_id, company, domain, website'),
    allRows<{ id: string; first_name: string | null; last_name: string | null }>(supabase, 'outreach_brand_contacts', 'id, first_name, last_name'),
    allRows<{ partner_id: string; name: string | null; company: string | null }>(supabase, 'outreach_partners', 'partner_id, name, company'),
    allRows<{ id: string; display_name: string | null; username: string | null }>(supabase, 'creators', 'id, display_name, username'),
    allRows<{ id: string; company_name: string | null }>(supabase, 'brands', 'id, company_name'),
  ])
  const out: KnownName[] = []
  const add = (name: string | null | undefined, kind: string, ref: string) => { if (name && name.trim()) {out.push({ name: name.trim(), kind, ref })} }
  for (const r of leadsC) {add(r.name, 'creator', r.lead_id)}
  for (const r of leadsB) {add(r.company, 'brand', r.lead_id); add(r.domain, 'brand', r.lead_id); add(r.website, 'brand', r.lead_id)}
  for (const r of contacts) {add(contactFullName(r.first_name, r.last_name), 'brand contact', r.id)}
  for (const r of partners) {add(r.name, 'partner', r.partner_id); add(r.company, 'partner', r.partner_id)}
  for (const r of creators) {add(r.display_name, 'creator', r.id); add(r.username, 'creator', r.id)}
  for (const r of brands) {add(r.company_name, 'brand', r.id)}
  return out
}

export interface NameApprovalRow {
  id: string; kind: string; name: string; aliases: string[]; ref_type: string | null; ref_id: string | null
  scope_note: string | null; approved_by: string | null; approved_at: string; revoked_at: string | null; revoked_by: string | null
}

/** Active approvals only: a revoked name is refused from the next check on. */
export async function loadApprovedNames(supabase: Supabase): Promise<ApprovedName[]> {
  const { data, error } = await supabase.from('post_name_approvals').select('name, aliases').is('revoked_at', null).limit(5000)
  if (error) {throw error}
  return ((data ?? []) as { name: string; aliases: string[] | null }[]).map((r) => ({ name: r.name, aliases: r.aliases ?? [] }))
}

/** Unapproved names in a piece of text (a draft, an edit, the weekly notes). */
export async function nameHits(supabase: Supabase, text: string): Promise<NameHit[]> {
  const [known, approved] = await Promise.all([loadKnownNames(supabase), loadApprovedNames(supabase)])
  return unapprovedNames(text, known, approved)
}

export async function nameCheck(supabase: Supabase, text: string): Promise<string[]> {
  return nameProblems(await nameHits(supabase, text))
}

// ── Queue ───────────────────────────────────────────────────────────────────

/** Post drafts holding a place in the queue: pending, and redo (a new version is coming). */
export async function pendingPostDrafts(supabase: Supabase): Promise<number> {
  const { count, error } = await supabase.from('post_drafts').select('id', { count: 'exact', head: true }).in('status', ['pending', 'redo'])
  if (error) {throw error}
  return count ?? 0
}

// ── The week's facts ────────────────────────────────────────────────────────

// The approved pricing lines (CLAUDE.md "Platform fee"), word for word.
export const PRICING_SHORT = 'Free marketplace for brands and creators. Managed campaigns have a 10% fee.'
export const PRICING_FULL = 'The Infoishai marketplace is free for brands and creators. You find, message and work with each other directly, with no sign-up or listing fees. When Infoishai runs a campaign for you, brands pay a 10% fee ($100 minimum) and creators pay 10% of their fee. We confirm fees in writing before work starts.'

export interface WeeklyNotes { week_of: string; wins: string | null; lessons: string | null; events: string | null; opinion_topic: string | null; updated_at: string | null }

export async function loadNotes(supabase: Supabase, weekOf: string): Promise<WeeklyNotes | null> {
  const { data, error } = await supabase.from('post_weekly_notes').select('week_of, wins, lessons, events, opinion_topic, updated_at').eq('week_of', weekOf).maybeSingle()
  if (error) {throw error}
  return (data as WeeklyNotes | null) ?? null
}

async function publicCreatorCounts(supabase: Supabase, since: string): Promise<{ total: number; new_7d: number }> {
  const excluded = await getExcludedCreatorUserIdsList(supabase)
  const base = () => supabase.from('creators').select('id', { count: 'exact', head: true }).eq('hidden_from_marketplace', false).not('user_id', 'in', excluded)
  const [all, recent] = await Promise.all([base(), base().gte('created_at', since)])
  if (all.error) {throw all.error}
  if (recent.error) {throw recent.error}
  return { total: all.count ?? 0, new_7d: recent.count ?? 0 }
}

export interface PostingContext {
  week_of: string
  notes_week_of: string
  launch_date: string | null
  enabled: boolean
  facts: PostFact[]
  plan: PlannedSlot[]
  existing: string[]
  pending: number
  cap: number
  room: number
  slots: PlannedSlot[]
  approved_names: string[]
  week_drafts: WeekDraft[]
}

/**
 * A draft already made for the week (any status but rejected): what the run
 * needs so a later post does not reuse its facts, angle or opening line.
 */
export interface WeekDraft {
  channel: PostChannel
  slot: PostSlot
  status: string
  fact_refs: string[]
  angle: string | null
  first_sentence: string
}

/**
 * Everything the weekly run may write from, as numbered facts. Only these:
 * live counts from our own database, SEO posts published in the last 14
 * days, features ticked public (with their public wording) and not used
 * yet, this week's notes, the approved pricing lines and the launch date.
 * Names come only through the approved list.
 */
export async function buildPostingContext(supabase: Supabase, weekOf: string | null, now = new Date()): Promise<PostingContext> {
  const week = weekOf ?? nextWeekOf(now)
  const notesWeek = weekOf ? addDays(weekOf, -7) : currentWeekOf(now)
  const today = now.toISOString().slice(0, 10)
  const since7 = new Date(now.getTime() - 7 * 86_400_000).toISOString()
  const since14 = new Date(now.getTime() - 14 * 86_400_000).toISOString()

  const [settings, notes, counts, posts, shipped, existingRows, pending, approved] = await Promise.all([
    readPostingSettings(supabase),
    loadNotes(supabase, notesWeek),
    publicCreatorCounts(supabase, since7),
    supabase.from('blog_posts').select('slug, title, published_at').eq('status', 'published').gte('published_at', since14).order('published_at', { ascending: false }).limit(10),
    supabase.from('post_shipped_items').select('id, public_text, marked_at, first_used_week').eq('is_public', true)
      .or(`first_used_week.is.null,first_used_week.eq.${week}`).order('marked_at', { ascending: false }).limit(20),
    supabase.from('post_drafts').select('channel, slot, status, text, fact_refs, checks, created_at').eq('week_of', week).order('created_at', { ascending: true }),
    pendingPostDrafts(supabase),
    supabase.from('post_name_approvals').select('name, aliases, scope_note').is('revoked_at', null).limit(500),
  ])
  if (posts.error) {throw posts.error}
  if (shipped.error) {throw shipped.error}
  if (existingRows.error) {throw existingRows.error}
  if (approved.error) {throw approved.error}

  const facts: PostFact[] = []
  const fact = (id: string, kind: string, text: string, source: string) => facts.push({ id, kind, text: text.trim(), source })
  fact('count:creators', 'count', `${counts.total} creators have a public profile on infoishai.com/creators (as of ${today}).`, 'database')
  fact('count:creators_new_7d', 'count', `${counts.new_7d} creators joined in the last 7 days (as of ${today}).`, 'database')
  fact('product:platforms', 'product', `Infoishai covers ${PLATFORMS.map((p) => p.name).join(', ')}.`, 'constants')
  fact('product:countries', 'product', `Infoishai covers creators in ${COUNTRIES.map((c) => c.name).join(', ')}.`, 'constants')
  fact('pricing:short', 'pricing', PRICING_SHORT, 'approved pricing line')
  fact('pricing:full', 'pricing', PRICING_FULL, 'approved pricing line')
  fact(ADVICE_FACT_ID, 'advice', ADVICE_FACT_TEXT, 'no claims')
  for (const p of (posts.data ?? []) as { slug: string; title: string; published_at: string }[]) {
    fact(`blog:${p.slug}`, 'blog', `We published "${p.title}" at infoishai.com/blog/${p.slug} on ${p.published_at.slice(0, 10)}.`, 'SEO agent blog')
  }
  for (const s of (shipped.data ?? []) as { id: string; public_text: string }[]) {
    fact(`shipped:${s.id}`, 'shipped', s.public_text, 'shipped feature, ticked public')
  }
  if (notes) {
    if (notes.wins?.trim()) {fact('note:wins', 'note', notes.wins, `weekly notes ${notesWeek}`)}
    if (notes.lessons?.trim()) {fact('note:lessons', 'note', notes.lessons, `weekly notes ${notesWeek}`)}
    if (notes.events?.trim()) {fact('note:events', 'note', notes.events, `weekly notes ${notesWeek}`)}
    if (notes.opinion_topic?.trim()) {fact('note:opinion', 'note', notes.opinion_topic, `weekly notes ${notesWeek}`)}
  }
  if (settings.launch_date) {
    fact('launch:date', 'launch', `Infoishai launches on Product Hunt on ${settings.launch_date}.`, 'posting settings')
  }
  const approvedRows = (approved.data ?? []) as { name: string; aliases: string[] | null; scope_note: string | null }[]
  for (const a of approvedRows) {
    fact(`name:${a.name}`, 'approved_name', `${a.name} is approved to name${a.scope_note ? ` (${a.scope_note})` : ''}.`, 'approved to name')
  }

  const plan = planWeek({
    weekOf: week, launchDate: settings.launch_date,
    hasOpinionTopic: !!notes?.opinion_topic?.trim(),
    hasPublicShipped: facts.some((f) => f.kind === 'shipped'),
  })
  type ExistingRow = { channel: PostChannel; slot: PostSlot; status: string; text: string; fact_refs: { id: string }[] | null; checks: Record<string, unknown> | null }
  const existingList = (existingRows.data ?? []) as ExistingRow[]
  const existing = existingList.map((r) => `${r.channel}:${r.slot}`)
  // Every draft of the week but rejected ones: the runner keeps their facts,
  // angles and opening lines out of later posts.
  const weekDrafts: WeekDraft[] = existingList.filter((r) => r.status !== 'rejected').map((r) => ({
    channel: r.channel, slot: r.slot, status: r.status,
    fact_refs: (r.fact_refs ?? []).map((f) => f.id),
    angle: typeof r.checks?.angle === 'string' ? r.checks.angle : null,
    first_sentence: firstSentence(r.text ?? ''),
  }))
  return {
    week_of: week, notes_week_of: notesWeek, launch_date: settings.launch_date, enabled: settings.enabled,
    facts, plan, existing, pending, cap: QUEUE_CAP_POST_DRAFTS, room: queueRoom(pending),
    slots: slotsToDraft(plan, existing, pending),
    approved_names: approvedRows.flatMap((a) => [a.name, ...(a.aliases ?? [])]),
    week_drafts: weekDrafts,
  }
}
