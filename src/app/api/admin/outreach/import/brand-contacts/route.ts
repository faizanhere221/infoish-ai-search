import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logActivity } from '@/lib/activity'
import {
  cleanBrandContactRow, emptyBrandContactsReport, guessRoleTag, groupBrandContactBatches, IMPORT_BATCH_SIZE, IMPORT_MAX_ROWS,
  mergeBrandContactsReports, type BrandContactImportRow, type BrandContactsReport,
} from '@/lib/outreach/rules'
import { isMissingSchema, NEEDS_BRAND_CONTACTS_IMPORT_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, mapDbError, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const schema = z.object({
  source: z.string().trim().max(255).optional(),
  rows: z.array(z.record(z.unknown())).min(1).max(IMPORT_MAX_ROWS),
  commit: z.boolean(),
})

// POST /api/admin/outreach/import/brand-contacts: the Brand contacts file
// (the "Export contacts" CSV, edited), parsed in the browser.
// commit: false = preview (writes nothing), true = import. Never creates a
// brand: rows match by brand_id, else domain (outreach_import_brand_contacts(),
// schema 21). A contact_id row updates title / LinkedIn / role only; a row
// without one adds a contact unless the email is taken, on the DNC list or
// fingerprinted. Members reach only brands they own (checked in SQL: other
// brands answer "not found"). Rows go in groupBrandContactBatches()
// batches, one call (and on commit one transaction) per batch, every row
// of one brand in the same batch.
export async function POST(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (caller.isAgent) {return NextResponse.json({ error: 'Forbidden' }, { status: 403 })}

  try {
    const parsed = schema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: `Send 1 to ${IMPORT_MAX_ROWS.toLocaleString()} rows`, fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const { rows, commit } = parsed.data
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).brandContactsImport) {
      return NextResponse.json(NEEDS_BRAND_CONTACTS_IMPORT_MIGRATION, { status: 409 })
    }

    // Re-check every row on the server; invalid rows are reported, not sent.
    const invalid: BrandContactsReport['skipped'] = []
    const valid: BrandContactImportRow[] = []
    rows.forEach((raw, i) => {
      const n = typeof raw.row === 'number' ? raw.row : i + 2
      const { row, errors } = cleanBrandContactRow(raw, n)
      // The browser says which roles it guessed from the title (false = from
      // the file or picked in the preview). A guess only fills an 'unknown'
      // role on update; it is a guess only when the title gives that role.
      if (typeof raw.role_guessed === 'boolean') {row.role_guessed = raw.role_guessed && row.role_tag === guessRoleTag(row.title)}
      if (errors.length > 0) {invalid.push({ row: n, reason: 'invalid', detail: errors.join('; ') })}
      else {valid.push(row)}
    })

    const batches = groupBrandContactBatches(valid, IMPORT_BATCH_SIZE)
    const reports: BrandContactsReport[] = []
    const notImported: { row: number; reason: string }[] = []
    for (let i = 0; i < batches.length; i++) {
      const { data, error } = await supabase.rpc('outreach_import_brand_contacts', {
        p_rows: batches[i], p_user_id: caller.userId, p_owner: caller.isAdmin ? null : caller.userId, p_commit: commit,
      })
      if (error) {
        if (isMissingSchema(error)) {return NextResponse.json(NEEDS_BRAND_CONTACTS_IMPORT_MIGRATION, { status: 409 })}
        const mapped = mapDbError(error)
        if (!mapped || mapped.code === 'outreach_timeout') {
          captureError(error, { route: 'POST /api/admin/outreach/import/brand-contacts', rows: batches[i].length, batch: i, commit })
        }
        const reason = mapped?.message ?? `The database refused this batch (${error.code ?? 'unknown error'}).`
        // Nothing saved yet (or a preview): answer with the reason.
        if (i === 0 || !commit) {
          return NextResponse.json({ error: `${reason}${commit ? ' Nothing was imported.' : ''}`, code: mapped?.code ?? null }, { status: mapped?.status ?? 500 })
        }
        for (const r of batches.slice(i).flat()) {notImported.push({ row: r.row, reason: `Not imported: ${reason}` })}
        break
      }
      reports.push(data as BrandContactsReport)
    }

    const report = reports.length ? mergeBrandContactsReports(reports, commit) : emptyBrandContactsReport(commit)
    report.skipped = [...invalid, ...report.skipped].sort((a, b) => a.row - b.row)
    report.counts.skipped += invalid.length
    report.counts.rows += invalid.length
    if (commit) {
      void logActivity({
        userId: caller.userId, action: 'outreach_import', entityType: 'outreach_brand_contacts',
        details: { kind: 'brand_contacts', source: parsed.data.source ?? null, ...report.counts, rows: rows.length, not_imported: notImported.length },
      })
    }
    return NextResponse.json({
      message: commit ? `${report.counts.added} contacts added, ${report.counts.updated} updated` : 'Preview ready',
      report,
      not_imported: notImported,
    })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/import/brand-contacts' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
