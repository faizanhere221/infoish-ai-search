import { Metadata } from 'next'
import {
  Navigation,
  HeroSection,
  AboutSection,
  HowInfoishaiWorksSection,
  ForBrandsSection,
  ForCreatorsSection,
  ProblemSection,
  SolutionSection,
  PlatformSection,
  CategoriesSection,
  HowItWorksSection,
  WhyMarketplaceSection,
  UseCasesSection,
  FAQSection,
  FinalCTASection,
  NewsletterSection,
  Footer
} from '@/components/landing'
import { ORGANIZATION_ID } from '@/components/seo/JsonLd'
import { withSeoOverrides } from '@/lib/seo/overrides'

// ============================================================================
// SEO METADATA - Optimized for "find tech influencers marketplace"
// ============================================================================
const baseMetadata: Metadata = {
  title: 'Tech Influencer Marketplace | Find Creators Free',
  description: 'Search verified tech influencers by niche, platform, and budget. AI, SaaS, developer creators on YouTube, Twitter, LinkedIn. Free marketplace for brands and creators. Managed campaigns have a 10% fee.',
  keywords: [
    'find tech influencers',
    'tech influencer marketplace',
    'tech creator marketplace',
    'ai influencers',
    'saas influencers',
    'developer influencers',
    'startup influencers',
    'youtube tech influencers',
    'twitter tech influencers',
    'b2b influencer marketing',
    'hire tech youtubers',
    'tech content creators',
    'influencer marketing platform',
    'pakistani tech influencers',
    'find tech creators',
  ],
  authors: [{ name: 'Infoishai' }],
  creator: 'Infoishai',
  publisher: 'Infoishai',
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      'max-video-preview': -1,
      'max-image-preview': 'large',
      'max-snippet': -1,
    },
  },
  openGraph: {
    type: 'website',
    locale: 'en_US',
    url: 'https://infoishai.com',
    siteName: 'Infoishai',
    title: 'Tech Influencer Marketplace | Find Creators Free',
    description: 'Search verified tech influencers by niche, platform, and budget. AI, SaaS, developer creators on YouTube, Twitter, LinkedIn. Free marketplace for brands and creators. Managed campaigns have a 10% fee.',
    images: [
      {
        url: 'https://infoishai.com/og-image.jpg',
        width: 1200,
        height: 630,
        alt: 'Infoishai - Find Tech Influencers Marketplace',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Tech Influencer Marketplace | Find Creators Free',
    description: 'Search verified tech influencers by niche, platform, and budget. AI, SaaS, developer creators on YouTube, Twitter, LinkedIn.',
    site: '@infoishai',
    creator: '@infoishai',
    images: ['https://infoishai.com/twitter-image.jpg'],
  },
  alternates: {
    canonical: 'https://infoishai.com',
  },
  category: 'technology',
  verification: {
    google: 'google9b21ca159a20a693',
  },
}

// ============================================================================
// STRUCTURED DATA (JSON-LD) - For Rich Snippets
// ============================================================================
const structuredData = {
  '@context': 'https://schema.org',
  '@type': 'WebApplication',
  name: 'Infoishai',
  description: 'Find tech influencers marketplace - Connect brands with verified AI, SaaS, and tech content creators',
  url: 'https://infoishai.com',
  applicationCategory: 'BusinessApplication',
  operatingSystem: 'Web',
  offers: {
    '@type': 'Offer',
    price: '0',
    priceCurrency: 'USD',
    description: 'Free marketplace for brands and creators. Managed campaigns have a 10% fee.',
  },
  // Reference the site-wide Organization from the root layout rather than
  // repeating it, so the homepage renders a single Organization block.
  provider: { '@id': ORGANIZATION_ID },
}

const faqData = {
  '@context': 'https://schema.org',
  '@type': 'FAQPage',
  mainEntity: [
    {
      '@type': 'Question',
      name: 'What is Infoishai?',
      acceptedAnswer: {
        '@type': 'Answer',
        text: 'Infoishai is a B2B tech influencer marketplace that connects brands with verified tech content creators including YouTubers, Twitter influencers, LinkedIn thought leaders, and more.',
      },
    },
    {
      '@type': 'Question',
      name: 'How much does Infoishai cost?',
      acceptedAnswer: {
        '@type': 'Answer',
        text: 'The Infoishai marketplace is free for brands and creators. You find, message and work with each other directly, with no sign-up or listing fees. When Infoishai runs a campaign for you, brands pay a 10% fee ($100 minimum) and creators pay 10% of their fee. We confirm fees in writing before work starts.',
      },
    },
    {
      '@type': 'Question',
      name: 'What types of tech influencers can I find?',
      acceptedAnswer: {
        '@type': 'Answer',
        text: 'You can find influencers across niches including AI/ML, SaaS, developer tools, cloud computing, cybersecurity, and more. Platforms include YouTube, LinkedIn, X (Twitter), TikTok, and Instagram.',
      },
    },
    {
      '@type': 'Question',
      name: 'How do I hire a tech influencer?',
      acceptedAnswer: {
        '@type': 'Answer',
        text: 'Browse our creator directory, filter by niche and platform, view profiles, and send a deal proposal directly through the platform.',
      },
    },
    {
      '@type': 'Question',
      name: 'What is a tech influencer marketplace?',
      acceptedAnswer: {
        '@type': 'Answer',
        text: 'A tech influencer marketplace is a platform that helps brands discover, analyze, and collaborate with influencers who create content related to technology, AI, SaaS, and developer tools.',
      },
    },
    {
      '@type': 'Question',
      name: 'How do brands find tech influencers?',
      acceptedAnswer: {
        '@type': 'Answer',
        text: 'Brands can find tech influencers through influencer discovery platforms like Infoishai, which provides searchable creator databases with filters for niche, platform, engagement, and audience demographics.',
      },
    },
    {
      '@type': 'Question',
      name: 'How much do tech influencers charge?',
      acceptedAnswer: {
        '@type': 'Answer',
        text: 'Pricing varies depending on follower count, engagement rate, and platform. Micro influencers (1K-10K) may charge $50-200, while large creators (100K+) may charge $2,500+ per campaign.',
      },
    },
    {
      '@type': 'Question',
      name: 'What platforms are best for tech influencers?',
      acceptedAnswer: {
        '@type': 'Answer',
        text: 'YouTube, LinkedIn, and X (Twitter) are the most effective platforms for technology creators, with TikTok and Instagram strong for short video.',
      },
    },
    {
      '@type': 'Question',
      name: 'Why should startups work with tech influencers?',
      acceptedAnswer: {
        '@type': 'Answer',
        text: 'Tech influencers help startups build credibility, reach targeted audiences of developers and tech enthusiasts, and generate product awareness quickly through authentic recommendations.',
      },
    },
  ],
}

const breadcrumbData = {
  '@context': 'https://schema.org',
  '@type': 'BreadcrumbList',
  itemListElement: [
    {
      '@type': 'ListItem',
      position: 1,
      name: 'Home',
      item: 'https://infoishai.com',
    },
  ],
}

// ============================================================================
// MAIN PAGE COMPONENT
// ============================================================================
export default function HomePage() {
  return (
    <>
      {/* Structured Data for SEO */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(faqData) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbData) }}
      />

      <main className="min-h-screen">
        {/* Navigation with Blog & Tools */}
        <Navigation />
        
        {/* Hero - Main H1 with primary keyword */}
        <HeroSection />

        {/* About - What Infoishai is, who it's for, key benefits */}
        <AboutSection />

        {/* For Brands - what brands get from the platform */}
        <ForBrandsSection />

        {/* For Creators - what creators get from the platform */}
        <ForCreatorsSection />

        {/* Problem Section */}
        <ProblemSection />
        
        {/* Solution Section */}
        <SolutionSection />
        
        {/* Search by Platform - YouTube, Twitter, LinkedIn, etc. */}
        <PlatformSection />
        
        {/* Tech Influencer Categories - AI, SaaS, Developer, etc. */}
        <CategoriesSection />
        
        {/* How Infoishai Works - platform mechanics */}
        <HowInfoishaiWorksSection />

        {/* How to Find Tech Influencers - Step by Step */}
        <HowItWorksSection />
        
        {/* Why Use a Marketplace */}
        <WhyMarketplaceSection />

        {/* Use Cases */}
        <UseCasesSection />
        
        {/* FAQ Section - Schema markup for rich snippets */}
        <FAQSection />
        
        {/* Final CTA */}
        <FinalCTASection />

        {/* Newsletter Signup */}
        <NewsletterSection />

        {/* Footer with links */}
        <Footer />
      </main>
    </>
  )
}
export async function generateMetadata(): Promise<Metadata> {
  return withSeoOverrides('/', baseMetadata)
}
