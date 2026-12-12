import Anthropic from '@anthropic-ai/sdk'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import type { z } from 'zod'
import type { OutreachConfig } from './config.ts'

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

type ImageBlock = { type: 'image'; source: { type: 'base64'; media_type: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'; data: string } }
type DocumentBlock = { type: 'document'; source: { type: 'base64'; media_type: 'application/pdf'; data: string } }
type TextBlock = { type: 'text'; text: string }

export class Claude {
  private client: Anthropic
  readonly tokens: Record<string, TokenTotals> = {}
  retries = 0 // answers that failed to parse and were asked again

  constructor(private config: Pick<OutreachConfig, 'models' | 'prices_per_mtok'>, private system: string, apiKey: string) {
    this.client = new Anthropic({ apiKey })
  }

  // media: images (png / jpeg / gif / webp) and PDFs (application/pdf).
  async run<S extends z.ZodType>(task: Task, schema: S, user: string, media: { media_type: string; data: string }[] = []): Promise<z.infer<S>> {
    const m = this.config.models[task]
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
      this.retries++
      res = await call(Math.min(m.max_tokens * 2, 32_000))
    }
    const t = (this.tokens[m.model] ??= { input: 0, output: 0, cache_write: 0, cache_read: 0, calls: 0 })
    t.input += res.usage.input_tokens
    t.output += res.usage.output_tokens
    t.cache_write += res.usage.cache_creation_input_tokens ?? 0
    t.cache_read += res.usage.cache_read_input_tokens ?? 0
    t.calls += 1
    if (res.stop_reason === 'refusal') {throw new RefusalError(`${task}: the model declined this message`)}
    if (res.stop_reason === 'max_tokens') {throw new Error(`${task}: the answer was cut off (max_tokens ${m.max_tokens})`)}
    if (res.parsed_output == null) {throw new Error(`${task}: no structured answer`)}
    return res.parsed_output as z.infer<S>
  }

  // Estimated cost in USD from config prices (per million tokens).
  cost(): number {
    let usd = 0
    for (const [model, t] of Object.entries(this.tokens)) {
      const p = this.config.prices_per_mtok[model]
      if (!p) {continue}
      usd += (t.input * p.input + t.output * p.output + t.cache_write * p.cache_write + t.cache_read * p.cache_read) / 1_000_000
    }
    return Math.round(usd * 10_000) / 10_000
  }
}
