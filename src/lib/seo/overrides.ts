import type { Metadata } from 'next'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import type { FaqItem, LinkItem } from '@/lib/seo/values'

// Approved Tier 1 values (seo_overrides) laid over a page's own metadata.
// Every static public page exports generateMetadata() through
// withSeoOverrides(path, baseMetadata); blog posts also render
// <SeoExtras path> for an approved FAQ / internal links block.
// A NULL field, a missing row, the migration not run yet or any read error
// = the page's values in code. Never breaks a page.
// Freshness: pages are ISR; approving or rolling back a change calls
// revalidatePath(path), which also drops this read from the Data Cache.

export interface SeoOverride {
  path: string
  title: string | null
  description: string | null
  faq: FaqItem[] | null
  internal_links: LinkItem[] | null
}

export async function loadSeoOverride(path: string): Promise<SeoOverride | null> {
  try {
    const supabase = createServerSupabase()
    const { data, error } = await supabase.from('seo_overrides')
      .select('path, title, description, faq, internal_links').eq('path', path).maybeSingle()
    // 42P01: the table isn't there yet (migration not run).
    if (error) {
      if (error.code !== '42P01' && error.code !== 'PGRST205') {captureError(error, { step: 'loadSeoOverride', path })}
      return null
    }
    return (data as SeoOverride | null) ?? null
  } catch (err) {
    captureError(err, { step: 'loadSeoOverride', path })
    return null
  }
}

/** The page's metadata with its approved title / description, if any. */
export function applySeoOverride(base: Metadata, o: SeoOverride | null): Metadata {
  if (!o || (!o.title && !o.description)) {return base}
  const og = base.openGraph ?? {}
  const tw = base.twitter ?? {}
  return {
    ...base,
    // absolute: the stored title is the whole title, no "| Infoishai" template added.
    ...(o.title ? { title: { absolute: o.title } } : {}),
    ...(o.description ? { description: o.description } : {}),
    openGraph: { ...og, ...(o.title ? { title: o.title } : {}), ...(o.description ? { description: o.description } : {}) },
    twitter: { ...tw, ...(o.title ? { title: o.title } : {}), ...(o.description ? { description: o.description } : {}) },
  }
}

export async function withSeoOverrides(path: string, base: Metadata): Promise<Metadata> {
  return applySeoOverride(base, await loadSeoOverride(path))
}
