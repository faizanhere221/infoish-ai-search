// src/app/blog/multi-country-tech-influencer-campaign/page.tsx

import Header from '@/components/header'
import PillarGuideLink from '@/components/blog/PillarGuideLink'
import Link from 'next/link'
import { ArrowLeft, ArrowRight, Calendar, CheckCircle, Clock, User } from 'lucide-react'
import { Metadata } from 'next'
import type { ReactNode } from 'react'
import { withSeoOverrides } from '@/lib/seo/overrides'
import SeoExtras from '@/components/seo/SeoExtras'

export const revalidate = 86400

const PAGE_URL = 'https://infoishai.com/blog/multi-country-tech-influencer-campaign'
const HEADLINE = 'Running a Multi-Country Tech Influencer Campaign: Sequencing, Localisation and Compliance'
const META_TITLE = 'Multi-Country Tech Influencer Campaign Playbook'
const DESCRIPTION =
  'Plan a multi-country tech influencer campaign: choose launch markets, localise messaging, manage creators across time zones and keep disclosure compliant.'

const baseMetadata: Metadata = {
  title: `${META_TITLE} | Infoishai`,
  description: DESCRIPTION,
  keywords: [
    'multi-country tech influencer campaign',
    'global influencer campaign b2b',
    'international creator marketing',
    'localising influencer campaigns',
    'how to run influencer campaign in multiple countries',
    'localise creator content tech',
    'region rollout order',
    'influencer disclosure rules by country',
  ],
  openGraph: {
    title: META_TITLE,
    description: DESCRIPTION,
    type: 'article',
    url: PAGE_URL,
    publishedTime: '2026-11-30T00:00:00.000Z',
    authors: ['Infoishai Team'],
    tags: ['Strategy', 'Multi-Market', 'Influencer Marketing', 'B2B Marketing'],
    images: [{ url: 'https://infoishai.com/og-image.jpg', width: 1200, height: 630, alt: 'Infoishai Blog' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: META_TITLE,
    description: DESCRIPTION,
    images: ['https://infoishai.com/twitter-image.jpg'],
  },
  alternates: {
    canonical: PAGE_URL,
  },
}

const jsonLd = {
  '@context': 'https://schema.org',
  '@type': 'BlogPosting',
  headline: HEADLINE,
  description: DESCRIPTION,
  image: 'https://infoishai.com/og-image.jpg',
  datePublished: '2026-11-30',
  dateModified: '2026-11-30',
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
}

const ASA_GUIDE = 'https://www.asa.org.uk/resource/influencers-guide.html'
const ADSTANDARDS_CA = 'https://adstandards.ca/programs/influencer-marketing/'
const ASCI_FAQ = 'https://www.ascionline.in/social/faqs/'
const NL_RULES = 'https://business.gov.nl/regulations/advertising-rules-social-media-influencers/'
const FTC_DISCLOSURES = 'https://www.ftc.gov/business-guidance/resources/disclosures-101-social-media-influencers'

const linkClass = 'text-blue-600 hover:text-blue-700 font-medium'
const thClass = 'border-b border-gray-200 px-4 py-3 text-left font-bold text-gray-900'
const tdClass = 'border-b border-gray-100 px-4 py-3 text-gray-700 align-top'

const matrixRows = [
  {
    factor: 'Buyer demand',
    question: 'Do you already get signups, trials or sales calls from this country?',
    high: 'Steady inbound and paying customers',
    low: 'No traffic or customers yet',
  },
  {
    factor: 'Product readiness',
    question: 'Does the product work for buyers here: language, pricing currency, payment, support hours?',
    high: 'Ready today, no changes needed',
    low: 'Needs translation, local billing or data hosting first',
  },
  {
    factor: 'Creator supply',
    question: 'Are there enough tech creators in your niche who reach this market?',
    high: 'Ten or more good-fit names',
    low: 'Fewer than three',
  },
  {
    factor: 'Compliance effort',
    question: 'How much work do local ad rules and sector rules add?',
    high: 'Rules you already follow',
    low: 'New rules, local review or registration needed',
  },
  {
    factor: 'Team coverage',
    question: 'Does someone on your team work in or near this time zone and speak the language?',
    high: 'Yes, with time to own the market',
    low: 'Nobody, all work happens overnight',
  },
]

const timeZoneRows = [
  { country: 'USA', offset: 'UTC-5 to UTC-8 (mainland, standard time)', note: 'Four mainland zones. Name the zone in every deadline.' },
  { country: 'Canada', offset: 'UTC-3:30 to UTC-8 (standard time)', note: 'Six zones. Toronto and Vancouver differ by three hours.' },
  { country: 'UK', offset: 'UTC+0 (UTC+1 in summer)', note: 'Daylight saving starts and ends on different dates from the US.' },
  { country: 'Germany, Netherlands', offset: 'UTC+1 (UTC+2 in summer)', note: 'One zone. Follows EU daylight saving dates.' },
  { country: 'Pakistan', offset: 'UTC+5', note: 'No daylight saving.' },
  { country: 'India', offset: 'UTC+5:30', note: 'One zone, no daylight saving.' },
  { country: 'Singapore', offset: 'UTC+8', note: 'No daylight saving.' },
  { country: 'Australia', offset: 'UTC+8 to UTC+10 (standard time)', note: 'Several zones. Some states use daylight saving, others do not.' },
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

function Checklist({ items }: { items: ReactNode[] }) {
  return (
    <div className="bg-white rounded-lg p-6 shadow-sm border mb-6">
      <ul className="space-y-3">
        {items.map((item, index) => (
          <li key={index} className="flex items-start gap-3">
            <CheckCircle className="w-5 h-5 flex-shrink-0 mt-0.5 text-blue-600" />
            <span className="text-gray-700">{item}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

export default function MultiCountryTechInfluencerCampaignPage() {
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
            <span className="px-3 py-1 bg-green-100 text-green-700 text-sm font-medium rounded-full">Strategy</span>
            <span className="px-3 py-1 bg-blue-100 text-blue-700 text-sm font-medium rounded-full">Multi-Market</span>
          </div>

          <h1 className="text-4xl sm:text-5xl font-bold text-gray-900 mb-6 leading-tight">{HEADLINE}</h1>

          <p className="text-xl text-gray-600 mb-8 leading-relaxed">
            For marketers at SaaS, AI, developer tools and security companies selling in more than one country: how
            to pick the order of markets, adapt the message, run creators across time zones and keep every post
            within local disclosure rules.
          </p>

          <div className="flex flex-wrap items-center gap-6 text-sm text-gray-500 mb-8">
            <div className="flex items-center gap-2">
              <User className="w-4 h-4" />
              <span>Infoishai Team</span>
            </div>
            <div className="flex items-center gap-2">
              <Calendar className="w-4 h-4" />
              <span>November 30, 2026</span>
            </div>
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4" />
              <span>9 min read</span>
            </div>
          </div>
        </header>

        {/* Article Content */}
        <div className="prose prose-lg max-w-none">
          {/* Direct answer */}
          <section className="mb-12">
            <h2 className="text-3xl font-bold text-gray-900 mb-6">Which countries should you start with?</h2>
            <AnswerBox>
              Start with the market where you already have buyers and a product ready to sell, plus one second
              market which shares the language and most ad rules. Prove the brief, offer and tracking there. Add
              the next markets in waves, only once each has local creators, a local owner and checked disclosure
              rules.
            </AnswerBox>
            <p className="text-gray-700 leading-relaxed mb-6">
              A <strong>multi-country tech influencer campaign</strong> is one campaign, with one goal and one core
              message, run with creators who reach buyers in two or more countries. It differs from running
              separate local campaigns because the brief, budget and reporting stay shared, while the creators,
              wording and rules change by market.
            </p>
            <p className="text-gray-700 leading-relaxed mb-6">
              Six terms run through this guide. <strong>Market sequencing</strong> is the order in which you add
              countries. <strong>Localisation</strong> is adapting the message, offer and examples for each market,
              beyond translation. <strong>Time zones</strong> decide when you brief, review and publish.{' '}
              <strong>Language</strong> covers both the creator&apos;s content and the landing page viewers reach.{' '}
              <strong>Currency</strong> affects creator fees and the price your viewers see.{' '}
              <strong>Compliance</strong> means the local advertising, disclosure and sector rules each post has to
              follow.
            </p>
            <p className="text-gray-700 leading-relaxed">
              Sequencing and localisation depend on each other. Every market you add needs its own localisation
              work, so the sequence sets how much localisation you take on at once. Markets which need little
              localisation go first. Scope: B2B tech campaigns on YouTube, LinkedIn, X, TikTok and Instagram, with
              examples from the nine countries Infoishai covers. The matrix, checklist and plan here are our
              planning guidance, not measured data, and none of this is legal advice. Last updated November 30,
              2026. New to creator campaigns? Start with our{' '}
              <Link href="/blog/tech-influencers-complete-guide" className={linkClass}>
                complete guide to tech influencers
              </Link>
              .
            </p>
          </section>

          {/* Why */}
          <section className="mb-12">
            <h2 className="text-3xl font-bold text-gray-900 mb-6">Why run one campaign across countries?</h2>
            <p className="text-gray-700 leading-relaxed mb-6">
              Software buyers rarely sit in one country. A developer tool with users in the US, India and Germany
              needs trust in all three. Running one shared campaign gives you three things separate local pushes
              do not:
            </p>
            <Checklist
              items={[
                <>
                  <strong>One test, many markets.</strong> The brief and offer you prove in the first market carry
                  into the next, so later waves cost less to plan.
                </>,
                <>
                  <strong>Comparable results.</strong> The same goal and tracking setup let you compare markets on
                  the same numbers.
                </>,
                <>
                  <strong>Consistent positioning.</strong> Buyers who follow creators in more than one country hear
                  the same core story.
                </>,
              ]}
            />
            <p className="text-gray-700 leading-relaxed">
              The risk is spreading too thin. Five markets at once means five sets of creators, rules and review
              cycles, with a team sized for one. Sequencing is how you avoid it.
            </p>
          </section>

          {/* Sequencing */}
          <section className="mb-12">
            <h2 className="text-3xl font-bold text-gray-900 mb-6">How to sequence markets</h2>
            <AnswerBox>
              Score each candidate country from 1 to 3 on buyer demand, product readiness, creator supply,
              compliance effort and team coverage. The highest totals form wave one. A low score on product
              readiness blocks a market, whatever the other scores.
            </AnswerBox>
            <p className="text-gray-700 leading-relaxed mb-6">
              Use this market sequencing matrix. Score 3 for the high column, 1 for the low column and 2 for
              anything between.
            </p>
            <div className="overflow-x-auto mb-6 rounded-lg shadow-sm border">
              <table className="w-full border-collapse bg-white text-sm">
                <thead>
                  <tr className="bg-gray-100">
                    <th className={thClass}>Factor</th>
                    <th className={thClass}>Question</th>
                    <th className={thClass}>Scores 3</th>
                    <th className={thClass}>Scores 1</th>
                  </tr>
                </thead>
                <tbody>
                  {matrixRows.map((row) => (
                    <tr key={row.factor}>
                      <td className={`${tdClass} font-semibold text-gray-900`}>{row.factor}</td>
                      <td className={tdClass}>{row.question}</td>
                      <td className={tdClass}>{row.high}</td>
                      <td className={tdClass}>{row.low}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-gray-700 leading-relaxed mb-6">
              Then plan in waves of four to eight weeks each:
            </p>
            <ol className="list-decimal list-inside text-gray-700 space-y-3 mb-6">
              <li>
                <strong>Wave one: prove it.</strong> Your strongest market plus one close neighbour, for example
                the US and Canada, or the UK and the Netherlands. Same brief, two or three creators each.
              </li>
              <li>
                <strong>Wave two: extend it.</strong> Add one or two markets with good creator supply and a ready
                product. Reuse what worked, change what did not.
              </li>
              <li>
                <strong>Wave three: localise deeper.</strong> Markets which need translated landing pages, local
                pricing or extra compliance work, now with a tested brief behind them.
              </li>
            </ol>
            <p className="text-gray-700 leading-relaxed">
              <strong>Illustrative example (fictional):</strong> an API monitoring startup has most paying users in
              the US, a growing base in India and a few trials from Singapore. Wave one runs in the US with three
              YouTube and X creators, and in India with two creators, since both markets are English-friendly and
              the product is ready. Singapore joins in wave two, once the team has a working brief. Germany waits
              for wave three, until the docs and landing page exist in German. The example is invented to show the
              method. For market background, see our pages on{' '}
              <Link href="/influencers/usa" className={linkClass}>
                tech influencers in the USA
              </Link>
              ,{' '}
              <Link href="/influencers/india" className={linkClass}>
                tech influencers in India
              </Link>{' '}
              and{' '}
              <Link href="/influencers/singapore" className={linkClass}>
                tech influencers in Singapore
              </Link>
              .
            </p>
          </section>

          {/* Localisation */}
          <section className="mb-12">
            <h2 className="text-3xl font-bold text-gray-900 mb-6">Should the message change by country?</h2>
            <AnswerBox>
              Keep the core promise the same everywhere. Change the proof, examples, offer, landing page and
              wording to fit each market. Let local creators choose the words, since they know how their audience
              talks about the problem.
            </AnswerBox>
            <p className="text-gray-700 leading-relaxed mb-6">
              Localising influencer campaigns goes well past translation. A developer in Bangalore and a CTO in
              Berlin buy for different reasons, use different tools next to yours and trust different proof. Run
              this localisation checklist for every market before briefing creators:
            </p>
            <Checklist
              items={[
                <>
                  <strong>Core message:</strong> one sentence, unchanged across markets. Everything else adapts
                  around it.
                </>,
                <>
                  <strong>Use case and proof:</strong> the problem and customer type buyers here recognise. Swap
                  in local customer logos only with permission.
                </>,
                <>
                  <strong>Offer:</strong> a trial length, credit or discount which makes sense at local prices.
                </>,
                <>
                  <strong>Landing page:</strong> in the viewer&apos;s language where your product supports it, with
                  local currency pricing if you sell in it.
                </>,
                <>
                  <strong>Language of the content:</strong> English works for many developer audiences. Check
                  what language the creator&apos;s audience prefers, not only the country.
                </>,
                <>
                  <strong>Platform mix:</strong> where buyers in this market follow tech creators. LinkedIn, X and
                  YouTube weigh differently by country and role.
                </>,
                <>
                  <strong>Dates:</strong> local holidays, fiscal year ends and major tech events which affect
                  attention.
                </>,
                <>
                  <strong>Tracking:</strong> one UTM pattern with a country value, so reports line up across
                  markets.
                </>,
                <>
                  <strong>Disclosure label:</strong> the wording local rules expect, written into the brief (see
                  compliance flags below).
                </>,
              ]}
            />
            <p className="text-gray-700 leading-relaxed">
              Our{' '}
              <Link href="/blog/tech-creator-brief-template" className={linkClass}>
                tech creator brief template
              </Link>{' '}
              works as the shared base. Add a short market section to each copy.
            </p>
          </section>

          {/* Management */}
          <section className="mb-12">
            <h2 className="text-3xl font-bold text-gray-900 mb-6">How to manage time zones?</h2>
            <AnswerBox>
              Write every deadline with a time zone. Brief in writing so creators work on their own hours, set a
              fixed review window per region, and give each market one owner who answers within a working day.
            </AnswerBox>
            <p className="text-gray-700 leading-relaxed mb-6">
              The nine countries Infoishai covers span up to 19 hours of time difference. Here are their
              standard offsets from UTC. Check daylight saving dates for each deadline, since they shift by
              country.
            </p>
            <div className="overflow-x-auto mb-6 rounded-lg shadow-sm border">
              <table className="w-full border-collapse bg-white text-sm">
                <thead>
                  <tr className="bg-gray-100">
                    <th className={thClass}>Country</th>
                    <th className={thClass}>Offset from UTC</th>
                    <th className={thClass}>Note</th>
                  </tr>
                </thead>
                <tbody>
                  {timeZoneRows.map((row) => (
                    <tr key={row.country}>
                      <td className={`${tdClass} font-semibold text-gray-900 whitespace-nowrap`}>{row.country}</td>
                      <td className={tdClass}>{row.offset}</td>
                      <td className={tdClass}>{row.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-gray-700 leading-relaxed mb-6">Practical rules which keep a multi-market campaign moving:</p>
            <ol className="list-decimal list-inside text-gray-700 space-y-3 mb-6">
              <li>
                <strong>Brief async.</strong> A written brief, a short recorded product walk-through and a shared
                document for questions. Live calls only where they add something.
              </li>
              <li>
                <strong>Group review windows.</strong> For example, review Asia-Pacific drafts in your morning and
                Americas drafts in your afternoon.
              </li>
              <li>
                <strong>Stagger publish dates.</strong> Plan posts for each market&apos;s working hours, not yours.
              </li>
              <li>
                <strong>One owner per market.</strong> Creators need one person to ask, not a group thread.
              </li>
              <li>
                <strong>Agree the currency upfront.</strong> Put the fee, currency, payment method and payment date
                in the offer. Exchange rates move between signing and payment, so state who carries the
                difference.
              </li>
            </ol>
            <p className="text-gray-700 leading-relaxed">
              On Infoishai, each creator&apos;s offer, contract, deliverables and payment record sit in one place
              per campaign, which helps when ten creators run on three continents. Payments are made directly
              between brand and creator. Infoishai keeps the record.
            </p>
          </section>

          {/* Compliance */}
          <section className="mb-12">
            <h2 className="text-3xl font-bold text-gray-900 mb-6">Compliance flags by market</h2>
            <AnswerBox>
              Every market expects paid posts to be clearly labelled as ads, but the accepted wording differs. Put
              the right label for each market in the brief, check it before posts go live, and get local legal
              advice for regulated sectors or new markets.
            </AnswerBox>
            <p className="text-gray-700 leading-relaxed mb-6">
              These flags come from each regulator&apos;s or industry body&apos;s published guidance, checked on
              November 30, 2026. Rules change, so read the source before each campaign.
            </p>
            <ul className="list-disc list-inside text-gray-700 space-y-3 mb-6">
              <li>
                <strong>USA:</strong> the FTC expects a clear and obvious disclosure of any material connection
                with the brand. See the{' '}
                <ExternalLink href={FTC_DISCLOSURES}>FTC&apos;s Disclosures 101 for influencers</ExternalLink>.
              </li>
              <li>
                <strong>UK:</strong> the ASA and CAP guide, now in its fourth edition (October 2026), asks for a
                clear and prominent &quot;Ad&quot; label upfront and advises against labels such as
                &quot;Sponsored&quot; or &quot;Spon&quot; (
                <ExternalLink href={ASA_GUIDE}>ASA, Influencers&apos; guide</ExternalLink>).
              </li>
              <li>
                <strong>Canada:</strong> Ad Standards&apos; 2025 guidelines call #ad, used on its own, the
                &quot;gold standard&quot; and list #collab and #spon as unclear (
                <ExternalLink href={ADSTANDARDS_CA}>Ad Standards</ExternalLink>).
              </li>
              <li>
                <strong>India:</strong> ASCI accepts only a set list of labels, including #Ad, #Advertisement,
                #Sponsored, #Collaboration and #Partnership, upfront and in English or the language of the ad (
                <ExternalLink href={ASCI_FAQ}>ASCI FAQs</ExternalLink>).
              </li>
              <li>
                <strong>Netherlands:</strong> the Advertising Code for Social Media and Influencer Marketing (RSM)
                applies whatever the follower count, and larger video creators who meet the Dutch Media
                Authority&apos;s criteria must register with it (
                <ExternalLink href={NL_RULES}>business.gov.nl</ExternalLink>).
              </li>
              <li>
                <strong>Germany, Australia, Singapore, Pakistan:</strong> each has its own advertising rules and
                bodies. Check current guidance with local counsel before your first campaign there.
              </li>
            </ul>
            <p className="text-gray-700 leading-relaxed mb-6">Flags which apply in every market:</p>
            <Checklist
              items={[
                'Product claims (speed, security, cost savings) need proof you hold before the post goes live.',
                'Comparisons with named competitors carry extra rules in many markets. Keep them factual or leave them out.',
                'Fintech, health and security products face sector rules on top of ad rules.',
                'Free products, extended trials and gifted access count as a brand connection in most markets, so disclose them too.',
                'Platform tools such as paid partnership labels help, but check whether local guidance treats them as enough on their own.',
              ]}
            />
            <p className="text-gray-700 leading-relaxed">
              For the full picture, read our guide to{' '}
              <Link href="/blog/influencer-disclosure-rules-b2b" className={linkClass}>
                influencer disclosure rules for B2B campaigns
              </Link>
              , and for financial products, our guide to{' '}
              <Link href="/blog/fintech-influencer-marketing-compliance" className={linkClass}>
                fintech influencer marketing compliance
              </Link>
              . Selling into the UK first? Our page on{' '}
              <Link href="/influencers/uk" className={linkClass}>
                tech influencers in the UK
              </Link>{' '}
              covers the market.
            </p>
          </section>

          {/* Infoishai */}
          <section className="mb-12">
            <h2 className="text-3xl font-bold text-gray-900 mb-6">Plan a multi-market campaign with Infoishai</h2>
            <p className="text-gray-700 leading-relaxed mb-6">
              Infoishai lists tech creators on YouTube, LinkedIn, X, TikTok and Instagram across nine countries:
              the USA, UK, Canada, India, Pakistan, Australia, Germany, the Netherlands and Singapore.{' '}
              <Link href="/creators" className={linkClass}>
                Browse creators
              </Link>{' '}
              by country and niche, message them directly and run each pairing through offers, contracts and
              deliverables. The marketplace is free for brands and creators. Managed campaigns have a 10% fee.
            </p>
            <p className="text-gray-700 leading-relaxed">
              Want a team to plan the waves, find creators in each market and coordinate briefs and reviews? Our{' '}
              <Link href="/pricing" className={linkClass}>
                managed influencer marketing service
              </Link>{' '}
              works on a custom quote for each brand.
            </p>
          </section>

          {/* Sources */}
          <section className="mb-12">
            <h2 className="text-3xl font-bold text-gray-900 mb-6">Sources</h2>
            <ul className="list-disc list-inside text-gray-700 space-y-2 mb-6">
              <li>
                <ExternalLink href={ASA_GUIDE}>
                  ASA and CAP, Influencers&apos; guide on labelling ads (fourth edition, October 2026)
                </ExternalLink>
              </li>
              <li>
                <ExternalLink href={ADSTANDARDS_CA}>
                  Ad Standards (Canada), Influencer Marketing Disclosure Guidelines (Fall 2025 update)
                </ExternalLink>
              </li>
              <li>
                <ExternalLink href={ASCI_FAQ}>Advertising Standards Council of India, influencer FAQs</ExternalLink>
              </li>
              <li>
                <ExternalLink href={NL_RULES}>
                  Netherlands Enterprise Agency, Advertising rules for social media influencers
                </ExternalLink>
              </li>
              <li>
                <ExternalLink href={FTC_DISCLOSURES}>
                  US Federal Trade Commission, Disclosures 101 for Social Media Influencers
                </ExternalLink>
              </li>
            </ul>
            <p className="text-sm text-gray-500">
              Last updated November 30, 2026. The sequencing matrix, wave plan, localisation checklist, time zone
              tips and example are our planning guidance, not measured data. The example is fictional. Time zone
              offsets are standard time and change with daylight saving. This is not legal advice.
            </p>
          </section>
        </div>

        {/* CTA Section */}
        <div className="bg-gradient-to-r from-blue-50 to-purple-50 border border-blue-200 rounded-lg p-8 text-center mt-12">
          <h2 className="text-2xl font-bold text-blue-900 mb-4">Plan your multi-market campaign</h2>
          <p className="text-blue-800 mb-6">
            Tell us your markets and goals, and our team will plan the waves, creators and briefs with you. Prefer
            to run it yourself? The marketplace is free for brands.
          </p>
          <div className="flex flex-col sm:flex-row gap-4 justify-center">
            <Link
              href="/pricing"
              className="bg-blue-600 hover:bg-blue-700 text-white px-8 py-3 rounded-lg font-medium transition-colors inline-flex items-center justify-center gap-2"
            >
              Plan a Multi-Market Campaign
              <ArrowRight className="w-4 h-4" />
            </Link>
            <Link
              href="/creators"
              className="bg-white hover:bg-gray-50 text-blue-600 px-8 py-3 rounded-lg font-medium border border-blue-300 transition-colors"
            >
              Browse Creators
            </Link>
          </div>
        </div>

        <PillarGuideLink />
        <SeoExtras path="/blog/multi-country-tech-influencer-campaign" />
      </article>
    </div>
  )
}

export async function generateMetadata(): Promise<Metadata> {
  return withSeoOverrides('/blog/multi-country-tech-influencer-campaign', baseMetadata)
}
