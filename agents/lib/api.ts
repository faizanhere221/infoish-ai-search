// The Infoishai admin API, called with the agent's key (Bearer iak_...).
// Middleware checks the key, its scopes and the agent account on every
// request. The agent never talks to the database directly.

export class ApiError extends Error {
  constructor(public status: number, message: string, public body: unknown) {
    super(message)
  }
}

export interface DuplicateMatch {
  key_type: string
  key_value: string
  lead_type: 'creator' | 'brand' | 'partner'
  lead_id: string
  owner_name: string | null
  status: string | null
  deleted: boolean
  contact_removed?: boolean
  contact_id?: string | null
  removed?: boolean
}

export interface Mailbox {
  id: string
  address: string
  kind?: string
  is_active: boolean
  agent_enabled?: boolean
  followups_per_day?: number | null
  followup_after_days?: number
  max_followups?: number
}

export interface Lead {
  lead_id: string
  name?: string | null
  company?: string | null
  email?: string | null
  status: string
  country?: string | null
  niche?: string | null
  owner_user_id?: string | null
  deleted_at?: string | null
  dnc?: boolean
  [key: string]: unknown
}

export interface Contact {
  id: string
  name: string | null
  role: string | null
  email: string | null
  status: string
  is_primary?: boolean
}

export interface Activity {
  action: string
  created_at: string
  subject?: string | null
  undone_at?: string | null
}

export interface PendingDraftInput {
  lead_id: string
  mailbox_id: string
  folder: string
  uidvalidity: string
  uid: number
  message_id: string | null
  received_at: string | null
}

export interface PendingDraft extends PendingDraftInput {
  id: string
  status: 'waiting' | 'drafted' | 'dropped'
  late: boolean
}

export interface ApprovalInput {
  type: string
  priority?: 'opt_out' | 'urgent' | 'normal'
  lead_type?: 'creator' | 'brand' | 'partner' | null
  lead_id?: string | null
  contact_id?: string | null
  partner_id?: string | null
  mailbox_id?: string | null
  thread_ref?: string | null
  subject?: string | null
  draft?: string | null
  note?: string | null
  context?: Record<string, unknown>
  payload?: Record<string, unknown>
  run_id?: string | null
  dedupe_key?: string | null
}

export interface DecidedApproval {
  id: string
  type: string
  priority: string
  contact_id: string | null
  partner_id: string | null
  mailbox_id: string | null
  thread_ref: string | null
  lead_type: string | null
  lead_id: string | null
  subject: string | null
  draft: string | null
  original_draft: string | null
  status: string
  decided_at: string | null
  decision_note: string | null
  context: Record<string, unknown>
  payload: Record<string, unknown>
  dedupe_key: string | null
}

export interface EstimateItemInput {
  model: string
  prompt_tokens: number
  max_output_tokens: number
  batch: boolean
  web_searches: number
  requests: number
}

export interface UsageLineInput {
  model: string
  input_tokens: number
  output_tokens: number
  cache_write_tokens: number
  cache_read_tokens: number
  web_searches: number
  batch: boolean
  request_id: string | null
  batch_id: string | null
  tier: number | null
  outcome_type: string | null
  outcome_id: string | null
}

export interface Usage {
  month: string
  spent_usd: number
  budget_usd: number
  pct: number
  paused_non_urgent: boolean
  runs: number
}

export class AdminApi {
  private base: string

  constructor(baseUrl: string, private key: string, section: 'outreach' | 'seo' | 'posts' = 'outreach') {
    this.base = baseUrl.replace(/\/+$/, '') + `/api/admin/${section}`
  }

