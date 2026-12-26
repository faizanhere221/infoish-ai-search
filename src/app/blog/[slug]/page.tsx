import Header from '@/components/header'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft, Calendar, Clock, User } from 'lucide-react'
import type { Metadata } from 'next'
import BlogBlocks from '@/components/blog/BlogBlocks'
import SeoExtras from '@/components/seo/SeoExtras'
import { readMinutes } from '@/lib/seo/blocks'
import { withSeoOverrides } from '@/lib/seo/overrides'
import { loadPublishedPost } from '@/lib/seo/posts'
import { formatDate } from '@/lib/format-date'

// Blog posts from the database (blog_posts), published by Faizan from
// SEO, Drafts. The TSX posts under src/app/blog/<slug>/ are static routes
// and always win over this one. ISR: built on first visit, refreshed by
// revalidatePath on publish or edit.
export const revalidate = 86400
export const dynamicParams = true

export function generateStaticParams() {
  return []
}

const SITE = 'https://infoishai.com'

export async function generateMetadata({ params }: { params: { slug: string } }): Promise<Metadata> {
  const post = await loadPublishedPost(params.slug)
  if (!post) {return { title: 'Post not found', robots: { index: false, follow: false } }}
  const url = `${SITE}/blog/${post.slug}`
  const title = post.meta_title ?? post.title
  const base: Metadata = {
    title,
    description: post.description,
    openGraph: {
      title, description: post.description, type: 'article', url,
      publishedTime: post.published_at, modifiedTime: post.updated_at, authors: [post.author],
      images: [{ url: `${SITE}/og-image.jpg`, width: 1200, height: 630, alt: 'Infoishai Blog' }],
    },
    twitter: { card: 'summary_large_image', title, description: post.description, images: [`${SITE}/twitter-image.jpg`] },
    alternates: { canonical: url },
  }
  return withSeoOverrides(`/blog/${post.slug}`, base)
}

export default async function DatabaseBlogPost({ params }: { params: { slug: string } }) {
  const post = await loadPublishedPost(params.slug)
  if (!post) {notFound()}
  const url = `${SITE}/blog/${post.slug}`
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    headline: post.title,
    description: post.description,
    image: `${SITE}/og-image.jpg`,
    datePublished: post.published_at,
    dateModified: post.updated_at,
    author: { '@type': 'Organization', name: post.author },
    publisher: { '@type': 'Organization', name: 'Infoishai', logo: { '@type': 'ImageObject', url: `${SITE}/logo.png` } },
    mainEntityOfPage: { '@type': 'WebPage', '@id': url },
  }
  const updated = post.updated_at.slice(0, 10) !== post.published_at.slice(0, 10)

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-blue-50 to-indigo-100">
      <script
        type="application/ld+json"
        // Our own data, JSON-encoded; "<" escaped so no text can close the tag.
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, '\\u003c') }}
      />
      <Header />
      <article className="mx-auto max-w-4xl px-4 py-12">
        <Link href="/blog" className="mb-8 inline-flex items-center gap-2 font-medium text-blue-600 transition-colors hover:text-blue-700">
          <ArrowLeft className="h-4 w-4" />
          Back to Blog
        </Link>
        <header className="mb-12">
          {post.category && (
            <div className="mb-6 flex items-center gap-4">
              <span className="rounded-full bg-blue-100 px-3 py-1 text-sm font-medium text-blue-700">{post.category}</span>
            </div>
          )}
          <h1 className="mb-6 text-4xl font-bold leading-tight text-gray-900 sm:text-5xl">{post.title}</h1>
          <p className="mb-8 text-xl leading-relaxed text-gray-600">{post.excerpt ?? post.description}</p>
          <div className="flex flex-wrap items-center gap-6 text-sm text-gray-500">
            <div className="flex items-center gap-2"><User className="h-4 w-4" /><span>{post.author}</span></div>
            <div className="flex items-center gap-2">
              <Calendar className="h-4 w-4" />
              <span>{formatDate(post.published_at)}{updated ? ` · Updated ${formatDate(post.updated_at)}` : ''}</span>
            </div>
            <div className="flex items-center gap-2"><Clock className="h-4 w-4" /><span>{readMinutes(post.body)} min read</span></div>
          </div>
        </header>
        <BlogBlocks blocks={post.body} />
        <SeoExtras path={`/blog/${post.slug}`} />
      </article>
    </div>
  )
}
