import Anthropic from '@anthropic-ai/sdk'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import type { z } from 'zod'
import type { OutreachConfig } from './config.ts'
import type { EstimateItemInput, UsageLineInput } from './api.ts'
import { callUsdOrWorst, tokensFromChars } from '../../src/lib/costs/prices.ts'

// One wrapper for every model call. The system prompt (agent prompt +
// playbook + admin map) is the same on every call of a run and sits behind
// a cache breakpoint, so calls after the first read it from the cache.

export type Task = 'classify' | 'extract' | 'draft'

export interface TokenTotals {
  input: number
  output: number
  cache_write: number
  cache_read: number
  calls: number
}

export class RefusalError extends Error {}

// The cost ledger (v4.1 section 7): every call reserves first and settles
// after. purpose picks the fallback lane when the outreach lane is full:
// brand_reply -> the high-value reserve, classify -> contingency (opt-out
// classification only), classify_brand -> the reserve, then contingency.
export type CostPurpose = 'normal' | 'brand_reply' | 'classify' | 'classify_brand'
export interface CostGate {
  reserve(step: string, estimate: EstimateItemInput[], purpose: CostPurpose): Promise<{ ok: true; id: string | null } | { ok: false; code: string; reason: string }>
  settle(id: string | null, lines: UsageLineInput[]): Promise<void>
}
/** The ledger refused the step: it did not run (nothing was spent). */
export class BudgetDeferred extends Error {
  constructor(readonly code: string, readonly reason: string) { super(`budget: ${reason}`) }
}

// Prompt tokens media may add (upper estimates): an image up to ~1,600; a
// PDF up to 3,000 a page, pages guessed from its size, 100 at most.
const IMAGE_TOKENS = 1600
const PDF_PAGE_TOKENS = 3000
const PDF_BYTES_PER_PAGE = 50_000
export function mediaTokens(media: { media_type: string; data: string }[]): number {
  return media.reduce((n, m) => n + (m.media_type === 'application/pdf'
    ? Math.min(100, Math.max(1, Math.ceil((m.data.length * 0.75) / PDF_BYTES_PER_PAGE))) * PDF_PAGE_TOKENS
    : IMAGE_TOKENS), 0)
}
const SCHEMA_TOKENS = 2000 // structured-output schema and framing (agents/lib/ledger.ts SCHEMA_OVERHEAD_TOKENS)

