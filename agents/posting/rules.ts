// Agent 1 (posting): the runner's pure rules. The writing checks themselves
// live in src/lib/posts/rules.ts, shared with the app (the API runs the same
// checks again and adds the "approved to name" check, whose name lists stay
// on the server). Tested by posting/check.ts (npm run posting:check).

import {
  ADVICE_FACT_ID, CHANNEL_LABELS, PH_SLOTS, SLOT_LABELS, WORD_LIMITS, checkPostText, firstSentence, unknownFactRefs,
  type PlannedSlot, type PostChannel, type PostFact, type PostSlot, type PostTrack,
} from '../../src/lib/posts/rules.ts'

/** What each slot asks for. The voice itself is in docs/posting-voice.md. */
export const SLOT_BRIEFS: Record<PostSlot, string> = {
  build_in_public: 'Build in public: what changed in Infoishai this week or what Faizan worked on, and why. Use the shipped features and the wins note.',
  lesson: 'A lesson from running creator campaigns, told from the lessons note (note:lessons) in Faizan\'s words: one lesson, the situation, what we do now. Cite note:lessons. Not general advice. Name a brand, client or creator only when a name:* fact gives that name; otherwise describe them ("a SaaS brand", "a creator").',
  how_to: 'A how-to for brands or creators: a few short steps on one task (finding creators, a brief, rates, a contract). General advice, no client stories. Cite advice:general when no other fact fits.',
  opinion: 'An opinion or news take on the topic in the opinion note. Say what Faizan thinks and why, in a few short paragraphs.',
  product_update: 'Company page product update: one shipped feature in its public wording, what it does for brands or creators, and the link to infoishai.com.',
  tip: 'Company page tip for brands or creators: one practical tip, written as "we". Cite advice:general when no other fact fits.',
  tip_2: 'A second company page tip (no product update this week): one practical tip, written as "we". Cite advice:general when no other fact fits.',
  ph_teaser_1: 'Product Hunt teaser (Faizan): something is coming on the launch date. Say what problem it solves. No link to Product Hunt until launch day.',
  ph_teaser_2: 'Product Hunt teaser (company page): we launch on Product Hunt on the launch date, what Infoishai does in one or two lines.',
  ph_launching: 'What we are launching (Faizan): what Infoishai does, who it is for, the launch date.',
  ph_launch_day: 'Launch day (Faizan): we are live on Product Hunt today; ask people to take a look and leave feedback. Never ask for upvotes.',
  ph_launch_day_company: 'Launch day (company page): Infoishai is live on Product Hunt today, what it does, a request for feedback. Never ask for upvotes.',
  ph_thanks: 'Thank you (Faizan): thanks to everyone who looked and gave feedback. No results or rankings unless a fact gives them.',
}

export const VOICE: Record<PostChannel, string> = {
  linkedin_personal: 'Faizan, first person ("I"). Casual and direct, a founder building Infoishai from Pakistan in public.',
  linkedin_company: 'The Infoishai page, "we". Product and tips. No personal stories.',
}

export interface DraftRequest {
  week_of: string
  channel: PostChannel
  slot: PostSlot
  track: PostTrack
  suggested_at: string
}

