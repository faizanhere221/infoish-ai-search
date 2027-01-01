// Seed repairs (docs/seo-research-prompt.md): the fixed-rule edits the
// research flow makes to a seed before it proposes it, so nobody edits the
// markdown by hand. Pure, relative imports only (scripts/seo-check.mjs tests
// it). The judgment part, finding a replacement page and quoting it, is the
// researcher's; everything here only moves rows and ids.
//
//   replace        a source row gets a new URL, title, excerpt and date; the
//                  id stays, so every cluster keeps pointing at it
//   remove         the row goes, the id leaves every cluster's sources, and a
//                  cluster left with none is removed and noted under ## Goal
//   remove unused  rows no cluster cites
//   tidy           blank lines inside the Sources table
//
// Every change is one entry in the repair log, shown on the seed's
// Approvals card.

import { parseSeed, seedSections } from './seed.ts'

export type RepairAction = 'replaced' | 'removed' | 'removed_unused' | 'cluster_removed' | 'table_tidied'

export interface RepairLogEntry {
  action: RepairAction
  /** Source id (S1 ...); null for table_tidied and cluster_removed. */
  id: string | null
  old_url: string | null
  new_url: string | null
  /** The removed cluster (cluster_removed only). */
  cluster: string | null
  reason: string
}

export type SeedRepair =
  | { action: 'replace'; id: string; url: string; title: string; excerpt: string; retrieved: string; reason: string }
  | { action: 'remove'; id: string; reason: string }

export interface RepairResult {
  content: string
  log: RepairLogEntry[]
  /** Repairs that could not be applied (unknown id, bad replacement); the rest still are. */
  errors: string[]
}

/** Most entries a repair log carries (propose refuses more). */
export const REPAIR_LOG_MAX = 60
const REASON_MAX = 300

const ISO = /^\d{4}-\d{2}-\d{2}$/
const cell = (s: string) => s.replace(/[\r\n]+/g, ' ').replace(/\|/g, '/').replace(/\s+/g, ' ').trim()
const shortReason = (s: string) => cell(s).slice(0, REASON_MAX)

/** Line numbers (0-based) of the Sources section's body. */
function sourcesRange(lines: string[]): { start: number; end: number } | null {
  let start = -1
  for (let i = 0; i < lines.length; i += 1) {
    const h = /^##\s+(.+?)\s*$/.exec(lines[i])
    if (!h) {continue}
    if (start >= 0) {return { start, end: i }}
    if (h[1].toLowerCase().startsWith('sources')) {start = i + 1}
  }
  return start >= 0 ? { start, end: lines.length } : null
}

const rowId = (line: string): string | null => {
  const t = line.trim()
  if (!t.startsWith('|')) {return null}
  const first = t.split('|')[1]?.trim().toUpperCase() ?? ''
  return /^S\d{1,3}$/.test(first) ? first : null
}

const rowUrl = (line: string): string | null => line.trim().split('|')[2]?.trim() || null

function findRow(lines: string[], id: string): number {
  const r = sourcesRange(lines)
  if (!r) {return -1}
  for (let i = r.start; i < r.end; i += 1) {
    if (rowId(lines[i]) === id) {return i}
  }
  return -1
}

/** Removes blank lines between the first and last row of the Sources table. */
export function tidySourcesTable(md: string): { content: string; removed: number } {
  const lines = md.replace(/\r\n/g, '\n').split('\n')
  const r = sourcesRange(lines)
  if (!r) {return { content: lines.join('\n'), removed: 0 }}
  let first = -1
  let last = -1
  for (let i = r.start; i < r.end; i += 1) {
    if (lines[i].trim().startsWith('|')) {
      if (first < 0) {first = i}
      last = i
    }
  }
  if (first < 0) {return { content: lines.join('\n'), removed: 0 }}
  let removed = 0
  const out = lines.filter((l, i) => {
    const blank = i > first && i < last && l.trim() === ''
    if (blank) {removed += 1}
    return !blank
  })
  return { content: out.join('\n'), removed }
}

/** A blank line inside the Sources table (the validator warns; repairs fix it). */
export function sourcesTableHasGap(md: string): boolean {
  return tidySourcesTable(md).removed > 0
}

function checkReplacement(r: Extract<SeedRepair, { action: 'replace' }>): string | null {
  let u: URL | null = null
  try { u = new URL(r.url) } catch { /* below */ }
  if (!u || u.protocol !== 'https:' || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(u.hostname) || /^\d+(\.\d+){3}$/.test(u.hostname)) {
    return `Replacement for ${r.id}: an https link to a public site`
  }
  if (!ISO.test(r.retrieved) || Number.isNaN(Date.parse(`${r.retrieved}T00:00:00Z`))) {return `Replacement for ${r.id}: retrieved date as YYYY-MM-DD`}
  const title = cell(r.title)
  const excerpt = cell(r.excerpt)
  if (title.length < 3 || title.length > 300) {return `Replacement for ${r.id}: a title of 3 to 300 characters`}
  if (excerpt.length < 10 || excerpt.length > 500) {return `Replacement for ${r.id}: an excerpt of 10 to 500 characters, quoted from the new page`}
  return null
}

