import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import Header from '@/components/header'
import Footer from '@/components/footer'
import { RateCalculator } from '@/components/tools/RateCalculator'
import { withSeoOverrides } from '@/lib/seo/overrides'
import { MIN_CREATORS, RATE_CALCULATOR_ENABLED } from '@/lib/tools/rate-calculator'
import { loadRateStats } from '@/lib/tools/rate-calculator-server'

// /tools/creator-rate-calculator: rate ranges from real Creator Database
// quotes, aggregated (at least 5 creators per range). Public while
// RATE_CALCULATOR_ENABLED is true (in STATIC_PAGES, the sitemap and /tools);
// turned off it 404s, and RATE_CALCULATOR_PREVIEW=1 shows it noindex.

export const revalidate = 86400

const PATH = '/tools/creator-rate-calculator'
const PAGE_URL = `https://infoishai.com${PATH}`
const TITLE = 'Tech Creator Rate Calculator: Real Sponsorship Price Ranges'
const DESCRIPTION = 'See real sponsorship rate ranges for tech creators on YouTube, LinkedIn, X, TikTok and Instagram, based on quotes creators sent us. Free to use.'

const previewOnly = () => !RATE_CALCULATOR_ENABLED && process.env.RATE_CALCULATOR_PREVIEW === '1'
const visible = () => RATE_CALCULATOR_ENABLED || previewOnly()

const baseMetadata: Metadata = {
  title: { absolute: TITLE },
  description: DESCRIPTION,
  alternates: { canonical: PAGE_URL },
  openGraph: { title: TITLE, description: DESCRIPTION, url: PAGE_URL, siteName: 'Infoishai', type: 'website' },
  twitter: { card: 'summary_large_image', title: TITLE, description: DESCRIPTION },
}

export async function generateMetadata(): Promise<Metadata> {
  const meta = await withSeoOverrides('/tools/creator-rate-calculator', baseMetadata)
  return RATE_CALCULATOR_ENABLED ? meta : { ...meta, robots: { index: false, follow: false } }
}

const FAQ = [
  {
    q: 'Where do these numbers come from?',
    a: `From rate quotes tech creators sent Infoishai for sponsored content. We group quotes by platform, format, audience size, niche and main audience region, and show a range only when a group holds quotes from at least ${MIN_CREATORS} different creators.`,
  },
  {
    q: 'What does the range mean?',
    a: 'Half of the creators in the group quoted a price inside the range. The typical rate is the middle quote. Each creator counts once per group, and prices are rounded.',
  },
  {
    q: 'Why do I see "Not enough data yet"?',
    a: `Your exact group has fewer than ${MIN_CREATORS} creators. The calculator then shows the nearest wider group with enough quotes and says which one it is. It never shows one creator's rate.`,
  },
  {
    q: 'Does the calculator use YouTube data?',
    a: 'No. Audience size and region come from what creators told us, not from YouTube or any other platform data.',
  },
  {
    q: 'Which currency are the rates in?',
    a: 'US dollars. Only quotes given in US dollars from the last two years are counted.',
  },
  {
    q: 'What does Infoishai charge?',
    a: 'The Infoishai marketplace is free for brands and creators. You find, message and work with each other directly, with no sign-up or listing fees. When Infoishai runs a campaign for you, brands pay a 10% fee ($100 minimum) and creators pay 10% of their fee. We confirm fees in writing before work starts.',
  },
]

const RATE_GUIDES = [
  { href: '/blog/tech-creator-sponsorship-rates-2026', label: 'Tech creator sponsorship rates in 2026' },
  { href: '/blog/tech-influencer-rates-2026', label: 'Tech influencer rates in 2026' },
  { href: '/blog/linkedin-tech-creator-rates', label: 'LinkedIn tech creator rates' },
  { href: '/blog/indian-tech-influencer-rates-by-city-2026', label: 'Indian tech influencer rates by city' },
]

export default async function CreatorRateCalculatorPage() {
  if (!visible()) {notFound()}
  const stats = await loadRateStats()
  const faqSchema = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: FAQ.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <Header />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(faqSchema) }} />
      <main className="mx-auto max-w-6xl space-y-12 px-4 py-10 sm:px-6 lg:px-8">
        {previewOnly() && (
          <p className="rounded-lg bg-amber-100 px-4 py-2 text-sm text-amber-900">Preview: this page is hidden from visitors and search engines until it is turned on.</p>
        )}
        <header className="space-y-3 text-center">
          <h1 className="text-3xl font-bold text-gray-900 md:text-4xl">Tech Creator Rate Calculator</h1>
          <p className="mx-auto max-w-2xl text-lg text-gray-600">
            Pick a platform, a format and your audience. You get the price range real tech creators quoted for the same kind of sponsored content.
          </p>
        </header>

        <RateCalculator buckets={stats.buckets} updatedAt={stats.updated_at} />

        <section className="space-y-4">
          <h2 className="text-2xl font-bold text-gray-900">Questions about the calculator</h2>
          <div className="space-y-4">
            {FAQ.map((f) => (
              <div key={f.q} className="rounded-xl border border-gray-200 bg-white p-5">
                <h3 className="font-semibold text-gray-900">{f.q}</h3>
                <p className="mt-2 text-gray-600">{f.a}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="space-y-3">
          <h2 className="text-2xl font-bold text-gray-900">Rate guides</h2>
          <ul className="grid gap-3 sm:grid-cols-2">
            {RATE_GUIDES.map((g) => (
              <li key={g.href}><Link href={g.href} className="block rounded-xl border border-gray-200 bg-white p-4 font-medium text-gray-900 hover:border-brand-pink">{g.label}</Link></li>
            ))}
          </ul>
        </section>
      </main>
      <Footer />
    </div>
  )
}
