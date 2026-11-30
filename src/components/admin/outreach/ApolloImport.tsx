'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { Loader2 } from 'lucide-react'
import {
  APOLLO_FIELD_LABELS, APOLLO_FIELDS, APOLLO_IMPORT_LIST_LABELS, APOLLO_IMPORT_LISTS, apolloMapping, emptyApolloReport,
  groupApolloBatches, IMPORT_BATCH_SIZE, IMPORT_MAX_ROWS, mapApolloRow, mergeApolloReports, runBatches, tagPreviewBrands,
  type ApolloField, type ApolloImportList, type ApolloReport, type ApolloRow,
} from '@/lib/outreach/rules'
import { readJson, useOutreach } from '@/components/admin/outreach/OutreachContext'
import { buttonClass, Card, selectClass } from '@/components/admin/outreach/ui'

interface Counts {
  contacts_added: number
  existing_brands: number
  new_brands: number
  duplicates: number
  dnc: number
  errors: number
}

interface Shown {
  report: ApolloReport
  counts: Counts
  // Rows a failed batch left out, with the reason (commit only).
  notImported: { row: number; reason: string }[]
  stoppedReason?: string
}

function countsOf(report: ApolloReport): Counts {
  return {
    contacts_added: [...report.existing, ...report.created].reduce((n, b) => n + Number(b.contacts), 0),
    existing_brands: report.existing.length,
    new_brands: report.created.length,
    duplicates: report.duplicates.length,
    dnc: report.dnc.length,
    errors: report.errors.length,
  }
}

function duplicateText(d: ApolloReport['duplicates'][number]): string {
  if (d.fingerprint) {return `${d.email ?? d.key ?? ''}: Previously contacted, removed from the CRM`}
  return `Duplicate contact ${d.email ?? ''}${d.removed && d.lead_id ? `, previously removed contact of ${d.lead_id}` : d.lead_id ? `, already on ${d.lead_id}` : d.same_as_row ? `, same as row ${d.same_as_row}` : ''}`
}

