'use client'

import { COUNTRIES, NICHES, PLATFORMS, platformName } from '@/utils/constants'
import {
  BRAND_CONTACTS_TARGET, CHANNEL_LABELS, CHANNELS, CONTACT_ROLE_TAG_LABELS, LINK_LABELS, LIST_LABELS, leadLinks, listsFor, primaryLink, viaLabel,
  type ContactRoleTag, type LeadType,
} from '@/lib/outreach/rules'
import { cn } from '@/lib/utils'
import type { OutreachLeadRow, OutreachTeamMember } from '@/lib/outreach/types'
import { countryName } from '@/lib/outreach/database'
import type { CellEditor } from '@/components/admin/outreach/EditableCell'
import { ExternalLink, formatCount, LinkIcon, LinkIcons, StatusBadge } from '@/components/admin/outreach/ui'

// One brand contact's role in the Contacts cell; the full label on hover.
const ROLE_BADGES: Record<ContactRoleTag, { short: string; cls: string }> = {
  decision_maker: { short: 'DM', cls: 'bg-violet-900/60 text-violet-200' },
  marketing: { short: 'MKT', cls: 'bg-sky-900/60 text-sky-200' },
  partnerships: { short: 'PART', cls: 'bg-emerald-900/60 text-emerald-200' },
  unknown: { short: '?', cls: 'bg-slate-800 text-slate-400' },
}

function RoleBadge({ role }: { role: string }) {
  const r = (role in ROLE_BADGES ? role : 'unknown') as ContactRoleTag
  const label = r === 'unknown' ? 'Unknown' : CONTACT_ROLE_TAG_LABELS[r]
  return (
    <span title={label} aria-label={label} className={cn('rounded px-1 text-[10px] font-semibold leading-4', ROLE_BADGES[r].cls)}>
      {ROLE_BADGES[r].short}
    </span>
  )
}

// Column definitions for the creator and brand tables. `field` is what a
// cell edit PATCHes; columns without one are read-only. Extra columns
// (batch, tags, ...) read and write lead.extra[key].

export type ColumnKind =
  | 'text' | 'email' | 'url' | 'int' | 'number' | 'platform' | 'country' | 'niche' | 'channel'
  | 'owner' | 'bool' | 'status' | 'date' | 'extra' | 'links' | 'list' | 'contacts' | 'via'

export interface LeadColumn {
  id: string
  label: string
  kind: ColumnKind
  field?: string
  extraKey?: string
  sort?: string
  defaultVisible?: boolean
  // Name / Company: shown as a link to the lead's main profile. The cell
  // then edits through its pencil icon, so clicking the link never edits.
  profileLink?: boolean
}

const col = (id: string, label: string, kind: ColumnKind, opts: Partial<LeadColumn> = {}): LeadColumn => ({
  id, label, kind, field: kind === 'date' || kind === 'links' || kind === 'contacts' || kind === 'via' ? undefined : id, ...opts,
})

export const CREATOR_COLUMNS: LeadColumn[] = [
  col('name', 'Name', 'text', { sort: 'name', defaultVisible: true, profileLink: true }),
  col('links', 'Links', 'links', { defaultVisible: true }),
  col('profile_url', 'Profile URL', 'url'),
  col('platform', 'Platform', 'platform', { sort: 'platform', defaultVisible: true }),
  col('country', 'Country', 'country', { sort: 'country', defaultVisible: true }),
  col('niche', 'Niche', 'niche', { sort: 'niche', defaultVisible: true }),
  col('subscribers', 'Subs', 'int', { sort: 'subscribers', defaultVisible: true }),
  col('avg_views', 'Avg views', 'int', { sort: 'avg_views', defaultVisible: true }),
  col('engagement_pct', 'Eng %', 'number', { sort: 'engagement_pct' }),
  col('does_sponsorships', 'Sponsors?', 'bool'),
  col('sponsor_brands', 'Sponsor brands', 'text'),
  col('email', 'Email', 'email', { defaultVisible: true }),
  col('instagram', 'Instagram', 'url'),
  col('x', 'X', 'url'),
  col('linkedin', 'LinkedIn', 'url'),
  col('tiktok', 'TikTok', 'url'),
  col('website', 'Website', 'url'),
  col('owner_user_id', 'Owner', 'owner', { defaultVisible: true }),
  col('list', 'List', 'list', { defaultVisible: true }),
  col('channel', 'Channel', 'channel'),
  // Read-only: the mailbox address of the latest send, or the DM platform.
  col('contacted_via', 'Contacted via', 'via', { defaultVisible: true }),
  col('status', 'Status', 'status', { sort: 'status', defaultVisible: true, field: undefined }),
  col('date_contacted', 'Contacted', 'date', { sort: 'date_contacted', defaultVisible: true }),
  col('follow_up_date', 'Follow-up', 'date', { sort: 'follow_up_date', defaultVisible: true }),
  col('notes', 'Notes', 'text'),
  col('source', 'Source', 'text'),
]

