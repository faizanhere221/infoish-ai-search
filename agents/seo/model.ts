import Anthropic from '@anthropic-ai/sdk'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import type { z } from 'zod'
import type { SeoConfig } from '../lib/config.ts'
import type { UsageLineInput } from '../lib/api.ts'
import { callUsdOrWorst } from '../../src/lib/costs/prices.ts'

// Agent 2's model calls. The system prompt (prompt.md + the active seed +
// the admin map) is the same on every call and sits behind a cache
// breakpoint. Monday proposals go through the Batch API (half price).
// Every paid request leaves a usage line (lines / takeLines()) that the run
// settles its cost-ledger reservation with; prices come from the shared,
// versioned table (src/lib/costs/prices.ts), never from config.

export type SeoTask = keyof SeoConfig['models']

interface Tokens { input: number; output: number; cache_write: number; cache_read: number; calls: number; batch: boolean }

export interface BatchRequest { custom_id: string; task: SeoTask; user: string }

type Usage = { input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null; server_tool_use?: { web_search_requests?: number } | null }

export class SeoModel {
  private client: Anthropic
  // Keyed `${model}` or `${model}|batch`.
  readonly tokens: Record<string, Tokens> = {}
  webSearches = 0
  private usd = 0
  private lines: UsageLineInput[] = []

  constructor(private config: SeoConfig, readonly system: string, apiKey: string) {
    this.client = new Anthropic({ apiKey })
  }

  private add(model: string, u: Usage, batch: boolean, meta: { request_id?: string | null; batch_id?: string | null; outcome_id?: string | null; outcome_type?: string | null } = {}) {
    const t = (this.tokens[batch ? `${model}|batch` : model] ??= { input: 0, output: 0, cache_write: 0, cache_read: 0, calls: 0, batch })
    const line: UsageLineInput = {
      model,
      input_tokens: u.input_tokens,
      output_tokens: u.output_tokens,
      cache_write_tokens: u.cache_creation_input_tokens ?? 0,
      cache_read_tokens: u.cache_read_input_tokens ?? 0,
      web_searches: u.server_tool_use?.web_search_requests ?? 0,
      batch,
      request_id: meta.request_id ?? null,
      batch_id: meta.batch_id ?? null,
      tier: null,
      outcome_type: meta.outcome_type ?? null,
      outcome_id: meta.outcome_id ?? null,
    }
    t.input += line.input_tokens
    t.output += line.output_tokens
    t.cache_write += line.cache_write_tokens
    t.cache_read += line.cache_read_tokens
    t.calls += 1
    this.webSearches += line.web_searches
    this.usd += callUsdOrWorst(model, line).usd
    this.lines.push(line)
  }

  /** Usage lines since the last call: what the current step settles with. */
  takeLines(): UsageLineInput[] {
    const out = this.lines
    this.lines = []
    return out
  }

  private systemBlocks() {
    return [{ type: 'text' as const, text: this.system, cache_control: { type: 'ephemeral' as const } }]
  }

  async run<S extends z.ZodType>(task: SeoTask, schema: S, user: string): Promise<z.infer<S>> {
    const m = this.config.models[task]
    const res = await this.client.messages.parse({
      model: m.model,
      max_tokens: m.max_tokens,
      system: this.systemBlocks(),
      messages: [{ role: 'user', content: user }],
      output_config: { format: zodOutputFormat(schema), effort: m.effort },
    })
    this.add(m.model, res.usage, false, { request_id: requestId(res), outcome_type: `seo_${task}` })
    if (res.stop_reason === 'refusal') {throw new Error(`${task}: the model declined`)}
    if (res.stop_reason === 'max_tokens') {throw new Error(`${task}: the answer was cut off (max_tokens ${m.max_tokens})`)}
    if (res.parsed_output == null) {throw new Error(`${task}: no structured answer`)}
    return res.parsed_output as z.infer<S>
  }

