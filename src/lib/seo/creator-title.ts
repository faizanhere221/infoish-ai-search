// Title for /creators/[username] (pure, tested by scripts/seo-check.mjs).
// The root layout adds " | Infoishai" (12 characters); the whole title stays
// under 60 characters, the same limit the technical scan checks. Longest form
// that fits wins:
//   Name (@user) | Niche Creator  >  Name | Niche Creator  >  Name | Tech Creator  >  Name (cut)

export const TITLE_SUFFIX = ' | Infoishai'
export const TITLE_MAX = 59

const BASE_MAX = TITLE_MAX - TITLE_SUFFIX.length

export function creatorProfileTitle(displayName: string, username: string, niches: readonly string[]): { base: string; full: string } {
  const name = displayName.replace(/\s+/g, ' ').trim() || `@${username}`
  const niche = (niches[0] ?? '').replace(/\s+/g, ' ').trim()
  const options = [
    niche ? `${name} (@${username}) | ${niche} Creator` : `${name} (@${username}) | Tech Creator`,
    niche ? `${name} | ${niche} Creator` : '',
    `${name} | Tech Creator`,
  ].filter(Boolean)
  let base = options.find((t) => t.length <= BASE_MAX)
  if (!base) {
    const chars = Array.from(name)
    base = chars.length <= BASE_MAX ? name : `${chars.slice(0, BASE_MAX - 1).join('').trimEnd()}…`
  }
  return { base, full: `${base}${TITLE_SUFFIX}` }
}