// Apollo contacts export (Company Name, Website, Employes size, First Name,
// Last Name, Tittle, Email, Linkedin, typos tolerated). Each row becomes a
// contact on the brand it matches (domain, then website, then exact company
// name), filling only empty brand fields; unknown companies become new
// brands on the chosen list. Preview and import both run in
// groupApolloBatches() batches (up to IMPORT_BATCH_SIZE rows) with progress.
export function ApolloImport({ fileName, headers, rows, defaultOwner, isMember }: {
  fileName: string
  headers: string[]
  rows: string[][]
  defaultOwner: string
  isMember: boolean
}) {
  const { team, toast, bump } = useOutreach()
  const [mapping, setMapping] = useState<Record<string, ApolloField | ''>>(() => apolloMapping(headers))
  const [owner, setOwner] = useState(defaultOwner)
  const [list, setList] = useState<ApolloImportList>(() => (/^yc[_-]/i.test(fileName) ? 'yc' : 'apollo'))
  const [preview, setPreview] = useState<Shown | null>(null)
  const [done, setDone] = useState<Shown | null>(null)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<{ upTo: number; total: number; commit: boolean } | null>(null)

  const mapped = useMemo(() => rows.map((cells, i) => mapApolloRow(headers, cells, mapping, i + 2)), [rows, headers, mapping])
  const localErrors = mapped.filter((m) => m.errors.length > 0)
  const validRows = useMemo(() => mapped.filter((m) => m.errors.length === 0).map((m) => m.row), [mapped])
  // Rows sharing an email, domain, website or company stay in one batch, so
  // the merged batches give the same result as one whole-file call.
  const batches = useMemo(() => groupApolloBatches(validRows, IMPORT_BATCH_SIZE), [validRows])

  const send = async (batch: ApolloRow[], commit: boolean) => {
    const res = await fetch('/api/admin/outreach/import/apollo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: fileName || 'apollo import',
        rows: batch,
        owner_user_id: owner || null,
        owner_set: true, // the picker's choice is final, Unassigned included
        list,
        commit,
      }),
    })
    const data = await readJson<{ message: string; report: ApolloReport; not_imported?: { row: number; reason: string }[] }>(res)
    return { res, data }
  }

  // Rows the browser already rejected are part of the report too.
  const withLocalErrors = (report: ApolloReport): ApolloReport => ({
    ...report,
    errors: [...localErrors.map((m) => ({ row: m.row._row, reason: m.errors.join('; ') })), ...report.errors].sort((a, b) => a.row - b.row),
  })

  const runPreview = async () => {
    if (rows.length > IMPORT_MAX_ROWS) {
      toast('error', `Import up to ${IMPORT_MAX_ROWS.toLocaleString()} rows at a time.`)
      return
    }
    setBusy(true)
    const run = await runBatches<ApolloRow, ApolloReport>(
      batches,
      async (batch) => {
        const { res, data } = await send(batch, false)
        return res.ok ? { ok: true, value: data.report } : { ok: false, reason: data.error ?? `Preview failed (HTTP ${res.status}).` }
      },
      (upTo, total) => setProgress({ upTo, total, commit: false }),
    )
    setBusy(false)
    setProgress(null)
    if (run.failed) {
      toast('error', run.failed.reason)
      return
    }
    const merged = run.results.reduce((acc, r, i) => mergeApolloReports(acc, tagPreviewBrands(r, i)), emptyApolloReport())
    const report = withLocalErrors(merged)
    setPreview({ report, counts: countsOf(report), notImported: [] })
  }

  const runCommit = async () => {
    setBusy(true)
    const run = await runBatches<ApolloRow, { report: ApolloReport; notImported: { row: number; reason: string }[] }>(
      batches,
      async (batch) => {
        const { res, data } = await send(batch, true)
        return res.ok
          ? { ok: true, value: { report: data.report, notImported: data.not_imported ?? [] } }
          : { ok: false, reason: data.error ?? `Import failed (HTTP ${res.status}).` }
      },
      (upTo, total) => setProgress({ upTo, total, commit: true }),
    )
    setBusy(false)
    setProgress(null)
    const merged = withLocalErrors(run.results.reduce((acc, r) => mergeApolloReports(acc, r.report), emptyApolloReport()))
    const notImported = [
      ...run.results.flatMap((r) => r.notImported),
      ...(run.failed?.rows ?? []).map((r) => ({ row: r._row, reason: `Not imported: ${run.failed?.reason ?? ''}` })),
    ].sort((a, b) => a.row - b.row)
    const counts = countsOf(merged)
    setDone({ report: merged, counts, notImported, stoppedReason: run.failed?.reason })
    setPreview(null)
    if (run.failed) {
      toast('error', counts.contacts_added > 0 ? `${counts.contacts_added} contacts imported, then a batch failed: ${run.failed.reason}` : run.failed.reason)
    } else {
      toast('success', `${counts.contacts_added} contacts imported, ${counts.new_brands} new brands`)
    }
    if (counts.contacts_added > 0) {bump()}
  }

  const shown = done ?? preview
  const skippedCount = shown ? shown.report.duplicates.length + shown.report.dnc.length + shown.report.errors.length + shown.notImported.length : 0

  return (
    <>
      <Card title="2. Apollo contacts: check the columns">
        <p className="mb-3 text-sm text-slate-400">
          Detected an Apollo export. Each row adds a contact to the brand with the same domain, website or company name, and fills only
          empty brand fields. Companies not found become new brands on the list you pick below.
        </p>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {headers.map((h) => (
            <label key={h} className="block text-xs">
              <span className="mb-0.5 block font-mono text-slate-300">{h || '(empty header)'}</span>
              <select value={mapping[h] ?? ''} className={`${selectClass} w-full`}
                onChange={(e) => { setMapping({ ...mapping, [h]: e.target.value as ApolloField | '' }); setPreview(null) }}>
                <option value="">Ignore</option>
                {APOLLO_FIELDS.map((f) => <option key={f} value={f}>{APOLLO_FIELD_LABELS[f]}</option>)}
              </select>
            </label>
          ))}
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3 text-sm text-slate-300">
          <span>List for new brands</span>
          <select value={list} onChange={(e) => { setList(e.target.value as ApolloImportList); setPreview(null) }} disabled={!!done} className={selectClass}>
            {APOLLO_IMPORT_LISTS.map((l) => <option key={l} value={l}>{APOLLO_IMPORT_LIST_LABELS[l]}</option>)}
          </select>
          <span>Owner of new brands</span>
          <select value={owner} onChange={(e) => setOwner(e.target.value)} disabled={isMember} className={`${selectClass} disabled:opacity-70`}>
            <option value="">{isMember ? 'Me' : 'Unassigned'}</option>
            {team.map((t) => <option key={t.user_id} value={t.user_id}>{t.display_name}</option>)}
          </select>
          <button disabled={busy} onClick={() => void runPreview()} className={buttonClass}>
            {busy && !preview ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {progress && !progress.commit
              ? `Checking ${progress.upTo.toLocaleString()} of ${progress.total.toLocaleString()}`
              : `Preview ${rows.length.toLocaleString()} rows`}
          </button>
        </div>
        <p className="mt-2 text-xs text-slate-500">Existing brands keep their own list.</p>
      </Card>

      {shown && (
        <Card title={done ? '4. Imported' : '3. Preview'}>
          {shown.stoppedReason && (
            <p className="mb-3 rounded-lg border border-red-900 bg-red-950/40 px-3 py-2 text-sm text-red-200">
              A batch failed, so {shown.notImported.length.toLocaleString()} rows were not imported: {shown.stoppedReason} The rows before it are saved.
              Import the same file again to add the rest. Contacts already imported show as duplicates.
            </p>
          )}
          <div className="mb-4 grid gap-3 text-sm sm:grid-cols-3 lg:grid-cols-6">
            {[
              ['Contacts added', shown.counts.contacts_added, 'text-emerald-300'],
              ['To existing brands', shown.counts.existing_brands, 'text-slate-200'],
              ['New brands', shown.counts.new_brands, 'text-slate-200'],
              ['Duplicate contacts', shown.counts.duplicates, 'text-amber-300'],
              ['Do not contact', shown.counts.dnc, 'text-red-300'],
              ['Errors', shown.counts.errors + shown.notImported.length, 'text-red-400'],
            ].map(([label, n, cls]) => (
              <div key={label as string} className="rounded-lg border border-slate-800 px-3 py-2">
                <div className={`text-xl font-semibold ${cls}`}>{Number(n).toLocaleString()}</div>
                <div className="text-xs text-slate-500">{label}</div>
              </div>
            ))}
          </div>

          {shown.report.existing.length > 0 && (
            <details className="mb-3" open={shown.report.existing.length <= 20}>
              <summary className="cursor-pointer text-sm font-medium text-slate-200">Contacts added to existing brands ({shown.report.existing.length})</summary>
              <ul className="mt-2 grid gap-1 text-sm sm:grid-cols-2">
                {shown.report.existing.map((b) => (
                  <li key={b.lead_id} className="text-slate-300">
                    <Link href={`/admin/outreach/brands?q=${encodeURIComponent(b.lead_id)}`} className="font-mono text-xs text-violet-300 hover:underline">{b.lead_id}</Link>{' '}
                    {b.company}: {b.contacts} contact{b.contacts === 1 ? '' : 's'}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {shown.report.created.length > 0 && (
            <details className="mb-3" open={shown.report.created.length <= 20}>
              <summary className="cursor-pointer text-sm font-medium text-slate-200">New brands ({shown.report.created.length}, list {APOLLO_IMPORT_LIST_LABELS[list]})</summary>
              <ul className="mt-2 grid gap-1 text-sm sm:grid-cols-2">
                {shown.report.created.map((b) => (
                  <li key={b.lead_id} className="text-slate-300">
                    {done ? <span className="font-mono text-xs text-violet-300">{b.lead_id}</span> : null} {b.company}: {b.contacts} contact{b.contacts === 1 ? '' : 's'}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {skippedCount > 0 && (
            <details open={shown.notImported.length > 0}>
              <summary className="cursor-pointer text-sm font-medium text-slate-200">Skipped rows ({skippedCount})</summary>
              <ul className="mt-2 max-h-72 space-y-0.5 overflow-y-auto text-xs text-slate-400">
                {[
                  ...shown.report.duplicates.map((d) => ({ row: d.row, text: duplicateText(d) })),
                  ...shown.report.dnc.map((d) => ({ row: d.row, text: `Do not contact (${d.key})` })),
                  ...shown.report.errors.map((e) => ({ row: e.row, text: e.reason })),
                  ...shown.notImported.map((e) => ({ row: e.row, text: e.reason })),
                ].sort((a, b) => a.row - b.row).map((x, i) => <li key={`${x.row}-${i}`}>Row {x.row}: {x.text}</li>)}
              </ul>
            </details>
          )}

          {!done && (
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button disabled={busy || shown.counts.contacts_added === 0} onClick={() => void runCommit()} className={buttonClass}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {progress?.commit
                  ? `Importing ${progress.upTo.toLocaleString()} of ${progress.total.toLocaleString()}`
                  : `Import ${shown.counts.contacts_added.toLocaleString()} contacts`}
              </button>
              <span className="text-xs text-slate-500">
                Rows go in batches of {IMPORT_BATCH_SIZE}. If a batch fails, the batches before it stay imported.
              </span>
            </div>
          )}
        </Card>
      )}
    </>
  )
}
