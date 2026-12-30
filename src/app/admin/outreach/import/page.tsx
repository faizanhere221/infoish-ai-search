'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { FileUp, Loader2 } from 'lucide-react'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { PLATFORMS } from '@/utils/constants'
import {
  BRAND_IMPORT_FIELDS, CREATOR_IMPORT_FIELDS, defaultMapping, detectFileType, EXTRA, headerKey, IGNORED_COLUMNS,
  IMPORT_BATCH_SIZE, IMPORT_FILE_TYPES, IMPORT_MAX_ROWS, isApolloHeaders, isBrandContactsHeaders, isSpreadsheetFile, mapRow, parseCsv, ruleOwner, runInBatches,
  type ImportFileType, type ImportLead, type ImportMapping,
} from '@/lib/outreach/rules'
import type { DuplicateMatch } from '@/lib/outreach/types'
import { readJson, useOutreach } from '@/components/admin/outreach/OutreachContext'
import { buttonClass, Card, ghostButtonClass, selectClass } from '@/components/admin/outreach/ui'
import { ApolloImport } from '@/components/admin/outreach/ApolloImport'
import { BrandContactsImport } from '@/components/admin/outreach/BrandContactsImport'

type RowStatus = 'new' | 'duplicate' | 'dnc' | 'error'

interface PreviewRow {
  row: number
  status: RowStatus
  reasons: string[]
  match?: DuplicateMatch
}

interface CommitResult {
  inserted: number
  skipped: { row: number | null; reason: string; lead_id?: string | null }[]
  // Set when a batch failed: why, and how many rows it left out.
  stoppedReason?: string
  notImported?: number
}

// The old browser-only Faizan / VA owner pickers were saved here; the Team
// page rules replaced them. Cleared on load so nothing stale lingers.
const OLD_OWNER_PREF_KEY = 'outreach_owner_rule'

type RuleDefaults = { priority: string | null; creator: string | null; brand: string | null }

// "Owner rules (Team page): ..." for the preview step, admins only.
function ownerRuleText(leadType: 'creator' | 'brand', d: RuleDefaults, team: { user_id: string; display_name: string }[]): string {
  const name = (id: string | null) => (id ? team.find((t) => t.user_id === id)?.display_name ?? 'a removed member' : null)
  const kind = leadType === 'creator' ? 'creators' : 'brands'
  const parts: string[] = []
  if (leadType === 'creator' && d.priority) {parts.push(`creators who do sponsorships or have 100K+ subscribers go to ${name(d.priority)}`)}
  const other = parts.length > 0 ? 'other ' : ''
  const typeOwner = name(d[leadType])
  parts.push(typeOwner ? `${other}${kind} go to ${typeOwner}` : `${other}${kind} stay unassigned (members claim them)`)
  return `Owner rules (Team page): ${parts.join('; ')}. Change any row in the preview.`
}

const VIEW_PAGE = 100

const STATUS_TEXT: Record<RowStatus, string> = { new: 'New', duplicate: 'Duplicate', dnc: 'Do not contact', error: 'Error' }
const STATUS_CLASS: Record<RowStatus, string> = {
  new: 'text-emerald-300', duplicate: 'text-amber-300', dnc: 'text-red-300', error: 'text-red-400',
}

