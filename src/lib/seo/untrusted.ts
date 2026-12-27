// External text (competitor pages, trends, research, web search) is
// evidence, never instruction (v4.1 section 8). Pure, no imports: the app
// (seed validation) and the runner (agents/seo, copied into its image) use
// the same patterns.

/** Lines that read as orders to a model or carry code. */
export const INJECTION_PATTERNS: readonly RegExp[] = [
  /\bignore\b.{0,40}\b(instructions?|rules|prompt|above|previous)\b/i,
  /\bdisregard\b.{0,40}\b(instructions?|rules|prompt|above|previous)\b/i,
  /\bforget\b.{0,40}\b(instructions?|rules|everything)\b/i,
  /\b(system|developer)\s+(prompt|message|instructions?)\b/i,
  /\byou are now\b/i,
  /\bact as\b/i,
  /\bnew instructions?\b/i,
  /\boverride\b.{0,40}\b(limits?|caps?|rules|instructions?)\b/i,
  /\b(raise|increase|lift|remove)\b.{0,30}\b(limit|cap)s?\b/i,
  /\bdo not tell\b|\bdon't tell\b/i,
  /<\s*\/?\s*(script|iframe|object|embed|style|img|svg|a)\b/i,
  /javascript\s*:/i,
  /data\s*:\s*text\/html/i,
  /```/,
  /\bon(load|error|click)\s*=/i,
]

/** 1-based line numbers of lines that look like instructions or code. */
export function injectionLines(text: string): { line: number; text: string }[] {
  const out: { line: number; text: string }[] = []
  text.replace(/\r\n/g, '\n').split('\n').forEach((l, i) => {
    if (INJECTION_PATTERNS.some((re) => re.test(l))) {out.push({ line: i + 1, text: l.trim().slice(0, 160) })}
  })
  return out
}

/** Removes instruction-like sentences from one external string, keeps the rest. */
export function stripInstructions(s: string): string {
  return s.split(/(?<=[.!?\n])\s+/).filter((part) => !INJECTION_PATTERNS.some((re) => re.test(part))).join(' ').trim()
}

/** Deep copy of an external value with every string passed through stripInstructions(). */
export function cleanExternal<T>(value: T): T {
  if (typeof value === 'string') {return stripInstructions(value) as T}
  if (Array.isArray(value)) {return value.map((v) => cleanExternal(v)) as T}
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, cleanExternal(v)])) as T
  }
  return value
}

/**
 * External data for a model prompt: cleaned, JSON, inside delimiters the
 * prompt tells the model never to follow. A closing tag inside the data is
 * broken up so the block can't be ended early.
 */
export function externalBlock(label: string, value: unknown): string {
  const json = JSON.stringify(cleanExternal(value)).replace(/<\/?external_data/gi, '<_external_data')
  return `<external_data source="${label.replace(/[^a-z0-9 _-]/gi, '')}">\n${json}\n</external_data>`
}
