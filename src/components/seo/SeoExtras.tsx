import Link from 'next/link'
import { loadSeoOverride } from '@/lib/seo/overrides'
import { isInternalPath } from '@/lib/seo/values'

// An approved Tier 1 FAQ and / or "Related guides" block (seo_overrides),
// rendered at the end of a blog post. Nothing when there is none. Server
// component; plain text only (no HTML from the database), and links are
// same-site paths (checked again here). FAQ structured data is a Tier 2
// change, so this block adds none.
export default async function SeoExtras({ path }: { path: string }) {
  const o = await loadSeoOverride(path)
  const faq = (o?.faq ?? []).filter((f) => f && typeof f.q === 'string' && typeof f.a === 'string')
  const links = (o?.internal_links ?? []).filter((l) => l && typeof l.href === 'string' && isInternalPath(l.href) && typeof l.label === 'string')
  if (faq.length === 0 && links.length === 0) {return null}

  return (
    <div className="mt-12 space-y-10">
      {faq.length > 0 && (
        <section>
          <h2 className="mb-6 text-2xl font-bold text-gray-900">Common questions</h2>
          <div className="space-y-5">
            {faq.map((f) => (
              <div key={f.q}>
                <h3 className="mb-1 text-lg font-semibold text-gray-900">{f.q}</h3>
                <p className="leading-relaxed text-gray-700">{f.a}</p>
              </div>
            ))}
          </div>
        </section>
      )}
      {links.length > 0 && (
        <section>
          <h2 className="mb-4 text-2xl font-bold text-gray-900">Related guides</h2>
          <ul className="list-disc space-y-2 pl-6">
            {links.map((l) => (
              <li key={l.href}>
                <Link href={l.href} className="font-medium text-blue-600 hover:text-blue-700">{l.label}</Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
