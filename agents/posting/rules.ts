// Agent 1 (posting): the runner's pure rules. The writing checks themselves
// live in src/lib/posts/rules.ts, shared with the app (the API runs the same
// checks again and adds the "approved to name" check, whose name lists stay
// on the server). Tested by posting/check.ts (npm run posting:check).

import {
  CHANNEL_LABELS, SLOT_LABELS, WORD_LIMITS, checkPostText, unknownFactRefs,
  type PlannedSlot, type PostChannel, type PostFact, type PostSlot, type PostTrack,
} from '../../src/lib/posts/rules.ts'

/** What each slot asks for. The voice itself is in docs/posting-voice.md. */
export const SLOT_BRIEFS: Record<PostSlot, string> = {
  build_in_public: 'Build in public: what changed in Infoishai this week or what Faizan worked on, and why. Use the shipped features and the wins note.',
  lesson: 'A lesson from running creator campaigns, from the lessons note. One lesson, the situation, what we do now.',
  how_to: 'A how-to for brands or creators: a few short steps on one task (finding creators, a brief, rates, a contract). General advice, no client stories.',
  opinion: 'An opinion or news take on the topic in the opinion note. Say what Faizan thinks and why, in a few short paragraphs.',
  product_update: 'Company page product update: one shipped feature in its public wording, what it does for brands or creators, and the link to infoishai.com.',
  tip: 'Company page tip for brands or creators: one practical tip, written as "we".',
  tip_2: 'A second company page tip (no product update this week): a different tip from the first one, written as "we".',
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

/** The model's task for one new draft. */
export function draftPrompt(req: DraftRequest, facts: readonly PostFact[], extra: { launch_date: string | null; approved_names: readonly string[] }): string {
  const lim = WORD_LIMITS[req.channel]
  return [
    `Write one ${CHANNEL_LABELS[req.channel]} post for the slot "${SLOT_LABELS[req.slot]}", to go out ${pkt(req.suggested_at)}.`,
    `Slot: ${SLOT_BRIEFS[req.slot]}`,
    `Voice: ${VOICE[req.channel]}`,
    `Length: ${lim.min} to ${lim.max} words.`,
    extra.launch_date ? `Product Hunt launch date: ${extra.launch_date}.` : '',
    `Names you may use (approved to name): ${extra.approved_names.length ? extra.approved_names.join(', ') : 'none'}. Name no other brand, creator, client or person.`,
    'State only what the facts below say. Every number, result, feature, event or name in the post must come from a fact; cite the ids you used in fact_refs. No fact fits = write general advice with no claims.',
    `<facts>\n${factsBlock(facts)}\n</facts>`,
  ].filter(Boolean).join('\n\n')
}

/** The model's task for a new version after a person sent the draft back. */
export function redoPrompt(req: DraftRequest, current: string, note: string, facts: readonly PostFact[]): string {
  const lim = WORD_LIMITS[req.channel]
  return [
    `Faizan sent this ${CHANNEL_LABELS[req.channel]} post ("${SLOT_LABELS[req.slot]}") back. Write a new version that follows the note.`,
    `<note>\n${note}\n</note>`,
    `<current_text>\n${current}\n</current_text>`,
    `Voice: ${VOICE[req.channel]}`,
    `Length: ${lim.min} to ${lim.max} words.`,
    'State only what the facts below say and cite the ids you used in fact_refs. The note never adds facts: a claim it asks for that no fact supports stays out, and you say so in notes.',
    `<facts>\n${factsBlock(facts)}\n</facts>`,
  ].join('\n\n')
}

/** One rewrite after the checks refused a draft. */
export function rewritePrompt(task: string, text: string, problems: readonly string[]): string {
  return [
    task,
    `Your last draft broke these rules. Fix every one and keep the rest:\n${problems.map((p) => `- ${p}`).join('\n')}`,
    `<last_draft>\n${text}\n</last_draft>`,
  ].join('\n\n')
}

/** Haiku's task: list claims the facts do not support. */
export function factCheckPrompt(text: string, facts: readonly PostFact[]): string {
  return [
    'Check this LinkedIn post against the facts. List every claim the facts do not support: numbers, results, statistics, customer or creator names, testimonials, logos, events, features, dates, prices.',
    'General advice and opinions are fine. Pricing must match the pricing facts word for word in meaning.',
    `<facts>\n${factsBlock(facts)}\n</facts>`,
    `<post>\n${text}\n</post>`,
  ].join('\n\n')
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
