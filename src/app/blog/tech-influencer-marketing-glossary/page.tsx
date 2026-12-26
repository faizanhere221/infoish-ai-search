// src/app/blog/tech-influencer-marketing-glossary/page.tsx

import Header from '@/components/header'
import PillarGuideLink from '@/components/blog/PillarGuideLink'
import Link from 'next/link'
import { ArrowLeft, ArrowRight, BookOpen, Calendar, Clock, User } from 'lucide-react'
import { Metadata } from 'next'
import type { ReactNode } from 'react'
import { withSeoOverrides } from '@/lib/seo/overrides'
import SeoExtras from '@/components/seo/SeoExtras'

export const revalidate = 86400

const PAGE_URL = 'https://infoishai.com/blog/tech-influencer-marketing-glossary'
const HEADLINE = 'Tech Influencer Marketing Glossary: 40 Terms Explained for B2B Teams'
const META_TITLE = 'Tech Influencer Marketing Glossary: 40 Terms'
const DESCRIPTION =
  'Plain-English definitions of 40 tech influencer marketing terms, from CPM and usage rights to whitelisting and media kits, with links to deeper guides.'
const UPDATED_ISO = '2026-12-02'
const UPDATED_LABEL = 'December 2, 2026'

const baseMetadata: Metadata = {
  title: META_TITLE,
  description: DESCRIPTION,
  keywords: [
    'tech influencer marketing glossary',
    'influencer marketing terms',
    'b2b influencer glossary',
    'creator marketing definitions',
    'what is cpm in influencer marketing',
    'what is usage rights',
    'what is whitelisting',
    'influencer media kit definition',
    'cpa vs cpm influencer',
  ],
  openGraph: {
    title: HEADLINE,
    description: DESCRIPTION,
    type: 'article',
    url: PAGE_URL,
    publishedTime: '2026-12-02T00:00:00.000Z',
    authors: ['Infoishai Team'],
    tags: ['Glossary', 'Influencer Marketing', 'B2B Marketing'],
    images: [{ url: 'https://infoishai.com/og-image.jpg', width: 1200, height: 630, alt: 'Infoishai Blog' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: HEADLINE,
    description: DESCRIPTION,
    images: ['https://infoishai.com/twitter-image.jpg'],
  },
  alternates: {
    canonical: PAGE_URL,
  },
}

// Sources
const FTC_101 = 'https://www.ftc.gov/business-guidance/resources/disclosures-101-social-media-influencers'
const ASA_AD = 'https://www.asa.org.uk/news/clarity-for-consumers-why-ad-is-essential-in-paid-influencer-posts.html'
const YT_PAID = 'https://support.google.com/youtube/answer/154235?hl=en'
const LI_TLA = 'https://business.linkedin.com/advertise/ads/sponsored-content/thought-leader-ads'
const LI_LABEL = 'https://www.mediapost.com/publications/article/388491/linkedins-new-brand-partnership-tags-aim-to-boo.html'
const X_LABEL = 'https://techcrunch.com/2026/03/02/x-ads-paid-partnership-labels-for-creators-so-they-can-ditch-the-hashtags/'
const TT_SPARK = 'https://ads.tiktok.com/resources/help/article/spark-ads'
const META_PARTNER = 'https://business.instagram.com/blog/partnershipsads'
const GA_UTM = 'https://support.google.com/analytics/answer/10917952?hl=en'
const YT_SHORTS_LINKS = 'https://techcrunch.com/2023/08/10/youtube-is-disabling-links-on-shorts-to-cut-down-on-spam'

type Guide = { href: string; label: string }
type Source = { href: string; label: string }

type Term = {
  id: string
  name: string
  heading?: string
  definition: string
  matters: string
  guide?: Guide
  source?: Source
}

type Group = {
  id: string
  title: string
  intro: string
  terms: Term[]
}

const groups: Group[] = [
  {
    id: 'pricing-terms',
    title: 'Pricing and deal terms',
    intro: 'How creators price work and how you compare one quote with another.',
    terms: [
      {
        id: 'flat-fee',
        name: 'Flat fee',
        definition: 'A fixed price for an agreed set of deliverables, paid whatever the results.',
        matters:
          'A common starting model for B2B sponsorships. Divide the fee by the views you expect to get an effective CPM and compare it with other quotes.',
        guide: { href: '/blog/influencer-pricing-models-compared', label: 'Influencer pricing models compared' },
      },
      {
        id: 'cpm',
        name: 'CPM (cost per mille)',
        definition: 'The cost of 1,000 views or impressions: fee divided by views, multiplied by 1,000.',
        matters:
          'CPM puts a creator with 5,000 followers and one with 500,000 on the same scale. Use it to spot quotes far above or below the market.',
        guide: { href: '/blog/tech-influencer-rates-2026', label: 'Tech influencer rates' },
      },
      {
        id: 'cpv',
        name: 'CPV (cost per view)',
        definition: 'The cost of one view: fee divided by views. Common in video ad reports.',
        matters:
          'Paid amplification dashboards often quote CPV. Multiply it by 1,000 to compare it with a creator CPM.',
      },
      {
        id: 'cpc',
        name: 'CPC (cost per click)',
        definition: 'Fee divided by the tracked clicks from a creator link.',
        matters:
          'CPC tells you which creators send traffic, not only attention. It needs a tracked link per creator to work.',
        guide: { href: '/blog/track-b2b-influencer-campaigns-utm', label: 'Track B2B influencer campaigns with UTMs' },
      },
      {
        id: 'cpa',
        name: 'CPA (cost per acquisition)',
        definition:
          'Fee divided by the number of a chosen action, such as sign-ups, trials, demo requests or purchases.',
        matters:
          'CPA is the pricing metric closest to revenue. Agree in writing which action counts before launch, or every report turns into a debate.',
        guide: { href: '/blog/b2b-influencer-marketing-roi', label: 'B2B influencer marketing ROI' },
      },
      {
        id: 'affiliate-commission',
        name: 'Affiliate commission',
        definition: 'A payment per sale or sign-up, tracked through a unique link or code.',
        matters:
          'It fits self-serve products with a short path to purchase. Long enterprise sales cycles fit it poorly, so many B2B deals pair it with a flat fee.',
        guide: { href: '/blog/affiliate-vs-sponsorship-tech-creators', label: 'Affiliate vs sponsorship for tech creators' },
      },
      {
        id: 'retainer',
        name: 'Retainer',
        definition: 'A monthly fee for an agreed number of posts over several months.',
        matters:
          'Repeated mentions build recall with buyers who take months to decide. Retainers also lock in a price for the term.',
        guide: { href: '/blog/always-on-creator-programs-b2b', label: 'Always-on creator programs' },
      },
      {
        id: 'rate-card',
        name: 'Rate card',
        definition: "A creator's list of standard prices per deliverable.",
        matters:
          'Treat it as a starting point. Usage rights, exclusivity and rush timelines usually sit on top of the listed price.',
      },
      {
        id: 'product-seeding',
        name: 'Product seeding',
        definition:
          'Sending free product access, such as a software licence or hardware, with no obligation to post.',
        matters:
          'Seeding tests creator interest before you pay. A creator who posts about a free product still has a material connection to disclose.',
        guide: { href: '/blog/product-seeding-tech-creators', label: 'Product seeding for tech creators' },
      },
      {
        id: 'kill-fee',
        name: 'Kill fee',
        definition: 'A partial payment owed to the creator if the brand cancels after work starts.',
        matters:
          'Write the amount per stage into the contract (after the brief, after the draft) so a cancelled launch does not turn into a dispute.',
      },
    ],
  },
  {
    id: 'content-terms',
    title: 'Content and platform terms',
    intro: 'Deliverable formats and the native tools each platform offers for paid creator work.',
    terms: [
      {
        id: 'integration',
        name: 'Integration',
        definition: "A sponsored segment inside a creator's regular video, usually near the start or middle.",
        matters:
          'Integrations cost less than a dedicated video and suit awareness. Ask where in the video the segment runs, since early segments reach more viewers.',
        guide: { href: '/blog/youtube-sponsorship-cost-b2b-saas', label: 'YouTube sponsorship cost for B2B SaaS' },
      },
      {
        id: 'dedicated-video',
        name: 'Dedicated video',
        definition: 'A whole video about your product, such as a review, tutorial or walkthrough.',
        matters:
          'It costs more but gives room for a real demo, which technical buyers expect before they trust a tool.',
        guide: { href: '/blog/tech-youtuber-campaign-playbook', label: 'Tech YouTuber campaign playbook' },
      },
      {
        id: 'short-form-video',
        name: 'Short-form video',
        definition: 'Vertical video built for fast feeds: YouTube Shorts, Instagram Reels and TikTok.',
        matters:
          'Good for reach and repetition, weak for deep demos. Pair it with a longer piece when the product needs explaining.',
        guide: { href: '/blog/tiktok-reels-shorts-tech-brands', label: 'TikTok, Reels and Shorts for tech brands' },
      },
      {
        id: 'thread-carousel',
        name: 'Thread or carousel',
        definition: 'A multi-part post: a thread on X, or a document or image carousel on LinkedIn or Instagram.',
        matters:
          'Multi-part formats suit step-by-step explanations, a strong fit for developer tools and B2B software.',
        guide: { href: '/blog/linkedin-influencer-marketing-b2b-tech', label: 'LinkedIn influencer marketing for B2B tech' },
      },
      {
        id: 'call-to-action',
        name: 'Call to action (CTA)',
        definition: 'The one step the creator asks the audience to take, such as starting a trial or booking a demo.',
        matters: 'One CTA per post. Two competing asks split clicks and make the result harder to read.',
      },
      {
        id: 'link-placement',
        name: 'Link placement',
        definition:
          'Where the tracked link sits: the video description, a pinned comment, the post itself or the link in bio.',
        matters:
          'Some formats have no clickable link. YouTube removed clickable links from Shorts descriptions and comments in 2023, so agree the placement in the brief.',
        source: { href: YT_SHORTS_LINKS, label: 'TechCrunch, August 2023' },
      },
      {
        id: 'paid-partnership-label',
        name: 'Paid partnership label',
        definition:
          'A built-in platform tag marking a post as sponsored: YouTube paid promotion, Instagram and X paid partnership, LinkedIn brand partnership.',
        matters:
          'The label helps with disclosure but does not replace a clear spoken or written mention. LinkedIn added its brand partnership tag in 2023 and X added paid partnership labels in March 2026.',
        guide: { href: '/blog/influencer-disclosure-rules-b2b', label: 'Influencer disclosure rules for B2B' },
        source: { href: X_LABEL, label: 'TechCrunch, March 2026' },
      },
      {
        id: 'thought-leader-ads',
        name: 'Thought Leader Ads (LinkedIn)',
        definition:
          'A LinkedIn Sponsored Content format where a brand pays to promote a post from an individual member, including creators outside the company, with their approval.',
        matters:
          "The post keeps the creator's name and photo, so it reads like a person, not an ad. LinkedIn asks the member to approve each sponsorship.",
        source: { href: LI_TLA, label: 'LinkedIn Marketing Solutions' },
      },
      {
        id: 'spark-ads',
        name: 'Spark Ads (TikTok)',
        definition:
          "TikTok's native ad format for promoting organic posts, including a creator's post the creator has authorised with a code.",
        matters: 'Engagement from the paid run counts on the original post, which keeps comments and social proof in one place.',
        source: { href: TT_SPARK, label: 'TikTok Ads Help Center' },
      },
      {
        id: 'partnership-ads',
        name: 'Partnership ads (Meta)',
        definition:
          "Meta's format for ads run from a creator and a brand together on Instagram and Facebook, called branded content ads before May 2023.",
        matters:
          "The ad shows both handles. It is the Meta version of whitelisting and needs the creator's permission in the app.",
        guide: { href: '/blog/repurpose-creator-content-paid-ads-b2b', label: 'Repurpose creator content for paid ads' },
        source: { href: META_PARTNER, label: 'Instagram for Business' },
      },
    ],
  },
  {
    id: 'rights-terms',
    title: 'Rights terms',
    intro: 'Who owns the content after it goes live, where you reuse it and for how long.',
    terms: [
      {
        id: 'usage-rights',
        name: 'Usage rights',
        heading: 'What are usage rights?',
        definition:
          "Permission for the brand to reuse creator content outside the creator's own channel, for named channels, regions and a set period.",
        matters:
          'A standard sponsorship fee covers the creator posting the content, nothing more. Reuse in ads, on your site or in sales decks needs usage rights in writing, usually for an extra fee.',
        guide: { href: '/blog/repurpose-creator-content-paid-ads-b2b', label: 'Repurpose creator content for paid ads' },
      },
      {
        id: 'whitelisting',
        name: 'Whitelisting',
        heading: 'What is whitelisting?',
        definition:
          "Running paid ads through a creator's account or handle, with the creator's permission, so the ad appears to come from the creator.",
        matters:
          'Creator-fronted ads often feel less like ads. Each platform has its own version: partnership ads on Meta, Spark Ads on TikTok, Thought Leader Ads on LinkedIn. Some teams call it creator licensing.',
      },
      {
        id: 'dark-post',
        name: 'Dark post',
        definition: "A paid ad seen only by its targeted audience, not shown on the account's public feed.",
        matters: 'Dark posts let you test several versions of creator content in ads without filling the creator feed.',
      },
      {
        id: 'exclusivity',
        name: 'Exclusivity',
        definition: 'An agreement the creator will not promote named competitors for a set period.',
        matters:
          'Exclusivity costs the creator income, so expect to pay for it. Name the competitors and keep the period short.',
      },
      {
        id: 'licensing-term',
        name: 'Licensing term',
        definition: 'How long your usage rights last, such as 30 days, 90 days, a year or in perpetuity.',
        matters: 'Perpetual rights cost the most. Match the term to how long you plan to run the content in ads.',
      },
      {
        id: 'revision-rounds',
        name: 'Revision rounds',
        definition: 'The number of times you review and request changes to a draft before it goes live.',
        matters:
          'Agree a fixed number up front, such as two. Unlimited revisions slow launches and strain the relationship.',
        guide: { href: '/blog/tech-creator-brief-template', label: 'Tech creator brief template' },
      },
    ],
  },
  {
    id: 'metrics',
    title: 'Metrics',
    intro: 'The numbers in creator reports and what each one tells you.',
    terms: [
      {
        id: 'impressions',
        name: 'Impressions',
        definition: 'The number of times content appeared on a screen, repeats included.',
        matters: 'Impressions show exposure, not attention. One person scrolling past twice counts twice.',
      },
      {
        id: 'reach',
        name: 'Reach',
        definition: 'The number of unique accounts who saw the content at least once.',
        matters: 'Reach divided into impressions gives frequency, how often the average viewer saw the post.',
      },
      {
        id: 'views',
        name: 'Views',
        definition: 'Plays of a video, counted by rules each platform sets for itself.',
        matters:
          'A view on one platform is not the same as a view on another. Compare views within a platform, not across platforms.',
      },
      {
        id: 'engagement-rate',
        name: 'Engagement rate',
        definition:
          'Interactions (likes, comments, shares, saves) divided by followers, reach or views, shown as a percentage.',
        matters:
          'There is no single standard formula. Ask which denominator a creator uses, and read the comments: questions from engineers count for more than emoji replies.',
        guide: { href: '/blog/vet-tech-influencers-scorecard', label: 'Vet tech influencers with a scorecard' },
      },
      {
        id: 'watch-time',
        name: 'Average view duration',
        definition: 'How long viewers watch a video on average, shown in YouTube Analytics with total watch time.',
        matters:
          'Compare it with the timestamp of your segment. If most viewers leave before the sponsor read, the views overstate your reach.',
      },
      {
        id: 'click-through-rate',
        name: 'Click-through rate (CTR)',
        definition: 'Clicks divided by impressions or views, shown as a percentage.',
        matters:
          'CTR shows how well the CTA and link placement worked. A low CTR with strong views points to the offer or the placement, not the creator.',
      },
      {
        id: 'utm-parameters',
        name: 'UTM parameters',
        definition:
          'Tags added to a URL (utm_source, utm_medium, utm_campaign, plus optional utm_term and utm_content) so analytics tools know where a visit came from.',
        matters: 'Give each creator and each post its own utm_content value, or results from different creators merge.',
        guide: { href: '/blog/track-b2b-influencer-campaigns-utm', label: 'Track B2B influencer campaigns with UTMs' },
        source: { href: GA_UTM, label: 'Google Analytics Help' },
      },
      {
        id: 'promo-code',
        name: 'Promo code',
        definition: 'A unique code per creator, often tied to a discount or extended trial.',
        matters: 'Codes catch buyers who type your URL instead of clicking, which links miss.',
      },
      {
        id: 'attribution',
        name: 'Attribution',
        definition: 'The method for deciding which touchpoint gets credit for a sign-up or sale.',
        matters:
          'B2B buyers see creator content, search later and convert weeks after. Add a "How did you hear about us?" field to catch credit links miss.',
        guide: { href: '/blog/b2b-influencer-marketing-roi', label: 'B2B influencer marketing ROI' },
      },
      {
        id: 'audience-demographics',
        name: 'Audience demographics',
        definition: "The breakdown of a creator's audience by country, age, gender and sometimes job or industry.",
        matters:
          'Ask for a screenshot from the platform analytics, not a summary. A creator with a large audience outside your sales regions is a weaker fit.',
        guide: {
          href: '/blog/evaluate-technical-credibility-tech-influencer',
          label: 'Evaluate the technical credibility of a tech influencer',
        },
      },
    ],
  },
  {
    id: 'legal-process-terms',
    title: 'Legal and process terms',
    intro: 'The documents and rules around every paid creator post.',
    terms: [
      {
        id: 'media-kit',
        name: 'Media kit',
        heading: 'What is a media kit?',
        definition:
          "A creator's one to three page summary of audience size, demographics, past brand work, formats and rates.",
        matters:
          'It is the fastest first filter on a creator. Check the numbers against the live profile, since kits go out of date.',
        guide: { href: '/blog/creator-media-kit-guide-tech-influencers', label: 'Creator media kit guide' },
      },
      {
        id: 'creator-brief',
        name: 'Creator brief',
        definition:
          'The document telling a creator the goal, key messages, must-say and must-avoid points, deliverables, dates and links.',
        matters:
          'A clear brief prevents most revision rounds. Leave room for the creator voice, the reason you hired them.',
        guide: { href: '/blog/tech-creator-brief-template', label: 'Tech creator brief template' },
      },
      {
        id: 'material-connection',
        name: 'Material connection',
        definition:
          'The FTC term for any relationship between a brand and a creator: payment, free or discounted products, or a personal, family or employment tie.',
        matters: 'Any material connection triggers a disclosure duty in the US, even without a cash payment.',
        source: { href: FTC_101, label: 'FTC, Disclosures 101 for Social Media Influencers' },
      },
      {
        id: 'disclosure',
        name: 'Disclosure (#ad)',
        definition: 'A clear statement inside the content telling the audience a post is paid or sponsored.',
        matters:
          'In the UK the ASA expects paid influencer posts to carry a clear label such as #ad. In the US the FTC wants the disclosure hard to miss, in the post and in videos. Both the brand and the creator carry responsibility.',
        guide: { href: '/blog/influencer-disclosure-rules-b2b', label: 'Influencer disclosure rules for B2B' },
        source: { href: ASA_AD, label: 'ASA, why #ad is essential' },
      },
    ],
  },
]

const allTerms = groups.flatMap((group) => group.terms)

const jsonLd = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'BlogPosting',
      headline: HEADLINE,
      description: DESCRIPTION,
      image: 'https://infoishai.com/og-image.jpg',
      datePublished: UPDATED_ISO,
      dateModified: UPDATED_ISO,
      author: {
        '@type': 'Person',
        name: 'Infoishai Team',
      },
      publisher: {
        '@type': 'Organization',
        name: 'Infoishai',
        logo: {
          '@type': 'ImageObject',
          url: 'https://infoishai.com/logo.png',
        },
      },
      mainEntityOfPage: {
        '@type': 'WebPage',
        '@id': PAGE_URL,
      },
    },
    {
      '@type': 'DefinedTermSet',
      '@id': `${PAGE_URL}#glossary`,
      name: 'Tech influencer marketing glossary',
      url: PAGE_URL,
      hasDefinedTerm: allTerms.map((term) => ({
        '@type': 'DefinedTerm',
        '@id': `${PAGE_URL}#${term.id}`,
        name: term.name,
        description: term.definition,
        inDefinedTermSet: `${PAGE_URL}#glossary`,
      })),
    },
  ],
}

