'use client'

import { inputClass } from '@/components/admin/outreach/ui'
import { REPAIR_LOG_MAX, repairLogLines, type RepairLogEntry } from '@/lib/seo/seed-repair'
import { isSeedRuleChange } from '@/lib/seo/approval-rules'

type Payload = Record<string, unknown>

interface EvidenceRow {
  query?: string
  page?: string
  clicks?: number
  impressions?: number
  ctr?: number
  position?: number
}

const isObj = (v: unknown): v is Payload => !!v && typeof v === 'object' && !Array.isArray(v)

function ValueView({ kind, value }: { kind: string; value: unknown }) {
  const v = isObj(value) ? value : {}
  if (kind === 'faq') {
    const list = Array.isArray(v.faq) ? (v.faq as { q?: string; a?: string }[]) : []
    if (!list.length) {return <p className="text-sm text-slate-500">No FAQ</p>}
    return (
      <ul className="space-y-2 text-sm">
        {list.map((f, i) => <li key={i}><p className="font-medium text-slate-200">{f.q}</p><p className="text-slate-400">{f.a}</p></li>)}
      </ul>
    )
  }
  if (kind === 'internal_links') {
    const list = Array.isArray(v.internal_links) ? (v.internal_links as { href?: string; label?: string }[]) : []
    if (!list.length) {return <p className="text-sm text-slate-500">No links</p>}
    return <ul className="space-y-1 text-sm">{list.map((l, i) => <li key={i} className="text-slate-200">{l.label} <span className="font-mono text-xs text-slate-500">{l.href}</span></li>)}</ul>
  }
  const text = typeof v[kind] === 'string' ? (v[kind] as string) : ''
  return text ? <p className="text-sm text-slate-200">{text} <span className="text-xs text-slate-500">({text.length})</span></p> : <p className="text-sm text-slate-500">(as in code)</p>
}

// The new value of a Tier 1 change, editable before Edit & approve.
function AfterEditor({ kind, after, onChange }: { kind: string; after: Payload; onChange: (a: Payload) => void }) {
  if (kind === 'title' || kind === 'description') {
    const value = typeof after[kind] === 'string' ? (after[kind] as string) : ''
    return (
      <div>
        <textarea value={value} onChange={(e) => onChange({ [kind]: e.target.value })} rows={kind === 'title' ? 2 : 3} className={inputClass} />
        <p className="mt-1 text-xs text-slate-500">{value.length} characters ({kind === 'title' ? 'max 70' : '50 to 160'})</p>
      </div>
    )
  }
  if (kind === 'faq') {
    const list = Array.isArray(after.faq) ? (after.faq as { q: string; a: string }[]) : []
    const set = (i: number, k: 'q' | 'a', val: string) => onChange({ faq: list.map((f, j) => (j === i ? { ...f, [k]: val } : f)) })
    return (
      <div className="space-y-3">
        {list.map((f, i) => (
          <div key={i} className="space-y-1">
            <input value={f.q} onChange={(e) => set(i, 'q', e.target.value)} className={inputClass} aria-label={`Question ${i + 1}`} />
            <textarea value={f.a} onChange={(e) => set(i, 'a', e.target.value)} rows={3} className={inputClass} aria-label={`Answer ${i + 1}`} />
          </div>
        ))}
      </div>
    )
  }
  const list = Array.isArray(after.internal_links) ? (after.internal_links as { href: string; label: string }[]) : []
  const set = (i: number, k: 'href' | 'label', val: string) => onChange({ internal_links: list.map((l, j) => (j === i ? { ...l, [k]: val } : l)) })
  return (
    <div className="space-y-2">
      {list.map((l, i) => (
        <div key={i} className="grid gap-2 md:grid-cols-2">
          <input value={l.label} onChange={(e) => set(i, 'label', e.target.value)} className={inputClass} aria-label={`Link ${i + 1} text`} />
          <input value={l.href} onChange={(e) => set(i, 'href', e.target.value)} className={inputClass} aria-label={`Link ${i + 1} path`} />
        </div>
      ))}
    </div>
  )
}

