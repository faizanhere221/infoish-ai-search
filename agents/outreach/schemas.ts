import { z } from 'zod'
import { AGENT_RATE_FORMATS } from '../../src/lib/outreach/database.ts'

// What each model call returns (structured output, checked with zod).

export const CATEGORIES = [
  'rates_shared', 'question', 'negotiation', 'not_interested', 'opt_out',
  'out_of_office', 'bounce', 'inbound_new', 'partner_manager', 'other',
] as const

// What the sender asked us about. Drafts mention payment methods / timing
// or budgets only when it is listed here.
export const ASKED_ABOUT = ['fees', 'payment_method', 'payment_timing', 'budget', 'dates', 'booking', 'brand', 'product'] as const

export const classifySchema = z.object({
  category: z.enum(CATEGORIES),
  confidence: z.enum(['high', 'medium', 'low']),
  sender_kind: z.enum(['creator', 'brand', 'agency_or_manager', 'service', 'unknown'])
    .describe('Who wrote, by their role, not by the topic. creator: the creator writing for themselves. agency_or_manager: anyone writing for one or more creators (talent agency, management company, network, assistant, team member), even when they quote rates or talk about brand deals. brand: a company that wants to pay creators to promote its own product. service: automated mail. unknown: none of these is clear.'),
  interested: z.boolean(),
  needs_reply: z.boolean(),
  manages_other_creators: z.boolean(),
  flags: z.array(z.enum(['legal_terms', 'payment_details', 'exclusivity', 'suspicious', 'asks_newsletter', 'mentions_budget']))
    .describe('exclusivity: only when they ask us to agree to or decide exclusivity terms. An exclusivity add-on price on a rate card is a rate, not this flag. payment_details: bank, payout or card details, or a request that we pay or send money; NOT payment terms they quote (those go in payment_terms).'),
  payment_terms: z.string().nullable().describe('Payment terms they quoted, in their words (for example "100% upfront", "50% before posting, 50% after", "net 30"), else null'),
  asked_about: z.array(z.enum(ASKED_ABOUT)).describe('What the sender asked us about, if anything'),
  summary: z.string(),
  signature_name: z.string().nullable().describe("The sender's name as signed, or null"),
  signature_title: z.string().nullable().describe("The sender's job title as signed, or null"),
})
export type Classified = z.infer<typeof classifySchema>

// Flags that send a reply to Faizan as a question with no draft. Exclusivity
// is not one of them, nor payment terms a creator quotes (payment_terms): the
// reply is drafted and the terms go in the item's note.
export const NEEDS_YOU_FLAGS = ['legal_terms', 'payment_details', 'suspicious'] as const

export const RATE_FORMAT_CODES = Object.keys(AGENT_RATE_FORMATS) as (keyof typeof AGENT_RATE_FORMATS)[]
export type RateFormatCode = keyof typeof AGENT_RATE_FORMATS
const CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'SGD', 'INR', 'PKR'] as const
const RATE_PLATFORMS = ['youtube', 'linkedin', 'twitter', 'tiktok', 'instagram'] as const
const COUNTRY_NAMES = ['United States', 'Canada', 'United Kingdom', 'Australia', 'Germany', 'Netherlands', 'India', 'Pakistan', 'Singapore'] as const

