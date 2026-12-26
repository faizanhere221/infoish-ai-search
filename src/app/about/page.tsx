import { Metadata } from 'next'
import Link from 'next/link'
import Image from 'next/image'
import { 
  Users, 
  Search, 
  BarChart3, 
  Shield, 
  Target,
  Zap,
  Globe,
  Sparkles,
  CheckCircle,
  ArrowRight,
  Youtube,
  Twitter,
  Linkedin,
  Instagram,
  Music2,
} from 'lucide-react'
import { Navigation, Footer } from '@/components/landing'
import { NICHES, PLATFORM_COUNT } from '@/utils/constants'
import { withSeoOverrides } from '@/lib/seo/overrides'

// ============================================================================
// SEO METADATA
// ============================================================================
const baseMetadata: Metadata = {
  title: 'About Us | Free Tech Influencer Marketplace',
  description: 'Infoishai connects B2B brands with verified tech creators across YouTube, LinkedIn, X (Twitter), TikTok, and Instagram. Free search and messaging.',
  keywords: [
    'about infoishai',
    'tech influencer platform',
    'b2b creator marketplace',
    'ai influencer marketing',
    'saas content creators',
    'developer influencers',
    'tech creator discovery',
  ],
  openGraph: {
    title: 'About Infoishai | Free Tech Influencer Marketplace',
    description: 'Infoishai connects B2B brands with verified tech creators across YouTube, LinkedIn, X (Twitter), TikTok, and Instagram. Free search and messaging.',
    url: 'https://infoishai.com/about',
    siteName: 'Infoishai',
    type: 'website',
    images: [{ url: 'https://infoishai.com/og-image.jpg', width: 1200, height: 630, alt: 'About Infoishai' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'About Infoishai | Free Tech Influencer Marketplace',
    description: 'Infoishai connects B2B brands with verified tech creators across YouTube, LinkedIn, X (Twitter), TikTok, and Instagram. Free search and messaging.',
    images: ['https://infoishai.com/twitter-image.jpg'],
  },
  alternates: {
    canonical: 'https://infoishai.com/about',
  },
}

const jsonLd = {
  '@context': 'https://schema.org',
  '@type': 'AboutPage',
  name: 'About Infoishai',
  description: 'Infoishai connects B2B brands with verified tech creators across YouTube, LinkedIn, X (Twitter), TikTok, and Instagram.',
  url: 'https://infoishai.com/about',
  mainEntity: {
    '@type': 'Organization',
    name: 'Infoishai',
    url: 'https://infoishai.com',
    logo: 'https://infoishai.com/logo.png',
    description: 'Free tech influencer marketplace for B2B brands',
    areaServed: ['US', 'GB', 'CA', 'IN', 'PK', 'AU', 'DE', 'NL', 'SG'],
    founder: [
      { '@type': 'Person', name: 'Faizan Islam', jobTitle: 'Founder & CEO' },
      { '@type': 'Person', name: 'Farhan Islam', jobTitle: 'Co-Founder & CTO' },
    ],
  },
}

// ============================================================================
// TEAM DATA - UPDATE THESE WITH YOUR REAL SOCIAL LINKS
// ============================================================================
const team = [
  {
    name: 'Faizan Islam',
    role: 'Founder & CEO',
    bio: 'AI Engineer & GTM Strategist. Building the future of creator economy with Infoishai.',
    image: '/images/team/founder.webp',
    linkedin: 'https://www.linkedin.com/in/faizan-islam-41a3ab28b/',
  },
  {
    name: 'Farhan Islam',
    role: 'Co-Founder & CTO',
    bio: 'Full-stack developer with expertise in Next.js, Python, and AI. Building scalable tech solutions.',
    image: '/images/team/cto.webp',
    linkedin: 'https://www.linkedin.com/in/farhan-islam-570685303/',
  },
  {
    name: 'Israr Ahmad',
    role: 'Digital Marketing Expert',
    bio: 'Growth specialist helping creators and brands maximize their reach and engagement.',
    image: '/images/team/marketing.jpg',
    linkedin: 'https://www.linkedin.com/in/israr4se/',
  },
]

// ============================================================================
// STATS DATA
// ============================================================================
const stats = [
  { value: 'Free', label: 'For Brands and Creators', icon: Users },
  { value: String(PLATFORM_COUNT), label: 'Platforms Covered', icon: Globe },
  { value: String(NICHES.length), label: 'Tech Niches', icon: Target },
]

// ============================================================================
// MAIN COMPONENT
// ============================================================================
export default function AboutPage() {
  return (
    <div className="min-h-screen bg-white">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      <Navigation />
      
      {/* Hero Section */}
      <section className="pt-32 pb-20 bg-gradient-to-br from-brand-pink/10 via-white to-brand-purple/10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center max-w-4xl mx-auto">
            {/* Badge */}
            <div className="inline-flex items-center gap-2 px-4 py-2 bg-brand-pink/10 text-brand-purple-dark rounded-full text-sm font-medium mb-6">
              <Sparkles className="w-4 h-4" />
              <span>Tech Creator Marketplace</span>
            </div>

            <h1 className="text-4xl md:text-5xl lg:text-6xl font-bold text-gray-900 mb-6">
              About{' '}
              <span className="bg-gradient-to-r from-brand-pink to-brand-purple bg-clip-text text-transparent">
                Infoishai
              </span>
            </h1>
            
            <p className="text-xl text-gray-600 max-w-3xl mx-auto leading-relaxed mb-10">
              We're revolutionizing how <strong>B2B tech brands</strong> connect with content creators. 
              Our AI-powered marketplace makes finding <strong>AI, SaaS, and developer influencers</strong> 
              fast, transparent, and results-driven.
            </p>

            {/* Platform Badges */}
            <div className="flex flex-wrap items-center justify-center gap-4">
              {[
                { icon: Youtube, name: 'YouTube', color: 'bg-red-500' },
                { icon: Twitter, name: 'X (Twitter)', color: 'bg-gray-900' },
                { icon: Linkedin, name: 'LinkedIn', color: 'bg-blue-600' },
                { icon: Music2, name: 'TikTok', color: 'bg-gray-800' },
                { icon: Instagram, name: 'Instagram', color: 'bg-pink-500' },
              ].map((platform, index) => (
                <div key={index} className="flex items-center gap-2 px-4 py-2 bg-white rounded-full shadow-sm border border-gray-100">
                  <div className={`w-6 h-6 ${platform.color} rounded-full flex items-center justify-center`}>
                    <platform.icon className="w-3 h-3 text-white" />
                  </div>
                  <span className="text-sm font-medium text-gray-700">{platform.name}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Stats Section */}
      <section className="py-16 bg-white border-y border-gray-100">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
            {stats.map((stat, index) => (
              <div key={index} className="text-center">
                <div className="w-14 h-14 bg-brand-pink/10 rounded-xl flex items-center justify-center mx-auto mb-4">
                  <stat.icon className="w-7 h-7 text-brand-purple" />
                </div>
                <p className="text-3xl lg:text-4xl font-bold text-gray-900">{stat.value}</p>
                <p className="text-gray-500">{stat.label}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Mission Section */}
      <section className="py-20 lg:py-32 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid lg:grid-cols-2 gap-16 items-center">
            <div>
              <h2 className="text-3xl lg:text-4xl font-bold text-gray-900 mb-6">
                Our Mission
              </h2>
              <p className="text-lg text-gray-600 mb-6 leading-relaxed">
                To become the <strong>world's leading marketplace for tech influencers</strong>. 
                We believe every B2B brand—from early-stage startups to enterprise companies—deserves 
                access to authentic creators who can communicate complex products simply.
              </p>
              <p className="text-lg text-gray-600 mb-8 leading-relaxed">
                Traditional influencer marketing focuses on lifestyle and consumer brands. 
                We focus exclusively on <strong>technology: AI, SaaS, DevOps, cybersecurity, 
                developer tools, and startups</strong>. This specialization means better matches, 
                higher engagement, and real business results.
              </p>
              
              <div className="flex flex-wrap gap-3">
                <span className="px-4 py-2 bg-brand-pink/10 text-brand-purple-dark rounded-full text-sm font-medium">
                  Tech-Focused
                </span>
                <span className="px-4 py-2 bg-brand-purple/10 text-brand-purple-dark rounded-full text-sm font-medium">
                  B2B Specialized
                </span>
                <span className="px-4 py-2 bg-emerald-100 text-emerald-700 rounded-full text-sm font-medium">
                  Verified Creators
                </span>
              </div>
            </div>
            
            <div className="bg-gradient-to-br from-brand-pink/10 to-brand-purple/10 rounded-3xl p-8 lg:p-12">
              <h3 className="text-2xl font-bold text-gray-900 mb-8 text-center">What Makes Us Different</h3>
              <div className="space-y-6">
                {[
                  'Only tech & B2B creators',
                  'Multi-platform: YouTube, LinkedIn, X (Twitter), TikTok, Instagram',
                  'Verified metrics and authentic engagement',
                  'Direct messaging with creators',
                  'Free to join for both brands and creators',
                ].map((item, index) => (
                  <div key={index} className="flex items-start gap-3">
                    <CheckCircle className="w-6 h-6 text-emerald-500 flex-shrink-0 mt-0.5" />
                    <span className="text-gray-700">{item}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Story Section */}
      <section className="py-20 lg:py-32 bg-gray-50">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <h2 className="text-3xl lg:text-4xl font-bold text-center text-gray-900 mb-12">
            Our Story
          </h2>
          
          <div className="bg-white rounded-3xl shadow-xl p-8 lg:p-12 border border-gray-100">
            <div className="prose prose-lg max-w-none text-gray-600">
              <p className="text-lg leading-relaxed mb-6">
                Infoishai was born from frustration. As tech creators ourselves, we experienced 
                firsthand how broken the influencer marketing space was for technology products. 
                Brands were using platforms designed for beauty and fashion influencers to find 
                developers and AI experts. It didn't work.
              </p>
              <p className="text-lg leading-relaxed mb-6">
                We realized that <strong>tech influencer marketing is fundamentally different</strong>. 
                A SaaS company doesn't need millions of followers—they need 10,000 developers who 
                trust a specific creator's recommendations. A startup launching an AI tool doesn't 
                need viral TikToks—they need thoughtful YouTube reviews from ML practitioners.
              </p>
              <p className="text-lg leading-relaxed mb-6">
                So we built Infoishai: a marketplace specifically designed for tech creators and 
                B2B brands. We started by reviewing tech influencers across platforms, 
                verifying their metrics, and understanding their audiences.
              </p>
              <p className="text-lg leading-relaxed">
                Today, Infoishai lists <strong>verified tech creators</strong> across AI, SaaS, DevOps, 
                cybersecurity, and more. We're just getting started on our mission to become the 
                world's most trusted platform for tech influencer marketing.
              </p>
            </div>
          </div>
        </div>
        
      </section>

      {/* Values Section */}
      <section className="py-20 lg:py-32 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <h2 className="text-3xl lg:text-4xl font-bold text-center text-gray-900 mb-12">
            Our Core Values
          </h2>
          
          <div className="grid md:grid-cols-3 gap-8">
            {[
              {
                icon: Shield,
                title: 'Transparency',
                description: 'We provide accurate, verified data about every creator. No fake followers, no inflated metrics—just honest insights to help you make informed decisions.',
                color: 'bg-brand-purple/10 text-brand-purple',
              },
              {
                icon: Target,
                title: 'Precision',
                description: 'Our AI algorithms help you find the perfect creator match based on niche expertise, audience demographics, engagement quality, and content style.',
                color: 'bg-brand-pink/10 text-brand-pink',
              },
              {
                icon: Zap,
                title: 'Innovation',
                description: 'We continuously evolve our platform with cutting-edge features like AI-powered matching, cross-platform analytics, and predictive campaign insights.',
                color: 'bg-emerald-100 text-emerald-600',
              },
            ].map((value, index) => (
              <div key={index} className="bg-white rounded-2xl p-8 border border-gray-200 hover:border-brand-pink-light hover:shadow-lg transition-all text-center">
                <div className={`w-16 h-16 ${value.color} rounded-2xl flex items-center justify-center mx-auto mb-6`}>
                  <value.icon className="w-8 h-8" />
                </div>
                <h3 className="text-xl font-bold text-gray-900 mb-4">{value.title}</h3>
                <p className="text-gray-600 leading-relaxed">{value.description}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Team Section */}
      <section className="py-20 lg:py-32 bg-gray-50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center mb-12">
            <h2 className="text-3xl lg:text-4xl font-bold text-gray-900 mb-4">
              Meet the Team
            </h2>
            <p className="text-xl text-gray-600 max-w-2xl mx-auto">
              We're a small team of builders, creators, and marketers passionate about 
              connecting tech brands with authentic voices.
            </p>
          </div>
          
          <div className="grid md:grid-cols-3 gap-8">
            {team.map((member, index) => (
              <div key={index} className="bg-white rounded-2xl p-8 border border-gray-200 text-center hover:shadow-lg transition-all">
                {/* Team Image with gradient background fallback */}
                <div className="w-24 h-24 rounded-full mx-auto mb-6 overflow-hidden border-4 border-brand-pink/20 bg-gradient-to-br from-brand-pink to-brand-purple flex items-center justify-center">
                  <Image
                    src={member.image}
                    alt={`${member.name} - ${member.role} at Infoishai`}
                    width={96}
                    height={96}
                    className="w-full h-full object-cover"
                  />
                </div>
                <h3 className="text-xl font-bold text-gray-900 mb-1">{member.name}</h3>
                <p className="text-brand-purple font-medium mb-4">{member.role}</p>
                <p className="text-gray-600 leading-relaxed mb-6">{member.bio}</p>
                <div className="flex items-center justify-center gap-4">
                  <a
                    href={member.linkedin}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-10 h-10 bg-gray-100 rounded-full flex items-center justify-center text-gray-500 hover:bg-brand-pink/10 hover:text-brand-purple transition-colors"
                  >
                    <Linkedin className="w-5 h-5" />
                  </a>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Why Choose Us Section */}
      <section className="py-20 lg:py-32 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <h2 className="text-3xl lg:text-4xl font-bold text-center text-gray-900 mb-12">
            Why Brands Choose Infoishai
          </h2>
          
          <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-8">
            {[
              {
                icon: Search,
                title: 'AI-Powered Discovery',
                description: 'Find the perfect tech creator in seconds with our advanced search and filtering.',
              },
              {
                icon: BarChart3,
                title: 'Verified Metrics',
                description: 'Every creator is manually verified. Real followers, real engagement, real results.',
              },
              {
                icon: Users,
                title: 'Tech-Only Focus',
                description: 'We specialize in AI, SaaS, DevOps, and developer content creators exclusively.',
              },
              {
                icon: Target,
                title: 'Precise Matching',
                description: 'AI-powered filters match your brand with creators who fit your niche and audience.',
              },
              {
                icon: Globe,
                title: 'Multi-Platform',
                description: 'YouTube, LinkedIn, X (Twitter), TikTok, and Instagram, all in one place.',
              },
              {
                icon: Zap,
                title: 'Direct Communication',
                description: 'Message creators directly. No middlemen, no delays, no complicated processes.',
              },
            ].map((feature, index) => (
              <div key={index} className="flex gap-4">
                <div className="w-12 h-12 bg-brand-pink/10 rounded-xl flex items-center justify-center flex-shrink-0">
                  <feature.icon className="w-6 h-6 text-brand-purple" />
                </div>
                <div>
                  <h3 className="text-lg font-semibold text-gray-900 mb-2">{feature.title}</h3>
                  <p className="text-gray-600">{feature.description}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Explore More */}
      <section className="py-16 bg-white border-t border-gray-100">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
          <h2 className="text-2xl font-bold text-gray-900 mb-6">Explore Infoishai</h2>
          <p className="text-gray-600 max-w-2xl mx-auto mb-6">
            Ready to see what Infoishai can do for you? <Link href="/creators" className="text-brand-purple hover:text-brand-purple-dark font-medium">Browse our creator directory</Link>,{' '}
            <Link href="/blog" className="text-brand-purple hover:text-brand-purple-dark font-medium">read our blog</Link> for tech influencer marketing strategy, or{' '}
            <Link href="/tools" className="text-brand-purple hover:text-brand-purple-dark font-medium">try our free tools</Link> to analyze creator engagement before you commit budget.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-6">
            <Link href="/signup/brand" className="text-brand-purple hover:text-brand-purple-dark font-medium">
              Sign up as a brand
            </Link>
            <Link href="/signup/creator" className="text-brand-purple hover:text-brand-purple-dark font-medium">
              Join as a creator
            </Link>
          </div>
        </div>
      </section>

      {/* CTA Section */}
      <section className="py-20 lg:py-32 bg-gradient-to-br from-brand-pink to-brand-purple text-white">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
          <h2 className="text-3xl lg:text-4xl font-bold mb-6">
            Ready to Find Your Perfect Tech Creator?
          </h2>
          <p className="text-xl text-white/80 mb-10 max-w-2xl mx-auto">
            Use Infoishai to connect with verified tech influencers.
            Free marketplace for brands and creators. Managed campaigns have a 10% fee. No credit card required.
          </p>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-4">
            <Link
              href="/creators"
              className="w-full sm:w-auto px-8 py-4 bg-white text-brand-purple rounded-full font-semibold text-lg hover:shadow-xl transition-all flex items-center justify-center gap-2"
            >
              Browse Creators
              <ArrowRight className="w-5 h-5" />
            </Link>
            <Link
              href="/signup"
              className="w-full sm:w-auto px-8 py-4 bg-white/10 backdrop-blur-sm border border-white/30 text-white rounded-full font-semibold text-lg hover:bg-white/20 transition-all"
            >
              Get Started Free
            </Link>
          </div>
        </div>
      </section>

      <Footer />
    </div>
  )
}
export async function generateMetadata(): Promise<Metadata> {
  return withSeoOverrides('/about', baseMetadata)
}