const linkClass = 'text-blue-600 hover:text-blue-700 font-medium'
const thClass = 'border-b border-gray-200 px-4 py-3 text-left font-bold text-gray-900'
const tdClass = 'border-b border-gray-100 px-4 py-3 text-gray-700 align-top'

const formulaRows = [
  { metric: 'CPM', formula: 'Fee ÷ views × 1,000', example: '$2,000 ÷ 40,000 × 1,000 = $50', tells: 'Cost of attention' },
  { metric: 'CPC', formula: 'Fee ÷ clicks', example: '$2,000 ÷ 400 = $5', tells: 'Cost of a visit' },
  { metric: 'CPA', formula: 'Fee ÷ actions', example: '$2,000 ÷ 20 sign-ups = $100', tells: 'Cost of a result' },
]

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={linkClass}>
      {children}
    </a>
  )
}

function AnswerBox({ children }: { children: ReactNode }) {
  return (
    <div className="bg-blue-50 border-l-4 border-blue-500 rounded-r-lg p-6 mb-6">
      <p className="text-blue-900 leading-relaxed">{children}</p>
    </div>
  )
}

function TermCard({ term }: { term: Term }) {
  return (
    <div id={term.id} className="bg-white rounded-lg p-6 shadow-sm border mb-4 scroll-mt-24">
      <h3 className="text-xl font-semibold text-gray-900 mb-2">{term.heading ?? term.name}</h3>
      {term.heading ? <p className="text-sm font-medium text-gray-500 mb-2">{term.name}</p> : null}
      <p className="text-gray-800 mb-2">{term.definition}</p>
      <p className="text-gray-700 mb-0">
        <strong>When it matters:</strong> {term.matters}
      </p>
      {term.guide || term.source ? (
        <p className="text-sm text-gray-600 mt-3 mb-0 flex flex-wrap gap-x-4 gap-y-1">
          {term.guide ? (
            <Link href={term.guide.href} className={linkClass}>
              Read more: {term.guide.label}
            </Link>
          ) : null}
          {term.source ? <ExternalLink href={term.source.href}>Source: {term.source.label}</ExternalLink> : null}
        </p>
      ) : null}
    </div>
  )
}

