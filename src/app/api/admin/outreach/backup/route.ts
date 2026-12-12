import { NextRequest, NextResponse } from 'next/server'
import { requireSuperAdmin } from '@/lib/admin-auth'
import { logAdminAction } from '@/lib/admin-action'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { RETENTION_SETTING_KEYS, setRetentionSetting } from '@/lib/outreach/retention'
import { karachiToday, toCsv } from '@/lib/outreach/rules'
import { outreachFeatures } from '@/lib/outreach/schema'
import { fetchAllRows } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'
export const maxDuration = 60

const TABLES = {
  creators: { table: 'outreach_creators', order: 'lead_id', deletedCol: 'deleted_at' },
  brands: { table: 'outreach_brands', order: 'lead_id', deletedCol: 'deleted_at' },
  contacts: { table: 'outreach_brand_contacts', order: 'id', deletedCol: 'deleted_at' },
} as const
type BackupType = keyof typeof TABLES

// GET /api/admin/outreach/backup?type=creators|brands|contacts (super
// admin): every column of every non-deleted row, as CSV. JSON columns
// (extra, arrays) are written as JSON text. The manual retention run needs
// the creators and brands files downloaded within 24 hours, so this records
// when each was taken (outreach_settings) and logs it.
export async function GET(request: NextRequest) {
  const denied = requireSuperAdmin(request)
  if (denied) {return denied}
  const type = request.nextUrl.searchParams.get('type') as BackupType | null
  if (!type || !(type in TABLES)) {return NextResponse.json({ error: 'type must be creators, brands or contacts' }, { status: 400 })}
  try {
    const supabase = createServerSupabase()
    const t = TABLES[type]
    const rows = await fetchAllRows<Record<string, unknown>>(
      (from, to) => supabase.from(t.table).select('*').is(t.deletedCol, null).order(t.order).range(from, to),
      200_000,
    )
    const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))]
    const flat = rows.map((r) => Object.fromEntries(columns.map((c) => {
      const v = r[c]
      return [c, v !== null && typeof v === 'object' ? JSON.stringify(v) : v]
    })))
    const csv = toCsv(columns, flat)

    const userId = request.headers.get('x-user-id')
    if (type !== 'contacts' && (await outreachFeatures(supabase)).youtubeRefresh) {
      await setRetentionSetting(supabase, type === 'creators' ? RETENTION_SETTING_KEYS.backupCreators : RETENTION_SETTING_KEYS.backupBrands,
        new Date().toISOString(), userId)
    }
    logAdminAction({
      request, adminId: userId, action: 'outreach_backup_downloaded', targetType: 'outreach_backup', targetId: type,
      reason: 'backup before retention', after: { rows: rows.length, columns: columns.length },
    })
    return new NextResponse(String.fromCharCode(0xfeff) + csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="outreach_backup_${type}_${karachiToday()}.csv"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (error) {
    captureError(error, { route: 'GET /api/admin/outreach/backup' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
