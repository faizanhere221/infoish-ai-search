import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logActivity } from '@/lib/activity'
import {
  APOLLO_IMPORT_LISTS, cleanApolloRow, emptyApolloReport, groupApolloBatches, IMPORT_BATCH_SIZE, IMPORT_MAX_ROWS, importOwner,
  mergeApolloReports, tagPreviewBrands, type ApolloReport, type ApolloRow,
} from '@/lib/outreach/rules'
import { isMissingSchema, NEEDS_IMPORT_BATCHES_MIGRATION, NEEDS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, loadAssignDefaults, loadTeam, mapDbError, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const schema = z.object({
  source: z.string().trim().min(1).max(255),
  rows: z.array(z.record(z.unknown())).min(1).max(IMPORT_MAX_ROWS),
  owner_user_id: z.string().max(255).nullable().optional(), // owner of brands this file creates
  owner_set: z.boolean().optional(), // true = owner_user_id is the admin's choice, null = Unassigned
  list: z.enum(APOLLO_IMPORT_LISTS).optional(), // list of brands this file creates (default apollo)
  commit: z.boolean(),
})

// POST /api/admin/outreach/import/apollo: Apollo contacts export, mapped
// in the browser. commit: false = preview (writes nothing), true = import.
// outreach_import_contacts() matches each row to a brand (domain, then
// website, then exact company name), adds the person as a contact, fills
// only empty brand fields, and creates missing brands on `list`.
// Same report both ways: contacts per existing brand, new brands,
// duplicate contacts (fingerprints included), DNC hits, errors.
// The page sends groupApolloBatches() batches for both; a bigger request is
// split here the same way, one call (and, on commit, one transaction) per
// batch. When a commit call fails, the calls before it stay imported and
// `not_imported` lists the rest.
export async function POST(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}

  try {
    const parsed = schema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: `Send 1 to ${IMPORT_MAX_ROWS.toLocaleString()} rows`, fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const { source, rows, owner_user_id, owner_set, commit } = parsed.data
    const list = parsed.data.list ?? 'apollo'
    const supabase = createServerSupabase()
    const features = await outreachFeatures(supabase)
    if (!features.contacts) {return NextResponse.json(NEEDS_MIGRATION, { status: 409 })}
    if (list !== 'apollo' && !features.importBatches) {return NextResponse.json(NEEDS_IMPORT_BATCHES_MIGRATION, { status: 409 })}
    // The list argument exists from schema 11; older functions take 4 arguments.
    const callArgs = (batch: object[], doCommit: boolean) => ({
      p_rows: batch, p_source: source, p_user_id: caller.userId, p_commit: doCommit,
      ...(features.importBatches ? { p_list: list } : {}),
    })

    // Owner of the brands this file creates: members always themselves;
    // admins the one picked, else the default brand owner (Team page).
    const owner = importOwner('brand', { owner_user_id }, await loadAssignDefaults(supabase), caller, owner_set === true)
    if (owner && !(await loadTeam(supabase)).some((t) => t.user_id === owner && t.is_active)) {
      return NextResponse.json({ error: 'Owner must be an active team member' }, { status: 400 })
    }

    // Re-check every row on the server; invalid rows are reported, not sent.
    const errors: ApolloReport['errors'] = []
    const valid: (ApolloRow & { owner_user_id: string | null })[] = []
    rows.forEach((raw, i) => {
      const { row, errors: rowErrors } = cleanApolloRow({ ...raw, _row: typeof raw._row === 'number' ? raw._row : i + 2 })
      if (rowErrors.length > 0) {errors.push({ row: row._row, reason: rowErrors.join('; ') })}
      else {valid.push({ ...row, owner_user_id: owner })}
    })

    // Preview and commit both run in groupApolloBatches() batches: rows
    // sharing an email, domain, website or company stay in one batch, so
    // the merged report equals a whole-file run (repeats and brands seen
    // twice included), and no call runs long enough to time out.
    const batches = groupApolloBatches(valid, IMPORT_BATCH_SIZE)
    type Run = { report: ApolloReport; notImported: { row: number; reason: string }[] } | { error: NextResponse }
    const runAll = async (doCommit: boolean): Promise<Run> => {
      let report = emptyApolloReport()
      const notImported: { row: number; reason: string }[] = []
      for (let i = 0; i < batches.length; i++) {
        const { data, error } = await supabase.rpc('outreach_import_contacts', callArgs(batches[i], doCommit))
        if (error) {
          if (isMissingSchema(error)) {return { error: NextResponse.json(NEEDS_MIGRATION, { status: 409 }) }}
          const mapped = mapDbError(error)
          const reason = mapped && mapped.code !== 'outreach_duplicate'
            ? mapped.message
            : `The database refused this batch (${error.code ?? 'unknown error'}).`
          if (!mapped || mapped.code === 'outreach_timeout' || mapped.code === 'outreach_duplicate') {
            captureError(error, { route: 'POST /api/admin/outreach/import/apollo', rows: batches[i].length, batch: i, commit: doCommit })
          }
          // Nothing saved yet (or a preview): answer with the real reason.
          if (i === 0 || !doCommit) {
            const status = mapped && mapped.code !== 'outreach_duplicate' ? mapped.status : 500
            return { error: NextResponse.json({ error: `${reason}${doCommit ? ' Nothing was imported.' : ''}`, code: mapped?.code ?? null }, { status }) }
          }
          for (const r of batches.slice(i).flat()) {notImported.push({ row: r._row, reason: `Not imported: ${reason}` })}
          break
        }
        const part = data as ApolloReport
        report = mergeApolloReports(report, doCommit ? part : tagPreviewBrands(part, i))
      }
      return { report, notImported }
    }

    // Members add contacts only to brands they own: a file matching anyone
    // else's brand is refused as a whole (an admin imports it instead).
    let previewRun: Run | null = null
    if (!caller.isAdmin && valid.length > 0) {
      previewRun = await runAll(false)
      if ('error' in previewRun) {return previewRun.error}
      const matched = previewRun.report.existing.map((b) => b.lead_id)
      if (matched.length > 0) {
        const { data: owners, error: ownersError } = await supabase
          .from('outreach_brands').select('lead_id, owner_user_id').in('lead_id', matched)
        if (ownersError) {throw ownersError}
        const foreign = (owners ?? []).filter((b) => b.owner_user_id !== caller.userId).map((b) => b.lead_id as string)
        if (foreign.length > 0) {
          return NextResponse.json({
            error: `This file adds contacts to brands you don't own (${foreign.slice(0, 10).join(', ')}${foreign.length > 10 ? ', ...' : ''}). Ask an admin to import it.`,
            foreign,
          }, { status: 403 })
        }
      }
    }

    const run = !commit && previewRun ? previewRun : await runAll(commit)
    if ('error' in run) {return run.error}
    const { report, notImported } = run
    report.errors = [...errors, ...report.errors].sort((a, b) => a.row - b.row)

    const added = [...report.existing, ...report.created].reduce((n, b) => n + Number(b.contacts), 0)
    const counts = {
      contacts_added: added,
      existing_brands: report.existing.length,
      new_brands: report.created.length,
      duplicates: report.duplicates.length,
      dnc: report.dnc.length,
      errors: report.errors.length,
      not_imported: notImported.length,
    }
    if (commit) {
      void logActivity({ userId: caller.userId, action: 'outreach_import', entityType: 'outreach_brand_contacts', details: { source, list, rows: rows.length, ...counts } })
    }
    return NextResponse.json({
      message: commit ? `${added} contacts imported, ${report.created.length} new brands` : 'Preview ready',
      report,
      counts,
      not_imported: notImported,
    })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/import/apollo' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
