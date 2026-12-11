import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { NEEDS_AGENTS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { adminOnly, agentOnly, getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const learningSchema = z.object({
  what_happened: z.string().trim().min(3).max(5000),
  lesson: z.string().trim().min(3).max(2000),
  proposed_rule: z.string().trim().max(2000).nullable().optional(),
  approval_id: z.string().max(255).nullable().optional(),
  run_id: z.string().max(255).nullable().optional(),
})

// GET (admins): latest lessons (?agent=, ?limit= up to 100).
export async function GET(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin) {return adminOnly()}
  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).agents) {return NextResponse.json({ learnings: [], ready: false })}
    const sp = request.nextUrl.searchParams
    let q = supabase.from('learnings').select('*').order('created_at', { ascending: false })
      .limit(Math.min(Math.max(Number(sp.get('limit')) || 50, 1), 100))
    const agent = sp.get('agent')
    if (agent) {q = q.eq('agent', agent.slice(0, 50))}
    const { data, error } = await q
    if (error) {throw error}
    return NextResponse.json({ learnings: data ?? [], ready: true })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/learnings' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// POST (agents, scope learnings:write): save a lesson. One per approval item
// (a second one for the same item answers 200, already saved). Agents never
// edit docs/playbook.md; proposed_rule is a suggestion for Faizan.
export async function POST(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAgent || !caller.agentName) {return agentOnly()}

  try {
    const parsed = learningSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).agents) {return NextResponse.json(NEEDS_AGENTS_MIGRATION, { status: 409 })}
    const { data, error } = await supabase.from('learnings').insert({
      agent: caller.agentName,
      what_happened: parsed.data.what_happened,
      lesson: parsed.data.lesson,
      proposed_rule: parsed.data.proposed_rule ?? null,
      approval_id: parsed.data.approval_id ?? null,
      run_id: parsed.data.run_id ?? null,
    }).select('id').single()
    if (error) {
      if (error.code === '23505') {return NextResponse.json({ message: 'Already saved', duplicate: true })}
      if (error.code === '23503') {return NextResponse.json({ error: 'Unknown approval or run' }, { status: 400 })}
      throw error
    }
    return NextResponse.json({ message: 'Lesson saved', learning: data }, { status: 201 })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/learnings' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
