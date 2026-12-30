import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { SIGNAL_LISTS, TOP_DEFAULT, TOP_MAX, TOP_VIEWS, type TopView } from '@/lib/outreach/brand-signals'
import { loadTopBrands } from '@/lib/outreach/brand-signals-server'
import { NEEDS_BRAND_SIGNALS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// GET /api/admin/outreach/brands/top?view=ready|needs_contacts|all&limit=30&list=yc
// The brands still at Found, best signals first, with the reasons and their
// sources. "ready" = at least one Found contact with a work email that is
// not on the do-not-contact list; personal email domains never count.
// Members see only their own brands; admins every brand (owner= to filter).
export async function GET(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  try {
    const sp = request.nextUrl.searchParams
    const viewParam = sp.get('view') ?? 'ready'
    const view: TopView = (TOP_VIEWS as readonly string[]).includes(viewParam) ? (viewParam as TopView) : 'ready'
    const limit = Math.min(Math.max(Number(sp.get('limit')) || TOP_DEFAULT, 1), TOP_MAX)
    const list = sp.get('list')
    const lists = list && (SIGNAL_LISTS as readonly string[]).includes(list) ? [list] : [...SIGNAL_LISTS]
    const owner = caller.isAdmin || caller.isAgent ? sp.get('owner') || null : caller.userId

    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).brandSignals) {return NextResponse.json(NEEDS_BRAND_SIGNALS_MIGRATION, { status: 409 })}
    return NextResponse.json(await loadTopBrands(supabase, { limit, view, owner, lists }))
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/brands/top' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