  /**
   * What one competitor page covers, from web search limited to that
   * competitor's domain, one search at most. Plain text, 2,000 characters.
   */
  async searchPage(url: string, domain: string, ourTopics: string): Promise<string> {
    const m = this.config.models.search
    const res = await this.client.messages.create({
      model: m.model,
      max_tokens: m.max_tokens,
      system: this.systemBlocks(),
      tools: [{ type: 'web_search_20260209', name: 'web_search', max_uses: 1, allowed_domains: [domain] }],
      messages: [{
        role: 'user',
        content: `Competitor page: ${url}\n\nSearch for this page (one search). In at most 5 short lines say: its topic, the search intent it targets, which of our clusters it overlaps (${ourTopics}), and anything it covers that we have no page for. Facts from the page only, no guesses. If the search finds nothing, say "Not found".`,
      }],
    })
    this.add(m.model, res.usage as Usage, false, { request_id: requestId(res), outcome_type: 'seo_web_search', outcome_id: url.slice(0, 255) })
    const text = res.content.filter((b): b is Anthropic.TextBlock => b.type === 'text').map((b) => b.text).join('\n').trim()
    return (text || 'Not found').slice(0, 2000)
  }

  /** Starts a Batch API job; each request answers with the schema's JSON. */
  async startBatch(requests: BatchRequest[], schema: z.ZodType): Promise<string> {
    const fmt = zodOutputFormat(schema)
    const batch = await this.client.messages.batches.create({
      requests: requests.map((r) => {
        const m = this.config.models[r.task]
        return {
          custom_id: r.custom_id,
          params: {
            model: m.model,
            max_tokens: m.max_tokens,
            system: this.systemBlocks(),
            messages: [{ role: 'user' as const, content: r.user }],
            output_config: { format: { type: 'json_schema' as const, schema: fmt.schema }, effort: m.effort },
          },
        }
      }),
    })
    return batch.id
  }

  /** Waits for a batch up to waitMs (polling every 60 s). Returns true when it ended. */
  async waitBatch(id: string, waitMs: number): Promise<boolean> {
    const until = Date.now() + waitMs
    for (;;) {
      const b = await this.client.messages.batches.retrieve(id)
      if (b.processing_status === 'ended') {return true}
      if (Date.now() + 60_000 > until) {return false}
      await new Promise((r) => setTimeout(r, 60_000))
    }
  }

  /** Results of an ended batch, parsed with the schema; failures as errors per custom_id. */
  async batchResults<S extends z.ZodType>(id: string, schema: S): Promise<Map<string, { ok: true; value: z.infer<S> } | { ok: false; error: string }>> {
    const out = new Map<string, { ok: true; value: z.infer<S> } | { ok: false; error: string }>()
    for await (const r of await this.client.messages.batches.results(id)) {
      if (r.result.type !== 'succeeded') {
        out.set(r.custom_id, { ok: false, error: r.result.type })
        continue
      }
      const msg = r.result.message
      this.add(msg.model, msg.usage as Usage, true, { batch_id: id, outcome_type: 'seo_batch_request', outcome_id: r.custom_id })
      if (msg.stop_reason !== 'end_turn') {
        out.set(r.custom_id, { ok: false, error: `stop_reason ${msg.stop_reason}` })
        continue
      }
      const text = msg.content.filter((b): b is Anthropic.TextBlock => b.type === 'text').map((b) => b.text).join('')
      let json: unknown
      try { json = JSON.parse(text) } catch { out.set(r.custom_id, { ok: false, error: 'not JSON' }); continue }
      const parsed = schema.safeParse(json)
      out.set(r.custom_id, parsed.success ? { ok: true, value: parsed.data } : { ok: false, error: 'did not match the schema' })
    }
    return out
  }

  /** Cost so far in USD, each request priced on its own (band, batch, web search). */
  cost(): number {
    return Math.round(this.usd * 10_000) / 10_000
  }
}

function requestId(res: unknown): string | null {
  const id = (res as { _request_id?: unknown } | null)?._request_id
  return typeof id === 'string' ? id.slice(0, 255) : null
}
