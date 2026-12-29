import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { currentWeekOf, isMonday, nameProblems } from '@/lib/posts/rules'
import { getPostsCaller, loadNotes, nameHits, needsPostingMigration, postsAdminOnly, postsUnauthorized } from '@/lib/posts/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// GET /api/admin/posts/notes[?week=YYYY-MM-DD] (admins)
// The notes for one week (default: this Karachi week). The Sunday run reads
// this week's notes to draft next week's posts.
export async function GET(request: NextRequest) {
  const caller = getPostsCaller(request)
  if (!caller) {return postsUnauthorized()}
  if (!caller.isAdmin) {return postsAdminOnly()}

  try {
    const week = new URL(request.url).searchParams.get('week') ?? currentWeekOf(new Date())
    if (!isMonday(week)) {return NextResponse.json({ error: 'week must be a Monday (YYYY-MM-DD)' }, { status: 400 })}
    const supabase = createServerSupabase()
    const missing = await needsPostingMigration(supabase)
    if (missing) {return missing}
    const notes = await loadNotes(supabase, week)
    const all = notes ? [notes.wins, notes.lessons, notes.events, notes.opinion_topic].filter(Boolean).join('\n') : ''
    return NextResponse.json({ week_of: week, notes, warnings: all ? nameProblems(await nameHits(supabase, all)) : [] })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/posts/notes' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

const field = z.string().trim().max(4000).nullable().optional()
const schema = z.object({
  week_of: z.string().refine(isMonday, 'Must be a Monday (YYYY-MM-DD)'),
  wins: field,
  lessons: field,
  events: field,
  opinion_topic: z.string().trim().max(2000).nullable().optional(),
})

// PUT /api/admin/posts/notes (admins)
// Body: { week_of, wins?, lessons?, events?, opinion_topic? }
// Saves the week's notes. Answers with warnings for any name not approved
// to name: a draft citing those words would be refused.
export async function PUT(request: NextRequest) {
  const caller = getPostsCaller(request)
  if (!caller) {return postsUnauthorized()}
  if (!caller.isAdmin) {return postsAdminOnly()}

  try {
    const parsed = schema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const b = parsed.data
    const supabase = createServerSupabase()
    const missing = await needsPostingMigration(supabase)
    if (missing) {return missing}
    const clean = (s: string | null | undefined) => (s && s.trim() ? s.trim() : null)
    const row = {
      week_of: b.week_of, wins: clean(b.wins), lessons: clean(b.lessons), events: clean(b.events), opinion_topic: clean(b.opinion_topic),
      updated_by: caller.userId, updated_at: new Date().toISOString(),
    }
    const { data, error } = await supabase.from('post_weekly_notes').upsert(row, { onConflict: 'week_of' })
      .select('week_of, wins, lessons, events, opinion_topic, updated_at').single()
    if (error) {throw error}
    const all = [row.wins, row.lessons, row.events, row.opinion_topic].filter(Boolean).join('\n')
    return NextResponse.json({ message: 'Notes saved', notes: data, warnings: all ? nameProblems(await nameHits(supabase, all)) : [] })
  } catch (err) {
    captureError(err, { route: 'PUT /api/admin/posts/notes' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