const sources: Source[] = [
  { href: FTC_101, label: 'FTC, Disclosures 101 for Social Media Influencers' },
  { href: ASA_AD, label: 'ASA, Clarity for consumers: why #ad is essential in paid influencer posts' },
  { href: YT_PAID, label: 'YouTube Help, Add paid product placements, sponsorships and endorsements' },
  { href: LI_TLA, label: 'LinkedIn Marketing Solutions, Thought Leader Ads' },
  { href: LI_LABEL, label: "MediaPost, LinkedIn's new brand partnership tags (2023)" },
  { href: X_LABEL, label: 'TechCrunch, X adds paid partnership labels for creators (March 2026)' },
  { href: TT_SPARK, label: 'TikTok Ads Help Center, About Spark Ads' },
  { href: META_PARTNER, label: 'Instagram for Business, Branded content ads are now partnership ads (2023)' },
  { href: GA_UTM, label: 'Google Analytics Help, URL builders: collect campaign data with custom URLs' },
  { href: YT_SHORTS_LINKS, label: 'TechCrunch, YouTube is disabling links on Shorts (August 2023)' },
]

export default function TechInfluencerMarketingGlossaryPage() {
  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-blue-50 to-indigo-100">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />

      <Header />

      <article className="max-w-4xl mx-auto px-4 py-12">
        {/* Back Button */}
        <Link
          href="/blog"
          className="inline-flex items-center gap-2 text-blue-600 hover:text-blue-700 font-medium mb-8 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Blog
        </Link>

        {/* Article Header */}
        <header className="mb-12">
          <div className="flex items-center gap-4 mb-6">
            <span className="px-3 py-1 bg-green-100 text-green-700 text-sm font-medium rounded-full">Guide</span>
            <span className="px-3 py-1 bg-blue-100 text-blue-700 text-sm font-medium rounded-full">Glossary</span>
          </div>

          <h1 className="text-4xl sm:text-5xl font-bold text-gray-900 mb-6 leading-tight">{HEADLINE}</h1>

          <p className="text-xl text-gray-600 mb-8 leading-relaxed">
            Forty terms you meet when you hire tech creators, each with a one-sentence definition, a note on when
            it matters and a link to the deeper guide.
          </p>

          <div className="flex flex-wrap items-center gap-6 text-sm text-gray-500 mb-8">
            <div className="flex items-center gap-2">
              <User className="w-4 h-4" />
              <span>Infoishai Team</span>
            </div>
            <div className="flex items-center gap-2">
              <Calendar className="w-4 h-4" />
              <span>{UPDATED_LABEL}</span>
            </div>
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4" />
              <span>11 min read</span>
            </div>
          </div>
        </header>

        {/* Article Content */}
        <div className="prose prose-lg max-w-none">
          {/* Direct answer */}
          <section className="mb-12">
            <h2 className="text-3xl font-bold text-gray-900 mb-6">What does CPM mean in influencer marketing?</h2>
            <AnswerBox>
              CPM means cost per mille, the price of 1,000 views or impressions. Divide the creator fee by the
              views the post earned, then multiply by 1,000. A $2,000 video with 40,000 views has a $50 CPM. CPM
              measures the cost of attention. CPA measures the cost of each sign-up, demo or sale.
            </AnswerBox>
            <p className="text-gray-700 leading-relaxed mb-6">
              A <strong>tech influencer marketing glossary</strong> is a reference list of the pricing, rights,
              metric, platform and legal terms used when a B2B tech brand (SaaS, AI, developer tools, cloud,
              cybersecurity) pays creators to talk about its product. Creators, agencies and finance teams use these
              words in quotes and contracts. Knowing them stops you from paying for rights you did not need, or
              missing rights you did.
            </p>
            <p className="text-gray-700 leading-relaxed">
              Scope: paid and gifted creator work on YouTube, LinkedIn, X, TikTok and Instagram. This page gives
              definitions, not legal advice. Last updated {UPDATED_LABEL}. For the full picture of how campaigns
              run, start with our{' '}
              <Link href="/blog/tech-influencers-complete-guide" className={linkClass}>
                complete guide to tech influencers
              </Link>
              .
            </p>
          </section>

          {/* Jump list */}
          <nav aria-label="Glossary sections" className="bg-white rounded-lg p-6 shadow-sm border mb-12">
            <p className="font-semibold text-gray-900 mb-3 flex items-center gap-2">
              <BookOpen className="w-5 h-5 text-blue-600" />
              Jump to a section
            </p>
            <ul className="grid sm:grid-cols-2 gap-2 list-none pl-0 m-0">
              {groups.map((group) => (
                <li key={group.id} className="m-0">
                  <a href={`#${group.id}`} className={linkClass}>
                    {group.title} ({group.terms.length})
                  </a>
                </li>
              ))}
            </ul>
          </nav>

          {/* CPM, CPC, CPA */}
          <section className="mb-12">
            <h2 className="text-3xl font-bold text-gray-900 mb-6">How CPM, CPC and CPA fit together</h2>
            <p className="text-gray-700 leading-relaxed mb-6">
              <strong>CPM</strong>, <strong>CPC</strong> and <strong>CPA</strong> all start from the same fee. Only
              the divisor changes: views, then clicks, then actions. Each step moves closer to revenue and further
              from what the creator controls. A creator controls the content and the audience. Your landing page,
              offer and product decide how many clicks turn into sign-ups.
            </p>
            <div className="overflow-x-auto mb-4">
              <table className="w-full bg-white rounded-lg shadow-sm border text-sm">
                <thead>
                  <tr>
                    <th className={thClass}>Metric</th>
                    <th className={thClass}>Formula</th>
                    <th className={thClass}>Illustrative example</th>
                    <th className={thClass}>What it tells you</th>
                  </tr>
                </thead>
                <tbody>
                  {formulaRows.map((row) => (
                    <tr key={row.metric}>
                      <td className={`${tdClass} font-semibold`}>{row.metric}</td>
                      <td className={tdClass}>{row.formula}</td>
                      <td className={tdClass}>{row.example}</td>
                      <td className={tdClass}>{row.tells}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-sm text-gray-500 mb-6">
              Fictional numbers for one $2,000 sponsored video, shown only to explain the maths.
            </p>
            <p className="text-gray-700 leading-relaxed">
              Use CPM to judge whether a quote is in range before the deal. Use CPC and CPA to judge the campaign
              after it runs. For current ranges by platform, see our guide to{' '}
              <Link href="/blog/tech-influencer-rates-2026" className={linkClass}>
                tech influencer rates
              </Link>
              .
            </p>
          </section>

          {/* Groups */}
          {groups.map((group) => (
            <section key={group.id} id={group.id} className="mb-12 scroll-mt-24">
              <h2 className="text-3xl font-bold text-gray-900 mb-4">{group.title}</h2>
              <p className="text-gray-700 leading-relaxed mb-6">{group.intro}</p>
              {group.terms.map((term) => (
                <TermCard key={term.id} term={term} />
              ))}
            </section>
          ))}

          {/* Using the glossary */}
          <section className="mb-12">
            <h2 className="text-3xl font-bold text-gray-900 mb-6">How to use these terms in a deal</h2>
            <p className="text-gray-700 leading-relaxed mb-6">
              Before you send an offer, check four groups of terms are settled in writing: the price model (flat
              fee, CPA, affiliate or retainer), the deliverables (format, link placement, CTA, revision rounds), the
              rights (usage rights, licensing term, whitelisting, exclusivity) and the rules (disclosure and kill
              fee). Leave one of them vague and you invite a dispute later.
            </p>
            <p className="text-gray-700 leading-relaxed">
              Still building your list of creators? Our guide on{' '}
              <Link href="/blog/how-to-find-tech-influencers-b2b-2026" className={linkClass}>
                how to find B2B tech influencers
              </Link>{' '}
              covers where to look and how to check fit before you talk price.
            </p>
          </section>

          {/* Infoishai */}
          <section className="mb-12">
            <h2 className="text-3xl font-bold text-gray-900 mb-6">Put the terms to work on Infoishai</h2>
            <p className="text-gray-700 leading-relaxed mb-6">
              The{' '}
              <Link href="/" className={linkClass}>
                Infoishai tech creator marketplace
              </Link>{' '}
              lists verified tech creators on YouTube, LinkedIn, X, TikTok and Instagram. You message creators
              directly, send offers and keep each contract, deliverable and payment record in one tracker per
              campaign. Infoishai is a free marketplace for brands and creators. Managed campaigns have a 10% fee. Payments are made
              directly between brand and creator, and Infoishai keeps the record.
            </p>
            <p className="text-gray-700 leading-relaxed">
              Want a team to run the campaign for you? Our{' '}
              <Link href="/pricing" className={linkClass}>
                managed service
              </Link>{' '}
              works on a custom quote.
            </p>
          </section>

          {/* Sources */}
          <section className="mb-12">
            <h2 className="text-3xl font-bold text-gray-900 mb-6">Sources</h2>
            <ul className="list-disc list-inside text-gray-700 space-y-2 mb-6">
              {sources.map((source) => (
                <li key={source.href}>
                  <ExternalLink href={source.href}>{source.label}</ExternalLink>
                </li>
              ))}
            </ul>
            <p className="text-sm text-gray-500">
              Last updated {UPDATED_LABEL}. Definitions reflect common industry use and the platform and regulator
              pages above. Platform features change often, so check the linked help pages before you rely on one.
              The CPM, CPC and CPA example is fictional.
            </p>
          </section>
        </div>

        {/* CTA Section */}
        <div className="bg-gradient-to-r from-blue-50 to-purple-50 border border-blue-200 rounded-lg p-8 text-center mt-12">
          <h2 className="text-2xl font-bold text-blue-900 mb-4">Explore Infoishai</h2>
          <p className="text-blue-800 mb-6">
            Browse verified tech creators, message them directly and track every deal in one place. Free for
            brands and creators.
          </p>
          <div className="flex flex-col sm:flex-row gap-4 justify-center">
            <Link
              href="/creators"
              className="bg-blue-600 hover:bg-blue-700 text-white px-8 py-3 rounded-lg font-medium transition-colors inline-flex items-center justify-center gap-2"
            >
              Browse Creators
              <ArrowRight className="w-4 h-4" />
            </Link>
            <Link
              href="/signup/brand"
              className="bg-white hover:bg-gray-50 text-blue-600 px-8 py-3 rounded-lg font-medium border border-blue-300 transition-colors"
            >
              Sign Up Free as a Brand
            </Link>
          </div>
        </div>

        <PillarGuideLink />
        <SeoExtras path="/blog/tech-influencer-marketing-glossary" />
      </article>
    </div>
  )
}

export async function generateMetadata(): Promise<Metadata> {
  return withSeoOverrides('/blog/tech-influencer-marketing-glossary', baseMetadata)
}
