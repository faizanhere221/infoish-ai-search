import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { blockSchema, readMinutes, type Block } from './blocks'

// Published database blog posts (blog_posts), for /blog/[slug], the blog
// index and the sitemap. Before the SEO migration runs (no table) every
// reader gets nothing, never an error page.

export interface PublishedPost {
  id: string
  slug: string
  title: string
  meta_title: string | null
  description: string
  excerpt: string | null
  category: string | null
  author: string
  body: Block[]
  published_at: string
  updated_at: string
}

const MISSING_TABLE = new Set(['42P01', 'PGRST205'])

/** Valid blocks only: a block an older schema can't read is left out, not the whole post. */
function blocks(raw: unknown): Block[] {
  if (!Array.isArray(raw)) {return []}
  return raw.flatMap((b) => {
    const p = blockSchema.safeParse(b)
    return p.success ? [p.data] : []
  })
}

export async function loadPublishedPost(slug: string): Promise<PublishedPost | null> {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug.length > 200) {return null}
  try {
    const { data, error } = await createServerSupabase().from('blog_posts')
      .select('id, slug, title, meta_title, description, excerpt, category, author, body, published_at, updated_at')
      .eq('slug', slug).eq('status', 'published').maybeSingle()
    if (error) {
      if (!MISSING_TABLE.has(error.code)) {captureError(error, { where: 'loadPublishedPost', slug })}
      return null
    }
    return data ? { ...data, body: blocks(data.body) } as PublishedPost : null
  } catch (err) {
    captureError(err, { where: 'loadPublishedPost', slug })
    return null
  }
}

export type PostSummary = Omit<PublishedPost, 'body'> & { read_minutes: number }

export async function listPublishedPosts(): Promise<PostSummary[]> {
  try {
    const { data, error } = await createServerSupabase().from('blog_posts')
      .select('id, slug, title, meta_title, description, excerpt, category, author, body, published_at, updated_at')
      .eq('status', 'published').order('published_at', { ascending: false }).limit(1000)
    if (error) {
      if (!MISSING_TABLE.has(error.code)) {captureError(error, { where: 'listPublishedPosts' })}
      return []
    }
    return (data ?? []).map(({ body, ...p }) => ({ ...p, read_minutes: readMinutes(blocks(body)) })) as PostSummary[]
  } catch (err) {
    captureError(err, { where: 'listPublishedPosts' })
    return []
  }
}
