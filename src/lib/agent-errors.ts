// Anthropic account problems in an agent run (pure, no imports). A used-up
// credit balance or a refused API key stops every model call of every agent,
// so loadBriefingAlerts() sends an instant alert for it, not only a Problems
// line. Read from the run's error and the counts fields that hold error text
// (Agent 5: error_causes, error_samples; others: errors, mailboxes); never
// from message subjects or summaries, which could name "billing".

export type AnthropicProblem = 'credit' | 'key'

const CREDIT = /credit balance is too low|purchase credits|API credit used up/i
const KEY = /authentication_error|invalid x-api-key|API key refused/i

function texts(counts: unknown): string[] {
  const c = (counts ?? {}) as Record<string, unknown>
  const out: string[] = []
  const push = (v: unknown) => {if (typeof v === 'string') {out.push(v.slice(0, 500))}}
  if (c.error_causes && typeof c.error_causes === 'object') {out.push(...Object.keys(c.error_causes as object))}
  if (Array.isArray(c.error_samples)) {for (const s of c.error_samples.slice(0, 20)) {push((s as { error?: unknown } | null)?.error)}}
  if (Array.isArray(c.errors)) {for (const e of c.errors.slice(0, 20)) {push(e)}}
  if (c.mailboxes && typeof c.mailboxes === 'object') {for (const b of Object.values(c.mailboxes as Record<string, { error?: unknown }>)) {push(b?.error)}}
  push(c.model_error)
  return out
}

export function anthropicProblem(error: string | null | undefined, counts: unknown): AnthropicProblem | null {
  const all = [typeof error === 'string' ? error.slice(0, 1000) : '', ...texts(counts)]
  if (all.some((t) => CREDIT.test(t))) {return 'credit'}
  if (all.some((t) => KEY.test(t))) {return 'key'}
  return null
}

export function anthropicProblemNote(problem: AnthropicProblem): string {
  return problem === 'credit'
    ? 'The Anthropic account has no credit left: every model call fails until credit is added (Anthropic console, Plans & Billing).'
    : 'The Anthropic API refused the key: every model call fails until the key is fixed (ANTHROPIC_API_KEY in the agent\'s Railway variables).'
}
