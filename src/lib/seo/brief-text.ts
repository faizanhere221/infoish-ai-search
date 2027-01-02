// The Approvals text of a blog brief (type brief): shared by the agent's
// POST /api/admin/seo/briefs and a super admin's send of a shadow brief.

export interface BriefTextInput {
  slug: string
  title: string
  keyword: string
  audience: string
  country?: string | null
  angle: string | null
  outline: { heading: string; points?: string[] }[]
  facts: { fact: string; source: string }[]
  sources: { url: string; note?: string }[]
  internal_links: { href: string; label: string }[]
}

export function briefText(b: BriefTextInput): string {
  const lines = [
    `Title: ${b.title}`,
    `Keyword: ${b.keyword} (${b.audience}${b.country ? `, ${b.country}` : ''})`,
    `URL: /blog/${b.slug}`,
    '',
    `Angle: ${b.angle ?? ''}`,
    '',
    'Outline:',
    ...b.outline.flatMap((s, i) => [`${i + 1}. ${s.heading}`, ...(s.points ?? []).map((p) => `   - ${p}`)]),
  ]
  if (b.facts.length) {lines.push('', 'Facts the post may use (approving confirms them):', ...b.facts.map((f) => `- ${f.fact} (${f.source})`))}
  if (b.sources.length) {lines.push('', 'Sources:', ...b.sources.map((s) => `- ${s.url}${s.note ? ` (${s.note})` : ''}`))}
  if (b.internal_links.length) {lines.push('', 'Internal links:', ...b.internal_links.map((l) => `- ${l.label}: ${l.href}`))}
  return lines.join('\n')
}
