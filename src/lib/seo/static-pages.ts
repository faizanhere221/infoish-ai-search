// Every static public page (not creator / campaign / database blog pages),
// used by src/app/sitemap.ts and by Agent 2 (GET /api/admin/seo/context)
// to know which pages exist. Add a new static page here and it appears in
// both. lastModified null = the build date.

export interface StaticPage {
  path: string
  lastModified: string | null
  changeFrequency: 'daily' | 'weekly' | 'monthly'
  priority: number
}

export const STATIC_PAGES: StaticPage[] = [
  // Homepage
  { path: '/', lastModified: null, changeFrequency: 'daily', priority: 1.0 },

  // Core marketplace pages
  { path: '/pricing', lastModified: null, changeFrequency: 'monthly', priority: 0.9 },
  { path: '/creators', lastModified: null, changeFrequency: 'daily', priority: 0.9 },
  { path: '/campaigns', lastModified: null, changeFrequency: 'daily', priority: 0.8 },
  { path: '/influencers/usa', lastModified: null, changeFrequency: 'weekly', priority: 0.8 },
  { path: '/influencers/uk', lastModified: null, changeFrequency: 'weekly', priority: 0.8 },
  { path: '/influencers/canada', lastModified: null, changeFrequency: 'weekly', priority: 0.8 },
  { path: '/influencers/india', lastModified: null, changeFrequency: 'weekly', priority: 0.8 },
  { path: '/influencers/australia', lastModified: null, changeFrequency: 'weekly', priority: 0.8 },
  { path: '/influencers/pakistan', lastModified: null, changeFrequency: 'weekly', priority: 0.9 },
  { path: '/influencers/germany', lastModified: null, changeFrequency: 'weekly', priority: 0.8 },
  { path: '/influencers/netherlands', lastModified: null, changeFrequency: 'weekly', priority: 0.8 },
  { path: '/influencers/singapore', lastModified: null, changeFrequency: 'weekly', priority: 0.8 },
  { path: '/about', lastModified: null, changeFrequency: 'monthly', priority: 0.8 },

  // Tools
  { path: '/tools', lastModified: null, changeFrequency: 'weekly', priority: 0.9 },
  { path: '/tools/instagram-hashtag-generator', lastModified: null, changeFrequency: 'weekly', priority: 0.8 },
  { path: '/tools/creator-rate-calculator', lastModified: '2027-01-02', changeFrequency: 'weekly', priority: 0.8 },

  // Blog
  { path: '/blog', lastModified: null, changeFrequency: 'weekly', priority: 0.8 },
  { path: '/blog/tech-influencer-cost-calculator', lastModified: '2026-12-02', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/tech-influencer-marketing-glossary', lastModified: '2026-12-02', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/influencer-campaign-report-template', lastModified: '2026-12-01', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/free-tools-b2b-influencer-marketers', lastModified: '2026-12-01', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/multi-country-tech-influencer-campaign', lastModified: '2026-11-30', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/evaluate-technical-credibility-tech-influencer', lastModified: '2026-11-30', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/creators-get-paid-international-brands', lastModified: '2026-11-29', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/affiliate-vs-sponsorship-tech-creators', lastModified: '2026-11-29', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/founder-led-marketing-plus-creators', lastModified: '2026-11-28', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/why-b2b-influencer-campaigns-fail', lastModified: '2026-11-28', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/product-launch-influencer-campaign-timeline', lastModified: '2026-11-27', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/repurpose-creator-content-paid-ads-b2b', lastModified: '2026-11-27', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/always-on-creator-programs-b2b', lastModified: '2026-11-26', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/how-ai-influencer-matching-works', lastModified: '2026-11-26', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/in-house-vs-agency-influencer-marketing-b2b', lastModified: '2026-11-25', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/managed-influencer-marketing-tech-brands', lastModified: '2026-11-25', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/build-tech-influencer-shortlist', lastModified: '2026-11-24', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/product-seeding-tech-creators', lastModified: '2026-11-24', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/free-vs-enterprise-influencer-platforms', lastModified: '2026-11-23', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/what-b2b-brands-look-for-tech-creators', lastModified: '2026-11-23', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/influencer-pricing-models-compared', lastModified: '2026-11-22', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/fintech-influencer-marketing-compliance', lastModified: '2026-11-22', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/devops-cloud-influencer-marketing', lastModified: '2026-11-21', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/tiktok-reels-shorts-tech-brands', lastModified: '2026-11-21', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/tech-newsletter-podcast-sponsorships', lastModified: '2026-11-20', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/b2b-influencer-marketing-roi', lastModified: '2026-11-20', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/micro-vs-macro-tech-influencers', lastModified: '2026-11-19', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/cybersecurity-influencer-marketing', lastModified: '2026-11-19', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/devrel-vs-influencer-marketing', lastModified: '2026-11-18', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/x-developer-influencers-dev-tools', lastModified: '2026-11-18', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/linkedin-influencer-marketing-b2b-tech', lastModified: '2026-11-17', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/best-influencer-platforms-saas-tech-brands', lastModified: '2026-11-16', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/pitch-tech-brands-creator-email-template', lastModified: '2026-11-15', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/tech-creator-brief-template', lastModified: '2026-11-14', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/tech-influencer-campaign-budget', lastModified: '2026-11-13', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/tech-youtuber-campaign-playbook', lastModified: '2026-11-12', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/influencer-marketing-for-ai-startups', lastModified: '2026-11-11', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/influencer-marketplace-vs-agency-tech', lastModified: '2026-11-10', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/saas-influencer-marketing-playbook', lastModified: '2026-11-09', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/youtube-sponsorship-cost-b2b-saas', lastModified: '2026-11-08', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/influencer-disclosure-rules-b2b', lastModified: '2026-11-07', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/b2b-saas-influencers-india', lastModified: '2026-11-06', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/types-of-b2b-tech-influencers', lastModified: '2026-11-05', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/track-b2b-influencer-campaigns-utm', lastModified: '2026-11-04', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/linkedin-tech-creator-rates', lastModified: '2026-11-03', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/vet-tech-influencers-scorecard', lastModified: '2026-11-03', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/us-tech-influencers-b2b-reviews-2026', lastModified: '2026-10-29', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/tech-influencers-complete-guide', lastModified: '2026-10-29', changeFrequency: 'monthly', priority: 0.8 },
  { path: '/blog/best-tech-influencers-to-follow-2026', lastModified: '2026-10-28', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/top-tech-influencers-singapore-2026', lastModified: '2026-10-29', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/uk-tech-influencers-b2b-brands-2026', lastModified: '2026-10-29', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/indian-tech-influencer-rates-by-city-2026', lastModified: '2026-10-26', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/top-indian-tech-youtubers-brand-partnerships-2026', lastModified: '2026-10-28', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/ways-tech-creators-earn-money-2026', lastModified: '2026-10-29', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/creator-media-kit-guide-tech-influencers', lastModified: '2026-10-29', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/tech-creator-sponsorship-rates-2026', lastModified: '2026-10-29', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/first-tech-influencer-campaign-startup-guide-2026', lastModified: '2026-10-29', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/how-to-find-tech-youtubers-product-reviews-2026', lastModified: '2026-10-29', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/tech-influencer-rates-2026', lastModified: '2026-10-29', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/how-to-find-tech-influencers-india-2026', lastModified: '2026-10-29', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/b2c-influencer-marketing-strategies-tech-brands-2026', lastModified: '2026-10-29', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/b2b-vs-b2c-influencer-marketing-tech-2026', lastModified: '2026-10-29', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/tech-creators-guide-how-to-get-brand-deals-2026', lastModified: '2026-10-29', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/top-10-benefits-tech-influencer-marketing-2026', lastModified: '2026-10-29', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/how-to-find-tech-influencers-b2b-2026', lastModified: '2026-10-29', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/free-instagram-profile-analyzer-complete-guide', lastModified: '2026-10-29', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/free-instagram-hashtag-generator-2025', lastModified: '2026-10-29', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/complete-guide-influencer-marketing-pakistan-2025', lastModified: '2026-10-29', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/find-right-pakistani-influencers-brand', lastModified: '2026-10-29', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/ai-powered-influencer-marketing-tools-game-changer', lastModified: '2026-10-29', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/blog/micro-influencers-pakistan-guide', lastModified: '2026-10-29', changeFrequency: 'monthly', priority: 0.7 },

  // Support / info pages
  { path: '/help', lastModified: null, changeFrequency: 'monthly', priority: 0.6 },
  { path: '/contact', lastModified: null, changeFrequency: 'monthly', priority: 0.6 },

  // Note: /login, /signup, /signup/brand, /signup/creator, /terms, /privacy
  // are all set to noindex, so none of them belong in the sitemap.
]

/** Slugs of the TSX blog posts (/blog/<slug>). */
export function staticBlogSlugs(): string[] {
  return STATIC_PAGES.filter((p) => p.path.startsWith('/blog/')).map((p) => p.path.slice('/blog/'.length))
}
