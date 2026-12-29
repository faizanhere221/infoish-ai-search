// Agent 1 (posting). Drafts LinkedIn posts into Approvals (type post_draft);
// it never posts anything. Faizan approves, copies the text, posts it
// himself and marks it posted with the URL on /admin/posts.
//
//   npm run posting          weekly run: pending redos first, then next week's drafts
//                            (Railway cron 0 13 * * 0 UTC = Sunday 18:00 PKT)
//   npm run posting:redo     redos only (Railway cron 0 13 * * 1-6 UTC = 18:00 PKT, Monday to Saturday);
//                            no redo waiting = no model call, the run is logged with skipped: no_redos
//   npm run posting:dry      the weekly run without saving anything (prints the drafts)
// Options: --week 2027-01-04 (a Monday: draft that week instead of the next one)
//
// Facts come only from GET /api/admin/posts/context (live counts, shipped
// features ticked public, published SEO posts, the weekly notes, pricing
// lines, the launch date, names approved to use). Every draft passes the code
// checks (src/lib/posts/rules.ts) and a Haiku fact check before it is saved;
// one rewrite, then the slot is left open with a question in Approvals.
// The API runs the checks again and adds the "approved to name" check.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AdminApi, ApiError } from '../lib/api.ts'
import { BudgetDeferred, Claude } from '../lib/claude.ts'
import { Ledger } from '../lib/ledger.ts'
import { loadPostingConfig, type PostingConfig } from '../lib/config.ts'
import { AGENTS_DIR, REPO_DIR, loadEnv, requireEnv } from '../lib/env.ts'
import { CHANNEL_LABELS, SLOT_LABELS, firstSentence, isMonday, type PlannedSlot, type PostFact } from '../../src/lib/posts/rules.ts'
import {
  budgetSummary, buildInPublicWithoutNews, claimProblems, draftPrompt, duplicateAngleProblems, factBudgetProblems, factCheckPrompt, factsForSlot, lessonWithoutNotes,
  localProblems, noLessonsQuestion, noWinsQuestion, redoPrompt, refusedQuestion, repeatProblems, rewritePrompt, stopsRun, usedBlock, weeklySkip,
  type DraftRequest, type UsedPost,
} from './rules.ts'
import { draftSchema, factCheckSchema, type DraftAnswer } from './schemas.ts'

interface Args { dryRun: boolean; redoOnly: boolean; week: string | null }

function parseArgs(argv: string[]): Args {
  const a: Args = { dryRun: false, redoOnly: false, week: null }
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]
    if (k === '--dry-run') {a.dryRun = true}
    else if (k === '--redo') {a.redoOnly = true}
    else if (k === '--week') {
      const v = argv[++i] ?? ''
      if (!isMonday(v)) {throw new Error('--week needs a Monday like 2027-01-04')}
      a.week = v
    } else {throw new Error(`Unknown option ${k}`)}
  }
  if (a.week && a.redoOnly) {throw new Error('--week is for the weekly run, not --redo')}
  return a
}

interface PostingContext {
  week_of: string
  launch_date: string | null
  enabled: boolean
  facts: PostFact[]
  room: number
  pending: number
  cap: number
  plan: PlannedSlot[]
  slots: PlannedSlot[]
  approved_names: string[]
  week_drafts: UsedPost[]
}

interface RedoItem {
  draft: { id: string; week_of: string; channel: DraftRequest['channel']; slot: DraftRequest['slot']; track: DraftRequest['track']; suggested_at: string; text: string; fact_refs: { id: string; text: string }[] }
  redo_note: string | null
  facts: PostFact[]
}

type SaveResult = { kind: 'saved' } | { kind: 'skip'; reason: string } | { kind: 'stop'; code: string } | { kind: 'problems'; problems: string[] }
type Outcome = { kind: 'saved'; attempts: number; post: UsedPost } | { kind: 'refused'; problems: string[] } | { kind: 'skip'; reason: string } | { kind: 'stop'; code: string }

/** What one slot may use: the facts offered to it (the budget applied) and the posts already drafted this week. */
interface SlotBudget { offered: readonly PostFact[]; earlier: readonly UsedPost[] }

const errCode = (err: unknown) => (err instanceof ApiError ? (err.body as { code?: string } | null)?.code : undefined)
const errProblems = (err: unknown) => (err instanceof ApiError ? ((err.body as { problems?: string[] } | null)?.problems ?? []) : [])

