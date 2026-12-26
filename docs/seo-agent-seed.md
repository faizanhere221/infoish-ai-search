# SEO agent seed (Agent 2)

Source: competitor and keyword research, 26 Dec 2026. The agent reads this file on every run as its starting knowledge. Keep it updated as the agent learns (it proposes edits via Approvals, type rule_change).

## Goal

Grow organic signups from two audiences:
- Brands: AI and SaaS companies looking for tech creators to sponsor.
- Creators: tech creators (YouTube, LinkedIn, X, TikTok, Instagram) looking for sponsors.

Countries: USA, UK, Canada, India, Pakistan, Australia, Germany, Netherlands, Singapore. Priority for SERP checks: US, UK, India, Pakistan.

Our edge: first-party data from our own marketplace and managed deals (real rates, real creators, real sponsor activity). Competitors mostly publish estimates. Never publish numbers we do not have.

## Competitors to track (twice a week: sitemap/RSS diff)

| Competitor | Domain | Why we track it |
|---|---|---|
| Sponsorship.so | sponsorship.so | Programmatic "top technology YouTubers" data pages, same intent as us |
| Passionfroot | passionfroot.me | Closest business model (B2B creator marketplace) |
| ThoughtLeaders | thoughtleaders.io | YouTube/podcast sponsorship network, strong on creator side |
| Cloutfind | cloutfind.com | Programmatic /niches/{niche} pages with live counts |
| CollabPals | collabpals.com | Programmatic /hire/{niche} pages |
| DevSponsors | devsponsors.com | Developer/tech creator directory with prices |
| TechInfluencerMarketing.com | techinfluencermarketing.com | Data-led content (AI companies sponsoring YouTubers) |
| Modash | modash.io | Owns the "influencer pricing calculator" results |
| Favikon | favikon.com | Owns the LinkedIn / B2B creator angle |

Also watch (monthly): YouTube Creator Partnerships (Google's own tool, formerly BrandConnect), agency listicles (Clickstrike, Influexify, GrowthMatrix, launchvideo), rate sites (ytcalculators, SponsorBloom, OutlierKit).

## Keyword clusters (starting universe; volumes unverified, checked by Faizan in the twice-monthly research)

Brand side:
- find tech YouTubers to sponsor / sponsor AI YouTubers / hire developer influencers -> niche landing pages with real creators
- top AI YouTubers in {country} / tech influencers in {country} -> country x niche pages (only with enough real creators)
- how much does it cost to sponsor a tech YouTuber / LinkedIn influencer post price -> brand cost guide + calculator
- B2B SaaS influencer marketing / developer influencer marketing / AI influencer marketing -> pillar guides
- Passionfroot alternatives / YouTube Creator Partnerships vs marketplace / Modash alternatives for B2B -> honest comparison pages
- which AI companies sponsor YouTubers / brands that sponsor tech creators -> brand data pages
- influencer brief template SaaS / creator contract template / UTM tracking for creator campaigns -> templates

Creator side:
- how to get sponsors for YouTube channel / sponsorships for small tech channels -> guide + "brands hiring on Infoishai"
- tech YouTuber sponsorship rates / how much should tech creators charge / LinkedIn creator rates -> rate guide + calculator
- brands that sponsor tech YouTubers / {brand} YouTube sponsorship -> brand pages
- tech creator media kit template / sponsorship email template -> templates
- YouTube Creator Partnerships eligibility -> explainer
- how to get brand deals in Pakistan / India as a tech creator / receiving payments from US brands -> country creator guides

Avoid head terms like "influencer marketing platform". Watch for "2027" year-stamped queries from January.

## Data sources (allowed)

- Google Search Console API (our rankings, CTR, pages). Free.
- GA4 Data API (landing pages, signups by brand vs creator). Free.
- Google Trending Now RSS (filter for AI/tech). Free.
- Competitor public sitemaps and RSS (respect robots.txt).
- Anthropic web search: max 20 searches/month, only to check a competitor page the sitemap diff flagged.
- Competitor and keyword research: supplied by Faizan twice a month as a new version of this seed.

Never: scrape Google Search results, use pytrends or unofficial Trends scraping, use the Google Custom Search JSON API, use DataForSEO or SerpApi.

## Change tiers

- Tier 0, automatic: data pulls, rank tracking, competitor diffs, reports, draft briefs.
- Tier 1, one-click approve: title/meta rewrites (high impressions, low CTR), internal links between existing pages, FAQ additions from existing facts. (Broken link fixes are Tier 2 for now, since links live in page code.) Max 5 per week. Don't touch the same page again for 28 days.
- Tier 2, human edit + approve: broken link fixes, new blog posts, post refreshes, new landing or programmatic pages, schema changes. Max 2-3 new indexable pages per week.
- Tier 3, never automatic: robots.txt, canonicals, redirects, slugs, noindex, deleting pages, pricing or fee claims.
- Tier 4, escalate to Faizan as a task: backlinks, guest posts, PR/data stories, partnerships, creator interviews and case studies, product features (rate calculator, public profiles), recruiting creators for thin pages.

## Content rules

- Google allows AI-assisted content but bans scaled content made to manipulate rankings. Every AI draft is fact-checked by a human before publishing.
- No page per query variant. One strong page per intent.
- Programmatic pages (country x niche, brand pages) only with at least 10 real, verified creator profiles or real data. Otherwise don't create the page; propose a Tier 4 task to recruit creators.
- No invented stats, testimonials, logos or results. Only first-party numbers Faizan has confirmed.
- Pricing copy: self-serve marketplace is free for brands and creators; managed campaigns: brands pay a 10% fee ($100 minimum) and creators pay 10% of their fee. Never say "no platform fees" without this distinction. Never mention escrow or Stripe payouts.
- Plain English, short sentences, no em dashes, avoid the banned-words list in docs/playbook.md. We don't do newsletter placements.

## Measurement

For every applied change, compare GSC clicks, CTR and position for the page over the 28 days before and after. Report wins and losses monthly. Down-weight proposal types that keep failing.

## First 30-day priorities

1. Fix pricing copy: make "free marketplace" vs "10% on managed deals" clear everywhere.
2. Tech creator rate calculator (YouTube, LinkedIn, X), using our own deal data where possible. Dev task.
3. "Brands that sponsor AI/tech creators" pages.
4. Country x niche creator pages only where we have enough creators; recruit for the rest.
5. Comparison pages: Infoishai vs Passionfroot, vs YouTube Creator Partnerships, vs Modash.
6. Refresh our two posts that already rank (SaaS influencer platforms, tech creator rates) with 2027 data in January.