  // Any route of the section (Agent 2 builds one with section 'seo' for
  // /api/admin/seo/*; agents/seo/api.ts types its routes). Same key, same checks.
  request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    return this.call<T>(method, path, body)
  }

  private async call<T>(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<T> {
    const res = await fetch(this.base + path, {
      method,
      headers: {
        Authorization: `Bearer ${this.key}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await res.text()
    let json: unknown = null
    try { json = text ? JSON.parse(text) : null } catch { json = text }
    if (!res.ok) {
      const msg = json && typeof json === 'object' && 'error' in json ? String((json as { error: unknown }).error) : text.slice(0, 200)
      throw new ApiError(res.status, `${method} ${path}: ${res.status} ${msg}`, json)
    }
    return json as T
  }

  mailboxes() {
    return this.call<{ mailboxes: Mailbox[]; features?: { agentSettings?: boolean } }>('GET', '/mailboxes')
  }

  checkDuplicate(type: 'creator' | 'brand', keys: { email?: string; domain?: string; website?: string; profile_url?: string }) {
    const p = new URLSearchParams({ type })
    for (const [k, v] of Object.entries(keys)) {if (v) {p.set(k, v)}}
    return this.call<{ duplicates: DuplicateMatch[]; dnc: string[] }>('GET', `/check-duplicate?${p}`)
  }

  lead(type: 'creator' | 'brand', leadId: string) {
    return this.call<{ lead: Lead; activity: Activity[]; on_infoishai?: string | null }>('GET', `/leads/${type === 'creator' ? 'creators' : 'brands'}/${encodeURIComponent(leadId)}`)
  }

  contacts(leadId: string) {
    return this.call<{ contacts: Contact[] }>('GET', `/leads/brands/${encodeURIComponent(leadId)}/contacts`)
  }

  // The creator's Creator Database entry and rates; null when not in the Database.
  async creatorDb(leadId: string): Promise<{ entry: Record<string, unknown> | null; rates: { platform: string; format: string; price: number | string; currency: string }[]; vetting: { checked_at: string; period: string; ads_share_pct: number | string }[] }> {
    try {
      const r = await this.call<{ entry: Record<string, unknown>; rates: { platform: string; format: string; price: number | string; currency: string }[]; vetting?: { checks: { checked_at: string; period: string; ads_share_pct: number | string }[] } }>('GET', `/database/creators/${encodeURIComponent(leadId)}`)
      return { entry: r.entry ?? null, rates: r.rates ?? [], vetting: r.vetting?.checks ?? [] }
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {return { entry: null, rates: [], vetting: [] }}
      throw err
    }
  }

  partners(q: string) {
    return this.call<{ partners: { partner_id: string; name: string; email: string | null; company: string | null }[] }>('GET', `/partners?q=${encodeURIComponent(q)}`)
  }

  // Agent 7 (scope briefing:read). Typed by the caller: agents/briefing/types.ts.
  // retention: also a DRY RUN of the retention job (the route only ever dry-runs it).
  // youtube: the dry run also asks the YouTube API what the refresh would do
  // (quota only, nothing written).
  briefing<T, R = unknown>(date: string, retention = false, youtube = false) {
    return this.call<{ briefing: T; retention?: R }>('GET', `/briefing?date=${encodeURIComponent(date)}${retention ? '&retention=1' : ''}${retention && youtube ? '&youtube=1' : ''}`)
  }

  briefingAlerts<T>(since: string) {
    return this.call<{ alerts: T[]; briefing_emails_today: number }>('GET', `/briefing/alerts?since=${encodeURIComponent(since)}`)
  }

  usage() {
    return this.call<{ cost: Usage }>('GET', '/agent-runs/usage')
  }

  // Cost ledger (scope runs:write): reserve before a paid step, settle after.
  reserveCost(body: { run_id: string | null; lane: string; purpose?: string | null; step: string; estimate: EstimateItemInput[] }) {
    return this.call<{ reservation: { ok: true; id: string; estimated_usd: number } | { ok: false; id: string; code: string; reason: string } }>('POST', '/agent-runs/costs/reserve', body)
  }

  settleCost(id: string, lines: UsageLineInput[]) {
    return this.call<{ settled: { ok: true; already: boolean; usd?: number } }>('PATCH', `/agent-runs/costs/${encodeURIComponent(id)}`, { lines })
  }

  latestRun() {
    return this.call<{ run: { id: string; cursor: Record<string, unknown> | null } | null }>('GET', '/agent-runs/latest')
  }

  startRun(draftOnly: boolean, counts: Record<string, unknown>, dryRun = false) {
    return this.call<{ run: { id: string } }>('POST', '/agent-runs', { draft_only: draftOnly, counts, dry_run: dryRun })
  }

  // A dry run that called the model: one finished row with its tokens and
  // cost (counts.dry_run), so month-to-date cost includes it. No cursor.
  async recordDryRun(counts: Record<string, unknown>, costUsd: number, error: string | null = null) {
    const { run } = await this.startRun(true, counts, true)
    await this.finishRun(run.id, { status: error ? 'error' : 'ok', counts, cost_usd: costUsd, error })
    return run.id
  }

  finishRun(id: string, body: { status: 'ok' | 'partial' | 'error'; counts?: Record<string, unknown>; cursor?: Record<string, unknown>; cost_usd?: number; error?: string | null }) {
    return this.call<unknown>('PATCH', `/agent-runs/${encodeURIComponent(id)}`, body)
  }

  // Queue caps (scope approvals:read): pending counts and what is paused.
  queueStatus() {
    return this.call<{ counts: { actionable: number; creator_replies: number }; paused: { drafts: boolean; creator_replies: boolean } }>('GET', '/approvals/queue')
  }

  // Creator replies not drafted while the queue was full (outreach agent only;
  // GET approvals:read, POST / PATCH approvals:write). 409 before
  // supabase/approval_queue_migration.sql (GET answers ready: false).
  pendingDrafts() {
    return this.call<{ ready: boolean; late_days: number; pending_drafts: PendingDraft[] }>('GET', '/approvals/pending-drafts?limit=200')
  }

  savePendingDrafts(runId: string | null, items: PendingDraftInput[]) {
    return this.call<{ saved: number }>('POST', '/approvals/pending-drafts', { run_id: runId, items })
  }

  markPendingDrafts(ids: string[], status: 'drafted' | 'dropped', approvalId: string | null, note: string | null) {
    return this.call<{ updated: number }>('PATCH', '/approvals/pending-drafts', { ids, status, approval_id: approvalId, note })
  }

  addApproval(item: ApprovalInput) {
    return this.call<{ message: string; duplicate?: boolean; approval?: { id: string; status?: string } }>('POST', '/approvals', item)
  }

  decidedApprovals(status: 'edited' | 'rejected' | 'redo', since: string | null) {
    const p = new URLSearchParams({ status, limit: '100' })
    if (since) {p.set('since', since)}
    return this.call<{ approvals: DecidedApproval[] }>('GET', `/approvals?${p}`)
  }

  addLearning(body: { what_happened: string; lesson: string; proposed_rule?: string | null; approval_id?: string | null; run_id?: string | null }) {
    return this.call<unknown>('POST', '/learnings', body)
  }
}