/** The new row for a replaced source: the same id, the new page's facts. */
export function replaceSource(md: string, r: Extract<SeedRepair, { action: 'replace' }>): { content: string; entry: RepairLogEntry | null; error: string | null } {
  const id = r.id.trim().toUpperCase()
  const lines = md.replace(/\r\n/g, '\n').split('\n')
  const at = findRow(lines, id)
  if (at < 0) {return { content: lines.join('\n'), entry: null, error: `Source ${id} is not in the Sources table` }}
  const problem = checkReplacement({ ...r, id })
  if (problem) {return { content: lines.join('\n'), entry: null, error: problem }}
  const old = rowUrl(lines[at])
  lines[at] = `| ${id} | ${r.url.trim()} | ${r.retrieved} | ${cell(r.title)} | ${cell(r.excerpt)} |`
  return { content: lines.join('\n'), entry: { action: 'replaced', id, old_url: old, new_url: r.url.trim(), cluster: null, reason: shortReason(r.reason) }, error: null }
}

const ANNOTATION_END = /\[([^\]]*)\](\s*(?:\(priority\s*[1-5]\))?\s*)$/i

/** Adds "Changes: ..." lines at the end of the ## Goal section. */
function noteUnderGoal(lines: string[], notes: string[]): string[] {
  if (notes.length === 0) {return lines}
  let goal = -1
  let end = lines.length
  for (let i = 0; i < lines.length; i += 1) {
    const h = /^##\s+(.+?)\s*$/.exec(lines[i])
    if (!h) {continue}
    if (goal >= 0) {end = i; break}
    if (h[1].toLowerCase().startsWith('goal')) {goal = i}
  }
  if (goal < 0) {return lines}
  let at = end
  while (at - 1 > goal && lines[at - 1].trim() === '') {at -= 1}
  return [...lines.slice(0, at), ...notes, ...lines.slice(at)]
}

/**
 * Removes a source: its row, its id from every cluster, and any cluster left
 * with no source (noted under ## Goal as "Changes: removed cluster ...").
 */
export function removeSource(md: string, idIn: string, reason: string, action: 'removed' | 'removed_unused' = 'removed'): { content: string; log: RepairLogEntry[]; error: string | null } {
  const id = idIn.trim().toUpperCase()
  let lines = md.replace(/\r\n/g, '\n').split('\n')
  const at = findRow(lines, id)
  if (at < 0) {return { content: lines.join('\n'), log: [], error: `Source ${id} is not in the Sources table` }}
  const log: RepairLogEntry[] = [{ action, id, old_url: rowUrl(lines[at]), new_url: null, cluster: null, reason: shortReason(reason) }]

  const clusters = parseSeed(lines.join('\n')).clusters.filter((c) => c.sources.includes(id))
  const drop = new Set<number>([at])
  const notes: string[] = []
  for (const c of clusters) {
    const i = c.line - 1
    const left = c.sources.filter((s) => s !== id)
    if (left.length === 0) {
      drop.add(i)
      const why = `its only source ${id} was removed (${shortReason(reason)})`
      notes.push(`Changes: removed cluster "${cell(c.name)}" (${why}).`)
      log.push({ action: 'cluster_removed', id: null, old_url: null, new_url: null, cluster: c.name, reason: why })
      continue
    }
    lines[i] = lines[i].replace(ANNOTATION_END, (_m, inner: string, tail: string) =>
      `[${inner.replace(/(sources\s*:\s*)[^;]*/i, `$1${left.join(', ')}`)}]${tail}`)
  }
  lines = lines.filter((_l, i) => !drop.has(i))
  lines = noteUnderGoal(lines, notes)
  return { content: lines.join('\n'), log, error: null }
}

/** Removes every source no cluster cites. */
export function removeUnusedSources(md: string): { content: string; log: RepairLogEntry[] } {
  let content = md.replace(/\r\n/g, '\n')
  const used = new Set(parseSeed(content).clusters.flatMap((c) => c.sources))
  const lines = content.split('\n')
  const r = sourcesRange(lines)
  const unused: string[] = []
  if (r) {
    for (let i = r.start; i < r.end; i += 1) {
      const id = rowId(lines[i])
      if (id && !used.has(id)) {unused.push(id)}
    }
  }
  const log: RepairLogEntry[] = []
  for (const id of unused) {
    const out = removeSource(content, id, 'no cluster uses it', 'removed_unused')
    content = out.content
    log.push(...out.log)
  }
  return { content, log }
}

