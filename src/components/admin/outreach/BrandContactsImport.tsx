'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { Loader2 } from 'lucide-react'
import {
  BRAND_CONTACTS_TARGET, brandContactSkipText, CONTACT_ROLE_TAG_LABELS, CONTACT_ROLE_TAGS,
  groupBrandContactBatches, IMPORT_BATCH_SIZE, IMPORT_MAX_ROWS, mergeBrandContactsReports, parseBrandContactRows, runBatches,
  type BrandContactImportRow, type BrandContactsReport, type ContactRoleTag,
} from '@/lib/outreach/rules'
import { readJson, useOutreach } from '@/components/admin/outreach/OutreachContext'
import { buttonClass, Card, selectClass } from '@/components/admin/outreach/ui'

interface Shown {
  report: BrandContactsReport
  notImported: { row: number; reason: string }[]
  stoppedReason?: string
}

const FIELD_LABELS: Record<string, string> = { title: 'title', linkedin: 'LinkedIn', role_tag: 'role' }

function BrandLink({ id }: { id: string }) {
  return (
    <Link href={`/admin/outreach/brands?q=${encodeURIComponent(id)}`} className="font-mono text-xs text-violet-300 hover:underline">{id}</Link>
  )
}

// The "Export contacts" file, edited and uploaded again (recognised by its
// brand_id, contact_id and role_tag columns). Rows with a contact_id update
// that contact's title, LinkedIn and role; rows without one add a contact.
// Brands are never created. Roles left empty are guessed from the title,
// shown in the preview and editable there before the import.
export function BrandContactsImport({ fileName, headers, rows }: { fileName: string; headers: string[]; rows: string[][] }) {
  const { toast, bump } = useOutreach()
  const parsed = useMemo(() => parseBrandContactRows(headers, rows), [headers, rows])
  // Roles picked in the preview, by file row number.
  const [roles, setRoles] = useState<Record<number, ContactRoleTag>>({})
  const [preview, setPreview] = useState<Shown | null>(null)
  const [done, setDone] = useState<Shown | null>(null)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<{ upTo: number; total: number; commit: boolean } | null>(null)

  const rowsToSend = useMemo<BrandContactImportRow[]>(
    () => parsed.rows.map((r) => (roles[r.row] ? { ...r, role_tag: roles[r.row], role_guessed: false } : r)),
    [parsed.rows, roles],
  )
  const batches = useMemo(() => groupBrandContactBatches(rowsToSend, IMPORT_BATCH_SIZE), [rowsToSend])
  const localSkipped = useMemo<BrandContactsReport['skipped']>(
    () => parsed.invalid.map((x) => ({ row: x.row, reason: 'invalid', detail: x.errors.join('; ') })),
    [parsed.invalid],
  )

  const send = async (batch: BrandContactImportRow[], commit: boolean) => {
    const res = await fetch('/api/admin/outreach/import/brand-contacts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: fileName || 'brand contacts import', rows: batch, commit }),
    })
    const data = await readJson<{ message: string; report: BrandContactsReport; not_imported?: { row: number; reason: string }[] }>(res)
    return { res, data }
  }

  const finish = (reports: BrandContactsReport[], commit: boolean): BrandContactsReport => {
    const merged = mergeBrandContactsReports(reports, commit)
    merged.skipped = [...localSkipped, ...merged.skipped].sort((a, b) => a.row - b.row)
    merged.counts.skipped += localSkipped.length
    merged.counts.rows += localSkipped.length
    return merged
  }

  const run = async (commit: boolean) => {
    if (rows.length > IMPORT_MAX_ROWS) {
      toast('error', `Import up to ${IMPORT_MAX_ROWS.toLocaleString()} rows at a time.`)
      return
    }
    if (batches.length === 0) {
      setPreview({ report: finish([], false), notImported: [] })
      return
    }
    setBusy(true)
    const result = await runBatches<BrandContactImportRow, { report: BrandContactsReport; notImported: { row: number; reason: string }[] }>(
      batches,
      async (batch) => {
        const { res, data } = await send(batch, commit)
        return res.ok
          ? { ok: true, value: { report: data.report, notImported: data.not_imported ?? [] } }
          : { ok: false, reason: data.error ?? `${commit ? 'Import' : 'Preview'} failed (HTTP ${res.status}).` }
      },
      (upTo, total) => setProgress({ upTo, total, commit }),
    )
    setBusy(false)
    setProgress(null)
    if (!commit) {
      if (result.failed) {
        toast('error', result.failed.reason)
        return
      }
      setPreview({ report: finish(result.results.map((r) => r.report), false), notImported: [] })
      return
    }
    const report = finish(result.results.map((r) => r.report), true)
    const notImported = [
      ...result.results.flatMap((r) => r.notImported),
      ...(result.failed?.rows ?? []).map((r) => ({ row: r.row, reason: `Not imported: ${result.failed?.reason ?? ''}` })),
    ].sort((a, b) => a.row - b.row)
    setDone({ report, notImported, stoppedReason: result.failed?.reason })
    setPreview(null)
    const changed = report.counts.added + report.counts.updated
    if (result.failed) {
      toast('error', changed > 0 ? `${changed} contacts saved, then a batch failed: ${result.failed.reason}` : result.failed.reason)
    } else {
      toast('success', `${report.counts.added} contacts added, ${report.counts.updated} updated`)
    }
    if (changed > 0) {bump()}
  }

  const pickRole = (row: number, role: ContactRoleTag) => {
    // Sent with the import as a picked role (role_guessed: false).
    setRoles({ ...roles, [row]: role })
  }

  const shown = done ?? preview
  const changes = shown ? shown.report.counts.added + shown.report.counts.updated : 0
  const skippedCount = shown ? shown.report.skipped.length + shown.notImported.length : 0
  const roleSelect = (row: number, current: string, guessed: boolean) => (
    <span className="inline-flex items-center gap-1">
      <select value={roles[row] ?? current} disabled={!!done || busy} onChange={(e) => pickRole(row, e.target.value as ContactRoleTag)}
        className={`${selectClass} py-0.5 text-xs`}>
        {CONTACT_ROLE_TAGS.map((r) => <option key={r} value={r}>{CONTACT_ROLE_TAG_LABELS[r]}</option>)}
      </select>
      {guessed && !roles[row] ? <span className="text-[10px] uppercase text-amber-300" title="Guessed from the title">guessed</span> : null}
    </span>
  )

  return (
    <>
      <Card title="2. Brand contacts file">
        <p className="mb-3 text-sm text-slate-400">
          Detected a Brand contacts file (the Export contacts CSV). Rows with a contact_id update that person&apos;s title, LinkedIn and role.
          Rows without one add a new contact, who needs an email or a LinkedIn URL. Name and email changes on existing contacts are not
          imported: edit those on the Brands tab. Brands are never created here: each row matches by brand_id, else by domain.
          Aim for {BRAND_CONTACTS_TARGET} people per brand: decision maker, marketing, partnerships.
        </p>
        <p className="mb-3 text-sm text-slate-300">
          {parsed.rows.length.toLocaleString()} rows to check{parsed.invalid.length ? `, ${parsed.invalid.length.toLocaleString()} with errors (listed in the preview)` : ''}.
          Empty roles are guessed from the title; change any guess in the preview.
        </p>
        <button disabled={busy || !!done} onClick={() => void run(false)} className={buttonClass}>
          {busy && !progress?.commit ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          {progress && !progress.commit
            ? `Checking ${progress.upTo.toLocaleString()} of ${progress.total.toLocaleString()}`
            : `Preview ${(parsed.rows.length + parsed.invalid.length).toLocaleString()} rows`}
        </button>
      </Card>

      {shown && (
        <Card title={done ? '4. Imported' : '3. Preview'}>
          {shown.stoppedReason && (
            <p className="mb-3 rounded-lg border border-red-900 bg-red-950/40 px-3 py-2 text-sm text-red-200">
              A batch failed, so {shown.notImported.length.toLocaleString()} rows were not imported: {shown.stoppedReason} The rows before it are saved.
              Upload the same file again to finish: saved contacts show as unchanged or already a contact.
            </p>
          )}
          <div className="mb-4 grid gap-3 text-sm sm:grid-cols-3 lg:grid-cols-5">
            {[
              [done ? 'Contacts added' : 'Contacts to add', shown.report.counts.added, 'text-emerald-300'],
              [done ? 'Contacts updated' : 'Contacts to update', shown.report.counts.updated, 'text-emerald-300'],
              ['Unchanged', shown.report.counts.unchanged, 'text-slate-200'],
              ['Brands matched', shown.report.counts.brands_matched, 'text-slate-200'],
              ['Skipped', skippedCount, 'text-amber-300'],
            ].map(([label, n, cls]) => (
              <div key={label as string} className="rounded-lg border border-slate-800 px-3 py-2">
                <div className={`text-xl font-semibold ${cls}`}>{Number(n).toLocaleString()}</div>
                <div className="text-xs text-slate-500">{label}</div>
              </div>
            ))}
          </div>

          {shown.report.over_limit.length > 0 && (
            <div className="mb-3 rounded-lg border border-amber-800 bg-amber-950/40 px-3 py-2 text-sm text-amber-200">
              <p>
                {shown.report.over_limit.length} brand{shown.report.over_limit.length === 1 ? '' : 's'} will have more than {BRAND_CONTACTS_TARGET} contacts.
                The plan is {BRAND_CONTACTS_TARGET} per brand. This is a warning; the rows still import.
              </p>
              <ul className="mt-1 grid gap-0.5 text-xs sm:grid-cols-2">
                {shown.report.over_limit.map((b) => (
                  <li key={b.brand_id}><BrandLink id={b.brand_id} /> {b.company ?? ''}: {b.count} contacts</li>
                ))}
              </ul>
            </div>
          )}

          {shown.report.added.length > 0 && (
            <details className="mb-3" open={shown.report.added.length <= 50}>
              <summary className="cursor-pointer text-sm font-medium text-slate-200">
                {done ? 'Added' : 'To add'} ({shown.report.added.length})
              </summary>
              <ul className="mt-2 space-y-1 text-sm">
                {shown.report.added.map((a) => (
                  <li key={a.row} className="flex flex-wrap items-center gap-2 text-slate-300">
                    <span className="text-xs text-slate-500">Row {a.row}</span>
                    <BrandLink id={a.brand_id} />
                    <span>{a.name || a.email || '(no name)'}</span>
                    {a.title ? <span className="text-xs text-slate-500">{a.title}</span> : null}
                    {done
                      ? <span className="text-xs text-slate-400">{CONTACT_ROLE_TAG_LABELS[a.role_tag as ContactRoleTag] ?? a.role_tag}</span>
                      : roleSelect(a.row, a.role_tag, a.role_guessed)}
                  </li>
                ))}
              </ul>
            </details>
          )}

          {shown.report.updated.length > 0 && (
            <details className="mb-3" open={shown.report.updated.length <= 50}>
              <summary className="cursor-pointer text-sm font-medium text-slate-200">
                {done ? 'Updated' : 'To update'} ({shown.report.updated.length})
              </summary>
              <ul className="mt-2 space-y-1 text-sm">
                {shown.report.updated.map((u) => (
                  <li key={u.row} className="flex flex-wrap items-center gap-2 text-slate-300">
                    <span className="text-xs text-slate-500">Row {u.row}</span>
                    <BrandLink id={u.brand_id} />
                    <span className="text-xs text-slate-400">
                      {Object.entries(u.fields).filter(([k]) => k !== 'role_tag').map(([k, v]) => `${FIELD_LABELS[k] ?? k}: ${v}`).join(', ')}
                    </span>
                    {u.fields.role_tag !== undefined && (done
                      ? <span className="text-xs text-slate-400">role: {CONTACT_ROLE_TAG_LABELS[u.fields.role_tag as ContactRoleTag] ?? u.fields.role_tag}</span>
                      : roleSelect(u.row, u.fields.role_tag, u.role_guessed))}
                  </li>
                ))}
              </ul>
            </details>
          )}

          {shown.report.ignored.length > 0 && (
            <details className="mb-3">
              <summary className="cursor-pointer text-sm font-medium text-slate-200">Changes not imported ({shown.report.ignored.length})</summary>
              <p className="mt-1 text-xs text-slate-500">Name and email of an existing contact change only on the Brands tab.</p>
              <ul className="mt-1 max-h-48 space-y-0.5 overflow-y-auto text-xs text-slate-400">
                {shown.report.ignored.map((x) => (
                  <li key={x.row}>Row {x.row}: {x.brand_id} contact {x.contact_id}, {x.fields.map((f) => f.replace('_', ' ')).join(', ')} ignored</li>
                ))}
              </ul>
            </details>
          )}

          {skippedCount > 0 && (
            <details open={shown.notImported.length > 0 || skippedCount <= 20}>
              <summary className="cursor-pointer text-sm font-medium text-slate-200">Skipped rows ({skippedCount})</summary>
              <ul className="mt-2 max-h-72 space-y-0.5 overflow-y-auto text-xs text-slate-400">
                {[
                  ...shown.report.skipped.map((s) => ({ row: s.row, text: brandContactSkipText(s) })),
                  ...shown.notImported.map((e) => ({ row: e.row, text: e.reason })),
                ].sort((a, b) => a.row - b.row).map((x, i) => <li key={`${x.row}-${i}`}>Row {x.row}: {x.text}</li>)}
              </ul>
            </details>
          )}

          {!done && (
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button disabled={busy || changes === 0} onClick={() => void run(true)} className={buttonClass}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {progress?.commit
                  ? `Importing ${progress.upTo.toLocaleString()} of ${progress.total.toLocaleString()}`
                  : `Import ${shown.report.counts.added.toLocaleString()} new, ${shown.report.counts.updated.toLocaleString()} updated`}
              </button>
              <span className="text-xs text-slate-500">
                Nothing is saved until you click Import. Rows go in batches of {IMPORT_BATCH_SIZE}, every row of one brand in the same batch.
              </span>
            </div>
          )}
        </Card>
      )}
    </>
  )
}