export const BRAND_COLUMNS: LeadColumn[] = [
  col('company', 'Company', 'text', { sort: 'company', defaultVisible: true, profileLink: true }),
  col('links', 'Links', 'links', { defaultVisible: true }),
  // Several people per brand (contacts migration): count + primary; the row expands.
  col('contacts', 'Contacts', 'contacts', { defaultVisible: true }),
  col('website', 'Website', 'url'),
  col('domain', 'Domain', 'text', { defaultVisible: true }),
  col('country', 'Country', 'country', { sort: 'country', defaultVisible: true }),
  col('product', 'Product', 'text'),
  col('team_size', 'Team', 'text', { sort: 'team_size' }),
  col('why_them', 'Why them', 'text'),
  col('score', 'Score', 'number', { sort: 'score', defaultVisible: true }),
  // Primary contact (a copy of it, once contacts exist). Edits go to that contact.
  col('contact_name', 'Contact', 'text', { defaultVisible: true }),
  col('role', 'Role', 'text', { defaultVisible: true }),
  col('email', 'Email', 'email', { defaultVisible: true }),
  col('linkedin', 'LinkedIn', 'url'),
  col('owner_user_id', 'Owner', 'owner', { defaultVisible: true }),
  col('list', 'List', 'list', { defaultVisible: true }),
  col('channel', 'Channel', 'channel'),
  // Read-only: the mailbox address of the latest send, or the DM platform.
  col('contacted_via', 'Contacted via', 'via', { defaultVisible: true }),
  col('status', 'Status', 'status', { sort: 'status', defaultVisible: true, field: undefined }),
  col('date_contacted', 'Contacted', 'date', { sort: 'date_contacted', defaultVisible: true }),
  col('follow_up_date', 'Follow-up', 'date', { sort: 'follow_up_date', defaultVisible: true }),
  col('notes', 'Notes', 'text'),
  col('source', 'Source', 'text'),
]

// Extra fields the import files bring in; any other key found on the page
// is offered in the column picker too.
export const KNOWN_EXTRAS: Record<LeadType, string[]> = {
  creator: ['date_found', 'found_by', 'views_to_subs', 'days_since_last_upload', 'uploads_last_30d', 'recent_video_titles'],
  brand: ['batch', 'batch_year', 'industry', 'locations', 'tags', 'is_hiring', 'sponsors_creators', 'sponsor_creators', 'yc_url', 'creators_count', 'first_seen'],
}

export function extraColumn(key: string): LeadColumn {
  return { id: `extra.${key}`, label: key.replace(/_/g, ' '), kind: 'extra', field: 'extra', extraKey: key }
}

export function cellValue(lead: OutreachLeadRow, c: LeadColumn): string {
  const raw = c.kind === 'extra' ? lead.extra?.[c.extraKey ?? ''] : (lead as unknown as Record<string, unknown>)[c.id]
  if (raw === null || raw === undefined) {return ''}
  if (c.kind === 'bool') {return raw === true ? 'true' : raw === false ? 'false' : ''}
  // Stored as the code ("US"), shown and edited as the name; the server
  // stores a typed name as the code again.
  if (c.kind === 'country') {return countryName(String(raw))}
  return String(raw)
}