const pkt = (iso: string) => {
  const d = new Date(Date.parse(iso) + 5 * 3_600_000)
  return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)} PKT`
}

/** The facts block: the only things a post may state. */
export function factsBlock(facts: readonly PostFact[]): string {
  return facts.map((f) => `[${f.id}] (${f.kind}) ${f.text}`).join('\n')
}

// ── The weekly fact budget ──────────────────────────────────────────────────
//
// Across both channels in one week: the platforms, the countries and the
// creator count in at most one post each; the pricing lines (short and full
// together) in at most two posts, and only on posts about the marketplace or
// managed campaigns (PRICING_SLOTS). Every other fact (shipped features, blog
// posts, notes, the new-creator count) goes in one post a week. The approved
// names, the launch date and advice:general are never limited.

/** A post already drafted this week (saved earlier, or earlier in this run). */
export interface UsedPost {
  channel: PostChannel
  slot: PostSlot
  fact_refs: readonly string[]
  angle: string | null
  first_sentence: string
}

export const PRICING_GROUP = 'pricing'
export const PRICING_WEEKLY_MAX = 2
export const PRICING_SLOTS: ReadonlySet<PostSlot> = new Set<PostSlot>(['product_update', 'build_in_public', ...PH_SLOTS])
/** Facts only one slot sees (they are its subject). */
export const RESERVED_FACTS: Readonly<Record<string, PostSlot>> = { 'note:lessons': 'lesson', 'note:opinion': 'opinion' }
export const LESSONS_FACT = 'note:lessons'

/** The budget group of a fact id, or null when it is never limited. */
export function budgetGroup(id: string): string | null {
  if (id === ADVICE_FACT_ID || id === 'launch:date' || id.startsWith('name:')) {return null}
  if (id.startsWith('pricing:')) {return PRICING_GROUP}
  return id
}

export function groupLimit(group: string): number {
  return group === PRICING_GROUP ? PRICING_WEEKLY_MAX : 1
}

/** Posts per budget group this week (a post citing both pricing lines counts once). */
export function groupUses(used: readonly UsedPost[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const p of used) {
    const groups = new Set(p.fact_refs.map(budgetGroup).filter((g): g is string => g !== null))
    for (const g of groups) {out.set(g, (out.get(g) ?? 0) + 1)}
  }
  return out
}

/**
 * The facts one slot is offered: budget left, pricing only on PRICING_SLOTS,
 * reserved notes only on their slot, and a single shipped feature kept for
 * the product update when the week has one.
 */
export function factsForSlot(slot: PostSlot, facts: readonly PostFact[], used: readonly UsedPost[], planSlots: readonly PostSlot[]): PostFact[] {
  const uses = groupUses(used)
  const shipped = facts.filter((f) => f.id.startsWith('shipped:'))
  const keepShippedFor = shipped.length === 1 && planSlots.includes('product_update') ? 'product_update' : null
  return facts.filter((f) => {
    const owner = RESERVED_FACTS[f.id]
    if (owner && owner !== slot) {return false}
    if (keepShippedFor && f.id.startsWith('shipped:') && slot !== keepShippedFor) {return false}
    const g = budgetGroup(f.id)
    if (g === null) {return true}
    if (g === PRICING_GROUP && !PRICING_SLOTS.has(slot)) {return false}
    return (uses.get(g) ?? 0) < groupLimit(g)
  })
}

/** Why a draft's fact_refs break the budget (refs outside what the slot was offered), plus the lesson rule. */
export function factBudgetProblems(slot: PostSlot, refs: readonly string[], offered: readonly PostFact[]): string[] {
  const ok = new Set(offered.map((f) => f.id))
  const problems: string[] = []
  const out = refs.filter((r) => !ok.has(r))
  if (out.length) {problems.push(`cites facts this post was not offered (used earlier this week, over the weekly limit or kept for another post): ${out.join(', ')}. Leave them out of the text too`)}
  if (slot === 'lesson' && ok.has(LESSONS_FACT) && !refs.includes(LESSONS_FACT)) {problems.push(`the lesson post must tell the lesson from ${LESSONS_FACT} and cite it`)}
  return problems
}

/** A lesson post with no lessons in the notes is not written (a question instead). */
export function lessonWithoutNotes(slot: PostSlot, facts: readonly PostFact[]): boolean {
  return slot === 'lesson' && !facts.some((f) => f.id === LESSONS_FACT)
}

/** The question when the lesson slot is skipped. */
export function noLessonsQuestion(req: DraftRequest): { subject: string; note: string; dedupe_key: string } {
  return {
    subject: "No lessons in this week's notes",
    note: [
      `Agent 1 skipped the ${SLOT_LABELS.lesson} post (${CHANNEL_LABELS[req.channel]}) for the week of ${req.week_of}: the weekly notes have no Lessons, and the lesson post comes only from them, never general advice.`,
      'Add a lesson on /admin/posts/inputs and the next run drafts it, or leave the slot empty this week.',
    ].join('\n\n'),
    dedupe_key: `post_no_lessons:${req.week_of}:${req.channel}`,
  }
}

export const WINS_FACT = 'note:wins'

/** A build-in-public post with no Wins in the notes and no public shipped feature is not written (a question instead). */
export function buildInPublicWithoutNews(slot: PostSlot, facts: readonly PostFact[]): boolean {
  return slot === 'build_in_public' && !facts.some((f) => f.id === WINS_FACT || f.id.startsWith('shipped:'))
}

/** The question when the build-in-public slot is skipped. */
export function noWinsQuestion(req: DraftRequest): { subject: string; note: string; dedupe_key: string } {
  return {
    subject: "No wins or shipped features in this week's notes",
    note: [
      `Agent 1 skipped the ${SLOT_LABELS.build_in_public} post (${CHANNEL_LABELS[req.channel]}) for the week of ${req.week_of}: the weekly notes have no Wins and no shipped feature is ticked public, so there is nothing real to build in public about.`,
      'Add a win on /admin/posts/inputs or tick a shipped feature public, and the next run drafts it, or leave the slot empty this week.',
    ].join('\n\n'),
    dedupe_key: `post_no_wins:${req.week_of}:${req.channel}`,
  }
}

// ── Same angle, same opening ────────────────────────────────────────────────

// Words that carry no idea of their own here: function words and the names
// every post shares.
const IDEA_STOP = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'if', 'then', 'so', 'of', 'to', 'in', 'on', 'at', 'for', 'with', 'from', 'by', 'as', 'about', 'into', 'over',
  'is', 'are', 'was', 'were', 'be', 'been', 'am', 'do', 'does', 'did', 'have', 'has', 'had', 'will', 'would', 'should', 'can', 'could', 'may',
  'i', 'we', 'you', 'they', 'it', 'he', 'she', 'my', 'our', 'your', 'their', 'its', 'me', 'us', 'them', 'this', 'that', 'these', 'those',
  'what', 'where', 'when', 'who', 'how', 'why', 'which', 'not', 'no', 'one', 'more', 'most', 'all', 'any', 'every', 'each', 'some', 'there', 'here',
  'just', 'very', 'really', 'now', 'than', 'too', 'also', 'up', 'out', 'week', 'today', 'post',
  'infoishai', 'creator', 'creators', 'brand', 'brands', 'campaign', 'campaigns', 'linkedin', 'faizan',
])

function stem(w: string): string {
  if (w.length > 5 && w.endsWith('ing')) {return w.slice(0, -3)}
  if (w.length > 4 && w.endsWith('ed')) {return w.slice(0, -2)}
  if (w.length > 4 && w.endsWith('es')) {return w.slice(0, -2)}
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) {return w.slice(0, -1)}
  return w
}

/** The content words of a sentence, stemmed, without the shared stop words. */
export function ideaWords(s: string): Set<string> {
  const words = s.toLowerCase().replace(/['’]/g, '').match(/[\p{L}\p{N}]+/gu) ?? []
  return new Set(words.filter((w) => !IDEA_STOP.has(w) && w.length > 1).map(stem))
}

/**
 * Two lines carry the same main idea: at least two content words in common
 * and they cover 60% of the shorter line, or half of both lines together.
 */
export function sameIdea(a: string, b: string): boolean {
  const A = ideaWords(a)
  const B = ideaWords(b)
  if (A.size === 0 || B.size === 0) {return false}
  let common = 0
  for (const w of A) {if (B.has(w)) {common++}}
  const union = A.size + B.size - common
  return (common >= 2 && common / Math.min(A.size, B.size) >= 0.6) || common / union >= 0.5
}

/** A draft that repeats an earlier post's opening idea or angle (the later one is redrafted once). */
export function duplicateAngleProblems(text: string, angle: string, earlier: readonly UsedPost[]): string[] {
  const first = firstSentence(text)
  const problems: string[] = []
  for (const p of earlier) {
    const label = `${CHANNEL_LABELS[p.channel]}, ${SLOT_LABELS[p.slot]}`
    if (sameIdea(first, p.first_sentence)) {problems.push(`opens with the same idea as the ${label} post ("${p.first_sentence.slice(0, 120)}"). Pick another angle and opening`)}
    else if (angle.trim() && p.angle && sameIdea(angle, p.angle)) {problems.push(`same angle as the ${label} post ("${p.angle.slice(0, 120)}"). Pick another angle`)}
  }
  return problems
}

/** The "used this week" block every draft and redo gets. */
export function usedBlock(used: readonly UsedPost[], facts: readonly PostFact[], offered: readonly PostFact[]): string {
  const offeredIds = new Set(offered.map((f) => f.id))
  const withheld = facts.filter((f) => !offeredIds.has(f.id)).map((f) => f.id)
  const posts = used.map((p) => `- ${CHANNEL_LABELS[p.channel]}, ${SLOT_LABELS[p.slot]}: angle "${p.angle ?? 'not recorded'}"; opens "${p.first_sentence}"; facts ${p.fact_refs.join(', ') || 'none'}`)
  return [
    '<used_this_week>',
    posts.length ? `Posts already drafted this week:\n${posts.join('\n')}` : 'No other post drafted this week yet.',
    withheld.length ? `Facts not offered to this post (used this week, over the weekly limit or kept for another post): ${withheld.join(', ')}. Do not state them.` : '',
    '</used_this_week>',
    'Pick a different angle and a different opening line from every post above.',
  ].filter(Boolean).join('\n')
}

/** The budget used so far, one line (printed by the run for each slot). */
export function budgetSummary(used: readonly UsedPost[]): string {
  const uses = groupUses(used)
  const parts = [...uses.entries()].map(([g, n]) => `${g} ${n}/${groupLimit(g)}`)
  return parts.length ? parts.join(', ') : 'nothing used yet'
}

const PICK_FIRST = 'First pick: fill angle (one line: the single idea of this post), opening_idea (what the first sentence says) and fact_refs (the facts you will use, only from the facts below). Then write text from those facts only. No fact fits = cite advice:general and make no claims about Infoishai. Do not add the platforms, countries, creator count or pricing to a post unless the post is about them.'

/** The model's task for one new draft. */
export function draftPrompt(
  req: DraftRequest, facts: readonly PostFact[],
  extra: { launch_date: string | null; approved_names: readonly string[]; used?: string },
): string {
  const lim = WORD_LIMITS[req.channel]
  return [
    `Write one ${CHANNEL_LABELS[req.channel]} post for the slot "${SLOT_LABELS[req.slot]}", to go out ${pkt(req.suggested_at)}.`,
    `Slot: ${SLOT_BRIEFS[req.slot]}`,
    `Voice: ${VOICE[req.channel]}`,
    `Length: ${lim.min} to ${lim.max} words.`,
    extra.launch_date ? `Product Hunt launch date: ${extra.launch_date}.` : '',
    `Names you may use (approved to name): ${extra.approved_names.length ? extra.approved_names.join(', ') : 'none'}. Name no other brand, creator, client or person.`,
    'State only what the facts below say. Every number, result, feature, event or name in the post must come from a fact; cite the ids you used in fact_refs.',
    PICK_FIRST,
    extra.used ?? '',
    `<facts>\n${factsBlock(facts)}\n</facts>`,
  ].filter(Boolean).join('\n\n')
}

/** The model's task for a new version after a person sent the draft back. */
export function redoPrompt(req: DraftRequest, current: string, note: string, facts: readonly PostFact[], used = ''): string {
  const lim = WORD_LIMITS[req.channel]
  return [
    `Faizan sent this ${CHANNEL_LABELS[req.channel]} post ("${SLOT_LABELS[req.slot]}") back. Write a new version that follows the note.`,
    `<note>\n${note}\n</note>`,
    `<current_text>\n${current}\n</current_text>`,
    `Voice: ${VOICE[req.channel]}`,
    `Length: ${lim.min} to ${lim.max} words.`,
    'State only what the facts below say and cite the ids you used in fact_refs. The note never adds facts: a claim it asks for that no fact supports stays out, and you say so in notes.',
    PICK_FIRST,
    used,
    `<facts>\n${factsBlock(facts)}\n</facts>`,
  ].filter(Boolean).join('\n\n')
}

/** One rewrite after the checks refused a draft. */
export function rewritePrompt(task: string, text: string, problems: readonly string[]): string {
  return [
    task,
    `Your last draft broke these rules. Fix every one and keep the rest:\n${problems.map((p) => `- ${p}`).join('\n')}`,
    `<last_draft>\n${text}\n</last_draft>`,
  ].join('\n\n')
}

/** Haiku's task: list claims the facts do not support, and openings that repeat an earlier post. */
export function factCheckPrompt(text: string, facts: readonly PostFact[], earlier: readonly UsedPost[] = []): string {
  const posts = earlier.map((p) => `- ${p.slot}: angle "${p.angle ?? 'not recorded'}"; opens "${p.first_sentence}"`)
  return [
    'Check this LinkedIn post against the facts. List every claim the facts do not support: numbers, results, statistics, customer or creator names, testimonials, logos, events, features, dates, prices.',
    'General advice and opinions are fine. Pricing must match the pricing facts word for word in meaning.',
    posts.length
      ? `Also list in repeats_earlier every earlier post below whose main idea the new post's first sentence repeats, even in other words (same advice, same point). Different topics are fine; leave it empty when nothing repeats.\n<earlier_posts>\n${posts.join('\n')}\n</earlier_posts>`
      : 'There are no earlier posts this week: repeats_earlier stays empty.',
    `<facts>\n${factsBlock(facts)}\n</facts>`,
    `<post>\n${text}\n</post>`,
  ].join('\n\n')
}

