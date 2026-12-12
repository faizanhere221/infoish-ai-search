// The facts GET /api/admin/outreach/briefing returns (src/lib/outreach/briefing.ts,
// BriefingFacts). Kept here because the runner can't import app code with @/ paths.

export interface BriefingApproval {
  id: string
  type: string
  priority: string
  agent: string
  lead_type: string | null
  lead_id: string | null
  name: string | null
  note: string | null
  created_at: string
}

export interface BriefingFacts {
  date: string
  day_start: string
  day_end: string
  generated_at: string
  approvals: {
    pending: number
    by_type: Record<string, number>
    by_priority: Record<string, number>
    oldest_pending_at: string | null
    open_questions: number
    items: BriefingApproval[]
  }
  learnings_new: number
  youtube_due: { creators: number; brands: number; cutoff: string; overdue_creators: number; overdue_brands: number }
  deals: { lead_id: string; company: string | null; status: string; owner: string | null; contact: string | null; follow_up_date: string | null; last_activity_at: string | null }[]
  today: {
    creators_added: number
    brands_added: number
    sent: number
    replies: number
    opt_outs: number
    bounces: number
    not_interested: number
    database_creators_added: number
    database_creators_with_rates: number
  }
  reply_rate_7d: { sent: number; replies: number; pct: number | null }
  notable: { lead_type: string | null; lead_id: string | null; name: string | null; from: string | null; categories: string[]; summary: string | null; items: string[]; urgent: boolean }[]
  runs: { agent: string; started_at: string; finished_at: string | null; status: string; error: string | null; read: number | null; approvals_added: number | null; errors: number | null; mailbox_errors: string[]; cost_usd: number }[]
  last_run: Record<string, string | null>
  followups_due_tomorrow: { creators: number; brands: number }
  cost: { month: string; spent_usd: number; budget_usd: number; pct: number; paused_non_urgent: boolean; runs: number }
  briefing_emails_today: number
}

export interface BriefingAlert {
  id: string
  kind: 'brand_reply' | 'opt_out'
  lead_type: string | null
  lead_id: string | null
  name: string | null
  from: string | null
  mailbox: string | null
  category: string | null
  note: string | null
  created_at: string
}
