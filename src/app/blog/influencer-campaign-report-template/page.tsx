// src/app/blog/influencer-campaign-report-template/page.tsx

import Header from '@/components/header'
import PillarGuideLink from '@/components/blog/PillarGuideLink'
import Link from 'next/link'
import { ArrowLeft, ArrowRight, Calendar, CheckCircle, Clock, User } from 'lucide-react'
import { Metadata } from 'next'
import type { ReactNode } from 'react'
import { withSeoOverrides } from '@/lib/seo/overrides'
import SeoExtras from '@/components/seo/SeoExtras'

export const revalidate = 86400

const PAGE_URL = 'https://infoishai.com/blog/influencer-campaign-report-template'
const HEADLINE = 'Influencer Campaign Report Template for B2B Tech Teams'
const DESCRIPTION =
  'Use this influencer campaign report template for B2B tech teams: KPIs by funnel stage, weekly cadence, narrative notes and what leadership wants to see.'

const baseMetadata: Metadata = {
  title: HEADLINE,
  description: DESCRIPTION,
  keywords: [
    'influencer campaign report template',
    'weekly influencer report',
    'creator performance dashboard',
    'influencer reporting b2b',
    'influencer campaign report example',
    'kpi table creator campaign',
    'how to report to leadership',
    'influencer marketing kpis b2b',
  ],
  openGraph: {
    title: HEADLINE,
    description: DESCRIPTION,
    type: 'article',
    url: PAGE_URL,
    publishedTime: '2026-12-01T00:00:00.000Z',
    authors: ['Infoishai Team'],
    tags: ['Reporting', 'Measurement', 'Influencer Marketing', 'B2B Marketing'],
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
  datePublished: '2026-12-01',
  dateModified: '2026-12-01',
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

const NINETY_FIVE_FIVE = 'https://www.marketingweek.com/peter-weinberg-jon-lombardo-95-5-rule'

const linkClass = 'text-blue-600 hover:text-blue-700 font-medium'
const thClass = 'border-b border-gray-200 px-4 py-3 text-left font-bold text-gray-900'
const tdClass = 'border-b border-gray-100 px-4 py-3 text-gray-700 align-top'

const tierRows = [
  {
    tier: '1. Delivery',
    kpis: 'Posts live on time, correct disclosure, correct link, brief followed',
    question: 'Did we get what we paid for?',
    audience: 'Campaign team',
  },
  {
    tier: '2. Attention',
    kpis: 'Views, average watch time, engagement rate, comments from target roles',
    question: 'Did the right people see it?',
    audience: 'Campaign team, marketing lead',
  },
  {
    tier: '3. Action',
    kpis: 'Clicks, landing page sessions, sign-ups, trials, cost per sign-up',
    question: 'Did anyone act on it?',
    audience: 'Marketing lead',
  },
  {
    tier: '4. Pipeline',
    kpis: 'Demo requests, qualified opportunities, pipeline value, closed revenue, cost per demo',
    question: 'Did it create revenue or the chance of it?',
    audience: 'Leadership, sales, finance',
  },
]

const scorecardRows = [
  { kpi: 'Posts live', target: '6', actual: '6', note: 'All on schedule' },
  { kpi: 'Views', target: '60,000', actual: '48,200', note: 'Two YouTube videos still growing' },
  { kpi: 'Clicks', target: '1,200', actual: '1,410', note: 'LinkedIn posts above plan' },
  { kpi: 'Trial sign-ups', target: '150', actual: '132', note: 'Landing page fixed on day 4' },
  { kpi: 'Demo requests', target: '20', actual: '17', note: '6 cite a creator in the form' },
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

export default function InfluencerCampaignReportTemplatePage() {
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
            <span className="px-3 py-1 bg-blue-100 text-blue-700 text-sm font-medium rounded-full">Reporting</span>
          </div>

          <h1 className="text-4xl sm:text-5xl font-bold text-gray-900 mb-6 leading-tight">{HEADLINE}</h1>

          <p className="text-xl text-gray-600 mb-8 leading-relaxed">
            A one-page report layout for creator campaigns at SaaS, AI, developer tools and security companies,
            with KPIs grouped by funnel stage, a reporting rhythm and wording leadership reads.
          </p>

          <div className="flex flex-wrap items-center gap-6 text-sm text-gray-500 mb-8">
            <div className="flex items-center gap-2">
              <User className="w-4 h-4" />
              <span>Infoishai Team</span>
            </div>
            <div className="flex items-center gap-2">
              <Calendar className="w-4 h-4" />
              <span>December 1, 2026</span>
            </div>
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4" />
              <span>8 min read</span>
            </div>
          </div>
        </header>

        {/* Article Content */}
        <div className="prose prose-lg max-w-none">
          {/* Direct answer */}
          <section className="mb-12">
            <h2 className="text-3xl font-bold text-gray-900 mb-6">What goes in an influencer report?</h2>
            <AnswerBox>
              A good influencer report has a three-sentence summary, a scorecard of KPIs against targets, a table
              with one row per creator post, the lessons learned and the decisions you need. Group KPIs by funnel
              stage: delivery, attention, action and pipeline. Leadership reads the summary and the pipeline row
              first.
            </AnswerBox>
            <p className="text-gray-700 leading-relaxed mb-6">
              An <strong>influencer campaign report template</strong> is a fixed layout you fill in at each
              reporting date, so every report answers the same questions in the same order. A fixed layout makes
              this week comparable with last week, and one campaign comparable with the next.
            </p>
            <p className="text-gray-700 leading-relaxed mb-6">
              A few terms first. The <strong>report</strong> is the document you share: numbers plus explanation.{' '}
              <strong>KPIs</strong> (key performance indicators) are the handful of numbers you agreed to judge the
              campaign by, set before launch. A <strong>dashboard</strong> is a live view of the same numbers,
              usually a spreadsheet or chart tool. <strong>Views</strong> count how often content was seen.{' '}
              <strong>Clicks</strong> count visits from creator links. <strong>Demo requests</strong> count buyers
              who asked to talk to sales, the KPI closest to revenue for most B2B tech products.
            </p>
            <p className="text-gray-700 leading-relaxed">
              The report and the KPIs depend on each other. The KPIs decide what the report measures. The report
              adds what numbers miss: why a result happened and what to do next. A dashboard without a report
              shows numbers nobody explains. Scope: paid creator campaigns on YouTube, LinkedIn, X, TikTok and
              Instagram for B2B tech brands. Last updated December 1, 2026. New to creator campaigns? Start with
              our{' '}
              <Link href="/blog/tech-influencers-complete-guide" className={linkClass}>
                complete guide to tech influencers
              </Link>
              .
            </p>
          </section>

          {/* KPIs */}
          <section className="mb-12">
            <h2 className="text-3xl font-bold text-gray-900 mb-6">Which KPIs matter for B2B campaigns?</h2>
            <AnswerBox>
              Track four tiers. Delivery and attention tell your team whether the campaign ran well. Action and
              pipeline tell leadership whether it paid off. Pick one or two KPIs per tier and set a target for each
              before the first post goes live.
            </AnswerBox>
            <div className="overflow-x-auto mb-6 rounded-lg shadow-sm border">
              <table className="w-full border-collapse bg-white text-sm">
                <thead>
                  <tr className="bg-gray-100">
                    <th className={thClass}>Tier</th>
                    <th className={thClass}>Example KPIs</th>
                    <th className={thClass}>Question it answers</th>
                    <th className={thClass}>Who reads it</th>
                  </tr>
                </thead>
                <tbody>
                  {tierRows.map((row) => (
                    <tr key={row.tier}>
                      <td className={`${tdClass} font-semibold text-gray-900 whitespace-nowrap`}>{row.tier}</td>
                      <td className={tdClass}>{row.kpis}</td>
                      <td className={tdClass}>{row.question}</td>
                      <td className={tdClass}>{row.audience}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-gray-700 leading-relaxed mb-6">
              Each tier explains the one above it. High views with few clicks points to a weak call to action or
              the wrong audience. Many sign-ups with no demos points to a product or sales follow-up problem, not a
              creator problem. Reporting all four tiers side by side shows where the funnel leaks.
            </p>
            <p className="text-gray-700 leading-relaxed">
              Pipeline numbers need tracking set up before launch: UTM links per creator, a source field in your
              CRM and a &quot;How did you hear about us?&quot; field on the demo form. Our guide to{' '}
              <Link href="/blog/track-b2b-influencer-campaigns-utm" className={linkClass}>
                tracking B2B influencer campaigns with UTMs
              </Link>{' '}
              covers the setup.
            </p>
          </section>

          {/* Template */}
          <section className="mb-12">
            <h2 className="text-3xl font-bold text-gray-900 mb-6">The report template</h2>
            <AnswerBox>
              Use six blocks on one page: header, summary, scorecard, creator table, lessons and decisions. Keep
              the raw data in a tracker sheet and copy only the totals into the report.
            </AnswerBox>
            <ol className="list-decimal list-inside text-gray-700 space-y-3 mb-6">
              <li>
                <strong>Header:</strong> campaign name, reporting period, owner, date sent.
              </li>
              <li>
                <strong>Summary:</strong> three sentences. What happened, how it compares with target, what you
                recommend.
              </li>
              <li>
                <strong>Scorecard:</strong> one row per KPI with target, actual, change since the last report and
                a short note.
              </li>
              <li>
                <strong>Creator table:</strong> one row per post (see the column list below).
              </li>
              <li>
                <strong>Lessons:</strong> two or three points about what worked and what did not, with the
                evidence.
              </li>
              <li>
                <strong>Decisions needed:</strong> what you want approved, such as extending a creator, moving
                budget or changing the offer.
              </li>
            </ol>
            <p className="text-gray-700 leading-relaxed mb-6">
              For the creator table, paste this header row into a new spreadsheet. Each row is one post, so a
              creator with three posts gets three rows:
            </p>
            <div className="bg-gray-900 text-gray-100 rounded-lg p-4 mb-6 overflow-x-auto text-sm">
              <code>
                creator,platform,post_date,post_url,fee,currency,disclosure_ok,views_7d,views_30d,engagements,clicks,signups,demo_requests,pipeline_value,cost_per_signup,cost_per_demo,notes
              </code>
            </div>
            <p className="text-gray-700 leading-relaxed mb-6">
              Add two formula columns: cost per sign-up is fee divided by sign-ups, and cost per demo is fee
              divided by demo requests. Record views at 7 and 30 days, since YouTube videos keep gaining views long
              after a LinkedIn or X post has faded.
            </p>
            <p className="text-gray-700 leading-relaxed mb-6">
              <strong>Illustrative example (fictional):</strong> a scorecard for a two-week campaign with four
              creators for a developer tools startup.
            </p>
            <div className="overflow-x-auto mb-6 rounded-lg shadow-sm border">
              <table className="w-full border-collapse bg-white text-sm">
                <thead>
                  <tr className="bg-gray-100">
                    <th className={thClass}>KPI</th>
                    <th className={thClass}>Target</th>
                    <th className={thClass}>Actual</th>
                    <th className={thClass}>Note</th>
                  </tr>
                </thead>
                <tbody>
                  {scorecardRows.map((row) => (
                    <tr key={row.kpi}>
                      <td className={`${tdClass} font-semibold text-gray-900`}>{row.kpi}</td>
                      <td className={tdClass}>{row.target}</td>
                      <td className={tdClass}>{row.actual}</td>
                      <td className={tdClass}>{row.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-gray-700 leading-relaxed">
              The numbers are invented to show the layout, not benchmarks. Set your own targets from past
              campaigns or your normal website conversion rates.
            </p>
          </section>

          {/* Cadence */}
          <section className="mb-12">
            <h2 className="text-3xl font-bold text-gray-900 mb-6">How often should you report?</h2>
            <AnswerBox>
              Send a short weekly update while posts go live, a full report at the end of the campaign, and
              pipeline follow-ups at 30, 60 and 90 days. B2B deals take months, so a single end-of-campaign report
              undercounts results.
            </AnswerBox>
            <Checklist
              items={[
                <>
                  <strong>Weekly, during the campaign:</strong> delivery and attention tiers, early clicks and
                  sign-ups, and any problem needing action this week. Five lines, not five pages.
                </>,
                <>
                  <strong>End of campaign:</strong> the full template, all four tiers, lessons and decisions.
                </>,
                <>
                  <strong>30, 60 and 90 days later:</strong> the pipeline row only. New demo requests, opportunities
                  and closed deals traced to creators.
                </>,
              ]}
            />
            <p className="text-gray-700 leading-relaxed">
              Why the late follow-ups? Most buyers who see a creator post are not ready to buy yet. The LinkedIn
              B2B Institute&apos;s 95:5 rule, based on work by Professor John Dawes of the Ehrenberg-Bass
              Institute, holds only about 5% of B2B buyers are in the market at any given time, and the other 95%
              won&apos;t buy for months or years (
              <ExternalLink href={NINETY_FIVE_FIVE}>Marketing Week</ExternalLink>). A campaign judged after two
              weeks misses most of its effect.
            </p>
          </section>

          {/* Narrative */}
          <section className="mb-12">
            <h2 className="text-3xl font-bold text-gray-900 mb-6">How do you write the narrative for leadership?</h2>
            <AnswerBox>
              Lead with the business result, compare it with the target, explain the main reason in one sentence
              and end with a recommendation. Name misses plainly. Leaders trust a report more when it admits what
              went wrong.
            </AnswerBox>
            <p className="text-gray-700 leading-relaxed mb-6">Use this four-part pattern for the summary:</p>
            <ol className="list-decimal list-inside text-gray-700 space-y-3 mb-6">
              <li>
                <strong>Result:</strong> the pipeline or action number, with the target.
              </li>
              <li>
                <strong>Driver:</strong> the one creator, platform or message behind most of it.
              </li>
              <li>
                <strong>Miss:</strong> what fell short and why.
              </li>
              <li>
                <strong>Ask:</strong> the decision you want.
              </li>
            </ol>
            <p className="text-gray-700 leading-relaxed mb-6">
              <strong>Illustrative example (fictional), based on the scorecard above:</strong> &quot;The campaign
              produced 17 demo requests against a target of 20, at a cost per demo below our paid search average.
              The two LinkedIn creators drove most of the clicks, since their audience is engineering managers.
              Sign-ups fell short in the first four days because the landing page form broke on mobile. We
              recommend renewing both LinkedIn creators for the next quarter and dropping one YouTube creator whose
              viewers were mostly students.&quot;
            </p>
            <p className="text-gray-700 leading-relaxed">
              Keep creator names and fees out of reports shared outside the marketing team, unless your contracts
              allow it. For ways to show ROI beyond last-click numbers, see our guide to{' '}
              <Link href="/blog/b2b-influencer-marketing-roi" className={linkClass}>
                B2B influencer marketing ROI
              </Link>
              .
            </p>
          </section>

          {/* Pitfalls */}
          <section className="mb-12">
            <h2 className="text-3xl font-bold text-gray-900 mb-6">Reporting pitfalls to avoid</h2>
            <Checklist
              items={[
                <>
                  <strong>Leading with vanity metrics.</strong> Follower counts and total impressions say little
                  about buyers. Put them in the attention tier, never in the summary alone.
                </>,
                <>
                  <strong>Setting targets after launch.</strong> A target picked after the results come in is not a
                  target.
                </>,
                <>
                  <strong>Comparing platforms on views alone.</strong> A LinkedIn post with fewer views and many
                  demo requests beats a viral short video with none.
                </>,
                <>
                  <strong>Reporting too early.</strong> Pipeline needs 30 to 90 days. Say so in the first report.
                </>,
                <>
                  <strong>Messy link names.</strong> Inconsistent UTM values split one creator across several rows
                  and hide results.
                </>,
                <>
                  <strong>Claiming every sign-up.</strong> Count only tracked or self-reported sources. Note
                  anything else as possible influence, not proof.
                </>,
                <>
                  <strong>Skipping the delivery check.</strong> A missing disclosure or broken link is a campaign
                  problem, even when the numbers look fine.
                </>,
              ]}
            />
            <p className="text-gray-700 leading-relaxed">
              Many reporting problems start with the wrong creators. Our guide on{' '}
              <Link href="/blog/how-to-find-tech-influencers-b2b-2026" className={linkClass}>
                how to find B2B tech influencers
              </Link>{' '}
              covers fit before reach, and our list of{' '}
              <Link href="/blog/free-tools-b2b-influencer-marketers" className={linkClass}>
                free tools for B2B influencer marketers
              </Link>{' '}
              covers the sheet, dashboard and CRM side.
            </p>
          </section>

          {/* Infoishai */}
          <section className="mb-12">
            <h2 className="text-3xl font-bold text-gray-900 mb-6">Run reporting-ready campaigns with Infoishai</h2>
            <p className="text-gray-700 leading-relaxed mb-6">
              Infoishai&apos;s{' '}
              <Link href="/campaigns" className={linkClass}>
                campaign management tools
              </Link>{' '}
              keep each creator&apos;s offer, contract, deliverables, posted content results and payment record in
              one tracker per campaign. The delivery tier of your report comes straight from there. The
              marketplace is free for brands and creators, with no platform fees. Payments are made directly
              between brand and creator, and Infoishai keeps the record.
            </p>
            <p className="text-gray-700 leading-relaxed">
              Prefer a team to plan, run and report the campaign for you? Our{' '}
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
              <li>
                <ExternalLink href={NINETY_FIVE_FIVE}>
                  Marketing Week, Peter Weinberg and Jon Lombardo (LinkedIn B2B Institute), The 95:5 rule is the
                  new 60:40 rule
                </ExternalLink>
              </li>
            </ul>
            <p className="text-sm text-gray-500">
              Last updated December 1, 2026. The KPI tiers, template, cadence and narrative pattern are our
              planning guidance, not measured data. The scorecard and narrative examples are fictional.
            </p>
          </section>
        </div>

        {/* CTA Section */}
        <div className="bg-gradient-to-r from-blue-50 to-purple-50 border border-blue-200 rounded-lg p-8 text-center mt-12">
          <h2 className="text-2xl font-bold text-blue-900 mb-4">Run reporting-ready campaigns</h2>
          <p className="text-blue-800 mb-6">
            Post a campaign, track every creator&apos;s deliverables and results in one place, and report with
            confidence. Free for brands and creators.
          </p>
          <div className="flex flex-col sm:flex-row gap-4 justify-center">
            <Link
              href="/campaigns"
              className="bg-blue-600 hover:bg-blue-700 text-white px-8 py-3 rounded-lg font-medium transition-colors inline-flex items-center justify-center gap-2"
            >
              Explore Campaigns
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
        <SeoExtras path="/blog/influencer-campaign-report-template" />
      </article>
    </div>
  )
}

export async function generateMetadata(): Promise<Metadata> {
  return withSeoOverrides('/blog/influencer-campaign-report-template', baseMetadata)
}
