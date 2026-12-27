import { ApiError, type AdminApi, type EstimateItemInput, type UsageLineInput } from './api.ts'
import { tokensFromChars } from '../../src/lib/costs/prices.ts'

// The cost ledger from the runner's side (v4.1 section 7). Before each paid
// step: reserve the most it may cost (the server prices it and decides under
// one lock); the step runs only when the reservation holds. After it: settle
// with one line per paid request. Before supabase/cost_ledger_migration.sql
// runs, the server answers 409 and the runner keeps its old budget check.

export type Reservation = { ok: true; id: string | null } | { ok: false; code: string; reason: string }

export class Ledger {
  // false before the migration (or once the server said so): no reservations.
  enabled: boolean
  reserved = 0
  deferred = 0
  settleErrors = 0

  constructor(private api: AdminApi, readonly lane: string, private runId: () => string | null, enabled: boolean) {
    this.enabled = enabled
  }

  // lane: this ledger's lane unless a fallback lane is named (Agent 5: reserve, contingency).
  async reserve(step: string, estimate: EstimateItemInput[], purpose: string | null = null, lane: string = this.lane): Promise<Reservation> {
    if (!this.enabled) {return { ok: true, id: null }}
    try {
      const { reservation: r } = await this.api.reserveCost({ run_id: this.runId(), lane, purpose, step, estimate })
      if (r.ok) {
        this.reserved++
        return { ok: true, id: r.id }
      }
      this.deferred++
      return { ok: false, code: r.code, reason: r.reason }
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && (err.body as { code?: string } | null)?.code === 'cost_migration_needed') {
        this.enabled = false
        return { ok: true, id: null }
      }
      // Can't reserve = can't spend: the step defers.
      this.deferred++
      return { ok: false, code: 'reserve_failed', reason: `could not reserve: ${(err as Error).message.slice(0, 200)}` }
    }
  }

  /**
   * Replaces the reservation with what was used. Retried twice; if it still
   * fails, the reservation stays open and keeps counting at its estimate
   * (never less than was spent).
   */
  async settle(id: string | null, lines: UsageLineInput[]): Promise<void> {
    if (!id || !this.enabled) {return}
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await this.api.settleCost(id, lines)
        return
      } catch (err) {
        if (attempt === 2) {
          this.settleErrors++
          console.warn(`Cost settle failed for ${id}: ${(err as Error).message.slice(0, 200)} (the reservation keeps counting at its estimate)`)
          return
        }
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)))
      }
    }
  }
}

// Extra prompt tokens for the structured-output schema and message framing.
export const SCHEMA_OVERHEAD_TOKENS = 2000
// Worst case for what one web search adds to the prompt (result pages).
export const WEB_SEARCH_PROMPT_TOKENS = 40_000

/** Upper estimate of one request from its text sizes. */
export function estimateItem(o: { model: string; systemChars: number; userChars: number; maxTokens: number; batch?: boolean; webSearches?: number; requests?: number }): EstimateItemInput {
  const searches = o.webSearches ?? 0
  return {
    model: o.model,
    prompt_tokens: tokensFromChars(o.systemChars) + tokensFromChars(o.userChars) + SCHEMA_OVERHEAD_TOKENS + searches * WEB_SEARCH_PROMPT_TOKENS,
    max_output_tokens: o.maxTokens,
    batch: o.batch ?? false,
    web_searches: searches,
    requests: o.requests ?? 1,
  }
}