/** An API refusal mapped to what the run does next. Anything unexpected is rethrown. */
function saveError(err: unknown): SaveResult {
  const code = errCode(err)
  if (code === 'post_rules') {return { kind: 'problems', problems: errProblems(err) }}
  if (code && stopsRun(code)) {return { kind: 'stop', code }}
  if (code === 'already_drafted' || code === 'not_planned' || code === 'not_redo' || code === 'conflict') {return { kind: 'skip', reason: code }}
  throw err
}

/** Dry run: the budget a slot was given, so the reviewer sees it work. */
function printBudget(used: readonly UsedPost[], facts: readonly PostFact[], offered: readonly PostFact[]) {
  const ids = new Set(offered.map((f) => f.id))
  const withheld = facts.filter((f) => !ids.has(f.id)).map((f) => f.id)
  console.log(`  used this week: ${used.length ? used.map((p) => `${p.slot} [${p.fact_refs.join(', ')}]`).join('; ') : 'none'}`)
  console.log(`  budget: ${budgetSummary(used)}`)
  console.log(`  not offered: ${withheld.join(', ') || 'none'}`)
}

function printDraft(label: string, a: DraftAnswer) {
  console.log(`\n--- ${label} ---\nangle: ${a.angle}\nopening: ${a.opening_idea}\n\n${a.text}\n\nfacts: ${a.fact_refs.join(', ')}\n`)
}

function readDoc(rel: string): string {
  return readFileSync(join(REPO_DIR, rel), 'utf8')
}

/**
 * Draft, check (code: writing rules, fact budget, same angle; then Haiku:
 * claims and repeated openings), save. One rewrite with every problem when
 * a check or the API refuses; still refused = nothing saved.
 */
async function produce(
  claude: Claude, cfg: PostingConfig, task: string, req: DraftRequest, budget: SlotBudget,
  save: (a: DraftAnswer, checks: Record<string, unknown>) => Promise<SaveResult>,
): Promise<Outcome> {
  const { offered, earlier } = budget
  const earlierSlots = new Set(earlier.map((p) => p.slot as string))
  let prompt = task
  let problems: string[] = []
  for (let attempt = 0; attempt <= cfg.max_rewrites; attempt++) {
    const a = await claude.run('draft', draftSchema, prompt, [], { step: `draft:${req.channel}:${req.slot}` })
    a.text = a.text.trim()
    a.angle = a.angle.trim()
    a.fact_refs = [...new Set(a.fact_refs.map((r) => r.trim()).filter(Boolean))]
    problems = [
      ...localProblems(a.text, req.channel, req.track, a.fact_refs, offered),
      ...factBudgetProblems(req.slot, a.fact_refs, offered),
      ...duplicateAngleProblems(a.text, a.angle, earlier),
    ]
    if (problems.length === 0) {
      const fc = await claude.run('classify', factCheckSchema, factCheckPrompt(a.text, offered, earlier), [], { step: `check:${req.channel}:${req.slot}` })
      // Only slots that are really earlier posts count (the model may name one that is not).
      problems = [...claimProblems(fc.unsupported), ...repeatProblems(fc.repeats_earlier.filter((r) => earlierSlots.has(r.slot)))]
    }
    if (problems.length === 0) {
      const s = await save(a, {
        code_checks: 'passed', fact_check: 'passed', attempts: attempt + 1, notes: a.notes.trim().slice(0, 500) || null,
        angle: a.angle.slice(0, 300), opening_idea: a.opening_idea.trim().slice(0, 300),
      })
      if (s.kind === 'saved') {
        const post: UsedPost = { channel: req.channel, slot: req.slot, fact_refs: a.fact_refs, angle: a.angle, first_sentence: firstSentence(a.text) }
        return { kind: 'saved', attempts: attempt + 1, post }
      }
      if (s.kind === 'skip' || s.kind === 'stop') {return s}
      problems = s.problems
    }
    console.log(`  ${req.slot}: attempt ${attempt + 1} refused: ${problems.join('; ')}`)
    prompt = rewritePrompt(task, a.text, problems)
  }
  return { kind: 'refused', problems }
}

