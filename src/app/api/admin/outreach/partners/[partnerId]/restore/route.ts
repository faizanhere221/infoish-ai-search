import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { NEEDS_PARTNERS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, superAdminOnly, unauthorized } from '@/lib/outreach/server'
import { partnerNotFound } from '@/lib/outreach/partners-server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

type Params = { params: { partnerId: string } }

// POST (super admin): restore a soft-deleted partner.
export async function POST(request: NextRequest, { params }: Params) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isSuperAdmin) {return superAdminOnly()}

  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).partners) {return NextResponse.json(NEEDS_PARTNERS_MIGRATION, { status: 409 })}
    const { data, error } = await supabase.rpc('outreach_partner_set_deleted', { p_partner_ids: [params.partnerId], p_deleted: false, p_user_id: caller.userId })
    if (error) {throw error}
    if (Number(data ?? 0) === 0) {
      const { data: row } = await supabase.from('outreach_partners').select('partner_id').eq('partner_id', params.partnerId).maybeSingle()
      return row ? NextResponse.json({ message: 'Partner is not deleted' }) : partnerNotFound()
    }
    logAdminAction({ request, adminId: caller.userId, action: 'outreach_partner_restored', targetType: 'outreach_partner', targetId: params.partnerId, reason: 'restore' })
    return NextResponse.json({ message: `${params.partnerId} restored` })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/partners/[partnerId]/restore' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
