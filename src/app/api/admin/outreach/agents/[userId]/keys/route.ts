import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { agentFromEmail, isAgentScope } from '@/lib/agent-access'
import { createAgentKey } from '@/lib/outreach/agents-server'
import { NEEDS_AGENTS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, superAdminOnly, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const keySchema = z.object({
  label: z.string().trim().max(255).nullable().optional(),
  // Omitted: the agent's default scopes (DEFAULT_AGENT_SCOPES).
  scopes: z.array(z.string().refine(isAgentScope, 'Unknown scope')).max(20).optional(),
  reason: z.string().trim().min(3).max(500),
})

// POST (super admin): a new key for an agent account. The key is in this
// response only; only its SHA-256 hash is stored.
export async function POST(request: NextRequest, { params }: { params: { userId: string } }) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isSuperAdmin) {return superAdminOnly()}

  try {
    const parsed = keySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).agents) {return NextResponse.json(NEEDS_AGENTS_MIGRATION, { status: 409 })}

    const { data: user, error } = await supabase
      .from('users').select('id, email, role, is_active, deleted_at').eq('id', params.userId).maybeSingle()
    if (error) {throw error}
    const agent = agentFromEmail(user?.email as string | undefined)
    if (!user || user.deleted_at || user.role !== 'agent' || !agent) {
      return NextResponse.json({ error: 'Agent not found' }, { status: 404 })
    }
    if (user.is_active === false) {return NextResponse.json({ error: 'This agent is deactivated. Add it again first.' }, { status: 409 })}

    const { key, row } = await createAgentKey(supabase, {
      userId: user.id as string, agent, label: parsed.data.label ?? null, scopes: parsed.data.scopes ?? null, createdBy: caller.userId,
    })
    logAdminAction({
      request, adminId: caller.userId, action: 'outreach_agent_key_created', targetType: 'agent_key',
      targetId: row.id, reason: parsed.data.reason, after: { agent, key_prefix: row.key_prefix, scopes: row.scopes },
    })
    // The full key, once. no-store: no browser or proxy keeps a copy.
    return NextResponse.json(
      { message: 'Key created. Copy it now: it is not shown again.', key, agent_key: row },
      { status: 201, headers: { 'Cache-Control': 'no-store' } },
    )
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/agents/[userId]/keys' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
