import { createServerSupabase } from '@/lib/db'
import { isCreatorPublic } from '@/lib/creators/visibility'
import { getProfileCompleteness } from '@/lib/profile-completion'
import { COUNTRIES } from '@/utils/constants'

type Supabase = ReturnType<typeof createServerSupabase>

// Live creator counts per country and niche, for the seed's rule
// "programmatic pages only with at least 10 real, verified creator
// profiles" (REAL_CREATOR_MIN). A creator counts when its profile is public
// (isCreatorPublic(), the same rule as the profile page and the sitemap)
// and complete (getProfileCompleteness()); `verified` also needs
// verification_status 'verified'. Pages read 1,000 rows at a time
// (PostgREST's cap).

const PAGE = 1000
const CHUNK = 200

export interface CreatorCounts {
  public: number
  verified: number
  by_country: Record<string, { public: number; verified: number }>
  by_country_niche: { country: string; niche: string; public: number; verified: number }[]
  by_niche: Record<string, { public: number; verified: number }>
}

const CODE_BY_NAME = new Map<string, string>(COUNTRIES.flatMap((c) => [[c.code.toLowerCase(), c.code], [c.name.toLowerCase(), c.code]]))

function countryCode(v: string | null): string | null {
  if (!v) {return null}
  return CODE_BY_NAME.get(v.trim().toLowerCase()) ?? null
}

interface CreatorRow {
  id: string
  user_id: string
  country: string | null
  niches: string[] | null
  verification_status: string | null
  hidden_from_marketplace: boolean
  bio: string | null
  display_name: string | null
  profile_photo_url: string | null
}

export async function loadCreatorCounts(supabase: Supabase): Promise<CreatorCounts> {
  const creators: CreatorRow[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from('creators')
      .select('id, user_id, country, niches, verification_status, hidden_from_marketplace, bio, display_name, profile_photo_url')
      .order('id').range(from, from + PAGE - 1)
    if (error) {throw error}
    creators.push(...((data ?? []) as CreatorRow[]))
    if (!data || data.length < PAGE) {break}
  }

  const owners = new Map<string, { deleted_at: string | null; is_active: boolean }>()
  const userIds = Array.from(new Set(creators.map((c) => c.user_id)))
  for (let i = 0; i < userIds.length; i += CHUNK) {
    const { data, error } = await supabase.from('users').select('id, deleted_at, is_active').in('id', userIds.slice(i, i + CHUNK))
    if (error) {throw error}
    for (const u of data ?? []) {owners.set(u.id, u)}
  }
  const visible = creators.filter((c) => isCreatorPublic(owners.get(c.user_id) ?? null, c))

  const handles = new Map<string, { platform_username: string | null }[]>()
  const ids = visible.map((c) => c.id)
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await supabase.from('creator_platforms').select('creator_id, platform_username').in('creator_id', ids.slice(i, i + CHUNK))
    if (error) {throw error}
    for (const p of data ?? []) {handles.set(p.creator_id, [...(handles.get(p.creator_id) ?? []), p])}
  }
  const real = visible.filter((c) => getProfileCompleteness({ ...c, creator_platforms: handles.get(c.id) ?? [] }).isComplete)

  const out: CreatorCounts = { public: 0, verified: 0, by_country: {}, by_country_niche: [], by_niche: {} }
  const pair = new Map<string, { country: string; niche: string; public: number; verified: number }>()
  for (const c of real) {
    const verified = c.verification_status === 'verified' ? 1 : 0
    out.public += 1
    out.verified += verified
    const code = countryCode(c.country)
    if (code) {
      const bc = (out.by_country[code] ??= { public: 0, verified: 0 })
      bc.public += 1
      bc.verified += verified
    }
    for (const niche of c.niches ?? []) {
      const bn = (out.by_niche[niche] ??= { public: 0, verified: 0 })
      bn.public += 1
      bn.verified += verified
      if (!code) {continue}
      const key = `${code}|${niche}`
      const row = pair.get(key) ?? { country: code, niche, public: 0, verified: 0 }
      row.public += 1
      row.verified += verified
      pair.set(key, row)
    }
  }
  out.by_country_niche = Array.from(pair.values()).sort((a, b) => b.verified - a.verified || b.public - a.public)
  return out
}

/** Verified count for one country (ISO code) and niche (NICHES name), either may be null = any. */
export function verifiedCount(counts: CreatorCounts, country: string | null, niche: string | null): number {
  if (country && niche) {return counts.by_country_niche.find((r) => r.country === country && r.niche === niche)?.verified ?? 0}
  if (country) {return counts.by_country[country]?.verified ?? 0}
  if (niche) {return counts.by_niche[niche]?.verified ?? 0}
  return counts.verified
}
