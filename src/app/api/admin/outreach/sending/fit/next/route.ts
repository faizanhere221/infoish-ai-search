import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { karachiToday } from '@/lib/outreach/rules'
import { FIT_PAGES_PER_DAY } from '@/lib/outreach/sending'
import { loadEmailNames, loadSendSettings } from '@/lib/outreach/sending-server'
import { NEEDS_SENDING_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { agentOnly, getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const FIT_RECHECK_DAYS = 90

const homepage = (website: string | null, domain: string | null): string | null => {
  const raw = (website ?? '').trim() || (domain ? `https://${domain.trim()}` : '')
  if (!raw) {return null}
  try {
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`)
    if (!u.hostname.includes('.')) {return null}
    return `https://${u.hostname}/`
  } catch {
    return null
  }
}

// GET /api/admin/outreach/sending/fit/next?limit= (a key with fit:check)
// The next brands waiting for a first line (no signal to write one from),
// best score first, with no fit check in the last 90 days, then ready Apollo
// brands with no name for emails yet (their homepage gives one): their
// homepage URL only. Empty when the switch is off or today's 40 pages are used.
export async function GET(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAgent) {return agentOnly()}
  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).sending) {return NextResponse.json(NEEDS_SENDING_MIGRATION, { status: 409 })}
    const settings = await loadSendSettings(supabase)
    const today = karachiToday()
    const { count } = await supabase.from('brand_fit_checks').select('id', { count: 'exact', head: true }).eq('checked_on', today)
    const left = Math.max(0, FIT_PAGES_PER_DAY - (count ?? 0))
    if (!settings.fitCheck || left === 0) {return NextResponse.json({ on: settings.fitCheck, left, items: [] })}
    const limit = Math.min(Math.max(Number(request.nextUrl.searchParams.get('limit')) || 10, 1), left, 20)

    const { data, error } = await supabase.rpc('outreach_send_queue', { p_limit: 500, p_offset: 0, p_ready_only: false })
    if (error) {throw error}
    const all = (data as { items?: { lead_id: string; company: string | null; website: string | null; domain: string | null; list: string | null; waiting: string | null; fit: unknown }[] } | null)?.items ?? []
    const noLine = all.filter((i) => i.waiting === 'no_line')
    // Ready Apollo brands with no name for emails yet: their homepage gives
    // one (after outreach_email_name_migration.sql). Read once per recheck
    // window; a read that found no name ('') is not repeated in it.
    const ready = all.filter((i) => i.waiting === null && i.list === 'apollo')
    const names = ready.length ? await loadEmailNames(supabase, ready.map((i) => i.lead_id)) : new Map()
    const needName = ready.filter((i) => !names.get(i.lead_id))
    const since = new Date(Date.now() - FIT_RECHECK_DAYS * 86_400_000).toISOString()
    const recent = new Set<string>()
    if (noLine.length) {
      const { data: checks, error: cErr } = await supabase.from('brand_fit_checks').select('lead_id').in('lead_id', noLine.map((i) => i.lead_id)).gte('created_at', since)
      if (cErr) {throw cErr}
      for (const c of checks ?? []) {recent.add(c.lead_id as string)}
    }
    const nameRead = new Set<string>()
    let nameColumn = true
    if (needName.length) {
      const { data: reads, error: rErr } = await supabase.from('brand_fit_checks').select('lead_id').in('lead_id', needName.map((i) => i.lead_id))
        .not('site_name', 'is', null).gte('created_at', since)
      if (rErr && rErr.code !== '42703' && rErr.code !== 'PGRST204') {throw rErr}
      if (rErr) {nameColumn = false}
      for (const c of reads ?? []) {nameRead.add(c.lead_id as string)}
    }
    const waiting = [...noLine.filter((i) => !recent.has(i.lead_id)), ...(nameColumn ? needName.filter((i) => !nameRead.has(i.lead_id)) : [])]
    const items: { lead_id: string; company: string | null; url: string }[] = []
    for (const i of waiting) {
      if (items.length >= limit) {break}
      const url = homepage(i.website, i.domain)
      if (url) {items.push({ lead_id: i.lead_id, company: i.company, url })}
    }
    return NextResponse.json({ on: true, left, items })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/sending/fit/next' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
