// src/app/blog/tech-influencer-cost-calculator/page.tsx

import Header from '@/components/header'
import PillarGuideLink from '@/components/blog/PillarGuideLink'
import Link from 'next/link'
import { ArrowLeft, ArrowRight, Calendar, CheckCircle, Clock, User } from 'lucide-react'
import { Metadata } from 'next'
import type { ReactNode } from 'react'
import CostCalculator from './CostCalculator'
import { withSeoOverrides } from '@/lib/seo/overrides'
import SeoExtras from '@/components/seo/SeoExtras'

export const revalidate = 86400

const PAGE_URL = 'https://infoishai.com/blog/tech-influencer-cost-calculator'
const HEADLINE = 'Tech Influencer Cost Calculator: Estimate a Creator Fee Before You Ask for a Quote'
const META_TITLE = 'Tech Influencer Cost Calculator: Estimate Creator Fees'
const DESCRIPTION =
  'Estimate a tech creator fee from views, platform and deliverable type. Learn the formula behind the calculator, its limits and how to use it in negotiation.'
const UPDATED_LABEL = 'December 2, 2026'

const baseMetadata: Metadata = {
  title: META_TITLE,
  description: DESCRIPTION,
  keywords: [
    'influencer cost calculator for tech campaigns',
    'influencer rate calculator b2b',
    'how to estimate creator fee',
    'cpm calculator influencer',
    'estimate youtube sponsorship from views',
    'linkedin post cost calculator',
    'tech creator fee formula',
    'tech influencer cost calculator',
  ],
  openGraph: {
    title: HEADLINE,
    description: DESCRIPTION,
    type: 'article',
    url: PAGE_URL,
    publishedTime: '2026-12-02T00:00:00.000Z',
    authors: ['Infoishai Team'],
    tags: ['Pricing', 'Budgeting', 'Influencer Marketing', 'B2B Marketing'],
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

const jsonLd = {
  '@context': 'https://schema.org',
  '@type': 'BlogPosting',
  headline: HEADLINE,
  description: DESCRIPTION,
  image: 'https://infoishai.com/og-image.jpg',
  datePublished: '2026-12-02',
  dateModified: '2026-12-02',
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

const OUTLIERKIT = 'https://outlierkit.com/resources/youtube-sponsorship-rates/'
const ONEOF10 = 'https://www.1of10.com/blog/youtube-sponsorship-rates/'
const FAVIKON =
  'https://www.favikon.com/blog/the-complete-b2b-influencer-pricing-guide-2026-benchmarks-geography-industry-format'

const linkClass = 'text-blue-600 hover:text-blue-700 font-medium'
const thClass = 'border-b border-gray-200 px-4 py-3 text-left font-bold text-gray-900'
const tdClass = 'border-b border-gray-100 px-4 py-3 text-gray-700 align-top'

const inputRows = [
  {
    input: 'Expected views',
    source: 'Median views of the last 10 comparable posts, from the creator or their public profile',
    effect: 'The biggest driver. Double the views, double the fee.',
  },
  {
    input: 'CPM',
    source: 'Published niche ranges (below), past quotes, or your own deals',
    effect: 'Sets the price of attention in the niche. B2B and developer audiences sit at the high end.',
  },
  {
    input: 'Format multiplier',
    source: 'The deliverable: integration, dedicated video, short mention, short-form video',
    effect: 'More time on your product costs more. Short formats cost less.',
  },
  {
    input: 'Add-ons',
    source: 'Your plans for usage rights, exclusivity and timing',
    effect: 'Each adds a percentage on top of the base fee.',
  },
]

const referenceRows = [
  { item: 'YouTube CPM, B2B SaaS and developer tools', value: '$40 to $80', source: 'Outlier Kit' },
  { item: 'YouTube CPM, B2B, SaaS and tech', value: '$30 to $50', source: '1of10' },
  { item: 'YouTube CPM, AI tools and productivity', value: '$28 to $55', source: 'Outlier Kit' },
  { item: 'YouTube CPM, tech reviews', value: '$25 to $45', source: 'Outlier Kit' },
  { item: 'Dedicated video vs integration', value: '1.3x to 1.5x (Outlier Kit), 2x to 4x (1of10)', source: 'Both' },
  { item: 'Usage rights', value: '+25% to +100% of the base fee', source: 'Both' },
  { item: 'Exclusivity', value: '+20% to +30% for 30 days, +50% or more for 90 days', source: '1of10' },
  { item: 'Rush delivery, under 7 days', value: '+25% to +50%', source: 'Both' },
  { item: 'LinkedIn sponsored post, typical price', value: 'Most between $200 and $2,000, median $798', source: 'Favikon' },
]

const sources = [
  { label: 'Outlier Kit, YouTube sponsorship rates 2026 (updated September 13, 2026)', href: OUTLIERKIT },
  { label: '1of10, YouTube sponsorships: 2026 rates by channel size (updated November 21, 2026)', href: ONEOF10 },
  { label: 'Favikon, The complete B2B influencer pricing guide 2026 (July 22, 2026)', href: FAVIKON },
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

export default function TechInfluencerCostCalculatorPage() {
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
            <span className="px-3 py-1 bg-blue-100 text-blue-700 text-sm font-medium rounded-full">Pricing</span>
          </div>

          <h1 className="text-4xl sm:text-5xl font-bold text-gray-900 mb-6 leading-tight">{HEADLINE}</h1>

          <p className="text-xl text-gray-600 mb-8 leading-relaxed">
            Enter views, a CPM and the deliverable to get a planning estimate for a tech creator fee, then see the
            formula, its limits and how to use the number in a negotiation.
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
              <span>7 min read</span>
            </div>
          </div>
        </header>

        {/* Article Content */}
        <div className="prose prose-lg max-w-none">
          {/* Direct answer */}
          <section className="mb-12">
            <h2 className="text-3xl font-bold text-gray-900 mb-6">How do you estimate a creator fee?</h2>
            <AnswerBox>
              Take the creator&apos;s typical views per post, divide by 1,000 and multiply by a CPM for the niche.
              Adjust for the format, such as a dedicated video or a short mention, then add a percentage for
              usage rights, exclusivity or rush delivery. The result is a planning range, not a quote.
            </AnswerBox>
            <p className="text-gray-700 leading-relaxed mb-6">
              An <strong>influencer cost calculator for tech campaigns</strong> turns four inputs into a fee
              estimate: expected <strong>views</strong>, a <strong>CPM</strong> (cost per 1,000 views),
              the deliverable format and any add-ons. The calculator does not set the CPM. You supply it, from
              published niche ranges or your own past deals. The calculator then does the maths the same way
              every time, so you compare creators on one scale.
            </p>
            <p className="text-gray-700 leading-relaxed">
              <strong>Engagement</strong> and creator <strong>tier</strong> (nano, micro, mid, macro) are not
              separate inputs. They show up through views and through the CPM you pick. Scope: paid posts on
              YouTube, LinkedIn, X, TikTok and Instagram, priced in US dollars. Last updated {UPDATED_LABEL}. New
              to creator campaigns? Start with our{' '}
              <Link href="/blog/tech-influencers-complete-guide" className={linkClass}>
                complete guide to tech influencers
              </Link>
              .
            </p>
          </section>

          {/* Calculator */}
          <section className="mb-12">
            <h2 className="text-3xl font-bold text-gray-900 mb-6">Tech influencer cost calculator</h2>
            <p className="text-gray-700 leading-relaxed mb-6">
              The default numbers are example inputs. Change each field to match the creator and the deal you
              have in mind.
            </p>
            <CostCalculator />
            <p className="text-sm text-gray-500">
              Format multipliers and add-on defaults come from the low end of the ranges published by Outlier
              Kit and 1of10 for YouTube sponsorships. Edit them for other platforms.
            </p>
          </section>

          {/* Formula */}
          <section className="mb-12">
            <h2 className="text-3xl font-bold text-gray-900 mb-6">The formula behind the calculator</h2>
            <p className="text-gray-700 leading-relaxed mb-6">
              The calculator and CPM are two sides of one equation. CPM is a price per 1,000 views. The
              calculator multiplies the price by the views you expect, then adjusts it:
            </p>
            <div className="bg-white rounded-lg p-6 shadow-sm border mb-6">
              <p className="font-mono text-gray-900 mb-0">
                Fee per post = views ÷ 1,000 × CPM × format multiplier × (1 + add-on %)
              </p>
            </div>
            <ol className="list-decimal list-inside text-gray-700 space-y-2 mb-6">
              <li>
                <strong>Base fee:</strong> 20,000 views ÷ 1,000 × $40 CPM = $800.
              </li>
              <li>
                <strong>Format:</strong> a dedicated video at 1.5x gives $1,200.
              </li>
              <li>
                <strong>Add-ons:</strong> usage rights at +25% gives $1,500.
              </li>
              <li>
                <strong>Effective CPM:</strong> $1,500 ÷ 20,000 × 1,000 = $75. Use this number to compare quotes.
              </li>
            </ol>
            <p className="text-sm text-gray-500 mb-6">Illustrative example with assumed inputs, not a real deal.</p>

            <h3 className="text-2xl font-semibold text-gray-900 mb-4">What inputs matter?</h3>
            <div className="overflow-x-auto mb-6">
              <table className="w-full bg-white rounded-lg shadow-sm border text-sm">
                <thead>
                  <tr>
                    <th className={thClass}>Input</th>
                    <th className={thClass}>Where to get it</th>
                    <th className={thClass}>Effect on the fee</th>
                  </tr>
                </thead>
                <tbody>
                  {inputRows.map((row) => (
                    <tr key={row.input}>
                      <td className={`${tdClass} font-semibold`}>{row.input}</td>
                      <td className={tdClass}>{row.source}</td>
                      <td className={tdClass}>{row.effect}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-gray-700 leading-relaxed">
              Use median views, not the best post. One viral video pulls an average up and leads to an inflated
              fee. Use views, not subscribers or followers: a channel with 200,000 subscribers and 8,000 views per
              video prices like an 8,000-view channel. New to CPM, CPA or usage rights? Our{' '}
              <Link href="/blog/tech-influencer-marketing-glossary" className={linkClass}>
                tech influencer marketing glossary
              </Link>{' '}
              defines each one.
            </p>
          </section>

          {/* Reference ranges */}
          <section className="mb-12">
            <h2 className="text-3xl font-bold text-gray-900 mb-6">Reference CPMs and add-ons</h2>
            <p className="text-gray-700 leading-relaxed mb-6">
              These are published estimates from creator-economy companies, not transacted market data. Use them
              to pick a starting CPM, then replace it with numbers from your own deals.
            </p>
            <div className="overflow-x-auto mb-6">
              <table className="w-full bg-white rounded-lg shadow-sm border text-sm">
                <thead>
                  <tr>
                    <th className={thClass}>Item</th>
                    <th className={thClass}>Published figure</th>
                    <th className={thClass}>Source</th>
                  </tr>
                </thead>
                <tbody>
                  {referenceRows.map((row) => (
                    <tr key={row.item}>
                      <td className={`${tdClass} font-semibold`}>{row.item}</td>
                      <td className={tdClass}>{row.value}</td>
                      <td className={tdClass}>{row.source}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-gray-700 leading-relaxed mb-6">
              LinkedIn is harder to price by CPM. Favikon reports most sponsored LinkedIn posts land between $200
              and $2,000, with a median of $798 across 135 deals in its data. Run the calculator, then check the
              result against this range. For more on each platform, see our guides to{' '}
              <Link href="/blog/youtube-sponsorship-cost-b2b-saas" className={linkClass}>
                YouTube sponsorship cost for B2B SaaS
              </Link>{' '}
              and{' '}
              <Link href="/blog/linkedin-tech-creator-rates" className={linkClass}>
                LinkedIn tech creator rates
              </Link>
              , plus our overview of{' '}
              <Link href="/blog/tech-influencer-rates-2026" className={linkClass}>
                tech influencer rates
              </Link>
              .
            </p>
          </section>

          {/* Accuracy */}
          <section className="mb-12">
            <h2 className="text-3xl font-bold text-gray-900 mb-6">How accurate are calculators?</h2>
            <p className="text-gray-700 leading-relaxed mb-6">
              A calculator is as accurate as its inputs. The two published YouTube sources above disagree on the
              dedicated video multiplier by more than 2x, so any single number hides a wide range. Treat the
              output as a midpoint and expect real quotes on either side. Things the formula leaves out:
            </p>
            <Checklist
              items={[
                <>
                  <strong>Audience fit.</strong> A creator whose viewers are engineers at your target companies
                  earns a premium no CPM table shows.
                </>,
                <>
                  <strong>Availability.</strong> A fully booked creator has little reason to discount.
                </>,
                <>
                  <strong>Country.</strong> Rates differ by market. Our guide to{' '}
                  <Link href="/blog/indian-tech-influencer-rates-by-city-2026" className={linkClass}>
                    Indian tech influencer rates
                  </Link>{' '}
                  shows one example.
                </>,
                <>
                  <strong>Production effort.</strong> A hands-on tutorial with setup and testing takes more work
                  than a talking-head mention.
                </>,
                <>
                  <strong>Package deals.</strong> Ask about package pricing for several posts. The formula
                  treats every post as a separate sale.
                </>,
              ]}
            />
          </section>

          {/* Negotiation */}
          <section className="mb-12">
            <h2 className="text-3xl font-bold text-gray-900 mb-6">Using the estimate in negotiation</h2>
            <ol className="list-decimal list-inside text-gray-700 space-y-3 mb-6">
              <li>
                <strong>Estimate before you ask.</strong> Run the numbers so you know your range before the first
                message.
              </li>
              <li>
                <strong>Ask for the creator&apos;s rate first.</strong> Their quote tells you more than your
                offer.
              </li>
              <li>
                <strong>Convert every quote to an effective CPM.</strong> Divide the fee by median views and
                multiply by 1,000. Quotes far above your range need a reason, such as audience fit.
              </li>
              <li>
                <strong>Price add-ons line by line.</strong> Ask for the base fee, usage rights and exclusivity as
                separate lines. Drop what you do not need.
              </li>
              <li>
                <strong>Trade scope, not only price.</strong> A shorter usage term, a narrower exclusivity list or
                a longer timeline lowers the fee without cutting the creator&apos;s base rate.
              </li>
            </ol>
            <p className="text-gray-700 leading-relaxed">
              Planning several creators at once? Our guide to{' '}
              <Link href="/blog/tech-influencer-campaign-budget" className={linkClass}>
                tech influencer campaign budgets
              </Link>{' '}
              covers how to split a total budget across creators and platforms.
            </p>
          </section>

          {/* Infoishai */}
          <section className="mb-12">
            <h2 className="text-3xl font-bold text-gray-900 mb-6">Get a precise quote</h2>
            <p className="text-gray-700 leading-relaxed mb-6">
              A calculator gets you to a range. A real quote needs a real creator. On Infoishai you message
              verified tech creators directly, ask for their rates and send offers. Infoishai is a free marketplace for brands and creators. Managed campaigns have a 10% fee. Payments are made directly between brand and creator,
              and Infoishai keeps the record.
            </p>
            <p className="text-gray-700 leading-relaxed">
              Want a team to source creators, negotiate and run the campaign? Our{' '}
              <Link href="/pricing" className={linkClass}>
                managed influencer marketing service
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
              Last updated {UPDATED_LABEL}. All rate figures are published estimates from the sources above, not
              Infoishai data. The calculator defaults and the worked example are illustrative inputs.
            </p>
          </section>
        </div>

        {/* CTA Section */}
        <div className="bg-gradient-to-r from-blue-50 to-purple-50 border border-blue-200 rounded-lg p-8 text-center mt-12">
          <h2 className="text-2xl font-bold text-blue-900 mb-4">Request a precise quote</h2>
          <p className="text-blue-800 mb-6">
            Talk to us about a managed campaign, or browse verified tech creators and ask for rates yourself.
          </p>
          <div className="flex flex-col sm:flex-row gap-4 justify-center">
            <Link
              href="/pricing"
              className="bg-blue-600 hover:bg-blue-700 text-white px-8 py-3 rounded-lg font-medium transition-colors inline-flex items-center justify-center gap-2"
            >
              Request a Quote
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
        <SeoExtras path="/blog/tech-influencer-cost-calculator" />
      </article>
    </div>
  )
}

export async function generateMetadata(): Promise<Metadata> {
  return withSeoOverrides('/blog/tech-influencer-cost-calculator', baseMetadata)
}
