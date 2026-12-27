// Parses the SEO seed (docs/seo-agent-seed.md format, stored in seo_seeds)
// into the rows seo_activate_seed() syncs, and diffs two seed versions for
// the rule_change card in Approvals. Pure, no imports (scripts/seo-check.mjs
// tests it).
//
// Format it reads:
//   ## Competitors ...      a markdown table: | Competitor | Domain | Why ... |
//   ## Keyword clusters ... "Brand side:" / "Creator side:" followed by
//                           "- kw one / kw two / kw three -> target" bullets.
//                           An optional "(priority N)" at the end of a bullet
//                           sets the priority (1 = highest, default 3).
//                           Format 2 (docs/seo-seed-format.md) adds
//                           "[intent: X; page: Y; sources: S1, S2]" after
//                           the target; checked by seed-validate.ts.
// Everything else in the seed is read by the agent as text.

export interface SeedCompetitor {
  name: string
  domain: string
  why: string | null
  watch: 'twice_weekly' | 'monthly'
}

export interface SeedKeyword {
  keyword: string
  keyword_norm: string
  cluster: string
  audience: 'brand' | 'creator'
  country: string | null
  priority: number
}

/** One cluster bullet, as written. */
export interface SeedCluster {
  name: string
  audience: 'brand' | 'creator'
  keywords: string[]
  priority: number
  /** Format 2 annotations; null when the bullet has none. */
  intent: string | null
  page: string | null
  sources: string[]
  /** The raw annotation, for the validator (unknown keys are refused). */
  annotation: string | null
  line: number
}

export interface ParsedSeed {
  competitors: SeedCompetitor[]
  keywords: SeedKeyword[]
  clusters: SeedCluster[]
  /** Keywords written in more than one bullet (the later ones are dropped). */
  repeated: string[]
  warnings: string[]
}

// The nine marketplace countries, by the names a seed uses.
const COUNTRY_WORDS: [RegExp, string][] = [
  [/\b(usa|us|united states|america)\b/i, 'US'],
  [/\b(uk|united kingdom|britain)\b/i, 'GB'],
  [/\bcanada\b/i, 'CA'],
  [/\bindia\b/i, 'IN'],
  [/\bpakistan\b/i, 'PK'],
  [/\baustralia\b/i, 'AU'],
  [/\bgermany\b/i, 'DE'],
  [/\bnetherlands\b/i, 'NL'],
  [/\bsingapore\b/i, 'SG'],
]

export function normalizeKeyword(s: string): string {
  return s.toLowerCase().replace(/[“”"']/g, '').replace(/\s+/g, ' ').trim()
}

/** ISO code when the keyword names exactly one of our countries, else null. */
export function keywordCountry(keyword: string): string | null {
  if (keyword.includes('{country}')) {return null}
  const hits = COUNTRY_WORDS.filter(([re]) => re.test(keyword)).map(([, code]) => code)
  return hits.length === 1 ? hits[0] : null
}

/** "sponsorship.so", "https://www.modash.io/" → "sponsorship.so", "modash.io". */
export function cleanDomain(s: string): string | null {
  const d = s.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '')
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d) ? d : null
}

interface Line { text: string; n: number }

export function seedSections(md: string): Map<string, Line[]> {
  const out = new Map<string, Line[]>()
  let current = ''
  md.replace(/\r\n/g, '\n').split('\n').forEach((line, i) => {
    const h = /^##\s+(.+?)\s*$/.exec(line)
    if (h) {
      current = h[1].toLowerCase()
      out.set(current, [])
      return
    }
    if (!out.has(current)) {out.set(current, [])}
    out.get(current)?.push({ text: line, n: i + 1 })
  })
  return out
}

function findSection(all: Map<string, Line[]>, word: string): Line[] {
  for (const [title, lines] of Array.from(all.entries())) {
    if (title.startsWith(word)) {return lines}
  }
  return []
}

