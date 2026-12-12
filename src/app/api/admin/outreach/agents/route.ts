import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { AGENT_NAMES, AGENT_SCOPES, DEFAULT_AGENT_SCOPES } from '@/lib/agent-access'
import { ensureAgentAccount, loadAgents } from '@/lib/outreach/agents-server'
import { NEEDS_AGENTS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { adminOnly, getOutreachCaller, superAdminOnly, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const createSchema = z.object({
  agent: z.enum(AGENT_NAMES),
  reason: z.string().trim().min(3).max(500),
})

// GET (admins): agent service accounts with their keys (never the key or
// its hash), the scope list, and each agent type's default key scopes.
export async function GET(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin) {return adminOnly()}

  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).agents) {
      return NextResponse.json({ agents: [], ready: false, scopes: [], names: AGENT_NAMES, default_scopes: DEFAULT_AGENT_SCOPES })
    }
    const agents = await loadAgents(supabase)
    const scopes = Object.entries(AGENT_SCOPES).map(([id, s]) => ({ id, label: s.label }))
    return NextResponse.json({ agents, ready: true, scopes, names: AGENT_NAMES, default_scopes: DEFAULT_AGENT_SCOPES })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/agents' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// POST (super admin): add an agent service account (no password anyone
// knows, role 'agent', no profile). Adding one that exists reactivates it.
export async function POST(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isSuperAdmin) {return superAdminOnly()}

  try {
    const parsed = createSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).agents) {return NextResponse.json(NEEDS_AGENTS_MIGRATION, { status: 409 })}

    let result: { userId: string; created: boolean }
    try {
      result = await ensureAgentAccount(supabase, parsed.data.agent)
    } catch (err) {
      if (err instanceof Error && err.message === 'agent_email_taken') {
        return NextResponse.json({ error: 'The email for this agent belongs to another account.' }, { status: 409 })
      }
      throw err
    }

    logAdminAction({
      request, adminId: caller.userId, action: result.created ? 'outreach_agent_added' : 'outreach_agent_reactivated',
      targetType: 'user', targetId: result.userId, reason: parsed.data.reason, after: { agent: parsed.data.agent, role: 'agent' },
    })
    return NextResponse.json(
      { message: result.created ? `Agent "${parsed.data.agent}" added` : `Agent "${parsed.data.agent}" already exists and is active`, user_id: result.userId, agent: parsed.data.agent, created: result.created },
      { status: result.created ? 201 : 200 },
    )
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/agents' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
