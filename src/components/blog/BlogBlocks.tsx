import Link from 'next/link'
import { inlineTokens, type Block } from '@/lib/seo/blocks'

// Renders a database blog post (blog_posts.body). Every block becomes React
// elements; no HTML string is ever injected.

function Inline({ text }: { text: string }) {
  return (
    <>
      {inlineTokens(text).map((tok, i) => {
        if (tok.t === 'bold') {return <strong key={i} className="font-semibold text-gray-900">{tok.v}</strong>}
        if (tok.t === 'link') {
          return tok.href.startsWith('/')
            ? <Link key={i} href={tok.href} className="font-semibold text-blue-600 hover:text-blue-700">{tok.v}</Link>
            : <a key={i} href={tok.href} target="_blank" rel="noopener noreferrer" className="font-semibold text-blue-600 hover:text-blue-700">{tok.v}</a>
        }
        return <span key={i}>{tok.v}</span>
      })}
    </>
  )
}

export default function BlogBlocks({ blocks }: { blocks: Block[] }) {
  return (
    <div className="space-y-6">
      {blocks.map((b, i) => {
        switch (b.type) {
          case 'h2':
            return <h2 key={i} className="pt-6 text-3xl font-bold text-gray-900"><Inline text={b.text} /></h2>
          case 'h3':
            return <h3 key={i} className="pt-2 text-2xl font-bold text-gray-900"><Inline text={b.text} /></h3>
          case 'p':
            return <p key={i} className="text-lg leading-relaxed text-gray-700"><Inline text={b.text} /></p>
          case 'ul':
            return (
              <ul key={i} className="list-disc space-y-2 pl-6 text-lg text-gray-700">
                {b.items.map((it, j) => <li key={j}><Inline text={it} /></li>)}
              </ul>
            )
          case 'ol':
            return (
              <ol key={i} className="list-decimal space-y-2 pl-6 text-lg text-gray-700">
                {b.items.map((it, j) => <li key={j}><Inline text={it} /></li>)}
              </ol>
            )
          case 'quote':
            return (
              <blockquote key={i} className="border-l-4 border-blue-300 bg-white/60 py-3 pl-5 text-lg italic text-gray-700">
                <Inline text={b.text} />
                {b.cite && <footer className="mt-2 text-sm not-italic text-gray-500">{b.cite}</footer>}
              </blockquote>
            )
          case 'callout':
            return <div key={i} className="rounded-xl border border-blue-200 bg-blue-50 p-5 text-lg text-blue-900"><Inline text={b.text} /></div>
          case 'table':
            return (
              <div key={i} className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
                <table className="min-w-full text-left text-sm">
                  <thead className="bg-gray-50">
                    <tr>{b.head.map((h, j) => <th key={j} className="px-4 py-3 font-semibold text-gray-900"><Inline text={h} /></th>)}</tr>
                  </thead>
                  <tbody>
                    {b.rows.map((r, j) => (
                      <tr key={j} className="border-t border-gray-100">
                        {r.map((c, k) => <td key={k} className="px-4 py-3 text-gray-700"><Inline text={c} /></td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          case 'faq':
            return (
              <div key={i} className="space-y-4">
                {b.items.map((it, j) => (
                  <div key={j} className="rounded-xl border border-gray-200 bg-white p-5">
                    <h3 className="mb-2 text-lg font-semibold text-gray-900">{it.q}</h3>
                    <p className="text-gray-700"><Inline text={it.a} /></p>
                  </div>
                ))}
              </div>
            )
          default:
            return null
        }
      })}
    </div>
  )
}