export function cellDisplay(
  lead: OutreachLeadRow,
  c: LeadColumn,
  ownerName: (id: string | null) => string,
  leadType: LeadType,
  mailboxAddress: (id: string | null) => string | null = () => null,
): React.ReactNode {
  const v = cellValue(lead, c)
  const record = lead as unknown as Record<string, unknown>
  if (c.profileLink) {
    const link = primaryLink(leadType, record)
    if (!link) {return v || <Empty />}
    return (
      <a
        href={link.url}
        target="_blank"
        rel="noopener noreferrer"
        title={`Open ${LINK_LABELS[link.kind]}: ${link.url}`}
        className="inline-flex max-w-full items-center gap-1.5 text-violet-200 hover:text-violet-100 hover:underline"
      >
        <LinkIcon kind={link.kind} className="text-slate-400" />
        <span className="truncate">{v || link.url.replace(/^https?:\/\/(www\.)?/i, '')}</span>
      </a>
    )
  }
  switch (c.kind) {
    case 'links': return <LinkIcons links={leadLinks(leadType, record)} />
    case 'status': return <StatusBadge status={lead.status} />
    case 'list': return v ? LIST_LABELS[v] ?? v : <Empty />
    case 'contacts': {
      const cs = lead.contacts
      if (!cs) {return <Empty />}
      if (cs.count === 0) {return <span className="text-slate-500">None <span className="text-xs">(0 of {BRAND_CONTACTS_TARGET})</span></span>}
      // Role badges (schema 14): one per contact, primary first; "2 of 3".
      if (cs.roles) {
        return (
          <span className="inline-flex max-w-full items-center gap-1.5">
            <span className="inline-flex flex-shrink-0 gap-0.5">
              {cs.roles.map((r, i) => <RoleBadge key={i} role={r} />)}
            </span>
            <span className={cn('flex-shrink-0 text-xs', cs.count > BRAND_CONTACTS_TARGET ? 'text-amber-300' : 'text-slate-400')}
              title={cs.count > BRAND_CONTACTS_TARGET ? `More than ${BRAND_CONTACTS_TARGET} contacts (the plan is one per role)` : undefined}>
              {cs.count} of {BRAND_CONTACTS_TARGET}
            </span>
            <span className="truncate">{cs.primary?.name}</span>
          </span>
        )
      }
      return (
        <span className="inline-flex max-w-full items-center gap-1.5">
          <span className="rounded bg-slate-800 px-1.5 text-xs text-slate-300">{cs.count}</span>
          <span className="truncate">{cs.primary?.name}</span>
        </span>
      )
    }
    // Only once a send happened: the Channel column can be set by hand earlier.
    case 'via': return (lead.date_contacted && viaLabel(lead.channel, mailboxAddress(lead.mailbox_id))) || <Empty />
    case 'owner': return ownerName(lead.owner_user_id)
    case 'platform': return v ? (platformName(v) === 'Other platform' ? v : platformName(v)) : <Empty />
    case 'channel': return v ? CHANNEL_LABELS[v as keyof typeof CHANNEL_LABELS] ?? v : <Empty />
    case 'bool': return v === 'true' ? 'Yes' : v === 'false' ? 'No' : <Empty />
    case 'int': return v ? formatCount(Number(v)) : <Empty />
    case 'url': return v ? <ExternalLink href={v}>{v.replace(/^https?:\/\/(www\.)?/i, '')}</ExternalLink> : <Empty />
    case 'extra':
      return v ? (/^https?:\/\//i.test(v) ? <ExternalLink href={v}>{v.replace(/^https?:\/\/(www\.)?/i, '')}</ExternalLink> : v) : <Empty />
    default: return v || <Empty />
  }
}

function Empty() {
  return <span className="text-slate-600">–</span>
}

export function cellEditor(
  c: LeadColumn,
  ctx: { team: OutreachTeamMember[]; countries: string[]; niches: string[]; leadType: LeadType },
): CellEditor {
  switch (c.kind) {
    case 'list':
      return { type: 'select', options: listsFor(ctx.leadType).map((l) => ({ value: l, label: LIST_LABELS[l] })) }
    case 'platform':
      return { type: 'select', options: [{ value: '', label: 'None' }, ...PLATFORMS.map((p) => ({ value: p.id, label: p.name }))] }
    case 'channel':
      return { type: 'select', options: [{ value: '', label: 'None' }, ...CHANNELS.map((ch) => ({ value: ch, label: CHANNEL_LABELS[ch] }))] }
    case 'owner':
      return { type: 'select', options: [{ value: '', label: 'Unassigned' }, ...ctx.team.map((t) => ({ value: t.user_id, label: t.display_name }))] }
    case 'bool':
      return { type: 'select', options: [{ value: '', label: 'Unknown' }, { value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }] }
    case 'country':
      return { type: 'text', suggestions: [...new Set([...ctx.countries.map(countryName), ...COUNTRIES.map((x) => x.name)])].sort() }
    case 'niche':
      return { type: 'text', suggestions: [...new Set([...ctx.niches, ...NICHES])].sort() }
    case 'email':
      return { type: 'text', inputMode: 'email' }
    case 'url':
      return { type: 'text', inputMode: 'url' }
    case 'int':
    case 'number':
      return { type: 'text', inputMode: 'decimal' }
    default:
      return { type: 'text' }
  }
}