/** Earlier posts the fact check says the new one repeats, as problems. */
export function repeatProblems(repeats: readonly { slot: string; why: string }[]): string[] {
  return repeats.map((r) => `repeats the main idea of the earlier ${r.slot} post (${r.why.slice(0, 200)}). Pick another angle and opening`)
}

/** The code checks the runner runs before the model check and before saving. */
export function localProblems(text: string, channel: PostChannel, track: PostTrack, refs: readonly string[], facts: readonly PostFact[]): string[] {
  const problems = [...checkPostText(text, channel, track).problems]
  if (refs.length === 0) {problems.push('cite at least one fact id in fact_refs')}
  const unknown = unknownFactRefs(refs, facts)
  if (unknown.length) {problems.push(`cites facts the context did not give: ${unknown.join(', ')}`)}
  return problems
}

/** Unsupported claims from the fact check, as problems. */
export function claimProblems(unsupported: readonly { claim: string; why: string }[]): string[] {
  return unsupported.map((u) => `unsupported claim: "${u.claim.slice(0, 200)}" (${u.why.slice(0, 200)})`)
}

export type WeeklySkip = 'posting_off' | 'queue_full' | 'nothing_to_draft' | null

/** Why the weekly run drafts nothing, or null when it has slots to draft. */
export function weeklySkip(ctx: { enabled: boolean; room: number; slots: readonly PlannedSlot[] }): WeeklySkip {
  if (!ctx.enabled) {return 'posting_off'}
  if (ctx.room <= 0) {return 'queue_full'}
  if (ctx.slots.length === 0) {return 'nothing_to_draft'}
  return null
}

/** API answers that stop the whole run (no point trying the next slot). */
export function stopsRun(code: string | undefined): boolean {
  return code === 'queue_full' || code === 'posting_off' || code === 'posting_migration_needed'
}

/** The question item when a slot still breaks the rules after the rewrite. */
export function refusedQuestion(req: DraftRequest, problems: readonly string[]): { subject: string; note: string; dedupe_key: string } {
  return {
    subject: `Post not drafted: ${CHANNEL_LABELS[req.channel]}, ${SLOT_LABELS[req.slot]}`,
    note: [
      `Agent 1 wrote the ${SLOT_LABELS[req.slot]} post for the week of ${req.week_of} twice and both versions broke the posting rules, so nothing was saved.`,
      `Problems:\n${problems.slice(0, 10).map((p) => `- ${p}`).join('\n')}`,
      'Add facts on /admin/posts/inputs (notes, shipped features) or write this one yourself. The next weekly run tries again when the slot is still open.',
    ].join('\n\n'),
    dedupe_key: `post_refused:${req.week_of}:${req.channel}:${req.slot}`,
  }
}
