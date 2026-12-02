import { MetadataRoute } from 'next'
import { createServerSupabase } from '@/lib/db'
import { isCreatorPublic } from '@/lib/creators/visibility'
import { getProfileCompleteness } from '@/lib/profile-completion'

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

  const staticRoutes: MetadataRoute.Sitemap = [
    // Homepage
    { url: baseUrl, lastModified: today, changeFrequency: 'daily', priority: 1.0 },

    // Core marketplace pages
    { url: `${baseUrl}/pricing`, lastModified: today, changeFrequency: 'monthly', priority: 0.9 },
    { url: `${baseUrl}/creators`, lastModified: today, changeFrequency: 'daily', priority: 0.9 },
    { url: `${baseUrl}/campaigns`, lastModified: today, changeFrequency: 'daily', priority: 0.8 },
    { url: `${baseUrl}/influencers/usa`, lastModified: today, changeFrequency: 'weekly', priority: 0.8 },
    { url: `${baseUrl}/influencers/uk`, lastModified: today, changeFrequency: 'weekly', priority: 0.8 },
    { url: `${baseUrl}/influencers/canada`, lastModified: today, changeFrequency: 'weekly', priority: 0.8 },
    { url: `${baseUrl}/influencers/india`, lastModified: today, changeFrequency: 'weekly', priority: 0.8 },
    { url: `${baseUrl}/influencers/australia`, lastModified: today, changeFrequency: 'weekly', priority: 0.8 },
    { url: `${baseUrl}/influencers/pakistan`, lastModified: today, changeFrequency: 'weekly', priority: 0.9 },
    { url: `${baseUrl}/influencers/germany`, lastModified: today, changeFrequency: 'weekly', priority: 0.8 },
    { url: `${baseUrl}/influencers/netherlands`, lastModified: today, changeFrequency: 'weekly', priority: 0.8 },
    { url: `${baseUrl}/influencers/singapore`, lastModified: today, changeFrequency: 'weekly', priority: 0.8 },
    { url: `${baseUrl}/about`, lastModified: today, changeFrequency: 'monthly', priority: 0.8 },

    // Tools
    { url: `${baseUrl}/tools`, lastModified: today, changeFrequency: 'weekly', priority: 0.9 },
    { url: `${baseUrl}/tools/instagram-hashtag-generator`, lastModified: today, changeFrequency: 'weekly', priority: 0.8 },

    // Blog
    { url: `${baseUrl}/blog`, lastModified: today, changeFrequency: 'weekly', priority: 0.8 },
    { url: `${baseUrl}/blog/tech-influencer-cost-calculator`, lastModified: new Date('2026-12-02'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/tech-influencer-marketing-glossary`, lastModified: new Date('2026-12-02'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/influencer-campaign-report-template`, lastModified: new Date('2026-12-01'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/free-tools-b2b-influencer-marketers`, lastModified: new Date('2026-12-01'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/multi-country-tech-influencer-campaign`, lastModified: new Date('2026-11-30'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/evaluate-technical-credibility-tech-influencer`, lastModified: new Date('2026-11-30'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/creators-get-paid-international-brands`, lastModified: new Date('2026-11-29'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/affiliate-vs-sponsorship-tech-creators`, lastModified: new Date('2026-11-29'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/founder-led-marketing-plus-creators`, lastModified: new Date('2026-11-28'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/why-b2b-influencer-campaigns-fail`, lastModified: new Date('2026-11-28'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/product-launch-influencer-campaign-timeline`, lastModified: new Date('2026-11-27'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/repurpose-creator-content-paid-ads-b2b`, lastModified: new Date('2026-11-27'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/always-on-creator-programs-b2b`, lastModified: new Date('2026-11-26'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/how-ai-influencer-matching-works`, lastModified: new Date('2026-11-26'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/in-house-vs-agency-influencer-marketing-b2b`, lastModified: new Date('2026-11-25'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/managed-influencer-marketing-tech-brands`, lastModified: new Date('2026-11-25'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/build-tech-influencer-shortlist`, lastModified: new Date('2026-11-24'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/product-seeding-tech-creators`, lastModified: new Date('2026-11-24'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/free-vs-enterprise-influencer-platforms`, lastModified: new Date('2026-11-23'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/what-b2b-brands-look-for-tech-creators`, lastModified: new Date('2026-11-23'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/influencer-pricing-models-compared`, lastModified: new Date('2026-11-22'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/fintech-influencer-marketing-compliance`, lastModified: new Date('2026-11-22'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/devops-cloud-influencer-marketing`, lastModified: new Date('2026-11-21'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/tiktok-reels-shorts-tech-brands`, lastModified: new Date('2026-11-21'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/tech-newsletter-podcast-sponsorships`, lastModified: new Date('2026-11-20'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/b2b-influencer-marketing-roi`, lastModified: new Date('2026-11-20'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/micro-vs-macro-tech-influencers`, lastModified: new Date('2026-11-19'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/cybersecurity-influencer-marketing`, lastModified: new Date('2026-11-19'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/devrel-vs-influencer-marketing`, lastModified: new Date('2026-11-18'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/x-developer-influencers-dev-tools`, lastModified: new Date('2026-11-18'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/linkedin-influencer-marketing-b2b-tech`, lastModified: new Date('2026-11-17'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/best-influencer-platforms-saas-tech-brands`, lastModified: new Date('2026-11-16'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/pitch-tech-brands-creator-email-template`, lastModified: new Date('2026-11-15'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/tech-creator-brief-template`, lastModified: new Date('2026-11-14'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/tech-influencer-campaign-budget`, lastModified: new Date('2026-11-13'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/tech-youtuber-campaign-playbook`, lastModified: new Date('2026-11-12'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/influencer-marketing-for-ai-startups`, lastModified: new Date('2026-11-11'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/influencer-marketplace-vs-agency-tech`, lastModified: new Date('2026-11-10'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/saas-influencer-marketing-playbook`, lastModified: new Date('2026-11-09'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/youtube-sponsorship-cost-b2b-saas`, lastModified: new Date('2026-11-08'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/influencer-disclosure-rules-b2b`, lastModified: new Date('2026-11-07'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/b2b-saas-influencers-india`, lastModified: new Date('2026-11-06'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/types-of-b2b-tech-influencers`, lastModified: new Date('2026-11-05'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/track-b2b-influencer-campaigns-utm`, lastModified: new Date('2026-11-04'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/linkedin-tech-creator-rates`, lastModified: new Date('2026-11-03'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/vet-tech-influencers-scorecard`, lastModified: new Date('2026-11-03'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/us-tech-influencers-b2b-reviews-2026`, lastModified: new Date('2026-10-29'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/tech-influencers-complete-guide`, lastModified: new Date('2026-10-29'), changeFrequency: 'monthly', priority: 0.8 },
    { url: `${baseUrl}/blog/best-tech-influencers-to-follow-2026`, lastModified: new Date('2026-10-28'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/top-tech-influencers-singapore-2026`, lastModified: new Date('2026-10-29'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/uk-tech-influencers-b2b-brands-2026`, lastModified: new Date('2026-10-29'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/indian-tech-influencer-rates-by-city-2026`, lastModified: new Date('2026-10-26'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/top-indian-tech-youtubers-brand-partnerships-2026`, lastModified: new Date('2026-10-28'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/ways-tech-creators-earn-money-2026`, lastModified: new Date('2026-10-29'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/creator-media-kit-guide-tech-influencers`, lastModified: new Date('2026-10-29'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/tech-creator-sponsorship-rates-2026`, lastModified: new Date('2026-10-29'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/first-tech-influencer-campaign-startup-guide-2026`, lastModified: new Date('2026-10-29'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/how-to-find-tech-youtubers-product-reviews-2026`, lastModified: new Date('2026-10-29'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/tech-influencer-rates-2026`, lastModified: new Date('2026-10-29'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/how-to-find-tech-influencers-india-2026`, lastModified: new Date('2026-10-29'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/b2c-influencer-marketing-strategies-tech-brands-2026`, lastModified: new Date('2026-10-29'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/b2b-vs-b2c-influencer-marketing-tech-2026`, lastModified: new Date('2026-10-29'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/tech-creators-guide-how-to-get-brand-deals-2026`, lastModified: new Date('2026-10-29'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/top-10-benefits-tech-influencer-marketing-2026`, lastModified: new Date('2026-10-29'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/how-to-find-tech-influencers-b2b-2026`, lastModified: new Date('2026-10-29'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/free-instagram-profile-analyzer-complete-guide`, lastModified: new Date('2026-10-29'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/free-instagram-hashtag-generator-2025`, lastModified: new Date('2026-10-29'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/complete-guide-influencer-marketing-pakistan-2025`, lastModified: new Date('2026-10-29'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/find-right-pakistani-influencers-brand`, lastModified: new Date('2026-10-29'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/ai-powered-influencer-marketing-tools-game-changer`, lastModified: new Date('2026-10-29'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/blog/micro-influencers-pakistan-guide`, lastModified: new Date('2026-10-29'), changeFrequency: 'monthly', priority: 0.7 },

    // Support / info pages
    { url: `${baseUrl}/help`, lastModified: today, changeFrequency: 'monthly', priority: 0.6 },
    { url: `${baseUrl}/contact`, lastModified: today, changeFrequency: 'monthly', priority: 0.6 },

    // Note: /login, /signup, /signup/brand, /signup/creator, /terms, /privacy
    // are all set to noindex, so none of them belong in the sitemap.
  ]

  const creatorRoutes = await getCreatorRoutes()
  const campaignRoutes = await getCampaignRoutes()

  return [...staticRoutes, ...creatorRoutes, ...campaignRoutes]
}
