import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { nameProblems } from '@/lib/posts/rules'
import { getPostsCaller, nameHits, needsPostingMigration, postsAdminOnly, postsUnauthorized } from '@/lib/posts/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const FIELDS = 'id, source, commit_sha, commit_subject, committed_at, is_public, public_text, marked_by, marked_at, first_used_week, created_at'

const schema = z.object({
  is_public: z.boolean().optional(),
  public_text: z.string().trim().max(500).nullable().optional(),
}).refine((b) => b.is_public !== undefined || b.public_text !== undefined, 'Nothing to change')

// PATCH /api/admin/posts/shipped/[id] (admins)
// Body: { is_public?, public_text? }
// Ticks a feature public (it needs the public wording) or unticks it. Only
// ticked rows with wording reach the agent; the commit subject never does.
export async function PATCH(request: NextRequest, { params }: { params: { id: string } }) {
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

    const id = params.id.slice(0, 255)
    const { data: cur, error: curErr } = await supabase.from('post_shipped_items').select(FIELDS).eq('id', id).maybeSingle()
    if (curErr) {throw curErr}
    if (!cur) {return NextResponse.json({ error: 'Not found' }, { status: 404 })}
    const text = b.public_text !== undefined ? (b.public_text?.trim() || null) : cur.public_text
    const isPublic = b.is_public ?? cur.is_public
    if (isPublic && !text) {
      return NextResponse.json({ error: 'Write the public wording first', fields: { public_text: ['Required to tick it public'] } }, { status: 400 })
    }
    const now = new Date().toISOString()
    const update: Record<string, unknown> = { public_text: text, is_public: isPublic, updated_at: now }
    if (isPublic && !cur.is_public) {Object.assign(update, { marked_by: caller.userId, marked_at: now })}
    const { data, error } = await supabase.from('post_shipped_items').update(update).eq('id', id).select(FIELDS).single()
    if (error) {throw error}
    return NextResponse.json({ message: isPublic ? 'Public: the agent uses it from the next run' : 'Not public', item: data, warnings: text ? nameProblems(await nameHits(supabase, text)) : [] })
  } catch (err) {
    captureError(err, { route: 'PATCH /api/admin/posts/shipped/[id]' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
