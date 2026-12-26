// The blog index list (client: category filter). page.tsx adds the
// published database posts (blog_posts) in front of these.
'use client'

import Header from '@/components/header'
import Link from 'next/link'
import { Calendar, User, ArrowRight, TrendingUp, Star, Sparkles, Hash, Users } from 'lucide-react'
import { useState } from 'react'
import { formatDate } from '@/lib/format-date'


export interface BlogPost {
  id: string
  title: string
  excerpt: string
  date: string
  author: string
  category: string
  readTime: string
  slug: string
  featured?: boolean
  views?: string
  isNew?: boolean
}

const blogPosts: BlogPost[] = [
  {
    id: '71',
    title: "Tech Influencer Cost Calculator: Estimate a Creator Fee Before You Ask for a Quote",
    excerpt: "Estimate a tech creator fee from views, platform and deliverable type. Learn the formula behind the calculator, its limits and how to use it in negotiation.",
    date: '2026-12-02',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '7 min read',
    slug: 'tech-influencer-cost-calculator',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '70',
    title: "Tech Influencer Marketing Glossary: 40 Terms Explained for B2B Teams",
    excerpt: "Plain-English definitions of 40 tech influencer marketing terms, from CPM and usage rights to whitelisting and media kits, with links to deeper guides.",
    date: '2026-12-02',
    author: 'Infoishai Team',
    category: 'Guide',
    readTime: '11 min read',
    slug: 'tech-influencer-marketing-glossary',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '69',
    title: "Influencer Campaign Report Template for B2B Tech Teams",
    excerpt: "Use this influencer campaign report template for B2B tech teams: KPIs by funnel stage, weekly cadence, narrative notes and what leadership wants to see.",
    date: '2026-12-01',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '8 min read',
    slug: 'influencer-campaign-report-template',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '68',
    title: "Free Tools for B2B Influencer Marketers: Vetting, Tracking and Reporting",
    excerpt: "A curated list of free tools for B2B influencer marketers covering vetting, link tracking, reporting and contracts, with honest notes on what each will not do.",
    date: '2026-12-01',
    author: 'Infoishai Team',
    category: 'Tools',
    readTime: '8 min read',
    slug: 'free-tools-b2b-influencer-marketers',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '67',
    title: "Running a Multi-Country Tech Influencer Campaign: Sequencing, Localisation and Compliance",
    excerpt: "Plan a multi-country tech influencer campaign: choose launch markets, localise messaging, manage creators across time zones and keep disclosure compliant.",
    date: '2026-11-30',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '9 min read',
    slug: 'multi-country-tech-influencer-campaign',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '66',
    title: "How to Evaluate the Technical Credibility of a Tech Influencer",
    excerpt: "Check whether a tech influencer truly understands your category: expertise signals, sample questions, content audits and a short test brief before you commit.",
    date: '2026-11-30',
    author: 'Infoishai Team',
    category: 'Guide',
    readTime: '8 min read',
    slug: 'evaluate-technical-credibility-tech-influencer',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '65',
    title: "How Pakistani and Indian Creators Get Paid by International Brands",
    excerpt: "A practical overview of invoicing and receiving payments from international brands as a creator in Pakistan or India: methods, documents and costs to compare.",
    date: '2026-11-29',
    author: 'Infoishai Team',
    category: 'Guide',
    readTime: '9 min read',
    slug: 'creators-get-paid-international-brands',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '64',
    title: "Affiliate vs Sponsorship for Tech Creators: Which Pays Better and When?",
    excerpt: "Compare affiliate and sponsorship income for tech creators: predictability, effort, audience trust and how to combine both without hurting credibility.",
    date: '2026-11-29',
    author: 'Infoishai Team',
    category: 'Guide',
    readTime: '8 min read',
    slug: 'affiliate-vs-sponsorship-tech-creators',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '63',
    title: "Founder-Led Marketing Plus Creators: A Playbook for Seed-Stage Tech Startups",
    excerpt: "Combine founder-led content with a few well-chosen creators at seed stage: split time and budget, pick nano creators and measure what matters before scaling.",
    date: '2026-11-28',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '8 min read',
    slug: 'founder-led-marketing-plus-creators',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '62',
    title: "Why B2B Influencer Campaigns Fail: A Diagnostic Checklist",
    excerpt: "Diagnose why a B2B influencer campaign underperformed: audience fit, brief, offer, tracking and timing. Includes a reusable post-mortem checklist.",
    date: '2026-11-28',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '8 min read',
    slug: 'why-b2b-influencer-campaigns-fail',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '61',
    title: "Product Launch Influencer Campaign: A 12-Week Timeline for Tech Teams",
    excerpt: "Plan a tech product launch with creators: a 12-week timeline covering shortlist, briefing, embargoes, launch-week content and post-launch reuse.",
    date: '2026-11-27',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '9 min read',
    slug: 'product-launch-influencer-campaign-timeline',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '60',
    title: "Turning Creator Content into B2B Paid Ads: Rights, Setup and Testing",
    excerpt: "Learn how B2B brands reuse creator content in paid campaigns: usage rights to secure, platform setup basics, testing plans and measurement pitfalls.",
    date: '2026-11-27',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '8 min read',
    slug: 'repurpose-creator-content-paid-ads-b2b',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '59',
    title: "Always-On Creator Programs: Why B2B Tech Brands Should Think Beyond One-Off Campaigns",
    excerpt: "One-off sponsorships fade fast. See how B2B tech brands build always-on creator programs: cadence, renewals, budgets and the signals worth renewing for.",
    date: '2026-11-26',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '9 min read',
    slug: 'always-on-creator-programs-b2b',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '58',
    title: "How AI Influencer Matching Works and Where It Still Fails",
    excerpt: "A plain-English look at how AI influencer matching works, which signals it uses, where it fails, and how marketers should combine it with human vetting.",
    date: '2026-11-26',
    author: 'Infoishai Team',
    category: 'Tools',
    readTime: '8 min read',
    slug: 'how-ai-influencer-matching-works',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '57',
    title: "In-House vs Agency Influencer Marketing for B2B Tech: A Staffing Decision Guide",
    excerpt: "Compare in-house influencer marketing with agencies for B2B tech: skills, tools, workload and cost drivers, plus a hybrid model suited to most small teams.",
    date: '2026-11-25',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '8 min read',
    slug: 'in-house-vs-agency-influencer-marketing-b2b',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '56',
    title: "Managed Influencer Marketing for Tech Brands: What You Get and What It Costs",
    excerpt: "What does a managed influencer marketing service include for tech brands? Scope, timeline, pricing logic and when outsourcing beats running campaigns in-house.",
    date: '2026-11-25',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '8 min read',
    slug: 'managed-influencer-marketing-tech-brands',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '55',
    title: "How to Build a Tech Influencer Shortlist: From 100 Names to 10 Outreach Targets",
    excerpt: "A repeatable workflow to turn a long list of tech creators into a ranked shortlist of ten outreach targets, with a spreadsheet layout and scoring tips.",
    date: '2026-11-24',
    author: 'Infoishai Team',
    category: 'Guide',
    readTime: '8 min read',
    slug: 'build-tech-influencer-shortlist',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '54',
    title: "Product Seeding for Tech Creators: When Free Units Work and When They Do Not",
    excerpt: "Learn when sending free units to tech creators works, how to pick recipients, handle disclosure, and decide between seeding and paid sponsorships.",
    date: '2026-11-24',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '8 min read',
    slug: 'product-seeding-tech-creators',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '53',
    title: 'Free vs Enterprise Influencer Platforms: What Startups Need',
    excerpt: 'Free influencer marketplaces and enterprise platforms solve different problems. See what startups need, what to skip and when to upgrade.',
    date: '2026-11-23',
    author: 'Infoishai Team',
    category: 'Industry',
    readTime: '8 min read',
    slug: 'free-vs-enterprise-influencer-platforms',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '52',
    title: 'What B2B Brands Look for in a Tech Creator (and How to Show It)',
    excerpt: 'Brands vet tech creators on audience fit, content quality and reliability, not followers alone. Use this checklist to prepare your profile and pitch.',
    date: '2026-11-23',
    author: 'Infoishai Team',
    category: 'Guide',
    readTime: '8 min read',
    slug: 'what-b2b-brands-look-for-tech-creators',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '51',
    title: 'Flat Fee, CPM, Affiliate or Retainer: How to Structure a Tech Creator Deal',
    excerpt: 'Compare flat fee, CPM, affiliate and retainer deals for tech creators. See when each model fits B2B goals and how to combine them without confusing creators.',
    date: '2026-11-22',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '9 min read',
    slug: 'influencer-pricing-models-compared',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '50',
    title: 'Fintech Influencer Marketing: Working with Creators Under Regulatory Scrutiny',
    excerpt: 'Fintech brands work with creators safely when compliance leads the process. Learn review workflows, disclosure habits and how to choose credible fintech voices.',
    date: '2026-11-22',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '9 min read',
    slug: 'fintech-influencer-marketing-compliance',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '49',
    title: 'DevOps and Cloud Influencer Marketing: Reaching Engineers Through Tutorials',
    excerpt: 'Reach DevOps and cloud engineers through creator tutorials: formats engineers trust, how to brief for technical depth and how to track trials and installs.',
    date: '2026-11-21',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '9 min read',
    slug: 'devops-cloud-influencer-marketing',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '48',
    title: 'TikTok vs Reels vs Shorts for Tech Brands: Where Short Video Pays Off',
    excerpt: 'Compare TikTok, Instagram Reels and YouTube Shorts for tech brands: audience fit, formats, creator pricing logic and when short video helps B2B.',
    date: '2026-11-21',
    author: 'Infoishai Team',
    category: 'Industry',
    readTime: '8 min read',
    slug: 'tiktok-reels-shorts-tech-brands',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '47',
    title: 'Sponsoring Tech Newsletters and Podcasts: How B2B Brands Buy and Measure',
    excerpt: 'How to buy tech newsletter and podcast sponsorships: vetting audiences, pricing models, ad formats and how to measure demo requests and sign-ups.',
    date: '2026-11-20',
    author: 'Infoishai Team',
    category: 'Guide',
    readTime: '9 min read',
    slug: 'tech-newsletter-podcast-sponsorships',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '46',
    title: 'B2B Influencer Marketing ROI: How to Prove Impact to Finance',
    excerpt: 'Measure B2B influencer marketing ROI with pipeline metrics, assisted conversions and self-reported attribution, and see why EMV alone fails finance.',
    date: '2026-11-20',
    author: 'Infoishai Team',
    category: 'Guide',
    readTime: '10 min read',
    slug: 'b2b-influencer-marketing-roi',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '45',
    title: 'Micro vs Macro Tech Influencers: Which Tier Fits Your B2B Goal?',
    excerpt: 'Compare nano, micro, mid-tier and macro tech influencers for B2B goals. See cost, reach, trust and risk trade-offs with a simple decision table.',
    date: '2026-11-19',
    author: 'Infoishai Team',
    category: 'Guide',
    readTime: '9 min read',
    slug: 'micro-vs-macro-tech-influencers',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '44',
    title: 'Cybersecurity Influencer Marketing: Earning Trust from Sceptical Practitioners',
    excerpt: 'How security vendors work with creators and researchers: choose credible voices, brief for accuracy, handle sceptical audiences and keep disclosures clean.',
    date: '2026-11-19',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '10 min read',
    slug: 'cybersecurity-influencer-marketing',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '43',
    title: 'DevRel vs Influencer Marketing: How Developer Tool Companies Should Combine Them',
    excerpt: 'DevRel and influencer marketing solve different problems. How dev-tool companies combine advocates, docs and paid creators without losing developer trust.',
    date: '2026-11-18',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '10 min read',
    slug: 'devrel-vs-influencer-marketing',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '42',
    title: 'Using X for Developer Marketing: Working with Creators on Launches',
    excerpt: 'Is X still worth it for dev-tool launches? How to work with developer creators on X, which formats to sponsor, a launch-week timeline and honest measurement.',
    date: '2026-11-18',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '9 min read',
    slug: 'x-developer-influencers-dev-tools',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '41',
    title: 'LinkedIn Influencer Marketing for B2B Tech: Formats, Creators and Measurement',
    excerpt: 'A LinkedIn playbook for B2B tech brands: pick operator-creators, match formats to funnel stage, brief for credibility and measure reach and pipeline honestly.',
    date: '2026-11-17',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '11 min read',
    slug: 'linkedin-influencer-marketing-b2b-tech',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '40',
    title: 'Best Influencer Marketing Platforms for SaaS and Tech Brands (2026 Comparison)',
    excerpt: 'Six influencer platforms scored for SaaS and tech brands: LinkedIn and X coverage, published pricing, contracts, and where each falls short.',
    date: '2026-11-16',
    author: 'Infoishai Team',
    category: 'Industry',
    readTime: '12 min read',
    slug: 'best-influencer-platforms-saas-tech-brands',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '39',
    title: 'How to Pitch Tech Brands as a Creator: Email Templates to Get Replies',
    excerpt: 'Three pitch email templates for tech creators (cold, warm intro, follow-up), what B2B brands check first, how to quote and when to follow up.',
    date: '2026-11-15',
    author: 'Infoishai Team',
    category: 'Guide',
    readTime: '8 min read',
    slug: 'pitch-tech-brands-creator-email-template',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '38',
    title: 'Tech Creator Brief Template: What to Include for Developer and B2B Audiences',
    excerpt: 'A fill-in tech creator brief with technical accuracy and security fields, a good vs weak comparison, and a simple approval workflow.',
    date: '2026-11-14',
    author: 'Infoishai Team',
    category: 'Guide',
    readTime: '9 min read',
    slug: 'tech-creator-brief-template',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '37',
    title: 'How to Budget a Tech Influencer Campaign: Pilot Plans from $5k to $50k',
    excerpt: 'Three sample tech influencer pilots at $5k, $20k and $50k, a creator-tier split, and the hidden costs first-time brands forget.',
    date: '2026-11-13',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '10 min read',
    slug: 'tech-influencer-campaign-budget',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '36',
    title: 'Working with Tech YouTubers: Briefs, Deliverables and Realistic Timelines',
    excerpt: 'A practical playbook for tech YouTuber campaigns: the brief, the deliverables to buy, review rounds, timelines and how to read the results.',
    date: '2026-11-12',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '10 min read',
    slug: 'tech-youtuber-campaign-playbook',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '35',
    title: 'Influencer Marketing for AI Startups: How to Earn Trust Without the Hype',
    excerpt: 'How AI startups work with creators: pick credible demo-focused voices, brief for honesty, track trials, and avoid the hype behind lost trust.',
    date: '2026-11-11',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '10 min read',
    slug: 'influencer-marketing-for-ai-startups',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '34',
    title: 'Marketplace, Agency or Freelancer? How Tech Brands Should Buy Influencer Marketing',
    excerpt: 'Compare influencer marketplaces, agencies, freelancers and in-house teams for tech brands: costs, speed, control and when each delivery model makes sense.',
    date: '2026-11-10',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '10 min read',
    slug: 'influencer-marketplace-vs-agency-tech',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '33',
    title: 'SaaS Influencer Marketing Playbook: From Awareness to Trial Sign-Ups',
    excerpt: 'A funnel-based SaaS influencer marketing playbook: which creators, platforms and deliverables fit each stage, plus KPIs and a first campaign budget.',
    date: '2026-11-09',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '11 min read',
    slug: 'saas-influencer-marketing-playbook',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '32',
    title: 'YouTube Sponsorship Cost for B2B SaaS: Dedicated Videos, Integrations and CPM',
    excerpt: 'How much does a tech YouTube sponsorship cost for SaaS? See CPM math, dedicated vs integration pricing, and a sample budget before you contact a creator.',
    date: '2026-11-08',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '9 min read',
    slug: 'youtube-sponsorship-cost-b2b-saas',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '31',
    title: 'Influencer Disclosure Rules for B2B Tech Campaigns: What Brands Must Brief',
    excerpt: 'Plain-English guide to FTC and ASA disclosure for B2B tech influencer campaigns: what counts as a material connection, where to disclose, and what to brief.',
    date: '2026-11-07',
    author: 'Infoishai Team',
    category: 'Guide',
    readTime: '9 min read',
    slug: 'influencer-disclosure-rules-b2b',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '30',
    title: 'B2B and SaaS Influencers in India: Who to Hire Beyond Gadget Reviewers',
    excerpt: 'Most Indian tech creator lists cover smartphones. See how B2B and SaaS brands find developer, DevOps and LinkedIn creators in India, with rate tips.',
    date: '2026-11-06',
    author: 'Infoishai Team',
    category: 'India',
    readTime: '10 min read',
    slug: 'b2b-saas-influencers-india',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '29',
    title: 'The Six Types of B2B Tech Influencers and When to Hire Each',
    excerpt: 'Analysts, developer advocates, practitioners, YouTubers and more: learn the six types of B2B tech influencers and which one fits your product and funnel stage.',
    date: '2026-11-05',
    author: 'Infoishai Team',
    category: 'Guide',
    readTime: '9 min read',
    slug: 'types-of-b2b-tech-influencers',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '28',
    title: 'How to Track B2B Influencer Campaigns with UTMs, Promo Codes and Your CRM',
    excerpt: 'Set up UTM links, promo codes and CRM fields to track B2B influencer leads. Includes a naming convention and attribution windows for long sales cycles.',
    date: '2026-11-04',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '11 min read',
    slug: 'track-b2b-influencer-campaigns-utm',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '27',
    title: 'LinkedIn Tech Creator Rates 2026: What B2B Brands Pay',
    excerpt: 'See what B2B brands pay LinkedIn tech creators in 2026: rates by tier, whether tech carries a premium, and how to structure posts, newsletters and retainers.',
    date: '2026-11-03',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '9 min read',
    slug: 'linkedin-tech-creator-rates',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '26',
    title: 'How to Vet a Tech Influencer: A 10-Point Scorecard for B2B Brands',
    excerpt: 'Use this 10-point scorecard to vet tech influencers before you pay. Check audience fit, engagement quality, technical credibility and brand safety.',
    date: '2026-11-03',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '10 min read',
    slug: 'vet-tech-influencers-scorecard',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '25',
    title: 'Top US Tech Influencers for B2B Reviews (2026)',
    excerpt: '15 US-based creators who review B2B software, SaaS, developer tools, AI tools, and IT and security products, with verified audience sizes and brand fit.',
    date: '2026-10-29',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '12 min read',
    slug: 'us-tech-influencers-b2b-reviews-2026',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '24',
    title: 'Tech Influencers: The Complete Guide (2026)',
    excerpt: 'Everything brands need to know about tech influencers: types, platforms, finding and vetting creators, pricing, briefs, contracts, payment, measurement, and FTC and ASA disclosure rules.',
    date: '2026-10-29',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '18 min read',
    slug: 'tech-influencers-complete-guide',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '23',
    title: 'Best Tech Influencers to Follow in 2026',
    excerpt: 'The best tech influencers to follow in 2026. 20 YouTubers, X accounts, newsletters, and podcasts in consumer tech, AI, programming, and startups, with verified audience sizes.',
    date: '2026-10-28',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '12 min read',
    slug: 'best-tech-influencers-to-follow-2026',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '21',
    title: "Top Tech Influencers in Singapore: ASEAN's B2B Creator Hub (2026)",
    excerpt: 'Find top tech influencers in Singapore for B2B campaigns. Fintech, cloud, AI, and SaaS niches, YouTube and LinkedIn rates in SGD, and a vetting checklist.',
    date: '2026-10-27',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '14 min read',
    slug: 'top-tech-influencers-singapore-2026',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '22',
    title: 'UK Tech Influencers for B2B Brands: Find and Hire the Right Creators (2026)',
    excerpt: 'Find and hire UK tech influencers for B2B campaigns. Fintech, AI, and cybersecurity niches, LinkedIn and YouTube rates in GBP, and ASA and CMA rules.',
    date: '2026-10-27',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '15 min read',
    slug: 'uk-tech-influencers-b2b-brands-2026',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '20',
    title: 'Indian Tech Influencer Rates by City: Bangalore vs Mumbai vs Delhi',
    excerpt: 'Indian tech influencer rates by city for 2026. Compare Bangalore, Mumbai, and Delhi-NCR pricing for YouTube, Instagram, LinkedIn, X, and newsletters in INR.',
    date: '2026-10-26',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '13 min read',
    slug: 'indian-tech-influencer-rates-by-city-2026',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '19',
    title: 'Top 20 Indian Tech YouTubers for Brand Partnerships in 2026',
    excerpt: 'The top 20 Indian tech YouTubers for brand partnerships in 2026. Gadget and coding channels in Hindi, English, Telugu, and Tamil, with verified subscriber counts and brand fit.',
    date: '2026-10-26',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '14 min read',
    slug: 'top-indian-tech-youtubers-brand-partnerships-2026',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '18',
    title: 'Top 10 Ways Tech Creators Earn Money in 2026',
    excerpt: '10 proven income streams for tech creators in 2026. Brand deals, affiliates, newsletters, courses, consulting, and more. Real earning benchmarks included.',
    date: '2026-08-12',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '17 min read',
    slug: 'ways-tech-creators-earn-money-2026',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '17',
    title: 'How to Build a Creator Media Kit: Guide for Tech Influencers',
    excerpt: 'Build a media kit as a tech creator. Free template with audience stats, rate cards, and past results. Land more brand deals with a professional one-pager.',
    date: '2026-08-12',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '13 min read',
    slug: 'creator-media-kit-guide-tech-influencers',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '16',
    title: 'How Much Should Tech Creators Charge for Sponsorships? (2026)',
    excerpt: 'Tech creator sponsorship rates for 2026. Pricing formulas by platform, audience size, and niche. Rate cards for YouTube, LinkedIn, X (Twitter), and newsletters.',
    date: '2026-08-12',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '16 min read',
    slug: 'tech-creator-sponsorship-rates-2026',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '15',
    title: 'How to Run Your First Tech Influencer Campaign: Startup Guide',
    excerpt: 'Run your first tech influencer campaign step by step. Built for startups. Covers budgets from $500, creator selection, briefs, tracking, and scaling. Free tools.',
    date: '2026-08-10',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '19 min read',
    slug: 'first-tech-influencer-campaign-startup-guide-2026',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '14',
    title: 'How to Find Tech YouTubers for Product Reviews in 2026',
    excerpt: 'Find tech YouTubers for your product review. Step-by-step guide to searching, vetting, and hiring YouTube creators in AI, SaaS, and developer niches. Free database.',
    date: '2026-08-05',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '18 min read',
    slug: 'how-to-find-tech-youtubers-product-reviews-2026',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '13',
    title: 'Tech Influencer Rates 2026: What Every Brand Should Know',
    excerpt: 'Tech influencer rates by platform, country, and audience size for 2026. YouTube, LinkedIn, X (Twitter), Instagram pricing with data from 9 markets. Free rate guide.',
    date: '2026-08-04',
    author: 'Infoishai Team',
    category: 'Marketing',
    readTime: '17 min read',
    slug: 'tech-influencer-rates-2026',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '12',
    title: 'How to Find Tech Influencers in India: Complete Guide for Brands',
    excerpt: 'Find tech influencers in India for your brand. Covers vetting, rates (INR 5,000 to INR 5,00,000), platforms, niches, English vs Hindi creators, and outreach tips.',
    date: '2026-07-28',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '16 min read',
    slug: 'how-to-find-tech-influencers-india-2026',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '11',
    title: 'Top B2C Influencer Marketing Strategies for Tech Brands in 2026',
    excerpt: 'B2C influencer marketing strategies for tech brands in 2026. Platform-by-platform playbook with real budgets, creator selection criteria, and ROI benchmarks.',
    date: '2026-07-27',
    author: 'Infoishai Team',
    category: 'Marketing',
    readTime: '18 min read',
    slug: 'b2c-influencer-marketing-strategies-tech-brands-2026',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '10',
    title: 'B2B vs B2C Influencer Marketing: What Works for Tech in 2026',
    excerpt: 'B2B and B2C influencer marketing work differently for tech brands. Compare strategies, budgets, platforms, and ROI metrics. Data-backed guide with examples.',
    date: '2026-07-15',
    author: 'Infoishai Team',
    category: 'Marketing',
    readTime: '14 min read',
    slug: 'b2b-vs-b2c-influencer-marketing-tech-2026',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '9',
    title: "Tech Creator's Guide: How to Get Brand Deals in 2026",
    excerpt: 'Want brand deals as a tech creator? This step-by-step guide covers how to build your profile, set rates, pitch brands, and land paid sponsorships in 2026.',
    date: '2026-07-15',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '15 min read',
    slug: 'tech-creators-guide-how-to-get-brand-deals-2026',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '8',
    title: 'Top 10 Benefits of Tech Influencer Marketing in 2026',
    excerpt: 'Why do tech brands invest in influencer marketing in 2026? Here are 10 proven benefits with real data, examples, and strategies to grow your brand faster.',
    date: '2026-07-08',
    author: 'Infoishai Team',
    category: 'Marketing',
    readTime: '11 min read',
    slug: 'top-10-benefits-tech-influencer-marketing-2026',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '7',
    title: 'How to Find Tech Influencers for Your B2B Product in 2026',
    excerpt: 'The complete guide to discovering, vetting, and partnering with tech content creators for your next campaign: where to search, what to look for, rates, and outreach templates.',
    date: '2026-07-06',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '13 min read',
    slug: 'how-to-find-tech-influencers-b2b-2026',
    featured: true,
    views: '0',
    isNew: true
  },
  {
    id: '0',
    title: 'Micro-Influencers in Pakistan: Why They Outperform Celebrities (+ How to Find Them)',
    excerpt: 'Micro-influencers often get more engagement than celebrities at a fraction of the cost. Typical pricing (PKR 5,000-25,000/post) and how to find verified micro-creators.',
    date: '2025-12-27',
    author: 'Infoishai Team',
    category: 'Strategy',
    readTime: '10 min read',
    slug: 'micro-influencers-pakistan-guide',
    featured: true,
    views: '1.2K',
    isNew: true
  },
  {
    id: '2',
    title: 'Free Instagram Hashtag Generator: Get Viral Hashtags in Seconds',
    excerpt: "Generate AI-powered Instagram hashtags for Posts, Reels & Stories. Free forever, no signup required. Updated for Instagram's 2026 limit of 5 hashtags per post.",
    date: '2026-10-27',
    author: 'Infoishai Team',
    category: 'Tools',
    readTime: '8 min read',
    slug: 'free-instagram-hashtag-generator-2025',
    featured: true,
    views: '2.8K',
    isNew: true
  },
  {
    id: '3',
    title: 'Free Instagram Profile Analyzer: Spot Fake Influencers Instantly',
    excerpt: 'Analyze any Instagram profile for free. Check engagement rates, detect fake followers, and verify influencers before you pay. Complete guide for Pakistani brands.',
    date: '2026-10-27',
    author: 'Infoishai Team',
    category: 'Tools',
    readTime: '12 min read',
    slug: 'free-instagram-profile-analyzer-complete-guide',
    featured: true,
    views: '2.1K',
    isNew: true
  },
  {
    id: '4',
    title: 'Influencer Marketing Pakistan 2026: Rates, Platforms, and ROI Data',
    excerpt: 'Everything Pakistani brands need to know about influencer marketing in 2026. Typical rates from PKR 5,000 to PKR 5,00,000, a platform comparison, and ROI tracking steps.',
    date: '2026-10-27',
    author: 'Laiba Razzaq',
    category: 'Marketing',
    readTime: '12 min read',
    slug: 'complete-guide-influencer-marketing-pakistan-2025',
    featured: true,
    views: '4.5K'
  },
  {
    id: '5',
    title: 'How to Find Pakistani Influencers (Without Wasting Hours on Instagram)',
    excerpt: 'Stop scrolling through thousands of profiles. A 5-step process to find and vet Pakistani influencers, with typical engagement benchmarks and PKR rates.',
    date: '2026-10-27',
    author: 'Laiba Razzaq',
    category: 'Strategy',
    readTime: '10 min read',
    slug: 'find-right-pakistani-influencers-brand',
    featured: false,
    views: '3.2K'
  },
  {
    id: '6',
    title: 'AI Tool That Help Pakistani Brands Find Influencers Faster',
    excerpt: 'Still manually scrolling Instagram to find influencers? Pakistani brands are switching to AI-powered tools that discover verified creators in seconds, not hours.',
    date: '2024-12-20',
    author: 'Laiba Razzaq',
    category: 'Technology',
    readTime: '9 min read',
    slug: 'ai-powered-influencer-marketing-tools-game-changer',
    featured: false,
    views: '2.9K'
  }
]