async function main() {
  loadEnv()
  const args = parseArgs(process.argv.slice(2))
  const cfg = loadPostingConfig()
  if (!cfg.enabled) {console.log('Agent 1 is switched off in posting/config.yaml (enabled: false).'); return}

  const base = process.env.INFOISHAI_API_URL || 'http://localhost:3000'
  const key = requireEnv('AGENT_POSTING_KEY')
  const api = new AdminApi(base, key) // runs, cost ledger, questions
  const posts = new AdminApi(base, key, 'posts')

  const mode = args.redoOnly ? 'redo' : 'weekly'
  const run = args.dryRun ? null : (await api.startRun(true, { mode, lane: 'posting' })).run
  const counts: Record<string, unknown> = { mode, drafted: 0, refused: 0, redone: 0, redo_refused: 0, questions: 0 }
  const ledger = new Ledger(api, 'posting', () => run?.id ?? null, !!run)
  const gate = { reserve: (step: string, est: Parameters<Ledger['reserve']>[1]) => ledger.reserve(step, est), settle: ledger.settle.bind(ledger) }

  // The model client is made only when there is something to write: no redo
  // waiting and nothing to draft = no model call at all.
  let claude: Claude | null = null
  const model = () => {
    if (!claude) {
      const system = [
        readFileSync(join(AGENTS_DIR, 'posting', 'prompt.md'), 'utf8'),
        `# docs/posting-voice.md\n\n${readDoc('docs/posting-voice.md')}`,
        `# docs/playbook.md\n\n${readDoc('docs/playbook.md')}`,
        `# docs/agent-admin-map.md\n\n${readDoc('docs/agent-admin-map.md')}`,
      ].join('\n\n---\n\n')
      claude = new Claude({ models: { classify: cfg.models.classify, extract: cfg.models.draft, draft: cfg.models.draft } }, system, requireEnv('ANTHROPIC_API_KEY'), run ? gate : null, 'posting')
    }
    return claude
  }

  const ask = async (q: { subject: string; note: string; dedupe_key: string }) => {
    if (!run) {console.log(`  Would add a question: ${q.subject}`); return}
    try {
      const r = await api.addApproval({ type: 'question', priority: 'normal', subject: q.subject, note: q.note, dedupe_key: q.dedupe_key, run_id: run.id })
      if (!r.duplicate) {counts.questions = Number(counts.questions) + 1}
    } catch (err) {
      console.warn(`  Could not add the question: ${err instanceof Error ? err.message : err}`)
    }
  }

  let fatal: string | null = null
  let partial = false
  try {
    // 1. Redos: drafts Faizan sent back with a note.
    const { enabled, redos } = await posts.request<{ enabled: boolean; redos: RedoItem[] }>('GET', '/redos')
    if (redos.length === 0) {
      counts.redos = 'skipped: no_redos'
      if (args.redoOnly) {counts.skipped = 'no_redos'}
      console.log('No redo waiting.')
    } else if (!enabled) {
      counts.skipped = 'posting_off'
      console.log('Posting is switched off on /admin/posts.')
    } else {
      // The other drafts of each redo's week: their facts and angles stay out of the new version.
      const weekContexts = new Map<string, PostingContext>()
      const weekContext = async (week: string) => {
        let c = weekContexts.get(week)
        if (!c) {
          c = (await posts.request<{ context: PostingContext }>('GET', `/context?week=${week}`)).context
          weekContexts.set(week, c)
        }
        return c
      }
      for (const item of redos.slice(0, cfg.max_redos_per_run)) {
        const d = item.draft
        const req: DraftRequest = { week_of: d.week_of, channel: d.channel, slot: d.slot, track: d.track, suggested_at: d.suggested_at }
        const wc = await weekContext(d.week_of)
        const others = (wc.week_drafts ?? []).filter((w) => !(w.channel === d.channel && w.slot === d.slot))
        // A redo may also cite the facts the first version used.
        const earlierFacts: PostFact[] = d.fact_refs.filter((f) => !item.facts.some((x) => x.id === f.id)).map((f) => ({ id: f.id, kind: 'earlier', text: f.text, source: 'first version' }))
        const base = factsForSlot(d.slot, item.facts, others, wc.plan.map((p) => p.slot))
        const offered = [...base, ...earlierFacts, ...item.facts.filter((f) => d.fact_refs.some((r) => r.id === f.id) && !base.some((b) => b.id === f.id))]
        const used = usedBlock(others, item.facts, offered)
        console.log(`Redo ${CHANNEL_LABELS[d.channel]}, ${SLOT_LABELS[d.slot]} (week of ${d.week_of})`)
        if (!run) {printBudget(others, item.facts, offered)}
        const out = await produce(model(), cfg, redoPrompt(req, d.text, item.redo_note ?? '', offered, used), req, { offered, earlier: others }, async (a, checks) => {
          if (!run) {printDraft(`${d.slot} (redo)`, a); return { kind: 'saved' }}
          try {
            await posts.request('POST', `/drafts/${encodeURIComponent(d.id)}/redo`, { text: a.text, fact_refs: a.fact_refs, checks, run_id: run.id })
            return { kind: 'saved' }
          } catch (err) { return saveError(err) }
        })
        if (out.kind === 'saved') {counts.redone = Number(counts.redone) + 1}
        else if (out.kind === 'refused') {counts.redo_refused = Number(counts.redo_refused) + 1; partial = true; await ask(refusedQuestion(req, out.problems))}
        else if (out.kind === 'stop') {counts.stopped = out.code; break}
      }
    }

    // 2. The week (weekly run only).
    if (!args.redoOnly && !counts.stopped) {
      const { context: ctx } = await posts.request<{ context: PostingContext }>('GET', `/context${args.week ? `?week=${args.week}` : ''}`)
      counts.week_of = ctx.week_of
      const skip = weeklySkip(ctx)
      if (skip) {
        counts.skipped = skip
        console.log(skip === 'queue_full' ? `Skipped: ${ctx.pending} post drafts are waiting (cap ${ctx.cap}).` : `Skipped: ${skip}.`)
      } else {
        // Drafts saved earlier this week, then each post this run saves.
        const used: UsedPost[] = [...(ctx.week_drafts ?? [])]
        const planSlots = ctx.plan.map((p) => p.slot)
        for (const s of ctx.slots.slice(0, cfg.max_drafts_per_run)) {
          const req: DraftRequest = { week_of: ctx.week_of, channel: s.channel, slot: s.slot, track: s.track, suggested_at: s.suggested_at }
          console.log(`Draft ${CHANNEL_LABELS[s.channel]}, ${SLOT_LABELS[s.slot]} (${s.date})`)
          if (lessonWithoutNotes(s.slot, ctx.facts)) {
            // The lesson post comes only from the weekly notes, never general advice.
            counts.no_lessons = true
            console.log('  Skipped: no Lessons in the weekly notes.')
            await ask(noLessonsQuestion(req))
            continue
          }
          if (buildInPublicWithoutNews(s.slot, ctx.facts)) {
            // Nothing happened to build in public about: no model call, no invented week.
            counts.no_wins = true
            console.log('  Skipped: no Wins in the weekly notes and no public shipped feature.')
            await ask(noWinsQuestion(req))
            continue
          }
          const offered = factsForSlot(s.slot, ctx.facts, used, planSlots)
          if (!run) {printBudget(used, ctx.facts, offered)}
          const task = draftPrompt(req, offered, { launch_date: ctx.launch_date, approved_names: ctx.approved_names, used: usedBlock(used, ctx.facts, offered) })
          const out = await produce(model(), cfg, task, req, { offered, earlier: [...used] }, async (a, checks) => {
            if (!run) {printDraft(s.slot, a); return { kind: 'saved' }}
            try {
              await posts.request('POST', '/drafts', { week_of: ctx.week_of, channel: s.channel, slot: s.slot, text: a.text, fact_refs: a.fact_refs, checks, run_id: run.id })
              return { kind: 'saved' }
            } catch (err) { return saveError(err) }
          })
          if (out.kind === 'saved') {counts.drafted = Number(counts.drafted) + 1; used.push(out.post)}
          else if (out.kind === 'refused') {counts.refused = Number(counts.refused) + 1; partial = true; await ask(refusedQuestion(req, out.problems))}
          else if (out.kind === 'stop') {counts.stopped = out.code; break}
        }
      }
    }
  } catch (err) {
    if (err instanceof BudgetDeferred) {
      // The posting lane ($2 a month) or the shared cap refused: the rest waits for the next run.
      counts.deferred = err.reason
      partial = true
      console.log(`Stopped for budget: ${err.reason}`)
    } else {
      fatal = err instanceof Error ? err.message : String(err)
    }
  }

  const c = claude as Claude | null
  const cost = c?.cost() ?? 0
  counts.ledger_reserved = ledger.reserved
  counts.ledger_deferred = ledger.deferred
  counts.ledger_settle_errors = ledger.settleErrors
  if (c) {console.log(`Tokens: ${JSON.stringify(c.tokens)}  Cost: $${cost.toFixed(4)}`)}
  if (!run && c && cost > 0) {
    try {
      await api.recordDryRun({ ...counts, tokens: c.tokens, dry_run: true }, cost, fatal)
    } catch (err) {
      console.warn(`Could not record the dry run's cost: ${err instanceof Error ? err.message : err}`)
    }
  }
  if (run) {
    await api.finishRun(run.id, {
      status: fatal ? 'error' : partial ? 'partial' : 'ok',
      counts: { ...counts, tokens: c?.tokens ?? {} },
      cost_usd: cost,
      error: fatal,
    })
  }
  console.log(`Done: ${JSON.stringify(counts)}`)
  if (fatal) {
    console.error(`Run failed: ${fatal}`)
    process.exitCode = 1
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = 1
})
