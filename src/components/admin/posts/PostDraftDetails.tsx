'use client'

import { useState } from 'react'
import { AlertTriangle, Check, Copy, ExternalLink } from 'lucide-react'
import { buttonClass, ghostButtonClass, inputClass } from '@/components/admin/outreach/ui'
import { CHANNEL_LABELS, checkPostText, isLinkedInPostUrl, isPostChannel, wordCount, type PostTrack } from '@/lib/posts/rules'

export interface PostState { status: string; posted_url: string | null; version: number; approval_id: string | null }

/** "Mon 4 Jan, 18:00 PKT" from an ISO time. */
export function pktTime(iso: string | null | undefined): string {
  if (!iso) {return ''}
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) {return ''}
  const day = d.toLocaleDateString('en-GB', { timeZone: 'Asia/Karachi', weekday: 'short', day: 'numeric', month: 'short' })
  const time = d.toLocaleTimeString('en-GB', { timeZone: 'Asia/Karachi', hour: '2-digit', minute: '2-digit' })
  return `${day}, ${time} PKT`
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

export function CopyTextButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      onClick={() => void copyToClipboard(text).then((ok) => { if (ok) {setCopied(true); setTimeout(() => setCopied(false), 1500)} })}
      className={ghostButtonClass}
    >
      {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />} {copied ? 'Copied' : 'Copy text'}
    </button>
  )
}

/** Mark an approved post posted, with its LinkedIn link. */
export function MarkPostedForm({ postId, onDone }: { postId: string; onDone: (url: string) => void }) {
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ok = isLinkedInPostUrl(url)
  const submit = async () => {
    setBusy(true)
    setError(null)
    const res = await fetch(`/api/admin/posts/drafts/${encodeURIComponent(postId)}/posted`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: url.trim() }),
    })
    const body = (await res.json().catch(() => ({}))) as { error?: string }
    setBusy(false)
    if (!res.ok) {setError(body.error ?? 'Saving failed'); return}
    onDone(url.trim())
  }
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap gap-2">
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://www.linkedin.com/posts/..." className={`${inputClass} min-w-[16rem] flex-1`} aria-label="LinkedIn post URL" />
        <button disabled={busy || !ok} onClick={() => void submit()} className={buttonClass}>Mark posted</button>
      </div>
      {url && !ok && <p className="text-xs text-amber-300">Paste the post link from LinkedIn (https://www.linkedin.com/posts/... or /feed/update/...).</p>}
      {error && <p className="text-xs text-red-300">{error}</p>}
    </div>
  )
}

/**
 * The post part of a post_draft card in Approvals: when to post, the
 * writing checks on the text as it is now (names are checked by the server
 * on approval), the facts it used, and after approval Copy text and Mark
 * posted. Nothing is posted by the app.
 */
export function PostDraftDetails({ item, text, pending, post }: {
  item: { id: string; status: string; context: Record<string, unknown> | null; payload: Record<string, unknown> | null }
  text: string
  pending: boolean
  post: PostState | null | undefined
}) {
  const ctx = item.context ?? {}
  const channel = isPostChannel(ctx.channel) ? ctx.channel : null
  const track: PostTrack = ctx.track === 'product_hunt' ? 'product_hunt' : 'regular'
  const facts = Array.isArray(item.payload?.fact_refs) ? (item.payload.fact_refs as { id?: string; text?: string }[]) : []
  const problems = channel ? checkPostText(text, channel, track).problems : ['Unknown channel']
  const [postedUrl, setPostedUrl] = useState<string | null>(post?.posted_url ?? null)
  const approved = item.status === 'approved' || item.status === 'edited'
  const current = !post || post.approval_id === item.id

  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-300">
        {channel ? CHANNEL_LABELS[channel] : 'Unknown channel'} · suggested {pktTime(String(ctx.suggested_at ?? ''))}
        {track === 'product_hunt' && <span className="ml-2 rounded bg-orange-500/10 px-1.5 py-0.5 text-xs text-orange-300">Product Hunt</span>}
        <span className="ml-2 text-xs text-slate-500">{wordCount(text)} words</span>
      </p>

      {pending && (problems.length ? (
        <ul className="space-y-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          {problems.map((p) => <li key={p} className="flex gap-1"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {p}</li>)}
        </ul>
      ) : <p className="flex items-center gap-1 text-xs text-emerald-300"><Check className="h-3.5 w-3.5" /> Passes the writing and pricing checks. Names are checked when you approve.</p>)}

      <div>
        <p className="mb-1 text-xs uppercase tracking-wide text-slate-500">Facts it used</p>
        {facts.length ? (
          <ul className="space-y-1 text-sm text-slate-300">
            {facts.map((f, i) => <li key={f.id ?? i}><span className="font-mono text-xs text-slate-500">{f.id}</span> {f.text}</li>)}
          </ul>
        ) : <p className="text-sm text-slate-500">None listed.</p>}
      </div>

      {approved && (
        <div className="space-y-2 rounded-lg border border-slate-800 p-3">
          {!current ? (
            <p className="text-sm text-slate-400">A newer version of this post exists. Use the newer one.</p>
          ) : postedUrl || post?.status === 'posted' ? (
            <p className="flex items-center gap-2 text-sm text-emerald-300">
              <Check className="h-4 w-4" /> Posted
              {postedUrl && <a href={postedUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-violet-300 hover:underline">view <ExternalLink className="h-3.5 w-3.5" /></a>}
            </p>
          ) : (
            <>
              <p className="text-xs text-slate-400">Copy the text, post it on LinkedIn, then paste the post link here.</p>
              <div className="flex flex-wrap items-start gap-2">
                <CopyTextButton text={text} />
              </div>
              {typeof item.payload?.post_draft_id === 'string' && <MarkPostedForm postId={item.payload.post_draft_id} onDone={setPostedUrl} />}
            </>
          )}
        </div>
      )}
    </div>
  )
}