export const extractSchema = z.object({
  rates: z.array(z.object({
    format: z.enum(RATE_FORMAT_CODES as [RateFormatCode, ...RateFormatCode[]]),
    label: z.string().describe('Their own words for the format, e.g. "IG Reel", "Quote post"'),
    price: z.number(),
    currency: z.enum(CURRENCIES),
    usage_rights: z.boolean().nullable(),
    usage_note: z.string().nullable(),
  })).describe('Only formats in the fixed list. Anything else goes in other_rates.'),
  other_rates: z.array(z.string()).describe('Prices for formats outside the fixed list, as written, e.g. "Comment $15"'),
  availability: z.enum(['available', 'limited', 'booked']).nullable(),
  next_available_date: z.string().nullable().describe('YYYY-MM-DD or null'),
  min_lead_days: z.number().int().nullable(),
  payment_methods: z.array(z.enum(['wise', 'payoneer', 'bank', 'paypal'])),
  upfront_pct: z.number().nullable(),
  fee_on_top: z.boolean().describe('True only when they ask for Infoishai\'s 10% to be added on top of their rate instead of coming out of it, so the prices they gave are what they want to receive (net)'),
  audience_countries: z.array(z.string()).describe('Top audience countries, largest share first, with % when shown, e.g. "United States 42%"'),
  audience_languages: z.array(z.string()),
  past_collabs: z.array(z.string()),
  conditions: z.string().nullable().describe('Terms and conditions they set, in one or two plain sentences'),
  accounts_offered: z.array(z.string()).describe('Every account or handle the sender offers for paid posts (their own or ones they run or have access to), main account included'),
  persona_name: z.boolean().describe('True when the name looks like a celebrity or a fictional character (e.g. a famous author on a numbered handle)'),
  persona_reason: z.string().nullable(),
  unread_links: z.array(z.string()).describe('Links to media kits or rate cards in the email that were not attached here'),
  manager: z.object({
    is_manager: z.boolean(),
    name: z.string().nullable(),
    company: z.string().nullable(),
    type: z.enum(['agency', 'talent_manager', 'connector']).nullable(),
    countries: z.array(z.enum(COUNTRY_NAMES)),
    platforms: z.array(z.enum(RATE_PLATFORMS)),
    other_creators: z.string().nullable().describe('The creators they say they represent'),
    terms: z.string().nullable(),
  }),
})
// Read in its own call, only for messages with images or PDFs: the two
// together compile to a grammar the API refuses ("compiled grammar is too
// large"), which stopped every extract from 28 Dec 2026. Keep each schema
// under the limits in check.ts (SCHEMA_LIMITS) and run outreach:schema-check
// after changing one.
// The creator's own YouTube Studio analytics (screenshot or PDF), read as
// shown for the vetting checklist (src/lib/outreach/vetting.ts). Never a
// number worked out by the model, never YouTube API data.
export const vettingSchema = z.object({
  shown: z.boolean().describe('True only when an attached image or PDF shows the creator\'s YouTube Studio analytics: traffic sources or audience geography'),
  source: z.enum(['studio_screenshot', 'creator_pdf']).nullable().describe('studio_screenshot for an image, creator_pdf for a PDF'),
  period: z.enum(['28d', '90d']).nullable().describe('"Last 28 days" = 28d, "Last 90 days" = 90d; any other period or none shown = null'),
  ads_share_pct: z.number().nullable().describe('Traffic source "YouTube advertising" as % of views, exactly as shown; 0 only when it is shown as 0; null when not shown'),
  top_countries: z.array(z.object({ country: z.string(), pct: z.number() })).describe('Geography: each country with its % of views, exactly as shown, largest first'),
  date_shown: z.string().nullable().describe('The last day of the period shown, YYYY-MM-DD, or null'),
  attachment_names: z.array(z.string()).describe('File names of the images or PDFs these numbers come from'),
})
export type Vetting = z.infer<typeof vettingSchema>
export const NO_VETTING: Vetting = { shown: false, source: null, period: null, ads_share_pct: null, top_countries: [], date_shown: null, attachment_names: [] }

export type Extracted = z.infer<typeof extractSchema> & { vetting: Vetting }

// What only Faizan can answer. Anything else is answered (or asked) in the
// draft itself; 'none' means the draft is complete.
export const OPEN_POINT_TOPICS = [
  'pricing', 'dates', 'brand_details', 'deliverable_scope', 'legal', 'payment', 'exclusivity', 'usage_rights',
] as const
export const OPEN_POINT_LABELS: Record<(typeof OPEN_POINT_TOPICS)[number], string> = {
  pricing: 'pricing or rates to offer', dates: 'launch or campaign dates', brand_details: 'brand details',
  deliverable_scope: 'deliverable scope a brand must decide', legal: 'legal terms', payment: 'payment',
  exclusivity: 'exclusivity', usage_rights: 'usage rights',
}

export const draftSchema = z.object({
  body: z.string().describe('The reply text, ending with a sign-off line such as "Best,". No name, title or company line.'),
  open_point: z.object({
    topic: z.enum(OPEN_POINT_TOPICS),
    question: z.string().describe('The question for Faizan, one or two sentences'),
  }).nullable().describe('Only when they asked something only Faizan can answer (pricing or rates to offer, launch or campaign dates, brand details, deliverable scope a brand must decide, legal, payment, exclusivity terms they ask us to agree to (an exclusivity fee on a rate card is a rate, not an open point), usage rights). Draft the rest of the reply anyway. Else null.'),
  note_for_reviewer: z.string().nullable().describe('One or two short sentences, or null'),
})
export type Draft = z.infer<typeof draftSchema>

export const lessonSchema = z.object({
  lesson: z.string(),
  proposed_rule: z.string().nullable().describe('A one-line playbook rule, or null when the change was a one-off'),
})
