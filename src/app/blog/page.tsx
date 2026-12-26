import BlogIndex, { type BlogPost } from './BlogIndex'
import { listPublishedPosts } from '@/lib/seo/posts'
import { staticBlogSlugs } from '@/lib/seo/static-pages'

// The blog index: the TSX posts listed in BlogIndex.tsx, with published
// database posts (SEO, Drafts) in front. Metadata comes from layout.tsx.
// Publishing a post calls revalidatePath('/blog').
export const revalidate = 86400

export default async function BlogPage() {
  const tsx = new Set(staticBlogSlugs())
  const now = Date.now()
  const extra: BlogPost[] = (await listPublishedPosts())
    .filter((p) => !tsx.has(p.slug))
    .map((p) => ({
      id: `db-${p.id}`,
      title: p.title,
      excerpt: p.excerpt ?? p.description,
      date: p.published_at.slice(0, 10),
      author: p.author,
      category: p.category ?? 'Guide',
      readTime: `${p.read_minutes} min read`,
      slug: p.slug,
      featured: true,
      isNew: now - Date.parse(p.published_at) < 14 * 86_400_000,
    }))
  return <BlogIndex extraPosts={extra} />
}
