import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { BRAND_CONTACT_COLUMNS, brandContactExportRows, karachiToday, toCsv } from '@/lib/outreach/rules'
import {
  fetchAllRows, getOutreachCaller, leadListQuery, leadTypeFromSegment, loadTeam, parseLeadFilters, scopeToCaller,
  storedLeadDncKeys, teamNameMap, unauthorized,
} from '@/lib/outreach/server'
import { NEEDS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import type { OutreachLead } from '@/lib/outreach/types'
import { isDerivedMetricKey } from '@/lib/outreach/youtube'
import { applyRetentionFilters } from '@/lib/outreach/youtube-server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const MAX_EXPORT_ROWS = 50_000

const CREATOR_COLUMNS = [
  'lead_id', 'name', 'platform', 'profile_url', 'country', 'niche', 'subscribers',
  'median_views_creator_provided', 'engagement_pct_creator_provided', 'does_sponsorships', 'sponsor_brands', 'email', 'instagram', 'x', 'linkedin',
  'tiktok', 'website', 'list', 'owner', 'mailbox', 'channel', 'status', 'do_not_contact', 'date_contacted',
  'follow_up_date', 'followed_up_date', 'replied_at', 'notes', 'source', 'created_at', 'updated_at',
]
const BRAND_COLUMNS = [
  'lead_id', 'company', 'website', 'domain', 'country', 'product', 'team_size', 'why_them', 'score',
  'contact_name', 'role', 'email', 'linkedin', 'list', 'owner', 'mailbox', 'channel', 'status', 'do_not_contact',
  'date_contacted', 'follow_up_date', 'followed_up_date', 'replied_at', 'notes', 'source', 'created_at', 'updated_at',
]

// GET /api/admin/outreach/leads/creators|brands/export: CSV of the table
// with the same filters as the list route (no paging, up to 50,000 rows).
// Brands with ?format=contacts: one row per active contact (brand_id,
// company, domain, contact_id, name, title, email, linkedin, role_tag,
// contact_status), a brand with none one empty row: the file the Brand
// contacts import reads back (BRAND_CONTACT_COLUMNS).
export async function GET(request: NextRequest, { params }: { params: { type: string } }) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  const leadType = leadTypeFromSegment(params.type)
  if (!leadType) {return NextResponse.json({ error: 'Not found' }, { status: 404 })}

  try {
    const supabase = createServerSupabase()
    // Deleted leads never go into an export.
    const features = await outreachFeatures(supabase)
    // Members export their own leads only, whatever owner filter they send.
    const filters = scopeToCaller({ ...parseLeadFilters(leadType, request.nextUrl.searchParams, caller.userId), deleted: false }, caller)
    if (!features.lists) {filters.list = null}
    if (!features.assignment) {filters.stale = false}
    if (!features.retention) {filters.ytDue = false}
    await applyRetentionFilters(supabase, leadType, filters, features)
    const stored = await fetchAllRows<OutreachLead>(
      (from, to) => leadListQuery(supabase, leadType, filters, false).range(from, to),
      MAX_EXPORT_ROWS,
    )
    if (leadType === 'brand' && request.nextUrl.searchParams.get('format') === 'contacts') {
      if (!features.contacts) {return NextResponse.json(NEEDS_MIGRATION, { status: 409 })}
      return await contactsCsv(supabase, stored, features)
    }
    // Nothing calculated from YouTube data goes out: median views and
    // engagement are the creator-provided figures, and derived extra keys
    // (uploads per month, views to subscribers) are left out.
    const leads = stored

    const [team, dncRows, mailboxRows] = await Promise.all([
      loadTeam(supabase),
      fetchAllRows<{ key_type: string; key_value: string }>(
        (from, to) => supabase.from('outreach_dnc').select('key_type, key_value').order('id').range(from, to),
        200_000,
      ),
      supabase.from('outreach_mailboxes').select('id, address'),
    ])
    const names = teamNameMap(team)
    const dnc = new Set(dncRows.map((d) => `${d.key_type}:${d.key_value}`))
    const mailboxes = new Map((mailboxRows.data ?? []).map((m) => [m.id as string, m.address as string]))

    // Every extra field (batch, tags, yc_url, ...) gets its own extra.<name> column.
    const extraKeys = [...new Set(leads.flatMap((l) => Object.keys(l.extra ?? {})))].filter((k) => !isDerivedMetricKey(k)).sort()
    const rows = leads.map((l) => ({
      ...l,
      median_views_creator_provided: 'avg_views' in l ? l.avg_views ?? '' : '',
      engagement_pct_creator_provided: 'engagement_pct' in l ? l.engagement_pct ?? '' : '',
      ...Object.fromEntries(extraKeys.map((k) => [`extra.${k}`, l.extra?.[k] ?? ''])),
      owner: l.owner_user_id ? names.get(l.owner_user_id) ?? l.owner_user_id : '',
      mailbox: l.mailbox_id ? mailboxes.get(l.mailbox_id) ?? '' : '',
      do_not_contact: storedLeadDncKeys(l).some((k) => dnc.has(`${k.type}:${k.value}`)) ? 'yes' : '',
    }))

    const baseColumns = leadType === 'creator' ? CREATOR_COLUMNS : BRAND_COLUMNS
    const csv = toCsv([...baseColumns, ...extraKeys.map((k) => `extra.${k}`)], rows)
    const file = `outreach_${leadType}s_${karachiToday()}.csv`
    // UTF-8 BOM so Excel opens non-ASCII names correctly.
    return new NextResponse(String.fromCharCode(0xfeff) + csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${file}"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/leads/export' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

type ContactRow = Parameters<typeof brandContactExportRows>[1][number]

// Active contacts of the exported brands (200 brands per query).
async function contactsCsv(
  supabase: ReturnType<typeof createServerSupabase>,
  brands: OutreachLead[],
  features: Awaited<ReturnType<typeof outreachFeatures>>,
) {
  const cols = `id, lead_id, first_name, last_name, title, email, linkedin, status, created_at, is_primary${features.contactRoleTag ? ', role_tag' : ''}`
  const contacts: ContactRow[] = []
  for (let i = 0; i < brands.length; i += 200) {
    const ids = brands.slice(i, i + 200).map((b) => b.lead_id)
    const rows = await fetchAllRows<ContactRow>((from, to) => {
      let q = supabase.from('outreach_brand_contacts').select(cols).in('lead_id', ids)
      if (features.contactRemoval) {q = q.is('deleted_at', null)}
      return q.order('lead_id').order('is_primary', { ascending: false }).order('created_at').order('id').range(from, to)
    }, 200_000)
    contacts.push(...rows)
  }
  const rows = brandContactExportRows(
    brands.map((b) => {
      const r = b as unknown as Record<string, string | null>
      return { lead_id: b.lead_id, company: r.company ?? null, domain: r.domain ?? null, website: r.website ?? null }
    }),
    contacts,
  )
  const csv = toCsv([...BRAND_CONTACT_COLUMNS], rows)
  return new NextResponse(String.fromCharCode(0xfeff) + csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="brand_contacts_${karachiToday()}.csv"`,
      'Cache-Control': 'no-store',
    },
  })
}
