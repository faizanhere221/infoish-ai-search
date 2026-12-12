import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logActivity } from '@/lib/activity'
import { classifyImportRows } from '@/lib/outreach/import'
import { chunkRows, IMPORT_BATCH_SIZE, IMPORT_MAX_ROWS, importOwner, listFromSource } from '@/lib/outreach/rules'
import { outreachFeatures } from '@/lib/outreach/schema'
import { stripStoredScores } from '@/lib/outreach/youtube'
import { getOutreachCaller, loadAssignDefaults, loadTeam, mapDbError, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const schema = z.object({
  lead_type: z.enum(['creator', 'brand']),
  source: z.string().trim().min(1).max(255),
  rows: z.array(z.record(z.unknown())).min(1).max(IMPORT_MAX_ROWS),
})

interface SkippedRow {
  row: number | null
  reason: string
  lead_id?: string | null
}

// POST /api/admin/outreach/import/commit: { lead_type, source, rows }.
// Re-classifies on the server, then sends the "new" rows to
// outreach_import() in batches of IMPORT_BATCH_SIZE, each its own
// transaction. Duplicates, DNC hits and invalid rows are skipped and listed
// in `skipped`; a failed batch stops the import (`stopped`), keeps the
// batches before it and lists its rows and the rest as not imported.
export async function POST(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}

  try {
    const parsed = schema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid import', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const { lead_type, source, rows } = parsed.data

    const supabase = createServerSupabase()
    const [team, defaults] = await Promise.all([loadTeam(supabase), loadAssignDefaults(supabase)])
    const teamIds = new Set(team.filter((t) => t.is_active).map((t) => t.user_id))

    const classified = await classifyImportRows(supabase, lead_type, rows)
    // YouTube finder files (creators_new / creators_review): no stored scores
    // from API data (avg views, engagement, ratios). The raw counts stay; the
    // refresh stores raw videos and the screens calculate the rest. Schema 16.
    const stripScores = lead_type === 'creator' && ['creators_new', 'creators_review'].includes(listFromSource('creator', source))
      && (await outreachFeatures(supabase)).youtubeRefresh
    // owner_set: true = the preview chose this row's owner, Unassigned included.
    // (The row schema drops unknown keys, so it's read from the raw rows.)
    const ownerSetRows = new Set(
      rows.map((r, i) => (r.owner_set === true ? (typeof r._row === 'number' ? r._row : i + 2) : null)).filter((n): n is number => n !== null),
    )
    const skipped: SkippedRow[] = []
    const toInsert: Record<string, unknown>[] = []

    for (const c of classified) {
      if (c.status !== 'new' || !c.lead) {
        skipped.push({ row: c.row, reason: c.reasons.join('; ') || c.status, lead_id: c.match?.lead_id ?? null })
        continue
      }
      // Members import for themselves; admins keep the preview's choice
      // (Unassigned too), else the Team page rules (priority creators, then
      // the lead type), else unassigned.
      const owner = importOwner(lead_type, c.lead, defaults, caller, ownerSetRows.has(c.row))
      if (owner && !teamIds.has(owner)) {
        skipped.push({ row: c.row, reason: 'Owner is not an active team member' })
        continue
      }
      const lead = stripScores ? stripStoredScores(c.lead as Record<string, unknown>) : c.lead
      toInsert.push({ ...lead, owner_user_id: owner, _row: c.row })
    }

    // IMPORT_BATCH_SIZE rows per call, each its own transaction (the page
    // also sends 200-row batches). A failed call stops here: calls before
    // it stay imported, its rows and the rest are listed as not imported.
    let inserted = 0
    let stopped = false
    const batches = chunkRows(toInsert, IMPORT_BATCH_SIZE)
    for (let i = 0; i < batches.length; i++) {
      const { data, error } = await supabase.rpc('outreach_import', {
        p_lead_type: lead_type,
        p_rows: batches[i],
        p_source: source,
      })
      if (error) {
        const mapped = mapDbError(error)
        const known = mapped && mapped.code !== 'outreach_duplicate'
        if (!known || mapped.code === 'outreach_timeout') {
          captureError(error, { route: 'POST /api/admin/outreach/import/commit', rows: batches[i].length, batch: i })
        }
        const reason = known ? mapped.message : `The database refused this batch (${error.code ?? 'unknown error'}).`
        if (i === 0) {
          return NextResponse.json({ error: `${reason} Nothing was imported.`, code: mapped?.code ?? null }, { status: known ? mapped.status : 500 })
        }
        for (const r of batches.slice(i).flat()) {
          skipped.push({ row: typeof r._row === 'number' ? r._row : null, reason: `Not imported: ${reason}` })
        }
        stopped = true
        break
      }
      const result = data as { inserted: number; skipped: { row: number | null; reason: string; lead_id?: string | null; key?: string }[] }
      inserted += result.inserted
      for (const s of result.skipped ?? []) {
        skipped.push({
          row: s.row,
          reason: s.reason === 'dnc' ? 'Added to the do-not-contact list during import' : 'Added by someone else during import',
          lead_id: s.lead_id ?? null,
        })
      }
    }

    void logActivity({
      userId: caller.userId,
      action: 'outreach_import',
      entityType: `outreach_${lead_type}`,
      details: { source, rows: rows.length, inserted, skipped: skipped.length },
    })

    skipped.sort((a, b) => (a.row ?? 0) - (b.row ?? 0))
    return NextResponse.json({ message: `${inserted} leads imported`, inserted, skipped, stopped })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/import/commit' })
    return NextResponse.json({ error: 'Import failed. Nothing was imported.' }, { status: 500 })
  }
}