export function parseSeed(md: string): ParsedSeed {
  const warnings: string[] = []
  const all = seedSections(md)

  // Competitors: table rows after the header and separator rows.
  const competitors: SeedCompetitor[] = []
  const seenDomains = new Set<string>()
  for (const { text: line } of findSection(all, 'competitors')) {
    if (!line.trim().startsWith('|')) {continue}
    const cells = line.split('|').slice(1, -1).map((c) => c.trim())
    if (cells.length < 2 || /^-+$/.test(cells[0].replace(/:/g, '')) || /^competitor$/i.test(cells[0])) {continue}
    const domain = cleanDomain(cells[1])
    if (!domain) {
      warnings.push(`Competitor "${cells[0]}" has no valid domain, skipped.`)
      continue
    }
    if (seenDomains.has(domain)) {continue}
    seenDomains.add(domain)
    competitors.push({ name: cells[0].slice(0, 255), domain, why: cells[2] ? cells[2].slice(0, 2000) : null, watch: 'twice_weekly' })
  }
  if (competitors.length === 0) {warnings.push('No competitors found in the "## Competitors" table.')}

  // Keywords: bullets under "Brand side:" / "Creator side:".
  const keywords: SeedKeyword[] = []
  const clusters: SeedCluster[] = []
  const repeated: string[] = []
  const seenKw = new Set<string>()
  // A keyword in two clusters, on either side, is one intent split in two.
  const seenAny = new Set<string>()
  let audience: 'brand' | 'creator' | null = null
  for (const { text: line, n } of findSection(all, 'keyword')) {
    if (/^\s*brand side\s*:/i.test(line)) {audience = 'brand'; continue}
    if (/^\s*creator side\s*:/i.test(line)) {audience = 'creator'; continue}
    const bullet = /^\s*[-*]\s+(.+)$/.exec(line)
    if (!bullet || !audience) {continue}
    let text = bullet[1].trim()
    let priority = 3
    const p = /\(priority\s*([1-5])\)\s*$/i.exec(text)
    if (p) {
      priority = Number(p[1])
      text = text.slice(0, p.index).trim()
    }
    // Format 2: "[intent: X; page: Y; sources: S1, S2]" at the end.
    let annotation: string | null = null
    const a = /\[([^\]]*)\]\s*$/.exec(text)
    if (a) {
      annotation = a[1].trim()
      text = text.slice(0, a.index).trim()
    }
    const ann = parseAnnotation(annotation)
    const [left, ...right] = text.split(/\s*->\s*/)
    const phrases = left.split(/\s+\/\s+/).map((s) => s.trim()).filter(Boolean)
    if (phrases.length === 0) {continue}
    const cluster = (right.join(' -> ').trim() || phrases[0]).slice(0, 500)
    const clusterKeywords: string[] = []
    for (const phrase of phrases) {
      const keyword = phrase.replace(/^["“]|["”]$/g, '').slice(0, 500)
      const norm = normalizeKeyword(keyword)
      const country = keywordCountry(keyword)
      const key = `${norm}|${audience}|${country ?? ''}`
      if (!norm) {continue}
      clusterKeywords.push(keyword)
      const anyKey = `${norm}|${country ?? ''}`
      if (seenAny.has(anyKey)) {repeated.push(keyword)}
      seenAny.add(anyKey)
      if (seenKw.has(key)) {continue}
      seenKw.add(key)
      keywords.push({ keyword, keyword_norm: norm, cluster, audience, country, priority })
    }
    clusters.push({ name: cluster, audience, keywords: clusterKeywords, priority, intent: ann.intent, page: ann.page, sources: ann.sources, annotation, line: n })
  }
  if (keywords.length === 0) {warnings.push('No keywords found under "Brand side:" / "Creator side:".')}

  return { competitors, keywords, clusters, repeated, warnings }
}

/** "intent: commercial; page: landing; sources: S1, S2" → its parts (unknown keys kept in `other` by the validator). */
export function parseAnnotation(s: string | null): { intent: string | null; page: string | null; sources: string[]; keys: string[] } {
  const out = { intent: null as string | null, page: null as string | null, sources: [] as string[], keys: [] as string[] }
  if (!s) {return out}
  for (const part of s.split(';')) {
    const m = /^\s*([a-z_ ]+?)\s*:\s*(.*?)\s*$/i.exec(part)
    if (!m) {
      if (part.trim()) {out.keys.push(part.trim())}
      continue
    }
    const key = m[1].toLowerCase()
    out.keys.push(key)
    if (key === 'intent') {out.intent = m[2].toLowerCase()}
    else if (key === 'page') {out.page = m[2].toLowerCase()}
    else if (key === 'sources') {out.sources = m[2].split(/\s*,\s*/).map((x) => x.toUpperCase()).filter(Boolean)}
  }
  return out
}

// ─── Line diff for the rule_change card ──────────────────────────────────────

export interface DiffLine {
  op: ' ' | '+' | '-'
  text: string
}

/** Line diff (LCS). Seeds are a few hundred lines, so O(n*m) is fine. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.replace(/\r\n/g, '\n').split('\n')
  const b = after.replace(/\r\n/g, '\n').split('\n')
  const n = a.length
  const m = b.length
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
    }
  }
  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {out.push({ op: ' ', text: a[i] }); i++; j++}
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) {out.push({ op: '-', text: a[i] }); i++}
    else {out.push({ op: '+', text: b[j] }); j++}
  }
  while (i < n) {out.push({ op: '-', text: a[i++] })}
  while (j < m) {out.push({ op: '+', text: b[j++] })}
  return out
}

/** The changed lines with up to `context` unchanged lines around them, as unified-diff text. */
export function diffText(before: string, after: string, context = 2): string {
  const lines = diffLines(before, after)
  const keep = new Array<boolean>(lines.length).fill(false)
  lines.forEach((l, idx) => {
    if (l.op === ' ') {return}
    for (let k = Math.max(0, idx - context); k <= Math.min(lines.length - 1, idx + context); k++) {keep[k] = true}
  })
  const out: string[] = []
  let gap = false
  lines.forEach((l, idx) => {
    if (!keep[idx]) {gap = true; return}
    if (gap && out.length) {out.push('...')}
    gap = false
    out.push(`${l.op} ${l.text}`)
  })
  return out.length ? out.join('\n') : '(no changes)'
}