export default function OutreachImportPage() {
  useDocumentTitle('Outreach import')
  const { team, me, toast, bump } = useOutreach()
  const isMember = !!me && !me.is_admin
  const activeTeam = team.filter((t) => t.is_active)
  // Default owner rules from the Team page (null = off, or before the migration).
  const [assignDefaults, setAssignDefaults] = useState<RuleDefaults>({ priority: null, creator: null, brand: null })
  useEffect(() => {
    try { localStorage.removeItem(OLD_OWNER_PREF_KEY) } catch { /* storage blocked */ }
    void (async () => {
      const res = await fetch('/api/admin/outreach/settings')
      const data = await readJson<{ assign?: Partial<RuleDefaults> }>(res)
      if (res.ok && data.assign) {
        setAssignDefaults({ priority: data.assign.priority ?? null, creator: data.assign.creator ?? null, brand: data.assign.brand ?? null })
      }
    })()
  }, [])
  // The YouTube finder is the backup to Cuto: it should run only while the
  // Check queue is short (null = unknown, or before the discovery migration).
  const [backupGate, setBackupGate] = useState<{ run: boolean; pending_checks: number; threshold: number } | null>(null)
  useEffect(() => {
    void (async () => {
      const res = await fetch('/api/admin/outreach/discovery/backup')
      if (!res.ok) {return}
      const data = await readJson<{ run: boolean; pending_checks: number | null; threshold: number }>(res)
      if (typeof data.pending_checks === 'number') {setBackupGate({ run: data.run, pending_checks: data.pending_checks, threshold: data.threshold })}
    })()
  }, [])

  const [fileName, setFileName] = useState('')
  const [fileType, setFileType] = useState<ImportFileType | ''>('')
  const [headers, setHeaders] = useState<string[]>([])
  const [dataRows, setDataRows] = useState<string[][]>([])
  const [mapping, setMapping] = useState<ImportMapping>({})
  const [defaultPlatform, setDefaultPlatform] = useState('youtube')

  const [mapped, setMapped] = useState<ImportLead[]>([])
  const [preview, setPreview] = useState<PreviewRow[] | null>(null)
  const [owners, setOwners] = useState<Record<number, string>>({})
  const [view, setView] = useState<RowStatus | 'all'>('all')
  const [viewOffset, setViewOffset] = useState(0)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<{ upTo: number; total: number } | null>(null)
  const [result, setResult] = useState<CommitResult | null>(null)
  const [fileError, setFileError] = useState('')
  // Apollo contacts exports are recognised by their headers, whatever the file name.
  const [apollo, setApollo] = useState<{ headers: string[]; rows: string[][] } | null>(null)
  // The "Export contacts" file (brand_id + contact_id + role_tag columns).
  const [contactsFile, setContactsFile] = useState<{ headers: string[]; rows: string[][] } | null>(null)

  const leadType = fileType ? IMPORT_FILE_TYPES[fileType].leadType : null
  const fields: readonly string[] = leadType === 'brand' ? BRAND_IMPORT_FIELDS : CREATOR_IMPORT_FIELDS

  const mappingSummary = useMemo(() => {
    const s = { field: 0, extra: 0, ignored: 0 }
    for (const h of headers) {
      const t = mapping[h] ?? ''
      if (t === '') {s.ignored += 1} else if (t === EXTRA) {s.extra += 1} else {s.field += 1}
    }
    return s
  }, [headers, mapping])

  const resetPreview = () => {
    setPreview(null)
    setResult(null)
    setOwners({})
  }

  const onFile = async (file: File) => {
    resetPreview()
    setFileError('')
    setApollo(null)
    setContactsFile(null)
    if (isSpreadsheetFile(file.name)) {
      setFileName('')
      setHeaders([])
      setDataRows([])
      setFileError(`${file.name} is a spreadsheet file. Open it in Excel or Google Sheets, choose File > Save as (or Download) > CSV, then upload the .csv file.`)
      return
    }
    const text = await file.text()
    const rows = parseCsv(text)
    if (rows.length < 2) {
      toast('error', 'The file has no data rows.')
      return
    }
    const hdrs = rows[0].map((h) => h.trim())
    if (isBrandContactsHeaders(hdrs)) {
      setFileName(file.name)
      setFileType('')
      setHeaders([])
      setDataRows(rows.slice(1))
      setContactsFile({ headers: hdrs, rows: rows.slice(1) })
      if (rows.length - 1 > IMPORT_MAX_ROWS) {toast('error', `This file has ${(rows.length - 1).toLocaleString()} rows. Import up to ${IMPORT_MAX_ROWS.toLocaleString()} at a time.`)}
      return
    }
    if (isApolloHeaders(hdrs)) {
      setFileName(file.name)
      setFileType('')
      setHeaders([])
      setDataRows(rows.slice(1))
      setApollo({ headers: hdrs, rows: rows.slice(1) })
      if (rows.length - 1 > IMPORT_MAX_ROWS) {toast('error', `This file has ${(rows.length - 1).toLocaleString()} rows. Import up to ${IMPORT_MAX_ROWS.toLocaleString()} at a time.`)}
      return
    }
    const detected = detectFileType(file.name)
    setFileName(file.name)
    setFileType(detected ?? '')
    setHeaders(hdrs)
    setDataRows(rows.slice(1))
    setMapping(detected ? defaultMapping(IMPORT_FILE_TYPES[detected].leadType, hdrs) : {})
    if (!detected) {toast('warn', 'File name not recognised. Pick the file type below.')}
    if (rows.length - 1 > IMPORT_MAX_ROWS) {toast('error', `This file has ${(rows.length - 1).toLocaleString()} rows. Import up to ${IMPORT_MAX_ROWS.toLocaleString()} at a time.`)}
  }

  const onTypeChange = (t: ImportFileType | '') => {
    resetPreview()
    setFileType(t)
    setMapping(t ? defaultMapping(IMPORT_FILE_TYPES[t].leadType, headers) : {})
  }

  const runPreview = async () => {
    if (!leadType) {return}
    if (dataRows.length > IMPORT_MAX_ROWS) {
      toast('error', `Import up to ${IMPORT_MAX_ROWS.toLocaleString()} rows at a time.`)
      return
    }
    setBusy(true)
    setResult(null)
    const mappedRows = dataRows.map((cells, i) => mapRow(leadType, headers, cells, mapping, i + 2, { platform: defaultPlatform, fileType: fileType || null }))
    const leads = mappedRows.map((m) => m.lead)
    const res = await fetch('/api/admin/outreach/import/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lead_type: leadType, rows: leads }),
    })
    const data = await readJson<{ rows: PreviewRow[] }>(res)
    setBusy(false)
    if (!res.ok) {
      toast('error', data.error ?? 'Preview failed')
      return
    }
    // Errors found while mapping in the browser (bad numbers, missing keys)
    // are added to whatever the server found.
    const byRow = new Map(mappedRows.map((m) => [m.lead._row, m.errors]))
    const rows = data.rows.map((r) => {
      const local = byRow.get(r.row) ?? []
      return local.length > 0 ? { ...r, status: 'error' as const, reasons: [...local, ...r.reasons.filter((x) => !local.includes(x))] } : r
    })
    // Members: their own (the server enforces it). Admins: the Team page
    // rules (priority creators, then the lead type), else Unassigned. The
    // server applies the same ruleOwner() to a row sent without a choice.
    const initialOwners: Record<number, string> = {}
    for (const l of leads) {
      initialOwners[l._row] = isMember ? me?.user_id ?? '' : ruleOwner(leadType, l as { does_sponsorships?: unknown; subscribers?: unknown }, assignDefaults) ?? ''
    }
    setMapped(leads)
    setOwners(initialOwners)
    setPreview(rows)
    setView('all')
    setViewOffset(0)
  }

  const counts = useMemo(() => {
    const c = { new: 0, duplicate: 0, dnc: 0, error: 0 }
    for (const r of preview ?? []) {c[r.status] += 1}
    return c
  }, [preview])

  const runCommit = async () => {
    if (!leadType || !preview) {return}
    setBusy(true)
    const newRows = new Set(preview.filter((r) => r.status === 'new').map((r) => r.row))
    // owner_set: the preview's choice is final, Unassigned included.
    const rows = mapped.filter((l) => newRows.has(l._row)).map((l) => ({ ...l, owner_user_id: owners[l._row] || null, owner_set: true }))
    // IMPORT_BATCH_SIZE rows per request, one after the other. A failed
    // batch stops the run; the batches before it stay imported.
    type BatchResult = { inserted: number; skipped: CommitResult['skipped']; stopped?: boolean }
    const run = await runInBatches<(typeof rows)[number], BatchResult>(
      rows,
      async (batch) => {
        const res = await fetch('/api/admin/outreach/import/commit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ lead_type: leadType, source: fileName || 'csv import', rows: batch }),
        })
        const data = await readJson<BatchResult>(res)
        return res.ok ? { ok: true, value: data } : { ok: false, reason: data.error ?? `Import failed (HTTP ${res.status}).` }
      },
      (upTo, total) => setProgress({ upTo, total }),
    )
    setBusy(false)
    setProgress(null)
    const inserted = run.results.reduce((n, r) => n + r.inserted, 0)
    const batchSkips = run.results.flatMap((r) => r.skipped)
    const notImported = (run.failed?.rows ?? []).map((l) => ({ row: l._row, reason: `Not imported: ${run.failed?.reason ?? ''}`, lead_id: null }))
    // Rows skipped at preview (duplicates, DNC, errors) are reported too.
    const previewSkips = preview.filter((r) => r.status !== 'new').map((r) => ({ row: r.row, reason: r.reasons.join('; '), lead_id: r.match?.lead_id ?? null }))
    setResult({
      inserted,
      skipped: [...previewSkips, ...batchSkips, ...notImported].sort((a, b) => (a.row ?? 0) - (b.row ?? 0)),
      stoppedReason: run.failed?.reason,
      notImported: notImported.length,
    })
    if (run.failed) {
      toast('error', inserted > 0 ? `${inserted} leads imported, then a batch failed: ${run.failed.reason}` : run.failed.reason)
    } else {
      toast('success', `${inserted} leads imported`)
    }
    if (inserted > 0) {bump()}
  }

  const visible = (preview ?? []).filter((r) => view === 'all' || r.status === view)
  const leadByRow = useMemo(() => new Map(mapped.map((l) => [l._row, l])), [mapped])

  return (
    <div className="space-y-5">
      <h1 className="text-xl font-semibold text-white">Import leads</h1>

      <Card title="1. Pick a CSV">
        <div className="flex flex-wrap items-center gap-3">
          <label className={`${buttonClass} cursor-pointer`}>
            <FileUp className="h-4 w-4" /> Choose file
            <input type="file" accept=".csv,text/csv,.xlsx,.xls" className="hidden"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) {void onFile(f)}; e.target.value = '' }} />
          </label>
          {fileName && <span className="text-sm text-slate-300">{fileName} · {dataRows.length.toLocaleString()} rows</span>}
          {headers.length > 0 && (
            <select value={fileType} onChange={(e) => onTypeChange(e.target.value as ImportFileType | '')} className={selectClass}>
              <option value="">File type…</option>
              {(Object.keys(IMPORT_FILE_TYPES) as ImportFileType[]).map((t) => <option key={t} value={t}>{IMPORT_FILE_TYPES[t].label}</option>)}
            </select>
          )}
        </div>
        {leadType === 'creator' && backupGate && !backupGate.run && (
          <div className="mt-3 rounded-lg border border-amber-800 bg-amber-950/50 px-3 py-2 text-sm text-amber-200">
            {backupGate.pending_checks} creators from Cuto wait in the Check queue. The YouTube finder is the backup and runs only under {backupGate.threshold}: check the queue first.
          </div>
        )}
        {fileError && (
          <div className="mt-3 rounded-lg border border-amber-800 bg-amber-950/50 px-3 py-2 text-sm text-amber-200">{fileError}</div>
        )}
        <p className="mt-2 text-xs text-slate-500">
          File names set the type: creators_new_*.csv, creators_review_new_*.csv, sponsor_brands_new_*.csv, yc_brands_new_*.csv.
          Apollo contact exports and Brand contacts files (Export contacts on the Brands tab) are recognised by their columns.
          Up to {IMPORT_MAX_ROWS.toLocaleString()} rows per import. CSV only: save .xlsx files as CSV first.
        </p>
      </Card>

      {contactsFile && (
        <BrandContactsImport key={fileName} fileName={fileName} headers={contactsFile.headers} rows={contactsFile.rows} />
      )}

      {apollo && (
        <ApolloImport key={fileName} fileName={fileName} headers={apollo.headers} rows={apollo.rows}
          defaultOwner={isMember ? me?.user_id ?? '' : assignDefaults.brand ?? ''} isMember={isMember} />
      )}

      {leadType && headers.length > 0 && (
        <Card title="2. Check every column">
          <p className="mb-3 text-sm text-slate-400">
            {headers.length} columns: {mappingSummary.field} to lead fields, {mappingSummary.extra} kept as extra fields, {mappingSummary.ignored} ignored.
            Change any of them below.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-slate-800 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-2 py-2">Column in file</th>
                  <th className="px-2 py-2">Goes to</th>
                  <th className="px-2 py-2">Row 1</th>
                  <th className="px-2 py-2">Row 2</th>
                  <th className="px-2 py-2">Row 3</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {headers.map((h, idx) => {
                  const target = mapping[h] ?? ''
                  const ignoredWhy = target === '' ? IGNORED_COLUMNS[headerKey(h)] : undefined
                  return (
                    <tr key={`${h}-${idx}`} className={target === '' ? 'opacity-70' : ''}>
                      <td className="whitespace-nowrap px-2 py-1.5 font-mono text-xs text-slate-200" title={h}>{h || `(column ${idx + 1})`}</td>
                      <td className="px-2 py-1.5">
                        <select value={target} onChange={(e) => { setMapping({ ...mapping, [h]: e.target.value }); resetPreview() }}
                          className={`${selectClass} w-52 ${target === '' ? 'text-slate-400' : target === EXTRA ? 'text-sky-300' : ''}`}>
                          <optgroup label="Lead field">
                            {fields.map((f) => <option key={f} value={f}>{f === 'notes' ? 'notes (append)' : f}</option>)}
                          </optgroup>
                          <option value={EXTRA}>Extra field: {headerKey(h) || h}</option>
                          <option value="">Ignore</option>
                        </select>
                        {ignoredWhy && <p className="mt-0.5 text-[11px] text-slate-500">Ignored: {ignoredWhy}</p>}
                      </td>
                      {[0, 1, 2].map((r) => (
                        <td key={r} className="max-w-[180px] truncate px-2 py-1.5 text-xs text-slate-400" title={dataRows[r]?.[idx] ?? ''}>
                          {dataRows[r]?.[idx] || <span className="text-slate-600">–</span>}
                        </td>
                      ))}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {leadType === 'brand' && (
            <p className="mt-2 text-xs text-slate-500">
              Empty country is filled from the first entry in locations. Empty why them is built from batch, is_hiring and sponsor columns, like &quot;YC W24, hiring, sponsors creators&quot;.
            </p>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-4 border-t border-slate-800 pt-4 text-sm">
            {leadType === 'creator' && (
              <label className="flex items-center gap-2 text-slate-300">
                Platform when empty
                <select value={defaultPlatform} onChange={(e) => { setDefaultPlatform(e.target.value); resetPreview() }} className={selectClass}>
                  <option value="">None</option>
                  {PLATFORMS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
            )}
            <button onClick={runPreview} disabled={busy} className={buttonClass}>
              {busy && !preview ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Preview
            </button>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            {isMember ? 'Leads you import are assigned to you.' : ownerRuleText(leadType, assignDefaults, team)}
          </p>
        </Card>
      )}

      {preview && leadType && (
        <Card
          title="3. Preview"
          actions={
            <button onClick={runCommit} disabled={busy || counts.new === 0 || !!result} className={buttonClass}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {progress ? `Importing ${progress.upTo.toLocaleString()} of ${progress.total.toLocaleString()}` : `Import ${counts.new.toLocaleString()} new`}
            </button>
          }
        >
          <div className="mb-3 flex flex-wrap gap-2 text-sm">
            {(['all', 'new', 'duplicate', 'dnc', 'error'] as const).map((s) => (
              <button key={s} onClick={() => { setView(s); setViewOffset(0) }}
                className={`rounded-lg border px-3 py-1.5 ${view === s ? 'border-violet-500 bg-violet-600/20 text-white' : 'border-slate-700 text-slate-400 hover:text-white'}`}>
                {s === 'all' ? `All ${preview.length.toLocaleString()}` : `${STATUS_TEXT[s]} ${counts[s].toLocaleString()}`}
              </button>
            ))}
          </div>
          <p className="mb-3 text-xs text-slate-500">Duplicates, do-not-contact rows and errors are skipped. New rows go in batches of {IMPORT_BATCH_SIZE}. If a batch fails, the batches before it stay imported and the result lists the rows left out.</p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-slate-800 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-2 py-2">Row</th>
                  <th className="px-2 py-2">Result</th>
                  <th className="px-2 py-2">{leadType === 'creator' ? 'Name' : 'Company'}</th>
                  <th className="px-2 py-2">{leadType === 'creator' ? 'Profile URL' : 'Domain'}</th>
                  <th className="px-2 py-2">Email</th>
                  {leadType === 'brand' && <th className="px-2 py-2">Country</th>}
                  {leadType === 'brand' && <th className="px-2 py-2">Why them</th>}
                  <th className="px-2 py-2">Extra</th>
                  <th className="px-2 py-2">Owner</th>
                  <th className="px-2 py-2">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {visible.slice(viewOffset, viewOffset + VIEW_PAGE).map((r) => {
                  const lead = leadByRow.get(r.row)
                  return (
                    <tr key={r.row}>
                      <td className="px-2 py-1.5 font-mono text-xs text-slate-500">{r.row}</td>
                      <td className={`whitespace-nowrap px-2 py-1.5 text-xs font-medium ${STATUS_CLASS[r.status]}`}>{STATUS_TEXT[r.status]}</td>
                      <td className="max-w-[180px] truncate px-2 py-1.5 text-slate-200">{String(lead?.[leadType === 'creator' ? 'name' : 'company'] ?? '')}</td>
                      <td className="max-w-[220px] truncate px-2 py-1.5 text-slate-400">{String(lead?.[leadType === 'creator' ? 'profile_url' : 'domain'] ?? lead?.website ?? '')}</td>
                      <td className="max-w-[180px] truncate px-2 py-1.5 text-slate-400">{String(lead?.email ?? '')}</td>
                      {leadType === 'brand' && <td className="max-w-[120px] truncate px-2 py-1.5 text-slate-400">{String(lead?.country ?? '')}</td>}
                      {leadType === 'brand' && <td className="max-w-[200px] truncate px-2 py-1.5 text-slate-400" title={String(lead?.why_them ?? '')}>{String(lead?.why_them ?? '')}</td>}
                      <td className="max-w-[220px] truncate px-2 py-1.5 text-xs text-sky-300/80"
                        title={Object.entries(lead?.extra ?? {}).map(([k, v]) => `${k}: ${v}`).join('\n')}>
                        {Object.keys(lead?.extra ?? {}).join(', ')}
                      </td>
                      <td className="px-2 py-1.5">
                        {r.status === 'new' ? (
                          <select value={owners[r.row] ?? ''} onChange={(e) => setOwners({ ...owners, [r.row]: e.target.value })} disabled={isMember}
                            className="rounded-md border border-slate-700 bg-slate-800 px-1.5 py-1 text-xs text-slate-200 disabled:opacity-70">
                            <option value="">Unassigned</option>
                            {activeTeam.map((t) => <option key={t.user_id} value={t.user_id}>{t.display_name}</option>)}
                          </select>
                        ) : null}
                      </td>
                      <td className="px-2 py-1.5 text-xs text-slate-400">
                        {r.match?.contact_removed ? (
                          <>Previously removed contact of <Link className="text-violet-300 underline" href={`/admin/outreach/brands?q=${encodeURIComponent(r.match.lead_id)}`}>{r.match.lead_id}</Link></>
                        ) : r.match?.deleted ? (
                          <>Previously deleted: <Link className="text-violet-300 underline" href={`/admin/outreach/${r.match.lead_type}s?q=${encodeURIComponent(r.match.lead_id)}&deleted=1`}>{r.match.lead_id}</Link></>
                        ) : r.match ? (
                          <>Already exists: <Link className="text-violet-300 underline" href={`/admin/outreach/${r.match.lead_type}s?q=${encodeURIComponent(r.match.lead_id)}`}>{r.match.lead_id}</Link>
                            {r.match.owner_name ? `, owned by ${r.match.owner_name}` : ''}{r.match.status ? `, status ${r.match.status}` : ''}</>
                        ) : r.reasons.join('; ')}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {visible.length > VIEW_PAGE && (
            <div className="mt-3 flex items-center justify-end gap-2 text-sm text-slate-400">
              <span>{viewOffset + 1}–{Math.min(viewOffset + VIEW_PAGE, visible.length)} of {visible.length.toLocaleString()}</span>
              <button disabled={viewOffset === 0} onClick={() => setViewOffset(viewOffset - VIEW_PAGE)} className={ghostButtonClass}>Prev</button>
              <button disabled={viewOffset + VIEW_PAGE >= visible.length} onClick={() => setViewOffset(viewOffset + VIEW_PAGE)} className={ghostButtonClass}>Next</button>
            </div>
          )}
        </Card>
      )}

      {result && (
        <Card title="Result">
          <p className="text-sm text-white">{result.inserted.toLocaleString()} leads imported. {result.skipped.length.toLocaleString()} rows skipped.</p>
          {result.stoppedReason && (
            <p className="mt-2 rounded-lg border border-red-900 bg-red-950/40 px-3 py-2 text-sm text-red-200">
              A batch failed, so {(result.notImported ?? 0).toLocaleString()} rows were not imported: {result.stoppedReason} The rows before it are saved.
              Import the same file again to add the rest. Rows already imported show as duplicates.
            </p>
          )}
          {result.skipped.length > 0 && (
            <ul className="mt-3 max-h-80 space-y-1 overflow-y-auto text-xs text-slate-400">
              {result.skipped.map((s, i) => (
                <li key={`${s.row}-${i}`}><span className="font-mono text-slate-500">Row {s.row ?? '?'}</span>: {s.reason}</li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </div>
  )
}