/**
 * Applies a list of repairs in order: the table is tidied, replacements,
 * removals, then (with removeUnused) the sources nothing cites. A repair that
 * can't be applied is listed in errors and the rest still go through.
 */
export function applyRepairs(md: string, repairs: SeedRepair[], opts: { removeUnused?: boolean } = {}): RepairResult {
  const log: RepairLogEntry[] = []
  const errors: string[] = []
  const tidy = tidySourcesTable(md)
  let content = tidy.content
  if (tidy.removed) {
    log.push({ action: 'table_tidied', id: null, old_url: null, new_url: null, cluster: null, reason: `${tidy.removed} blank line${tidy.removed === 1 ? '' : 's'} removed from the Sources table` })
  }
  const ordered = [...repairs.filter((r) => r.action === 'replace'), ...repairs.filter((r) => r.action === 'remove')]
  for (const r of ordered) {
    if (r.action === 'replace') {
      const out = replaceSource(content, r)
      if (out.error) {errors.push(out.error); continue}
      content = out.content
      if (out.entry) {log.push(out.entry)}
    } else {
      const out = removeSource(content, r.id, r.reason)
      if (out.error) {errors.push(out.error); continue}
      content = out.content
      log.push(...out.log)
    }
  }
  if (opts.removeUnused) {
    const out = removeUnusedSources(content)
    content = out.content
    log.push(...out.log)
  }
  return { content, log, errors }
}

/** One line per repair, for the Approvals card note. */
export function repairLogLines(log: RepairLogEntry[]): string[] {
  return log.map((e) => {
    switch (e.action) {
      case 'replaced': return `${e.id} ${e.old_url ?? '?'} replaced by ${e.new_url ?? '?'} (${e.reason})`
      case 'removed': return `${e.id} ${e.old_url ?? '?'} removed (${e.reason})`
      case 'removed_unused': return `${e.id} ${e.old_url ?? '?'} removed (no cluster uses it)`
      case 'cluster_removed': return `Cluster "${e.cluster ?? '?'}" removed (${e.reason})`
      case 'table_tidied': return `Sources table tidied (${e.reason})`
      default: return e.reason
    }
  })
}

const ACTIONS: RepairAction[] = ['replaced', 'removed', 'removed_unused', 'cluster_removed', 'table_tidied']

/** A repair log sent with a proposal, checked field by field. */
export function checkRepairLog(v: unknown): { ok: true; log: RepairLogEntry[] } | { ok: false; error: string } {
  if (v === undefined || v === null) {return { ok: true, log: [] }}
  if (!Array.isArray(v)) {return { ok: false, error: 'repair_log is a list' }}
  if (v.length > REPAIR_LOG_MAX) {return { ok: false, error: `repair_log has at most ${REPAIR_LOG_MAX} entries` }}
  const out: RepairLogEntry[] = []
  const str = (x: unknown, max: number) => (typeof x === 'string' && x.trim() ? cell(x).slice(0, max) : null)
  for (const [i, e] of v.entries()) {
    if (!e || typeof e !== 'object') {return { ok: false, error: `repair_log[${i}] is not an entry` }}
    const o = e as Record<string, unknown>
    if (!ACTIONS.includes(o.action as RepairAction)) {return { ok: false, error: `repair_log[${i}].action is one of ${ACTIONS.join(', ')}` }}
    const id = str(o.id, 5)
    if (id !== null && !/^S\d{1,3}$/i.test(id)) {return { ok: false, error: `repair_log[${i}].id is S1, S2, ...` }}
    for (const k of ['old_url', 'new_url'] as const) {
      const u = str(o[k], 500)
      if (u !== null && !/^https:\/\//i.test(u)) {return { ok: false, error: `repair_log[${i}].${k} is an https link` }}
    }
    const reason = str(o.reason, REASON_MAX)
    if (!reason) {return { ok: false, error: `repair_log[${i}].reason is required` }}
    out.push({ action: o.action as RepairAction, id: id?.toUpperCase() ?? null, old_url: str(o.old_url, 500), new_url: str(o.new_url, 500), cluster: str(o.cluster, 500), reason })
  }
  return { ok: true, log: out }
}

/** Source ids the Sources table lists (for checks). */
export function sourceIds(md: string): string[] {
  const lines = Array.from(seedSections(md).entries()).find(([t]) => t.startsWith('sources'))?.[1] ?? []
  return lines.map((l) => rowId(l.text)).filter((x): x is string => Boolean(x))
}
