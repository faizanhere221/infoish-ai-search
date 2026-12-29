import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { getPostsCaller, needsPostingMigration, postsAdminOnly, postsSuperAdminOnly, postsUnauthorized } from '@/lib/posts/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const FIELDS = 'id, kind, name, aliases, ref_type, ref_id, scope_note, approved_by, approved_at, revoked_at, revoked_by'

// GET /api/admin/posts/names (admins)
// The "approved to name" list, active first, revoked kept for the record.
export async function GET(request: NextRequest) {
  const caller = getPostsCaller(request)
  if (!caller) {return postsUnauthorized()}
  if (!caller.isAdmin) {return postsAdminOnly()}

  try {
    const supabase = createServerSupabase()
    const missing = await needsPostingMigration(supabase)
    if (missing) {return missing}
    const { data, error } = await supabase.from('post_name_approvals').select(FIELDS)
      .order('revoked_at', { ascending: true, nullsFirst: true }).order('approved_at', { ascending: false }).limit(1000)
    if (error) {throw error}
    return NextResponse.json({ names: data ?? [] })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/posts/names' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

const schema = z.object({
  kind: z.enum(['creator', 'brand', 'partner', 'person', 'other']),
  name: z.string().trim().min(2).max(200),
  aliases: z.array(z.string().trim().min(2).max(200)).max(10).optional(),
  ref_type: z.string().trim().max(30).nullable().optional(),
  ref_id: z.string().trim().max(255).nullable().optional(),
  scope_note: z.string().trim().max(1000).nullable().optional(),
})

// POST /api/admin/posts/names (super admin)
// Body: { kind, name, aliases?, ref_type?, ref_id?, scope_note? }
// Approves a creator, brand, partner or person to be named in posts. Only
// with their permission: the scope note says what (e.g. "the campaign, not
// the rate").
export async function POST(request: NextRequest) {
  const caller = getPostsCaller(request)
  if (!caller) {return postsUnauthorized()}
  if (!caller.isSuperAdmin) {return postsSuperAdminOnly()}

  try {
    const parsed = schema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const b = parsed.data
    const supabase = createServerSupabase()
    const missing = await needsPostingMigration(supabase)
    if (missing) {return missing}
    const { data, error } = await supabase.from('post_name_approvals').insert({
      kind: b.kind, name: b.name, aliases: [...new Set(b.aliases ?? [])], ref_type: b.ref_type || null, ref_id: b.ref_id || null,
      scope_note: b.scope_note || null, approved_by: caller.userId,
    }).select(FIELDS).single()
    if (error) {
      if (error.code === '23505') {return NextResponse.json({ error: `${b.name} is approved already` }, { status: 409 })}
      throw error
    }
    logAdminAction({
      request, adminId: caller.userId, action: 'post_name_approved', targetType: 'post_name', targetId: data.id,
      reason: b.scope_note || 'approved to name in posts', after: { kind: b.kind, name: b.name, aliases: b.aliases ?? [] },
    })
    return NextResponse.json({ message: `${b.name} approved to name`, name: data }, { status: 201 })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/posts/names' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
