import { MetadataRoute } from 'next'
import { createServerSupabase } from '@/lib/db'
import { isCreatorPublic } from '@/lib/creators/visibility'
import { getProfileCompleteness } from '@/lib/profile-completion'
import { STATIC_PAGES } from '@/lib/seo/static-pages'
import { listPublishedPosts } from '@/lib/seo/posts'

// ISR: built once, served from cache, rebuilt at most once an hour (it
// used to run five queries on every crawler hit). Changes show up at once:
// revalidateCreatorPublicSurfaces() and revalidateCampaignPublicSurfaces()
// call revalidatePath('/sitemap.xml') on every hide/unhide, delete,
// suspend, profile edit and campaign publish/close/edit. That purge also
// drops the Supabase fetches cached while rendering this route (they carry
// its path tag), so a hidden creator can't come back from the Data Cache.
export const revalidate = 3600

const baseUrl = 'https://infoishai.com'

// Postgrest `in` filters travel in the URL, so look users up in chunks.
const USER_LOOKUP_CHUNK = 200

async function getCampaignRoutes(): Promise<MetadataRoute.Sitemap> {
  try {
    const supabase = createServerSupabase()
    const { data: campaigns } = await supabase
      .from('campaigns')
      .select('id, updated_at')
      .eq('status', 'published')
      .eq('visibility', 'public')
      .limit(5000)

    if (!campaigns) {return []}

    return campaigns.map((campaign) => ({
      url: `${baseUrl}/campaigns/${campaign.id}`,
      lastModified: campaign.updated_at ? new Date(campaign.updated_at) : new Date(),
      changeFrequency: 'weekly' as const,
      priority: 0.6,
    }))
  } catch {
    return []
  }
}

async function getCreatorRoutes(): Promise<MetadataRoute.Sitemap> {
  try {
    const supabase = createServerSupabase()
    const { data: creators } = await supabase
      .from('creators')
      .select('id, username, updated_at, user_id, hidden_from_marketplace, bio, display_name, profile_photo_url')
      .limit(5000)

    if (!creators) {return []}

    // Same rule as the profile page (src/app/creators/[username]/layout.tsx):
    // a URL is listed only if isCreatorPublic() would let its profile render.
    // Verification status doesn't matter; profile completeness does.
    const userIds = Array.from(new Set(creators.map((c) => c.user_id)))
    const owners = new Map<string, { deleted_at: string | null; is_active: boolean }>()
    for (let i = 0; i < userIds.length; i += USER_LOOKUP_CHUNK) {
      const { data: users, error } = await supabase
        .from('users')
        .select('id, deleted_at, is_active')
        .in('id', userIds.slice(i, i + USER_LOOKUP_CHUNK))
      // Fail closed: if visibility can't be confirmed, list no creators.
      if (error) {return []}
      for (const u of users ?? []) {owners.set(u.id, u)}
    }

    const publicCreators = creators.filter((creator) => isCreatorPublic(owners.get(creator.user_id) ?? null, creator))

    // Only complete profiles (getProfileCompleteness().isComplete, the same
    // rule the dashboard checklist and share badge use) go in the sitemap.
    const handlesByCreator = new Map<string, { platform_username: string | null }[]>()
    const creatorIds = publicCreators.map((c) => c.id)
    for (let i = 0; i < creatorIds.length; i += USER_LOOKUP_CHUNK) {
      const { data: platforms, error } = await supabase
        .from('creator_platforms')
        .select('creator_id, platform_username')
        .in('creator_id', creatorIds.slice(i, i + USER_LOOKUP_CHUNK))
      if (error) {return []}
      for (const p of platforms ?? []) {
        handlesByCreator.set(p.creator_id, [...(handlesByCreator.get(p.creator_id) ?? []), p])
      }
    }

    return publicCreators
      .filter((creator) =>
        getProfileCompleteness({ ...creator, creator_platforms: handlesByCreator.get(creator.id) ?? [] }).isComplete
      )
      .map((creator) => ({
      url: `${baseUrl}/creators/${creator.username}`,
      lastModified: creator.updated_at ? new Date(creator.updated_at) : new Date(),
      changeFrequency: 'weekly' as const,
      priority: 0.6,
    }))
  } catch {
    return []
  }
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const today = new Date()

  const staticRoutes: MetadataRoute.Sitemap = STATIC_PAGES.map((p) => ({
    url: p.path === '/' ? baseUrl : `${baseUrl}${p.path}`,
    lastModified: p.lastModified ? new Date(p.lastModified) : today,
    changeFrequency: p.changeFrequency,
    priority: p.priority,
  }))

  const creatorRoutes = await getCreatorRoutes()
  const campaignRoutes = await getCampaignRoutes()
  // Published database posts (SEO, Drafts); the TSX posts are in STATIC_PAGES.
  const staticPaths = new Set(STATIC_PAGES.map((p) => p.path))
  const postRoutes: MetadataRoute.Sitemap = (await listPublishedPosts())
    .filter((p) => !staticPaths.has(`/blog/${p.slug}`))
    .map((p) => ({ url: `${baseUrl}/blog/${p.slug}`, lastModified: new Date(p.updated_at), changeFrequency: 'monthly', priority: 0.7 }))

  return [...staticRoutes, ...postRoutes, ...creatorRoutes, ...campaignRoutes]
}
