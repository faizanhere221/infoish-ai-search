import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { buildBuckets, type Bucket, type RateInput } from '@/lib/tools/rate-calculator'

// Server side of the rate calculator: reads the Creator Database rates and
// returns only the aggregated buckets (rules in rate-calculator.ts). The
// one place outside /api/admin/outreach/* that reads these tables, and it
// never returns a row, a name or a single creator's price. Runs at page
// build / revalidation (the page revalidates daily).

type Supabase = ReturnType<typeof createServerSupabase>

export interface RateStats {
  buckets: Bucket[]
  quotes: number
  updated_at: string
}

const PAGE = 1000
const MAX_ROWS = 20_000

async function allRows<T>(fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; from < MAX_ROWS; from += PAGE) {
    const { data, error } = await fetchPage(from, from + PAGE - 1)
    if (error) {throw error}
    out.push(...(data ?? []))
    if (!data || data.length < PAGE) {break}
  }
  return out
}

interface RateRow { lead_id: string; platform: string; format: string; price: number | string; currency: string; quoted_at: string | null; created_at: string }
interface DbRow { lead_id: string; followers: Record<string, unknown> | null; audience_countries: string[] | null }
interface LeadRow { lead_id: string; niche: string | null }

export async function loadRateStats(now: Date = new Date()): Promise<RateStats> {
  const empty = { buckets: [], quotes: 0, updated_at: now.toISOString() }
  try {
    const supabase: Supabase = createServerSupabase()
    const [rates, entries] = await Promise.all([
      allRows<RateRow>((a, b) => supabase.from('outreach_creator_rates').select('lead_id, platform, format, price, currency, quoted_at, created_at').order('id').range(a, b)),
      allRows<DbRow>((a, b) => supabase.from('outreach_creator_db').select('lead_id, followers, audience_countries').is('removed_at', null).order('lead_id').range(a, b)),
    ])
    const db = new Map(entries.map((e) => [e.lead_id, e]))
    const ids = Array.from(new Set(rates.map((r) => r.lead_id).filter((id) => db.has(id))))
    const leads = new Map<string, LeadRow>()
    for (let i = 0; i < ids.length; i += 200) {
      const { data, error } = await supabase.from('outreach_creators').select('lead_id, niche').in('lead_id', ids.slice(i, i + 200)).is('deleted_at', null)
      if (error) {throw error}
      for (const l of (data ?? []) as LeadRow[]) {leads.set(l.lead_id, l)}
    }
    const input: RateInput[] = []
    for (const r of rates) {
      const entry = db.get(r.lead_id)
      const lead = leads.get(r.lead_id)
      if (!entry || !lead) {continue}
      const f = entry.followers?.[r.platform]
      input.push({
        lead_id: r.lead_id, platform: r.platform, format: r.format, price: Number(r.price), currency: r.currency,
        quoted_at: r.quoted_at, created_at: r.created_at,
        followers: typeof f === 'number' ? f : typeof f === 'string' && /^\d+$/.test(f) ? Number(f) : null,
        audience_countries: entry.audience_countries ?? [], niche: lead.niche,
      })
    }
    const buckets = buildBuckets(input, now)
    // Quotes behind the shown buckets only (the "all sizes" level holds every usable quote once).
    const quotes = buckets.filter((b) => b.key.endsWith('|*|*|*')).reduce((n, b) => n + b.quotes, 0)
    return { buckets, quotes, updated_at: now.toISOString() }
  } catch (err) {
    captureError(err, { where: 'loadRateStats' })
    return empty
  }
}
