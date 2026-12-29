import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { githubConfigured } from '@/lib/posts/github'
import { nameProblems } from '@/lib/posts/rules'
import { getPostsCaller, nameHits, needsPostingMigration, postsAdminOnly, postsUnauthorized } from '@/lib/posts/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const FIELDS = 'id, source, commit_sha, commit_subject, committed_at, is_public, public_text, marked_by, marked_at, first_used_week, created_at'

// GET /api/admin/posts/shipped (admins)
// Feature commits and hand-typed features, newest first (200 at most), and
// whether the GitHub token is set.
export async function GET(request: NextRequest) {
  const caller = getPostsCaller(request)
  if (!caller) {return postsUnauthorized()}
  if (!caller.isAdmin) {return postsAdminOnly()}

  try {
    const supabase = createServerSupabase()
    const missing = await needsPostingMigration(supabase)
    if (missing) {return missing}
    const { data, error } = await supabase.from('post_shipped_items').select(FIELDS)
      .order('created_at', { ascending: false }).limit(200)
    if (error) {throw error}
    return NextResponse.json({ items: data ?? [], github_configured: githubConfigured() })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/posts/shipped' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

const schema = z.object({ public_text: z.string().trim().min(3).max(500) })

// POST /api/admin/posts/shipped (admins)
// Body: { public_text }: a feature typed by hand, public at once.
export async function POST(request: NextRequest) {
  const caller = getPostsCaller(request)
  if (!caller) {return postsUnauthorized()}
  if (!caller.isAdmin) {return postsAdminOnly()}

  try {
    const parsed = schema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const supabase = createServerSupabase()
    const missing = await needsPostingMigration(supabase)
    if (missing) {return missing}
    const now = new Date().toISOString()
    const { data, error } = await supabase.from('post_shipped_items').insert({
      source: 'manual', public_text: parsed.data.public_text, is_public: true, marked_by: caller.userId, marked_at: now,
    }).select(FIELDS).single()
    if (error) {throw error}
    return NextResponse.json({ message: 'Feature added', item: data, warnings: nameProblems(await nameHits(supabase, parsed.data.public_text)) }, { status: 201 })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/posts/shipped' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
