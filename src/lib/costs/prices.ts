// Anthropic API prices, the versioned table the cost ledger (cost_ledger,
// supabase/cost_ledger_migration.sql) prices every reservation and every
// actual call with. Pure, no imports: the agents runner imports it too
// (agents/Dockerfile copies this file).
//
// Source: Anthropic's official pricing page, read on 2026-12-27 and confirmed
// by Faizan. A price change is a new PRICE_TABLE version, never an edit of
// the numbers under the old one. Models not listed here have no price: a
// reservation for one defers the run (v4.1 section 7).

export interface ModelBand {
  // The band applies to requests whose prompt (input + cache writes + cache
  // reads) is at most this many tokens; null = no upper bound.
  max_prompt_tokens: number | null
  input: number // USD per million tokens
  cache_write: number // 5-minute cache write
  cache_read: number
  output: number
}

export const PRICE_TABLE = {
  version: 'anthropic-2026-12-27',
  source_url: 'https://platform.claude.com/docs/en/about-claude/pricing',
  read_on: '2026-12-27',
  currency: 'USD',
  // Batch API: half of input and output (and of cache writes / reads).
  batch_factor: 0.5,
  // Web search tool: $10 per 1,000 searches (failed searches are not billed).
  web_search_usd_per_1000: 10,
  models: {
    // Priced by prompt length, per request.
    'claude-haiku-5-5': [
      { max_prompt_tokens: 100_000, input: 0.10, cache_write: 0.125, cache_read: 0.01, output: 0.50 },
      { max_prompt_tokens: null, input: 0.50, cache_write: 0.625, cache_read: 0.05, output: 2.50 },
    ],
    'claude-sonnet-5-5': [
      { max_prompt_tokens: null, input: 2.00, cache_write: 2.50, cache_read: 0.10, output: 10.00 },
    ],
  } as Record<string, ModelBand[]>,
} as const

export interface CallUsage {
  input_tokens: number
  output_tokens: number
  cache_write_tokens: number
  cache_read_tokens: number
  web_searches: number
  batch: boolean
}

export function hasPrice(model: string): boolean {
  return Array.isArray(PRICE_TABLE.models[model])
}

/** Prompt length that decides the band: input + cache writes + cache reads. */
export function promptTokens(u: Pick<CallUsage, 'input_tokens' | 'cache_write_tokens' | 'cache_read_tokens'>): number {
  return Math.max(0, u.input_tokens) + Math.max(0, u.cache_write_tokens) + Math.max(0, u.cache_read_tokens)
}

export function bandFor(model: string, prompt: number): ModelBand | null {
  const bands = PRICE_TABLE.models[model]
  if (!bands) {return null}
  return bands.find((b) => b.max_prompt_tokens === null || prompt <= b.max_prompt_tokens) ?? bands[bands.length - 1]
}

const round6 = (n: number) => Math.round(n * 1_000_000) / 1_000_000

/** Web search fee only. */
export function searchUsd(searches: number): number {
  return round6(Math.max(0, searches) * PRICE_TABLE.web_search_usd_per_1000 / 1000)
}

/**
 * Cost of one request in USD, or null when the model has no price. The
 * band comes from this request's own prompt length.
 */
export function callUsd(model: string, u: CallUsage): number | null {
  const band = bandFor(model, promptTokens(u))
  if (!band) {return null}
  const f = u.batch ? PRICE_TABLE.batch_factor : 1
  const tokens = (Math.max(0, u.input_tokens) * band.input + Math.max(0, u.cache_write_tokens) * band.cache_write
    + Math.max(0, u.cache_read_tokens) * band.cache_read + Math.max(0, u.output_tokens) * band.output) / 1_000_000
  return round6(tokens * f + searchUsd(u.web_searches))
}

/** The most expensive band of any listed model: prices usage of an unlisted model so it is never free. */
export function worstBand(): ModelBand {
  const all = Object.values(PRICE_TABLE.models).flat()
  return all.reduce((w, b) => (b.output > w.output ? b : w), all[0])
}

export function callUsdOrWorst(model: string, u: CallUsage): { usd: number; priced: boolean } {
  const usd = callUsd(model, u)
  if (usd !== null) {return { usd, priced: true }}
  const b = worstBand()
  const f = u.batch ? PRICE_TABLE.batch_factor : 1
  const tokens = (u.input_tokens * b.input + u.cache_write_tokens * b.cache_write + u.cache_read_tokens * b.cache_read + u.output_tokens * b.output) / 1_000_000
  return { usd: round6(tokens * f + searchUsd(u.web_searches)), priced: false }
}

// ── Estimates (reservations) ────────────────────────────────────────────────

// Text to tokens for an upper estimate: real English text runs at about 3 to
// 4 characters a token; 2.5 keeps the reservation above the real figure.
export const CHARS_PER_TOKEN_ESTIMATE = 2.5

export function tokensFromChars(chars: number): number {
  return Math.ceil(Math.max(0, chars) / CHARS_PER_TOKEN_ESTIMATE)
}

export interface EstimateItem {
  model: string
  prompt_tokens: number // the whole prompt, worst case
  max_output_tokens: number
  batch: boolean
  web_searches: number
  requests: number // identical requests of this size
}

/**
 * Upper bound for a step: every prompt token priced as a cache write (the
 * dearest input rate), the full max_tokens of output, the band from the
 * prompt size. null when any model has no price (the step defers).
 */
export function estimateUsd(items: EstimateItem[]): number | null {
  let usd = 0
  for (const it of items) {
    const band = bandFor(it.model, it.prompt_tokens)
    if (!band) {return null}
    const f = it.batch ? PRICE_TABLE.batch_factor : 1
    const one = (it.prompt_tokens * Math.max(band.input, band.cache_write) + it.max_output_tokens * band.output) / 1_000_000 * f
      + searchUsd(it.web_searches)
    usd += one * Math.max(1, it.requests)
  }
  return round6(usd)
}
