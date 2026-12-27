import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { getSeoCaller, needsSeoFile, SEO_SCHEMA, seoForbidden, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'
import { bulkKeepPaths, INVENTORY_INTENTS, INVENTORY_STATUSES, inventorySummary, isProfilePath, NEEDS_DECISION } from '@/lib/seo/inventory'
import { INVENTORY_COLUMNS, loadInventory, loadInventoryRow, syncInventory } from '@/lib/seo/inventory-server'
import { isOverridePath } from '@/lib/seo/values'
import { missingSchemaBody } from '@/lib/seo/db-errors'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// /api/admin/seo/inventory: the URL inventory (v4.1 sections 4 and 6).
//   GET   admins, Agent 2 (seo:read), the research key (seo:seed:read):
//         every row and the summary (reviewed, competing groups).
//   POST  admins: {action: 'sync'} adds every page, post, draft and brief;
//         {action: 'add', path, title?} a planned URL by hand (never a
//         creator or campaign page); {action: 'keep_unreviewed', confirm:
//         'KEEP'} marks every unreviewed, non-competing row keep
//         (bulkKeepPaths(), one admin action with the count).
//   PATCH admins: {path, intent?, cluster?, status?, is_primary?,
//         competing_path?, decision?, target_path?, indexable?, note?}:
//         classifies one row and marks it reviewed. Setting a primary
//         clears the old primary for the same intent + cluster. decision
//         (approved / declined) only on merge / redirect_proposed rows;
//         approved needs target_path.

const NEEDS = needsSeoFile('seo_url_inventory_migration.sql')
// A table or column missing (a migration run before it was edited, or only
// partly): 409 with the files to run, never a bare 500.
const INVENTORY_FILES = ['seo_url_inventory_migration.sql', 'seo_url_inventory_decisions_migration.sql']

function failed(err: unknown, route: string) {
  captureError(err, { route })
  const missing = missingSchemaBody(err, INVENTORY_FILES)
  if (missing) {return NextResponse.json(missing, { status: 409 })}
  return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
}

const postSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('sync') }),
  z.object({ action: z.literal('add'), path: z.string().trim().min(1).max(300), title: z.string().trim().max(300).optional() }),
  z.object({ action: z.literal('keep_unreviewed'), confirm: z.literal('KEEP') }),
])

const patchSchema = z.object({
  path: z.string().min(1).max(300),
  intent: z.enum(INVENTORY_INTENTS).optional(),
  cluster: z.string().trim().max(500).nullable().optional(),
  status: z.enum(INVENTORY_STATUSES).optional(),
  is_primary: z.boolean().optional(),
  competing_path: z.string().trim().max(300).nullable().optional(),
  decision: z.enum(['approved', 'declined']).nullable().optional(),
  target_path: z.string().trim().max(300).nullable().optional(),
  indexable: z.boolean().optional(),
  note: z.string().trim().max(1000).nullable().optional(),
})

export async function GET(request: NextRequest) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  // Agent keys reach this route only with a scope that names it (middleware).
  if (!caller.isAdmin && !caller.isAgent) {return seoForbidden()}
  try {
    const supabase = createServerSupabase()
    if ((await seoSchemaVersion(supabase)) < SEO_SCHEMA.inventory) {return NextResponse.json(NEEDS, { status: 409 })}
    const rows = await loadInventory(supabase)
    return NextResponse.json({ inventory: rows, summary: inventorySummary(rows) })
  } catch (err) {
    return failed(err, 'GET /api/admin/seo/inventory')
  }
}

export async function POST(request: NextRequest) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!caller.isAdmin) {return seoForbidden()}
  try {
    const parsed = postSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const supabase = createServerSupabase()
    if ((await seoSchemaVersion(supabase)) < SEO_SCHEMA.inventory) {return NextResponse.json(NEEDS, { status: 409 })}

    if (parsed.data.action === 'sync') {
      const result = await syncInventory(supabase)
      return NextResponse.json({ message: `Inventory synced: ${result.added} added, ${result.missing} gone from their source`, ...result })
    }
    if (parsed.data.action === 'keep_unreviewed') {
      const paths = bulkKeepPaths(await loadInventory(supabase))
      const now = new Date().toISOString()
      for (let i = 0; i < paths.length; i += 200) {
        const { error } = await supabase.from('seo_url_inventory')
          .update({ status: 'keep', last_reviewed_at: now, last_reviewed_by: caller.userId, updated_at: now })
          .in('path', paths.slice(i, i + 200)).eq('status', 'unreviewed')
        if (error) {throw error}
      }
      logAdminAction({
        request, adminId: caller.userId, action: 'seo_inventory_bulk_keep', targetType: 'seo_url_inventory', targetId: 'bulk',
        reason: `Marked ${paths.length} unreviewed, non-competing rows as keep`, after: { rows: paths.length },
      })
      return NextResponse.json({ message: `Marked ${paths.length} rows as keep`, rows: paths.length })
    }
    const path = parsed.data.path.replace(/(.)\/$/, '$1')
    if (!isOverridePath(path)) {return NextResponse.json({ error: 'path: a public path like /blog/post-slug' }, { status: 400 })}
    if (isProfilePath(path)) {return NextResponse.json({ error: 'Creator and campaign pages are not part of the inventory (the technical scan covers them)' }, { status: 400 })}
    const now = new Date().toISOString()
    const { error } = await supabase.from('seo_url_inventory').insert({
      path, source: 'manual', title: parsed.data.title || null, canonical_path: path, first_seen_at: now, last_seen_at: now, updated_at: now,
    })
    if (error) {
      if (error.code === '23505') {return NextResponse.json({ error: `${path} is already in the inventory` }, { status: 409 })}
      throw error
    }
    return NextResponse.json({ message: `Added ${path}` }, { status: 201 })
  } catch (err) {
    return failed(err, 'POST /api/admin/seo/inventory')
  }
}