export default function BlogIndex({ extraPosts = [] }: { extraPosts?: BlogPost[] }) {
  const all = [...extraPosts, ...blogPosts.filter((p) => !extraPosts.some((e) => e.slug === p.slug))]
  const [selectedCategory, setSelectedCategory] = useState('All')
  
  const categories = ['All', 'Tools', 'Marketing', 'Strategy', 'Technology']
  
  const filteredPosts = selectedCategory === 'All' 
    ? all
    : all.filter(post => post.category === selectedCategory)

  const featuredPosts = filteredPosts.filter(post => post.featured)
  const regularPosts = filteredPosts.filter(post => !post.featured)

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-blue-50 to-indigo-100">
      <Header />
      
      <div className="max-w-7xl mx-auto px-4 py-12">
        {/* Header */}
        <div className="text-center mb-16">
          <div className="inline-flex items-center gap-2 bg-white/80 backdrop-blur-sm px-6 py-3 rounded-full border border-white/50 shadow-lg mb-6">
            <TrendingUp className="w-5 h-5 text-blue-600" />
            <span className="text-sm font-semibold text-blue-800">Latest Insights & Free Tools</span>
          </div>
          <h1 className="text-4xl sm:text-5xl font-bold text-gray-900 mb-6">
            Influencer Marketing Blog & Tools
          </h1>
          <p className="text-xl text-gray-600 max-w-3xl mx-auto">
            Expert insights, free AI tools, and proven strategies from the marketplace connecting AI and SaaS brands with tech creators in 9 countries
          </p>
          <div className="flex flex-wrap justify-center gap-8 mt-8 text-sm text-gray-500">
            <div className="flex items-center gap-2">
              <div className="w-2 h-2 bg-green-500 rounded-full animate-pulse"></div>
              <span>Updated Weekly</span>
            </div>
            <div className="flex items-center gap-2">
              <Star className="w-4 h-4 text-yellow-500" />
              <span>Expert Written</span>
            </div>
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-purple-500" />
              <span>Free Tools</span>
            </div>
            <div className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-blue-500" />
              <span>Data-Driven</span>
            </div>
          </div>
        </div>

        {/* New Tools Announcement Banner */}
        <div className="bg-gradient-to-r from-purple-600 to-pink-600 rounded-2xl p-6 mb-12 text-white">
          <div className="flex flex-col md:flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 bg-white/20 rounded-xl flex items-center justify-center">
                <Sparkles className="w-6 h-6" />
              </div>
              <div>
                <h3 className="font-bold text-lg">🎉 Free Instagram Hashtag Generator</h3>
                <p className="text-purple-100 text-sm">Updated for the 5-hashtag limit. 100% free, no signup.</p>
              </div>
            </div>
            <div className="flex gap-3">
              <Link
                href="/tools/instagram-hashtag-generator"
                className="bg-white text-purple-600 px-4 py-2 rounded-lg font-medium text-sm hover:bg-gray-100 transition-colors"
              >
                Hashtag Generator
              </Link>
              <Link
                href="/creators"
                className="bg-white/20 text-white px-4 py-2 rounded-lg font-medium text-sm hover:bg-white/30 transition-colors"
              >
                Find Creators
              </Link>
            </div>
          </div>
        </div>

        {/* Category Filter */}
        <div className="flex flex-wrap justify-center gap-3 mb-12">
          {categories.map((category) => (
            <button
              key={category}
              onClick={() => setSelectedCategory(category)}
              className={`px-6 py-2 rounded-full font-medium transition-all ${
                selectedCategory === category
                  ? 'bg-blue-600 text-white shadow-lg'
                  : 'bg-white/80 text-gray-700 hover:bg-white hover:shadow-md'
              }`}
            >
              {category}
              {category === 'Tools' && (
                <span className="ml-2 px-2 py-0.5 bg-green-500 text-white text-xs rounded-full">2</span>
              )}
              {category === 'Strategy' && (
                <span className="ml-2 px-2 py-0.5 bg-orange-500 text-white text-xs rounded-full">5</span>
              )}
            </button>
          ))}
        </div>

        {/* Featured Articles */}
        {featuredPosts.length > 0 && (
          <div className="mb-16">
            <h2 className="text-2xl font-bold text-gray-900 mb-8 flex items-center gap-2">
              <Star className="w-6 h-6 text-yellow-500" />
              Featured Articles & Tools
            </h2>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
              {featuredPosts.map((post) => (
                <article key={post.id} className="bg-white rounded-2xl shadow-xl hover:shadow-2xl transition-all duration-300 overflow-hidden border border-white/50 group">
                  <div className="relative">
                    {/* Badges */}
                    <div className="absolute top-4 left-4 z-10 flex gap-2">
                      {post.isNew && (
                        <span className="px-3 py-1 bg-gradient-to-r from-green-400 to-emerald-500 text-white text-xs font-bold rounded-full shadow-lg animate-pulse">
                          NEW
                        </span>
                      )}
                      <span className="px-3 py-1 bg-gradient-to-r from-yellow-400 to-orange-500 text-white text-xs font-bold rounded-full shadow-lg">
                        FEATURED
                      </span>
                    </div>
                    <div className="absolute top-4 right-4 z-10">
                      <span className="px-3 py-1 bg-black/70 backdrop-blur-sm text-white text-xs font-medium rounded-full">
                        {post.views} views
                      </span>
                    </div>
                    
                    {/* Category-based header design */}
                    <div className={`h-48 bg-gradient-to-br ${
                      post.category === 'Tools' ? 'from-purple-500/20 to-pink-500/20' :
                      post.category === 'Marketing' ? 'from-blue-500/20 to-cyan-500/20' :
                      post.category === 'Strategy' ? 'from-green-500/20 to-emerald-500/20' :
                      'from-orange-500/20 to-red-500/20'
                    } flex items-center justify-center`}>
                      <div className="text-center">
                        <div className="w-16 h-16 bg-white/90 backdrop-blur-sm rounded-2xl flex items-center justify-center mx-auto mb-4 group-hover:scale-110 transition-transform">
                          {post.slug.includes('hashtag') ? (
                            <Hash className="w-8 h-8 text-purple-600" />
                          ) : post.slug.includes('analyzer') ? (
                            <TrendingUp className="w-8 h-8 text-pink-600" />
                          ) : post.slug.includes('micro-influencers') ? (
                            <Users className="w-8 h-8 text-green-600" />
                          ) : (
                            <span className={`text-2xl font-bold ${
                              post.category === 'Tools' ? 'text-purple-600' :
                              post.category === 'Marketing' ? 'text-blue-600' :
                              post.category === 'Strategy' ? 'text-green-600' :
                              'text-orange-600'
                            }`}>{post.category.charAt(0)}</span>
                          )}
                        </div>
                        <span className="text-sm font-medium text-gray-600">
                          {post.category === 'Tools' ? 'Free Tool Guide' : 
                           post.category === 'Strategy' ? 'Strategy Guide' :
                           `${post.category} Guide`}
                        </span>
                      </div>
                    </div>
                  </div>
                  
                  <div className="p-8">
                    <div className="flex items-center justify-between mb-4">
                      <span className={`px-3 py-1 text-xs font-medium rounded-full ${
                        post.category === 'Tools' ? 'bg-purple-100 text-purple-700' :
                        post.category === 'Marketing' ? 'bg-blue-100 text-blue-700' :
                        post.category === 'Strategy' ? 'bg-green-100 text-green-700' :
                        'bg-orange-100 text-orange-700'
                      }`}>
                        {post.category}
                      </span>
                      <span className="text-gray-500 text-sm">{post.readTime}</span>
                    </div>
                    
                    <h2 className="text-xl font-bold text-gray-900 mb-4 line-clamp-2 group-hover:text-blue-600 transition-colors">
                      {post.title}
                    </h2>
                    
                    <p className="text-gray-600 text-sm mb-6 line-clamp-3 leading-relaxed">
                      {post.excerpt}
                    </p>
                    
                    <div className="flex items-center justify-between text-sm text-gray-500 mb-6">
                      <div className="flex items-center gap-2">
                        <User className="w-4 h-4" />
                        <span>{post.author}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Calendar className="w-4 h-4" />
                        <span>{formatDate(post.date)}</span>
                      </div>
                    </div>
                    
                    <Link 
                      href={`/blog/${post.slug}`}
                      className={`inline-flex items-center gap-2 font-medium px-6 py-3 rounded-xl transition-all transform hover:scale-105 shadow-lg ${
                        post.category === 'Tools' 
                          ? 'bg-gradient-to-r from-purple-600 to-pink-600 hover:from-purple-700 hover:to-pink-700 text-white'
                          : post.category === 'Strategy'
                          ? 'bg-gradient-to-r from-green-600 to-emerald-600 hover:from-green-700 hover:to-emerald-700 text-white'
                          : 'bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-700 hover:to-purple-700 text-white'
                      }`}
                    >
                      {post.category === 'Tools' ? 'Read Guide & Try Tool' : 'Read Full Guide'}
                      <ArrowRight className="w-4 h-4" />
                    </Link>
                  </div>
                </article>
              ))}
            </div>
          </div>
        )}

        {/* Regular Articles */}
        {regularPosts.length > 0 && (
          <div className="mb-16">
            <h2 className="text-2xl font-bold text-gray-900 mb-8">More Articles</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {regularPosts.map((post) => (
                <article key={post.id} className="bg-white rounded-xl shadow-md hover:shadow-lg transition-all duration-300 overflow-hidden border border-gray-100 group">
                  <div className="p-6">
                    <div className="flex items-center justify-between mb-4">
                      <span className={`px-3 py-1 text-xs font-medium rounded-full ${
                        post.category === 'Tools' ? 'bg-purple-100 text-purple-700' :
                        post.category === 'Marketing' ? 'bg-blue-100 text-blue-700' :
                        post.category === 'Strategy' ? 'bg-green-100 text-green-700' :
                        'bg-orange-100 text-orange-700'
                      }`}>
                        {post.category}
                      </span>
                      <span className="text-gray-400 text-xs">{post.views} views</span>
                    </div>
                    
                    <h3 className="text-lg font-bold text-gray-900 mb-3 line-clamp-2 group-hover:text-blue-600 transition-colors">
                      {post.title}
                    </h3>
                    
                    <p className="text-gray-600 text-sm mb-4 line-clamp-2">
                      {post.excerpt}
                    </p>
                    
                    <div className="flex items-center justify-between text-xs text-gray-500 mb-4">
                      <span>{post.author}</span>
                      <span>{post.readTime}</span>
                    </div>
                    
                    <Link 
                      href={`/blog/${post.slug}`}
                      className="inline-flex items-center gap-1 text-blue-600 hover:text-blue-700 font-medium text-sm transition-colors"
                    >
                      Read Article
                      <ArrowRight className="w-3 h-3" />
                    </Link>
                  </div>
                </article>
              ))}
            </div>
          </div>
        )}

        {/* Free Tools Quick Access */}
        <div className="mb-16">
          <h2 className="text-2xl font-bold text-gray-900 mb-8 flex items-center gap-2">
            <Sparkles className="w-6 h-6 text-purple-500" />
            Free Tools - Try Now
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <Link
              href="/tools/instagram-hashtag-generator"
              className="bg-gradient-to-br from-purple-500 to-pink-600 rounded-2xl p-6 text-white hover:shadow-xl transition-all transform hover:scale-105"
            >
              <div className="w-12 h-12 bg-white/20 rounded-xl flex items-center justify-center mb-4">
                <Hash className="w-6 h-6" />
              </div>
              <h3 className="text-xl font-bold mb-2">Hashtag Generator</h3>
              <p className="text-purple-100 text-sm mb-4">Generate perfect Instagram hashtags for Reels, Posts & Stories.</p>
              <span className="inline-flex items-center gap-1 text-sm font-medium">
                Try Free <ArrowRight className="w-4 h-4" />
              </span>
            </Link>
            
            <Link 
              href="/creators"
              className="bg-gradient-to-br from-pink-500 to-rose-600 rounded-2xl p-6 text-white hover:shadow-xl transition-all transform hover:scale-105"
            >
              <div className="w-12 h-12 bg-white/20 rounded-xl flex items-center justify-center mb-4">
                <Users className="w-6 h-6" />
              </div>
              <h3 className="text-xl font-bold mb-2">Find Creators</h3>
              <p className="text-pink-100 text-sm mb-4">Browse tech creators by platform and country, then message them for free.</p>
              <span className="inline-flex items-center gap-1 text-sm font-medium">
                Browse Free <ArrowRight className="w-4 h-4" />
              </span>
            </Link>
          </div>
        </div>

        {/* Coming Soon Section */}
        <div className="mb-16">
          <h2 className="text-2xl font-bold text-gray-900 mb-8">More Articles Coming Soon</h2>
          <div className="bg-white/80 backdrop-blur-sm rounded-2xl p-8 border border-white/50 text-center">
            <div className="max-w-2xl mx-auto">
              <div className="w-16 h-16 bg-blue-100 rounded-full flex items-center justify-center mx-auto mb-4">
                <TrendingUp className="w-8 h-8 text-blue-600" />
              </div>
              <h3 className="text-xl font-bold text-gray-900 mb-3">We're Working on More Content!</h3>
              <p className="text-gray-600 mb-6">
                Our team is creating in-depth guides on topics like influencer pricing benchmarks, platform comparisons, ROI optimization, Instagram Bio Generator, and niche-specific influencer lists. Subscribe to stay updated!
              </p>
              <div className="flex flex-col sm:flex-row gap-4 justify-center">
                <Link 
                  href="/contact"
                  className="inline-flex items-center justify-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-6 py-3 rounded-lg font-medium transition-colors"
                >
                  Request a Topic
                  <ArrowRight className="w-4 h-4" />
                </Link>
              </div>
            </div>
          </div>
        </div>
        
        {/* CTA Section */}
        <div className="text-center bg-white/90 backdrop-blur-md rounded-2xl shadow-xl p-12 border border-white/50">
          <div className="max-w-3xl mx-auto">
            <h3 className="text-3xl font-bold text-gray-900 mb-4">
              Ready to Find Your Perfect Influencer?
            </h3>
            <p className="text-gray-600 mb-8 text-lg leading-relaxed">
              Stop reading about influencer marketing and start doing it. Use our AI-powered search to discover Pakistani influencers who match your brand perfectly.
            </p>
            
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-8">
              <div className="text-center">
                <div className="w-12 h-12 bg-blue-100 rounded-xl flex items-center justify-center mx-auto mb-3">
                  <span className="text-blue-600 font-bold">1</span>
                </div>
                <p className="text-sm font-medium text-gray-900">Search Creators</p>
              </div>
              <div className="text-center">
                <div className="w-12 h-12 bg-purple-100 rounded-xl flex items-center justify-center mx-auto mb-3">
                  <span className="text-purple-600 font-bold">2</span>
                </div>
                <p className="text-sm font-medium text-gray-900">Filter by Engagement & Location</p>
              </div>
              <div className="text-center">
                <div className="w-12 h-12 bg-green-100 rounded-xl flex items-center justify-center mx-auto mb-3">
                  <span className="text-green-600 font-bold">3</span>
                </div>
                <p className="text-sm font-medium text-gray-900">Connect & Launch Campaigns</p>
              </div>
            </div>
            
            <div className="flex flex-col sm:flex-row gap-4 justify-center">
              <Link 
                href="/creators"
                className="inline-flex items-center justify-center gap-2 bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-700 hover:to-purple-700 text-white px-8 py-4 rounded-xl font-semibold shadow-lg hover:shadow-xl transition-all transform hover:scale-105"
              >
                Start Searching Now
                <ArrowRight className="w-5 h-5" />
              </Link>
              <Link
                href="/signup"
                className="inline-flex items-center justify-center gap-2 bg-white hover:bg-gray-50 text-gray-900 px-8 py-4 rounded-xl font-semibold border-2 border-gray-200 hover:border-gray-300 transition-all"
              >
                Get Started Free
              </Link>
            </div>
            
            <p className="text-sm text-gray-500 mt-4">
              Free account • No credit card required • Get results in 30 seconds
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}