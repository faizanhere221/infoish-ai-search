import Anthropic from '@anthropic-ai/sdk'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import type { z } from 'zod'
import type { SeoConfig } from '../lib/config.ts'

// Agent 2's model calls. The system prompt (prompt.md + the active seed +
// the admin map) is the same on every call and sits behind a cache
// breakpoint. Monday proposals go through the Batch API (half price).

export type SeoTask = keyof SeoConfig['models']

interface Tokens { input: number; output: number; cache_write: number; cache_read: number; calls: number; batch: boolean }

export interface BatchRequest { custom_id: string; task: SeoTask; user: string }

type Usage = { input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null; server_tool_use?: { web_search_requests?: number } | null }

export class SeoModel {
  private client: Anthropic
  // Keyed `${model}` or `${model}|batch`.
  readonly tokens: Record<string, Tokens> = {}
  webSearches = 0

  constructor(private config: SeoConfig, private system: string, apiKey: string) {
    this.client = new Anthropic({ apiKey })
  }

  private add(model: string, u: Usage, batch: boolean) {
    const t = (this.tokens[batch ? `${model}|batch` : model] ??= { input: 0, output: 0, cache_write: 0, cache_read: 0, calls: 0, batch })
    t.input += u.input_tokens
    t.output += u.output_tokens
    t.cache_write += u.cache_creation_input_tokens ?? 0
    t.cache_read += u.cache_read_input_tokens ?? 0
    t.calls += 1
    this.webSearches += u.server_tool_use?.web_search_requests ?? 0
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
    this.add(m.model, res.usage, false)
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
    this.add(m.model, res.usage as Usage, false)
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
      this.add(msg.model, msg.usage as Usage, true)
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

  /** Estimated cost in USD (batch tokens at the batch discount). */
  cost(): number {
    let usd = 0
    for (const [key, t] of Object.entries(this.tokens)) {
      const p = this.config.prices_per_mtok[key.split('|')[0]]
      if (!p) {continue}
      const f = t.batch ? this.config.batch_discount : 1
      usd += f * (t.input * p.input + t.output * p.output + t.cache_write * p.cache_write + t.cache_read * p.cache_read) / 1_000_000
    }
    // Web search: $10 per 1,000 searches.
    usd += this.webSearches * 0.01
    return Math.round(usd * 10_000) / 10_000
  }
}
