import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { githubConfigured } from '@/lib/posts/github'
import { isIsoDate } from '@/lib/posts/rules'
import {
  getPostsCaller, needsPostingMigration, POSTING_SETTING_KEYS, postsAdminOnly, postsSuperAdminOnly, postsUnauthorized, readPostingSettings,
} from '@/lib/posts/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// GET /api/admin/posts/settings (admins)
// { launch_date (Product Hunt, null = no launch track), enabled, github_configured }
export async function GET(request: NextRequest) {
  const caller = getPostsCaller(request)
  if (!caller) {return postsUnauthorized()}
  if (!caller.isAdmin) {return postsAdminOnly()}

  try {
    const supabase = createServerSupabase()
    const missing = await needsPostingMigration(supabase)
    if (missing) {return missing}
    return NextResponse.json({ settings: { ...(await readPostingSettings(supabase)), github_configured: githubConfigured() } })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/posts/settings' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

const schema = z.object({
  launch_date: z.string().refine(isIsoDate, 'YYYY-MM-DD').nullable().optional(),
  enabled: z.boolean().optional(),
}).refine((b) => b.launch_date !== undefined || b.enabled !== undefined, 'Nothing to change')

// PATCH /api/admin/posts/settings (super admin)
// Body: { launch_date?: 'YYYY-MM-DD' | null, enabled?: boolean }
// The Product Hunt launch date (empty = no launch track; from 14 days before
// it the weekly run adds the launch posts) and the posting switch (off = the
// runs draft nothing). Logged.
export async function PATCH(request: NextRequest) {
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
    const before = await readPostingSettings(supabase)
    const now = new Date().toISOString()
    if (b.launch_date !== undefined) {
      const { error } = b.launch_date === null
        ? await supabase.from('outreach_settings').delete().eq('key', POSTING_SETTING_KEYS.launchDate)
        : await supabase.from('outreach_settings').upsert({ key: POSTING_SETTING_KEYS.launchDate, value: b.launch_date, updated_by: caller.userId, updated_at: now }, { onConflict: 'key' })
      if (error) {throw error}
    }
    if (b.enabled !== undefined) {
      const { error } = await supabase.from('outreach_settings').upsert({ key: POSTING_SETTING_KEYS.enabled, value: b.enabled, updated_by: caller.userId, updated_at: now }, { onConflict: 'key' })
      if (error) {throw error}
    }
    const after = await readPostingSettings(supabase)
    logAdminAction({
      request, adminId: caller.userId, action: 'posting_settings_changed', targetType: 'posting_settings', targetId: 'posting',
      reason: 'posting settings', before: { ...before }, after: { ...after },
    })
    return NextResponse.json({ message: 'Saved', settings: { ...after, github_configured: githubConfigured() } })
  } catch (err) {
    captureError(err, { route: 'PATCH /api/admin/posts/settings' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
