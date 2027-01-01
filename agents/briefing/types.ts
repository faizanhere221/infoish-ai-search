// The facts GET /api/admin/outreach/briefing returns (src/lib/outreach/briefing.ts,
// BriefingFacts). Kept here because the runner can't import app code with @/ paths.
import type { QueueSummary } from '../../src/lib/queue/rules.ts'
import type { AwayBriefing } from '../../src/lib/away/rules.ts'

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
  // Creators on open shortlists (pending shortlist approvals) with no green or
  // amber vetting check from the last 90 days. Absent before outreach_vetting_migration.sql.
  shortlist_vetting?: { creators: number; shortlists: number }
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
  runs: { agent: string; started_at: string; finished_at: string | null; status: string; error: string | null; read: number | null; approvals_added: number | null; errors: number | null; error_causes?: Record<string, number>; stuck_skipped?: number; mailbox_errors: string[]; cost_usd: number }[]
  last_run: Record<string, string | null>
  followups_due_tomorrow: { creators: number; brands: number }
  cost: {
    month: string; spent_usd: number; budget_usd: number; pct: number; paused_non_urgent: boolean; runs: number
    // Per lane and the shared cap (cost ledger); absent from older servers.
    lanes?: { lane: string; label: string; spent_usd: number; cap_usd: number; pct: number; level: 0 | 70 | 90 | 100 }[]
  }
  // Queue caps (src/lib/queue/rules.ts); absent from older servers.
  queue?: QueueSummary
  // Away mode (src/lib/away/rules.ts); absent from older servers.
  away?: AwayBriefing
  briefing_emails_today: number
  // Schema 17 (outreach_youtube_refresh_migration.sql + outreach_field_sources_migration.sql); absent before it.
  retention?: {
    mode: 'counting only' | 'live' | 'live after the first manual run'
    last_run: {
      id: string; trigger: string; started_at: string; live: boolean; paused: boolean; pause_reasons: string[]; error: string | null
      refreshed: number | null; quota_used: number | null; youtube_stopped: string | null; youtube_skipped: string | null
      cleared: number; soft_deleted: number; hard_deleted: number
    } | null
    youtube: { failing_days: number; failing_creators: number; failing_brands: number; not_found_pending: number; refresh_failing: number; unresolvable: number }
    due_soon: { days: number; creators: number; brands: number; partners?: number }
    // Schema 20; absent before this app version.
    carry_over?: boolean
    deleted_backlog?: { waiting: number; removed_today: number } | null
  }
  // Top brands to contact (schema 25); absent before it.
  top_brands?: {
    ready: number
    needs_contacts: number
    top: { lead_id: string; company: string | null; score: number; reason: string }[]
  }
  // Cuto's discovery (schema 30); absent before it.
  discovery?: {
    pending_checks: number
    passed: number
    failed: number
    suggested: { creator: number; brand: number }
    open_requests: number
    backup_open: boolean
  }
  // Agent 2 (seo_agent_migration.sql); absent before it.
  seo?: {
    window_end: string
    clicks: { this_week: number; last_week: number }
    impressions: { this_week: number; last_week: number }
    waiting: number
    drafts_waiting: number
    seed: { version: number; age_days: number; stale: boolean } | null
    technical?: {
      open: number
      by_severity: { critical: number; high: number; medium: number; low: number }
      top: { label: string; severity: string; path: string; pages: number; recommended_tier: number }[]
    }
  }
  // Cuto's briefing handover; absent when the app could not read it.
  cuto?: {
    handover_on: boolean
    fetch_today: { at: string; ok: boolean } | null
    // Confirmed only by Cuto's live delivery report linked to a good fetch of today's packet, not stale at delivery, by 21:15 PKT.
    delivery: {
      status: 'confirmed' | 'no_report' | 'no_fetch' | 'fetch_failed' | 'stale' | 'late'
      confirmed: boolean
      in_window?: boolean // 20:50 fetch, 20:55 to 21:15 delivery: needed for a matching day, never for the fallback
      delivered_at: string | null
      channel: string | null
      fetch_run_id: string | null
      detail: string
    }
    briefing_sent_today: boolean
  }
}

export interface BriefingAlert {
  id: string
  kind: 'brand_reply' | 'opt_out' | 'unclassified' | 'seo_issue' | 'budget' | 'seed_refused' | 'anthropic'
  lead_type: string | null
  lead_id: string | null
  name: string | null
  from: string | null
  mailbox: string | null
  category: string | null
  note: string | null
  created_at: string
}
