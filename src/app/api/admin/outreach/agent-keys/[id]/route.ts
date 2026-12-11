import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { NEEDS_AGENTS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, superAdminOnly, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const revokeSchema = z.object({ reason: z.string().trim().min(3).max(500) })

// DELETE (super admin): revoke a key. Middleware checks agent_keys on every
// request, so the key stops working on its next call. Idempotent.
export async function DELETE(request: NextRequest, { params }: { params: { id: string } }) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isSuperAdmin) {return superAdminOnly()}

  try {
    const parsed = revokeSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).agents) {return NextResponse.json(NEEDS_AGENTS_MIGRATION, { status: 409 })}

    const { data, error } = await supabase
      .from('agent_keys')
      .update({ revoked_at: new Date().toISOString(), revoked_by: caller.userId })
      .eq('id', params.id)
      .is('revoked_at', null)
      .select('id, agent, key_prefix')
      .maybeSingle()
    if (error) {throw error}
    if (!data) {
      const { data: existing, error: eError } = await supabase.from('agent_keys').select('id').eq('id', params.id).maybeSingle()
      if (eError) {throw eError}
      if (!existing) {return NextResponse.json({ error: 'Key not found' }, { status: 404 })}
      return NextResponse.json({ message: 'Key already revoked' })
    }

    logAdminAction({
      request, adminId: caller.userId, action: 'outreach_agent_key_revoked', targetType: 'agent_key',
      targetId: data.id as string, reason: parsed.data.reason, before: { agent: data.agent, key_prefix: data.key_prefix },
    })
    return NextResponse.json({ message: `Key ${data.key_prefix}… revoked` })
  } catch (err) {
    captureError(err, { route: 'DELETE /api/admin/outreach/agent-keys/[id]' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
