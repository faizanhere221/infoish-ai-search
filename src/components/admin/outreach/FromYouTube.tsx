'use client'

import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { YtShown } from '@/lib/outreach/youtube'
import { readJson } from '@/components/admin/outreach/OutreachContext'

// The raw values the YouTube refresh read for a creator's channel: subscribers,
// the last upload date and the latest 10 videos with views, likes and
// comments exactly as returned. Nothing here is calculated (no averages,
// medians, ratios or scores): YouTube's derived-metrics policy. Figures the
// creator shares (media kit, Studio screenshots) go on the lead form, labelled
// creator-provided, or in the Vetting panel.

const num = (n: number | null | undefined) => (typeof n === 'number' ? n.toLocaleString() : '–')
const day = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString() : '–')

export function FromYouTube({ leadId, shown: given }: { leadId: string; shown?: YtShown | null }) {
  const [shown, setShown] = useState<YtShown | null | undefined>(given)
  useEffect(() => {
    if (given !== undefined) {return}
    let live = true
    void (async () => {
      const res = await fetch(`/api/admin/outreach/leads/creators/${encodeURIComponent(leadId)}`)
      const data = await readJson<{ lead?: { yt_shown?: YtShown | null } }>(res)
      if (live) {setShown(res.ok ? (data.lead?.yt_shown ?? null) : null)}
    })()
    return () => { live = false }
  }, [leadId, given])

  if (shown === undefined) {
    return <p className="flex items-center gap-2 text-xs text-slate-500"><Loader2 className="h-3 w-3 animate-spin" /> Loading YouTube values</p>
  }
  if (!shown) {return null}
  return (
    <div className="rounded-lg border border-slate-800 bg-slate-950/40 p-3 text-sm">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">From YouTube</h3>
        <span className="text-xs text-slate-500">Read {day(shown.fetched_at)}, values as returned</span>
      </div>
      <dl className="mb-2 grid grid-cols-2 gap-2 text-xs">
        <div><dt className="text-slate-500">Subscribers</dt><dd className="text-slate-200">{num(shown.subscribers)}</dd></div>
        <div><dt className="text-slate-500">Last upload</dt><dd className="text-slate-200">{day(shown.last_upload_at)}</dd></div>
      </dl>
      {shown.videos.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="text-slate-500">
              <tr>
                <th className="py-1 text-left font-medium">Video</th>
                <th className="py-1 text-left font-medium">Date</th>
                <th className="py-1 text-right font-medium">Views</th>
                <th className="py-1 text-right font-medium">Likes</th>
                <th className="py-1 text-right font-medium">Comments</th>
              </tr>
            </thead>
            <tbody className="text-slate-300">
              {shown.videos.map((v) => (
                <tr key={v.id} className="border-t border-slate-800">
                  <td className="max-w-[16rem] truncate py-1 pr-2">
                    <a href={`https://www.youtube.com/watch?v=${encodeURIComponent(v.id)}`} target="_blank" rel="noopener noreferrer" className="hover:text-white hover:underline">{v.title || v.id}</a>
                  </td>
                  <td className="whitespace-nowrap py-1 pr-2">{day(v.published_at)}</td>
                  <td className="py-1 text-right">{num(v.views)}</td>
                  <td className="py-1 text-right">{num(v.likes)}</td>
                  <td className="py-1 text-right">{num(v.comments)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
