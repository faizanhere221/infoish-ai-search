import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { infoishaiProfiles } from '@/lib/outreach/database-server'
import { editLead } from '@/lib/outreach/edit'
import { outreachFeatures } from '@/lib/outreach/schema'
import {
  adminOnly, getOutreachCaller, leadAccess, leadNotFound, leadTable, leadTypeFromSegment, unauthorized, withDncFlags,
} from '@/lib/outreach/server'
import type { OutreachLead } from '@/lib/outreach/types'
import { leadFieldSources, withYouTube } from '@/lib/outreach/youtube-server'
import { withBlocks } from '@/lib/outreach/blocks-server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

type Params = { params: { type: string; leadId: string } }

// GET: one lead with its DNC flag and last 50 activity rows. Members: their
// own leads only (anyone else's answers 404).
export async function GET(request: NextRequest, { params }: Params) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  const leadType = leadTypeFromSegment(params.type)
  if (!leadType) {return NextResponse.json({ error: 'Not found' }, { status: 404 })}

  try {
    const supabase = createServerSupabase()
    if (!(await leadAccess(supabase, caller, leadType, params.leadId))) {return leadNotFound()}
    const { data, error } = await supabase.from(leadTable(leadType)).select('*').eq('lead_id', params.leadId).maybeSingle()
    if (error) {
      captureError(error, { route: 'GET /api/admin/outreach/leads/[leadId]' })
      return NextResponse.json({ error: 'Failed to load lead' }, { status: 500 })
    }
    if (!data) {return NextResponse.json({ error: 'Lead not found' }, { status: 404 })}

    // subject (first contact) after outreach_followups_migration.sql
    const features = await outreachFeatures(supabase)
    const { followUps } = features
    const [shownLead] = await withDncFlags(supabase, await withYouTube(supabase, leadType, [data as OutreachLead], features, { shown: true }))
    // Blocked from campaigns: every caller sees it, admins also the reason.
    // Agent 5 reads it here and skips replies / Database updates.
    const [lead] = leadType === 'creator' ? await withBlocks(supabase, features, [shownLead], caller.isAdmin) : [shownLead]
    const { data: activity } = await supabase
      .from('outreach_activity')
      .select(`id, user_id, action, mailbox_id, channel, changes, undone_at, created_at${followUps ? ', subject' : ''}`)
      .eq('lead_type', leadType)
      .eq('lead_id', params.leadId)
      .order('created_at', { ascending: false })
      .limit(50)

    // Creators: the public infoishai.com/creators username when the lead's
    // email (or an alternate email) signed up, else null. Agent 5 picks the
    // marketplace fee line from it.
    let onInfoishai: string | null = null
    if (leadType === 'creator') {
      const extra = (data.extra ?? {}) as { alt_emails?: unknown }
      const alts = Array.isArray(extra.alt_emails) ? extra.alt_emails.filter((e): e is string => typeof e === 'string') : []
      const emails = [data.email_norm as string | null, ...alts.map((e) => e.trim().toLowerCase())].filter((e): e is string => !!e)
      if (emails.length) {
        const profiles = await infoishaiProfiles(supabase, emails)
        onInfoishai = emails.map((e) => profiles.get(e)).find((u): u is string => !!u) ?? null
      }
    }

    // Where each field came from (youtube_api / web / manual), schema 17.
    const fieldSource = await leadFieldSources(supabase, leadType, data as Record<string, unknown>, features)
    return NextResponse.json({ lead, activity: activity ?? [], on_infoishai: onInfoishai, field_source: fieldSource })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/leads/[leadId]' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// PATCH: edit lead fields from an inline cell or the edit panel. Status
// moves through actions (or the admin bulk change), never here. Members
// edit everything except the owner (admins only). See editLead() for the
// validation, duplicate and DNC rules; every change is logged as 'edited'.
export async function PATCH(request: NextRequest, { params }: Params) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  const leadType = leadTypeFromSegment(params.type)
  if (!leadType) {return NextResponse.json({ error: 'Not found' }, { status: 404 })}

  try {
    const body = await request.json().catch(() => null)
    const supabase = createServerSupabase()
    if (!(await leadAccess(supabase, caller, leadType, params.leadId))) {return leadNotFound()}
    const outcome = await editLead(supabase, caller, leadType, params.leadId, body)
    return NextResponse.json(outcome.body, { status: outcome.status })
  } catch (err) {
    captureError(err, { route: 'PATCH /api/admin/outreach/leads/[leadId]' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// DELETE (admin): soft delete. The row, its keys (still block duplicates)
// and its activity stay; an admin restores it from the Deleted filter.
export async function DELETE(request: NextRequest, { params }: Params) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin) {return adminOnly()}
  const leadType = leadTypeFromSegment(params.type)
  if (!leadType) {return NextResponse.json({ error: 'Not found' }, { status: 404 })}

  try {
    const supabase = createServerSupabase()
    const { data, error } = await supabase.rpc('outreach_delete_leads', {
      p_lead_type: leadType,
      p_lead_ids: [params.leadId],
      p_user_id: caller.userId,
    })
    if (error) {
      captureError(error, { route: 'DELETE /api/admin/outreach/leads/[leadId]' })
      return NextResponse.json({ error: 'Failed to delete lead' }, { status: 500 })
    }
    if (Number(data ?? 0) === 0) {
      const { data: row } = await supabase.from(leadTable(leadType)).select('lead_id').eq('lead_id', params.leadId).maybeSingle()
      return row
        ? NextResponse.json({ message: 'Lead already deleted' })
        : NextResponse.json({ error: 'Lead not found' }, { status: 404 })
    }
    return NextResponse.json({ message: `${params.leadId} deleted` })
  } catch (err) {
    captureError(err, { route: 'DELETE /api/admin/outreach/leads/[leadId]' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
