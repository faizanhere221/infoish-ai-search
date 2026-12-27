import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { BLOG_CUTOVER_KEY, blogMigrationStatus, parseCutover } from '@/lib/seo/blog-migration'
import { loadInventory } from '@/lib/seo/inventory-server'
import { SEO_SCHEMA, seoSchemaVersion } from '@/lib/seo/server'

type Supabase = ReturnType<typeof createServerSupabase>

// Server side of the blog migration (rules in src/lib/seo/blog-migration.ts,
// supabase/seo_blog_migration_migration.sql, schema 13).

export async function loadCutover(supabase: Supabase): Promise<string | null> {
  const { data, error } = await supabase.from('outreach_settings').select('value').eq('key', BLOG_CUTOVER_KEY).maybeSingle()
  if (error) {throw error}
  return parseCutover(data?.value)
}

export async function loadBlogMigration(supabase: Supabase, now: Date = new Date()) {
  const [cutover, rows, quarantined, salvaged] = await Promise.all([
    loadCutover(supabase),
    loadInventory(supabase),
    supabase.from('blog_posts').select('id', { count: 'exact', head: true }).eq('status', 'quarantined'),
    supabase.from('blog_posts').select('id', { count: 'exact', head: true }).gte('salvaged_at', new Date(now.getTime() - 7 * 86_400_000).toISOString()),
  ])
  if (quarantined.error) {throw quarantined.error}
  if (salvaged.error) {throw salvaged.error}
  return { ...blogMigrationStatus(rows, cutover, now), quarantined: quarantined.count ?? 0, salvaged_7d: salvaged.count ?? 0 }
}

interface DraftForItem {
  id: string
  slug: string
  title: string
  description: string
  meta_title?: string | null
  version?: number | null
  brief_id: string | null
  origin?: string | null
}

/**
 * One Approvals item per draft version waiting for review (schema 13). It
 * shows the draft, its brief's facts and links, and the metadata; approving
 * marks it reviewed and publishes nothing. Never fails the save that calls
 * it: an error is reported and the draft stays on SEO, Drafts.
 */
export async function queueBlogDraftItem(supabase: Supabase, post: DraftForItem, opts: { keyId?: string | null; salvaged?: boolean } = {}): Promise<void> {
  try {
    if ((await seoSchemaVersion(supabase)) < SEO_SCHEMA.blogMigration) {return}
    let brief: { title: string; keyword: string; facts: unknown; internal_links: unknown } | null = null
    if (post.brief_id) {
      const { data, error } = await supabase.from('seo_briefs').select('title, keyword, facts, internal_links').eq('id', post.brief_id).maybeSingle()
      if (error) {throw error}
      brief = data
    }
    const { error } = await supabase.from('approvals').insert({
      type: 'blog_draft',
      agent: opts.salvaged ? 'seo' : 'writer',
      priority: 'normal',
      subject: post.title,
      note: opts.salvaged
        ? 'An old draft salvaged from quarantine. Check every fact against a source, then publish it on SEO, Drafts.'
        : 'A blog draft from an approved brief. Approving marks it reviewed; publish it on SEO, Drafts.',
      payload: {
        post_id: post.id, slug: post.slug, title: post.title, description: post.description, meta_title: post.meta_title ?? null,
        version: post.version ?? null, brief_id: post.brief_id, keyword: brief?.keyword ?? null,
        facts: Array.isArray(brief?.facts) ? brief?.facts : [], internal_links: Array.isArray(brief?.internal_links) ? brief?.internal_links : [],
        salvaged: !!opts.salvaged, origin: post.origin ?? null,
      },
      key_id: opts.keyId ?? null,
      dedupe_key: `blog_draft:${post.id}:${post.version ?? 1}`,
    })
    // 23505: this version is queued already (a retry).
    if (error && error.code !== '23505') {throw error}
  } catch (err) {
    captureError(err, { where: 'queueBlogDraftItem', post: post.id })
  }
}

/** Closes the draft's pending Approvals items when it is decided on SEO, Drafts. */
export async function closeBlogDraftItems(supabase: Supabase, postId: string, status: 'approved' | 'rejected' | 'redo', userId: string, note: string): Promise<void> {
  try {
    if ((await seoSchemaVersion(supabase)) < SEO_SCHEMA.blogMigration) {return}
    const now = new Date().toISOString()
    const { error } = await supabase.from('approvals')
      .update({ status, decided_by: userId, decided_at: now, decision_note: note, updated_at: now })
      .eq('type', 'blog_draft').eq('status', 'pending').eq('payload->>post_id', postId)
    if (error) {throw error}
  } catch (err) {
    captureError(err, { where: 'closeBlogDraftItems', post: postId })
  }
}