type ImageBlock = { type: 'image'; source: { type: 'base64'; media_type: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'; data: string } }
type DocumentBlock = { type: 'document'; source: { type: 'base64'; media_type: 'application/pdf'; data: string } }
type TextBlock = { type: 'text'; text: string }

export class Claude {
  private client: Anthropic
  readonly tokens: Record<string, TokenTotals> = {}
  retries = 0 // answers that failed to parse and were asked again
  private usd = 0

  // outcome: the ledger line's outcome_type prefix (outreach_draft, posting_draft, ...).
  constructor(private config: Pick<OutreachConfig, 'models'>, private system: string, apiKey: string, private gate: CostGate | null = null, private outcome = 'outreach') {
    this.client = new Anthropic({ apiKey })
  }

  // media: images (png / jpeg / gif / webp) and PDFs (application/pdf).
  async run<S extends z.ZodType>(task: Task, schema: S, user: string, media: { media_type: string; data: string }[] = [], opts: { purpose?: CostPurpose; step?: string } = {}): Promise<z.infer<S>> {
    const m = this.config.models[task]
    const estimate: EstimateItemInput = {
      model: m.model,
      prompt_tokens: tokensFromChars(this.system.length) + tokensFromChars(user.length) + mediaTokens(media) + SCHEMA_TOKENS,
      max_output_tokens: m.max_tokens, batch: false, web_searches: 0, requests: 1,
    }
    const r = this.gate ? await this.gate.reserve(opts.step ?? task, [estimate], opts.purpose ?? 'normal') : { ok: true as const, id: null }
    if (!r.ok) {throw new BudgetDeferred(r.code, r.reason)}
    const lines: UsageLineInput[] = []
    try {
      return await this.call(task, schema, m, user, media, lines, estimate)
    } finally {
      if (this.gate) {await this.gate.settle(r.id, lines)}
    }
  }

  private async call<S extends z.ZodType>(
    task: Task, schema: S, m: OutreachConfig['models'][Task], user: string, media: { media_type: string; data: string }[],
    lines: UsageLineInput[], estimate: EstimateItemInput,
  ): Promise<z.infer<S>> {
    const content: (TextBlock | ImageBlock | DocumentBlock)[] = [
      ...media.map((i): ImageBlock | DocumentBlock => (i.media_type === 'application/pdf'
        ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: i.data } }
        : { type: 'image', source: { type: 'base64', media_type: i.media_type as ImageBlock['source']['media_type'], data: i.data } })),
      { type: 'text', text: user },
    ]
    const call = (maxTokens: number) => this.client.messages.parse({
      model: m.model,
      max_tokens: maxTokens,
      system: [{ type: 'text', text: this.system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content }],
      output_config: { format: zodOutputFormat(schema), effort: m.effort },
    })
    let res: Awaited<ReturnType<typeof call>>
    try {
      res = await call(m.max_tokens)
    } catch (err) {
      // A cut-off answer fails to parse before stop_reason can be read:
      // one retry with twice the room. (The failed call's tokens are not counted.)
      if (!(err instanceof Error && /parse structured output/i.test(err.message))) {throw err}
      // That call was billed but its usage is lost: counted at the estimate.
      lines.push({ model: m.model, input_tokens: estimate.prompt_tokens, output_tokens: m.max_tokens, cache_write_tokens: 0, cache_read_tokens: 0, web_searches: 0, batch: false, request_id: null, batch_id: null, tier: null, outcome_type: `${this.outcome}_${task}_unparsed`, outcome_id: null })
      this.retries++
      res = await call(Math.min(m.max_tokens * 2, 32_000))
    }
    const t = (this.tokens[m.model] ??= { input: 0, output: 0, cache_write: 0, cache_read: 0, calls: 0 })
    t.input += res.usage.input_tokens
    t.output += res.usage.output_tokens
    t.cache_write += res.usage.cache_creation_input_tokens ?? 0
    t.cache_read += res.usage.cache_read_input_tokens ?? 0
    t.calls += 1
    const requestId = (res as { _request_id?: unknown })._request_id
    lines.push({
      model: m.model, input_tokens: res.usage.input_tokens, output_tokens: res.usage.output_tokens,
      cache_write_tokens: res.usage.cache_creation_input_tokens ?? 0, cache_read_tokens: res.usage.cache_read_input_tokens ?? 0,
      web_searches: 0, batch: false, request_id: typeof requestId === 'string' ? requestId.slice(0, 255) : null, batch_id: null, tier: null,
      outcome_type: `${this.outcome}_${task}`, outcome_id: null,
    })
    // Priced per request (Haiku 5.5's band depends on this prompt's size).
    this.usd += callUsdOrWorst(m.model, {
      input_tokens: res.usage.input_tokens, output_tokens: res.usage.output_tokens,
      cache_write_tokens: res.usage.cache_creation_input_tokens ?? 0, cache_read_tokens: res.usage.cache_read_input_tokens ?? 0,
      web_searches: 0, batch: false,
    }).usd
    if (res.stop_reason === 'refusal') {throw new RefusalError(`${task}: the model declined this message`)}
    if (res.stop_reason === 'max_tokens') {throw new Error(`${task}: the answer was cut off (max_tokens ${m.max_tokens})`)}
    if (res.parsed_output == null) {throw new Error(`${task}: no structured answer`)}
    return res.parsed_output as z.infer<S>
  }

  // Cost in USD from the shared, versioned price table (src/lib/costs/prices.ts).
  cost(): number {
    return Math.round(this.usd * 10_000) / 10_000
  }
}