export async function PATCH(request: NextRequest) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!caller.isAdmin) {return seoForbidden()}
  try {
    const parsed = patchSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const supabase = createServerSupabase()
    if ((await seoSchemaVersion(supabase)) < SEO_SCHEMA.inventory) {return NextResponse.json(NEEDS, { status: 409 })}
    const { path, ...change } = parsed.data
    const row = await loadInventoryRow(supabase, path)
    if (!row) {return NextResponse.json({ error: 'Not in the inventory' }, { status: 404 })}

    const next = { ...row, ...change, cluster: change.cluster === undefined ? row.cluster : change.cluster || null }
    if (next.competing_path) {
      if (next.competing_path === path) {return NextResponse.json({ error: 'A page does not compete with itself' }, { status: 400 })}
      if (!(await loadInventoryRow(supabase, next.competing_path))) {return NextResponse.json({ error: `${next.competing_path} is not in the inventory` }, { status: 400 })}
    }
    if (!NEEDS_DECISION.includes(next.status)) {
      next.decision = null
      next.target_path = null
    }
    if (next.target_path === path) {return NextResponse.json({ error: 'A page does not merge or redirect into itself' }, { status: 400 })}
    if (next.decision === 'approved' && !next.target_path) {
      return NextResponse.json({ error: 'An approved merge or redirect needs the page it goes into' }, { status: 400 })
    }
    if (next.is_primary && (!next.cluster || next.intent === 'unknown' || !['keep', 'refresh'].includes(next.status))) {
      return NextResponse.json({ error: 'A primary page needs an intent, a cluster and the status Keep or Refresh' }, { status: 400 })
    }
    // A page leaving keep / refresh stops being primary.
    if (!['keep', 'refresh'].includes(next.status)) {next.is_primary = false}

    if (next.is_primary && next.cluster) {
      const { error } = await supabase.from('seo_url_inventory').update({ is_primary: false, updated_at: new Date().toISOString() })
        .eq('intent', next.intent).ilike('cluster', next.cluster.replace(/[%_\\]/g, '\\$&')).eq('is_primary', true).neq('path', path)
      if (error) {throw error}
    }
    const now = new Date().toISOString()
    const { data, error } = await supabase.from('seo_url_inventory').update({
      intent: next.intent, cluster: next.cluster, status: next.status,
      is_primary: next.is_primary, competing_path: next.competing_path ?? null, indexable: next.indexable, note: next.note ?? null,
      decision: next.decision ?? null, target_path: next.target_path ?? null,
      ...(next.decision !== row.decision ? { decided_at: next.decision ? now : null, decided_by: next.decision ? caller.userId : null } : {}),
      last_reviewed_at: now, last_reviewed_by: caller.userId, updated_at: now,
    }).eq('path', path).select(INVENTORY_COLUMNS).single()
    if (error) {
      if (error.code === '23505') {return NextResponse.json({ error: 'Another page is already primary for this intent and cluster' }, { status: 409 })}
      if (error.code === '23514') {return NextResponse.json({ error: 'That combination is not allowed (check the primary and competing page)' }, { status: 400 })}
      throw error
    }
    logAdminAction({ request, adminId: caller.userId, action: 'seo_inventory_classified', targetType: 'seo_url', targetId: path, reason: 'URL inventory review', before: row as unknown as Record<string, unknown>, after: data as unknown as Record<string, unknown> })
    return NextResponse.json({ message: `Saved ${path}`, row: data })
  } catch (err) {
    return failed(err, 'PATCH /api/admin/seo/inventory')
  }
}
