import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { isMonday } from '@/lib/posts/rules'
import { buildPostingContext, getPostsCaller, isPostingAgent, needsPostingMigration, postsAdminOnly, postsUnauthorized } from '@/lib/posts/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// GET /api/admin/posts/context[?week=YYYY-MM-DD] (posting agent, scope
// posts:draft; admins for the "what the agent will see" view)
// The week to draft (a Monday; default the next one, Karachi), its facts,
// the slot plan, the slots already drafted, the queue room and the slots to
// draft now. The facts are the only things a post may state.
export async function GET(request: NextRequest) {
  const caller = getPostsCaller(request)
  if (!caller) {return postsUnauthorized()}
  if (!isPostingAgent(caller) && !caller.isAdmin) {return postsAdminOnly()}

  try {
    const week = new URL(request.url).searchParams.get('week')
    if (week !== null && !isMonday(week)) {
      return NextResponse.json({ error: 'week must be a Monday (YYYY-MM-DD)', fields: { week: ['Not a Monday'] } }, { status: 400 })
    }
    const supabase = createServerSupabase()
    const missing = await needsPostingMigration(supabase)
    if (missing) {return missing}
    return NextResponse.json({ context: await buildPostingContext(supabase, week) })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/posts/context' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