function Evidence({ evidence }: { evidence: unknown }) {
  const e = isObj(evidence) ? evidence : {}
  const rows = Array.isArray(e.rows) ? (e.rows as EvidenceRow[]).slice(0, 15) : []
  if (!rows.length && typeof e.summary !== 'string') {return null}
  return (
    <div>
      <p className="mb-1 text-xs uppercase tracking-wide text-slate-500">Search Console evidence{typeof e.window === 'string' ? ` (${e.window})` : ''}</p>
      {typeof e.summary === 'string' && <p className="mb-2 text-sm text-slate-300">{e.summary}</p>}
      {rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-slate-500">
              <tr><th className="py-1 pr-3">Query</th><th className="py-1 pr-3">Page</th><th className="py-1 pr-3 text-right">Clicks</th><th className="py-1 pr-3 text-right">Impr.</th><th className="py-1 pr-3 text-right">CTR</th><th className="py-1 text-right">Pos.</th></tr>
            </thead>
            <tbody className="text-slate-300">
              {rows.map((r, i) => (
                <tr key={i} className="border-t border-slate-800">
                  <td className="py-1 pr-3">{r.query}</td>
                  <td className="py-1 pr-3 font-mono">{r.page}</td>
                  <td className="py-1 pr-3 text-right">{r.clicks ?? 0}</td>
                  <td className="py-1 pr-3 text-right">{r.impressions ?? 0}</td>
                  <td className="py-1 pr-3 text-right">{typeof r.ctr === 'number' ? `${(r.ctr * 100).toFixed(1)}%` : ''}</td>
                  <td className="py-1 text-right">{typeof r.position === 'number' ? r.position.toFixed(1) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

/** The SEO part of an approval card: before / after, evidence, and what approving does. */
export function SeoApprovalDetails({ type, payload, pending, onChange }: {
  type: string
  payload: Payload
  pending: boolean
  onChange: (p: Payload) => void
}) {
  if (isSeedRuleChange({ type, payload })) {
    const repairs = Array.isArray(payload.repair_log) ? repairLogLines(payload.repair_log as RepairLogEntry[]).slice(0, REPAIR_LOG_MAX) : []
    return (
      <div className="space-y-2 text-sm text-slate-300">
        <p>Approving makes seed version {String(payload.version ?? '?')} the active seed and re-syncs competitors and keywords. The diff against the active seed is below.</p>
        {repairs.length > 0 && (
          <div data-testid="seed-repairs" className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-2">
            <p className="text-xs uppercase tracking-wide text-amber-300">Repairs made before proposing ({repairs.length})</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">{repairs.map((r, i) => <li key={i} className="break-all">{r}</li>)}</ul>
          </div>
        )}
      </div>
    )
  }
  if (type === 'blog_draft') {
    const facts = Array.isArray(payload.facts) ? (payload.facts as { fact?: string; source?: string }[]).slice(0, 20) : []
    const links = Array.isArray(payload.internal_links) ? (payload.internal_links as { href?: string; label?: string }[]).slice(0, 20) : []
    const id = typeof payload.post_id === 'string' ? payload.post_id : ''
    return (
      <div className="space-y-3 text-sm text-slate-300">
        <p>
          {payload.salvaged ? 'An old draft salvaged from quarantine: check every number against a source. ' : ''}
          Approving marks this draft version reviewed. Nothing is published: a super admin publishes it on{' '}
          <a href={`/admin/seo/drafts${id ? `#${encodeURIComponent(id)}` : ''}`} className="underline">SEO, Drafts</a>. Redo sends it back to the writer with your note; Reject archives it.
        </p>
        <dl className="grid gap-1 text-xs md:grid-cols-[8rem_1fr]">
          <dt className="text-slate-500">Page</dt><dd className="font-mono">/blog/{String(payload.slug ?? '')}</dd>
          <dt className="text-slate-500">Title</dt><dd>{String(payload.title ?? '')}</dd>
          {typeof payload.meta_title === 'string' && <><dt className="text-slate-500">Meta title</dt><dd>{payload.meta_title} ({payload.meta_title.length})</dd></>}
          <dt className="text-slate-500">Description</dt><dd>{String(payload.description ?? '')} ({String(payload.description ?? '').length})</dd>
          {typeof payload.keyword === 'string' && <><dt className="text-slate-500">Keyword</dt><dd>{payload.keyword}</dd></>}
          {typeof payload.version === 'number' && <><dt className="text-slate-500">Version</dt><dd>{payload.version}</dd></>}
        </dl>
        {facts.length > 0 && (
          <div>
            <p className="text-xs uppercase tracking-wide text-slate-500">Facts from the approved brief</p>
            <ul className="list-disc pl-5">{facts.map((f, i) => <li key={i}>{f.fact} <span className="text-slate-500">({f.source})</span></li>)}</ul>
          </div>
        )}
        {links.length > 0 && (
          <div>
            <p className="text-xs uppercase tracking-wide text-slate-500">Internal links</p>
            <ul>{links.map((l, i) => <li key={i}>{l.label} <span className="font-mono text-xs text-slate-500">{l.href}</span></li>)}</ul>
          </div>
        )}
      </div>
    )
  }
  if (type === 'brief') {
    return <p className="text-sm text-slate-300">Approving lets the writing task draft this post. The draft comes back as pending review; nothing publishes until you press Publish.</p>
  }
  const tier = Number(payload.tier)
  const kind = String(payload.kind ?? '')
  if (type === 'report' || tier === 0) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-slate-300">
          {kind === 'measurement' ? 'Monthly results of approved changes.' : 'Weekly SEO report.'} Read-only: approving marks it read, nothing changes on the site. The full report, Notes included, is below.
        </p>
        <Evidence evidence={payload.evidence} />
      </div>
    )
  }
  if (type === 'seo_proposal' && tier === 1) {
    const after = isObj(payload.after) ? payload.after : {}
    return (
      <div className="space-y-3">
        <p className="text-sm text-slate-300">Page <span className="font-mono">{String(payload.path ?? '')}</span> · {kind.replace('_', ' ')}</p>
        <div className="grid gap-3 md:grid-cols-2">
          <div className="rounded-lg border border-slate-800 p-3">
            <p className="mb-1 text-xs uppercase tracking-wide text-slate-500">Now</p>
            <ValueView kind={kind} value={payload.before} />
          </div>
          <div className="rounded-lg border border-emerald-500/30 p-3">
            <p className="mb-1 text-xs uppercase tracking-wide text-emerald-400">After approval{pending ? ' (edit in place)' : ''}</p>
            {pending ? <AfterEditor kind={kind} after={after} onChange={(a) => onChange({ ...payload, after: a })} /> : <ValueView kind={kind} value={after} />}
          </div>
        </div>
        <Evidence evidence={payload.evidence} />
        <p className="text-xs text-slate-500">At most 5 Tier 1 changes a week, and no page changes twice within 28 days. Roll back from SEO, Changes.</p>
      </div>
    )
  }
  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-300">
        {tier === 4 ? 'A task for you.' : `A Tier ${tier} change. Nothing is applied automatically: approving accepts the task, and you make the change in code.`}
      </p>
      <Evidence evidence={payload.evidence} />
    </div>
  )
}
