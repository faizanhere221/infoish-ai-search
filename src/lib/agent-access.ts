// Agent API keys (outreach_agents_migration.sql). Agents never sign in and
// never hold a JWT: each agent is a service account with users.role 'agent'
// and one or more keys in agent_keys. A key is sent as
//   Authorization: Bearer iak_<prefix>_<secret>
// middleware.ts hands any bearer token starting with "iak_" to
// checkAgentKey() below, on every request:
//   1. SHA-256 of the whole key, looked up in agent_keys (only the hash is stored)
//   2. not revoked
//   3. the account's LIVE state: role still 'agent', active, not deleted
//   4. the route is under /api/admin/outreach, /api/admin/seo or /api/admin/posts
//      (AGENT_API_PREFIXES) and one of the key's scopes allows this
//      method + path (AGENT_SCOPES below)
// A failed lookup never grants access (503). Like staff-access.ts this is
// edge-safe on purpose: Web Crypto + plain fetch to PostgREST, no Node APIs.

export const AGENT_KEY_PREFIX = 'iak_'

// The agents of the spec. A service account's email is <name>@agents.invalid
// (.invalid never receives mail), so the name is also how the account is found.
// writer: the scheduled blog-writing task on Faizan's Claude subscription. It
// only reads approved briefs and saves drafts (pending review); it never publishes.
// seo_research: the twice-monthly research handoff. It reads the active seed
// and proposes a new one (a rule_change approval); it never activates a seed.
// cuto: the assistant that takes over Agent 7's daily briefing. It reads one
// briefing and reports what it delivered. Its one CRM write: brand sightings
// it checked on the public page (sightings:write, schema 25), and a review
// note + cover email on a pending shortlist (cuto:shortlist, schema 27; it
// never changes the shortlist's rows, rates or creators), and creator and
// brand candidates it found on public pages (discovery:candidates, schema 30).
// sender: the email sender on Faizan's PC (agents/sender, schema 29). It
// plans drafts, claims what the server allows, sends and reports. It never
// picks a recipient, a mailbox or words itself. brand_discovery also runs
// the homepage fit check (fit:check) from the same PC.
export const AGENT_NAMES = ['outreach', 'briefing', 'creator_discovery', 'brand_discovery', 'shortlists', 'posting', 'seo', 'writer', 'seo_research', 'cuto', 'sender'] as const
export type AgentName = (typeof AGENT_NAMES)[number]
export const AGENT_EMAIL_DOMAIN = 'agents.invalid'

export function agentEmail(agent: AgentName): string {
  return `${agent}@${AGENT_EMAIL_DOMAIN}`
}

export function agentFromEmail(email: string | null | undefined): string | null {
  const m = /^([a-z_]+)@agents\.invalid$/.exec(String(email ?? '').toLowerCase())
  return m ? m[1] : null
}

// ─── Scopes ──────────────────────────────────────────────────────────────────
// Each scope = the exact routes it opens. Nothing else under /api/admin is
// reachable with a key. Lead / partner ids are matched by their own pattern
// so that sibling routes (export, assign, bulk, ...) never fall inside a scope.

const O = '/api/admin/outreach'
const S = '/api/admin/seo'
const P = '/api/admin/posts'
const LEAD = '(?:creators/C-\\d+|brands/B-\\d+)'
const PARTNER = 'P-\\d+'
const ID = '[A-Za-z0-9-]{1,64}'

/** The only API sections an agent key ever reaches. */
export const AGENT_API_PREFIXES = [O, S, P] as const

interface ScopeRule {
  method: 'GET' | 'POST' | 'PATCH'
  path: RegExp
}

export const AGENT_SCOPES: Record<string, { label: string; rules: ScopeRule[] }> = {
  'leads:read': {
    label: 'Read leads, brand contacts and "Managed by"',
    rules: [
      { method: 'GET', path: new RegExp(`^${O}/leads/(?:creators|brands)$`) },
      { method: 'GET', path: new RegExp(`^${O}/leads/${LEAD}$`) },
      { method: 'GET', path: new RegExp(`^${O}/leads/brands/B-\\d+/contacts$`) },
      { method: 'GET', path: new RegExp(`^${O}/leads/creators/C-\\d+/managers$`) },
    ],
  },
  'match:read': {
    label: 'Find the lead, contact or partner holding an email / URL / domain',
    rules: [{ method: 'GET', path: new RegExp(`^${O}/check-duplicate$`) }],
  },
  'partners:read': {
    label: 'Read partners',
    rules: [
      { method: 'GET', path: new RegExp(`^${O}/partners$`) },
      { method: 'GET', path: new RegExp(`^${O}/partners/check$`) },
      { method: 'GET', path: new RegExp(`^${O}/partners/${PARTNER}$`) },
    ],
  },
  'database:read': {
    label: 'Read the Creator / Client Database',
    rules: [{ method: 'GET', path: new RegExp(`^${O}/database/${LEAD}$`) }],
  },
  'mailboxes:read': {
    label: 'Read mailboxes and their agent settings',
    rules: [{ method: 'GET', path: new RegExp(`^${O}/mailboxes$`) }],
  },
  'approvals:read': {
    label: "Read its own approval items (decisions, redo requests), the queue caps and away mode",
    rules: [
      { method: 'GET', path: new RegExp(`^${O}/approvals$`) },
      { method: 'GET', path: new RegExp(`^${O}/approvals/queue$`) },
      // Outreach agent only (the route checks the agent name).
      { method: 'GET', path: new RegExp(`^${O}/approvals/pending-drafts$`) },
      // Away mode (src/lib/away): what pauses until Faizan is back.
      { method: 'GET', path: new RegExp(`^${O}/away$`) },
    ],
  },
  'briefing:read': {
    label: 'Read the daily briefing facts and new urgent items (Agent 7)',
    rules: [
      { method: 'GET', path: new RegExp(`^${O}/briefing$`) },
      { method: 'GET', path: new RegExp(`^${O}/briefing/alerts$`) },
    ],
  },
  'cuto:fetch': {
    label: "Fetch Cuto's daily briefing (every fetch is logged)",
    rules: [{ method: 'GET', path: new RegExp(`^${O}/briefing/cuto$`) }],
  },
  'cuto:report': {
    label: "Confirm delivery of Cuto's daily briefing",
    rules: [{ method: 'POST', path: new RegExp(`^${O}/briefing/cuto/report$`) }],
  },
  'cuto:shortlist': {
    label: 'Cuto: a review note and a cover-email draft on a pending shortlist (never its rows)',
    rules: [{ method: 'POST', path: new RegExp(`^${O}/briefing/cuto/shortlist-review$`) }],
  },
  // Schema 1.0 name for fetch + report together; kept so a key made before
  // 1.1 keeps working. New keys get cuto:fetch and cuto:report.
  'cuto:briefing': {
    label: "Fetch and report Cuto's daily briefing (schema 1.0 name)",
    rules: [
      { method: 'GET', path: new RegExp(`^${O}/briefing/cuto$`) },
      { method: 'POST', path: new RegExp(`^${O}/briefing/cuto/report$`) },
    ],
  },
  // Brand sightings Cuto checked on the public video or post itself
  // (schema 25). It may add a Found brand on the sponsor list for a new
  // domain; it never edits or deletes a lead.
  'sightings:write': {
    label: 'Record brand sightings checked on the public page (Cuto)',
    rules: [{ method: 'POST', path: new RegExp(`^${O}/sightings$`) }],
  },
  // Cuto's creator and brand suggestions (schema 30): checked like an
  // import; creators wait for a person's platform check, brands go in as
  // Found. 50 + 50 a Karachi day. Never a lead edit or delete.
  'discovery:candidates': {
    label: 'Send creator and brand candidates found on public pages (Cuto, 50 + 50 a day)',
    rules: [{ method: 'POST', path: new RegExp(`^${O}/discovery/candidates$`) }],
  },
  // The YouTube API finder asks first whether it should run (fewer than 20
  // creator candidates waiting in the Check queue).
  'discovery:backup': {
    label: 'Ask whether the YouTube API backup job should run (Check queue below 20)',
    rules: [{ method: 'GET', path: new RegExp(`^${O}/discovery/backup$`) }],
  },
  'approvals:write': {
    label: 'Add items to the approval queue',
    rules: [
      { method: 'POST', path: new RegExp(`^${O}/approvals$`) },
      // Creator replies not drafted while the queue is full (outreach agent only, checked in the route).
      { method: 'POST', path: new RegExp(`^${O}/approvals/pending-drafts$`) },
      { method: 'PATCH', path: new RegExp(`^${O}/approvals/pending-drafts$`) },
    ],
  },
  'runs:write': {
    label: 'Record its runs, reserve and settle its API cost, and read the month-to-date cost',
    rules: [
      { method: 'POST', path: new RegExp(`^${O}/agent-runs$`) },
      // Cost ledger (cost_ledger_migration.sql): reserve before a paid step, settle after.
      { method: 'POST', path: new RegExp(`^${O}/agent-runs/costs/reserve$`) },
      { method: 'PATCH', path: new RegExp(`^${O}/agent-runs/costs/[A-Za-z0-9-]+$`) },
      { method: 'GET', path: new RegExp(`^${O}/agent-runs/costs$`) },
      { method: 'PATCH', path: new RegExp(`^${O}/agent-runs/[A-Za-z0-9-]+$`) },
      { method: 'GET', path: new RegExp(`^${O}/agent-runs/latest$`) },
      { method: 'GET', path: new RegExp(`^${O}/agent-runs/usage$`) },
    ],
  },
  'learnings:write': {
    label: 'Save lessons',
    rules: [{ method: 'POST', path: new RegExp(`^${O}/learnings$`) }],
  },
  // ── Agent 2 (SEO) ──
  'seo:read': {
    label: 'Read the active SEO seed, keywords, competitors, limits, the URL inventory and changes due for measuring',
    rules: [
      { method: 'GET', path: new RegExp(`^${S}/seed$`) },
      { method: 'GET', path: new RegExp(`^${S}/inventory$`) },
      { method: 'GET', path: new RegExp(`^${S}/context$`) },
      { method: 'GET', path: new RegExp(`^${S}/changes$`) },
    ],
  },
  'seo:ingest': {
    label: 'Save Search Console, GA4 and competitor data, technical check results, and measurement results',
    rules: [
      { method: 'POST', path: new RegExp(`^${S}/issues$`) },
      { method: 'POST', path: new RegExp(`^${S}/ingest/(?:gsc|ga4|competitors)$`) },
      { method: 'POST', path: new RegExp(`^${S}/changes/${ID}/measure$`) },
    ],
  },
  'seo:propose': {
    label: 'Add SEO proposals, tasks, reports and briefs to Approvals (never applies anything)',
    rules: [
      { method: 'POST', path: new RegExp(`^${S}/proposals$`) },
      { method: 'POST', path: new RegExp(`^${S}/briefs$`) },
    ],
  },
  // ── The research handoff ──
  'seo:seed:read': {
    label: 'Read the active SEO seed and the URL inventory',
    rules: [
      { method: 'GET', path: new RegExp(`^${S}/seed/active$`) },
      { method: 'GET', path: new RegExp(`^${S}/inventory$`) },
    ],
  },
  'seo:seed:propose': {
    label: 'Check (validate, nothing saved) and propose a new SEO seed (a rule_change item in Approvals; never activates it)',
    rules: [{ method: 'POST', path: new RegExp(`^${S}/seed/propose$`) }, { method: 'POST', path: new RegExp(`^${S}/seed/validate$`) }],
  },
  // ── Sending (schema 29) ──
  'outreach:send': {
    label: 'Sender: plan email drafts, claim approved emails, report each result (never chooses who or what)',
    rules: [
      { method: 'GET', path: new RegExp(`^${O}/sending/status$`) },
      { method: 'POST', path: new RegExp(`^${O}/sending/plan$`) },
      { method: 'POST', path: new RegExp(`^${O}/sending/claim$`) },
      { method: 'POST', path: new RegExp(`^${O}/sending/sends/${ID}/result$`) },
    ],
  },
  'fit:check': {
    label: "Homepage fit check: the next brands' homepages and the results (40 pages a day)",
    rules: [
      { method: 'GET', path: new RegExp(`^${O}/sending/fit/next$`) },
      { method: 'POST', path: new RegExp(`^${O}/sending/fit/results$`) },
    ],
  },
  // ── Agent 1 (posting) ──
  'posts:draft': {
    label: "Read the week's posting facts and redo requests, and save post drafts to Approvals (never posts anything)",
    rules: [
      { method: 'GET', path: new RegExp(`^${P}/context$`) },
      { method: 'GET', path: new RegExp(`^${P}/redos$`) },
      { method: 'POST', path: new RegExp(`^${P}/drafts$`) },
      { method: 'POST', path: new RegExp(`^${P}/drafts/${ID}/redo$`) },
    ],
  },
  // ── The writing task ──
  'briefs:read': {
    label: 'Read approved blog briefs',
    rules: [
      { method: 'GET', path: new RegExp(`^${S}/briefs$`) },
      { method: 'GET', path: new RegExp(`^${S}/briefs/${ID}$`) },
    ],
  },
  'briefs:draft': {
    label: 'Claim an approved brief, save its draft (pending review) and mark the brief drafted; never publishes',
    rules: [
      // Brief claims (seo_brief_claims_migration.sql): claim first, then save with the claim token.
      { method: 'POST', path: new RegExp(`^${S}/briefs/${ID}/claim$`) },
      { method: 'POST', path: new RegExp(`^${S}/briefs/${ID}/draft$`) },
    ],
  },
}

export type AgentScope = keyof typeof AGENT_SCOPES

export function isAgentScope(s: string): s is AgentScope {
  return Object.prototype.hasOwnProperty.call(AGENT_SCOPES, s)
}

// Agent 5 in Phase 1 reads and queues. It has no write scope on leads,
// contacts, partners or the Database: those changes go to approvals.
export const DEFAULT_AGENT_SCOPES: Record<AgentName, AgentScope[]> = {
  outreach: ['leads:read', 'match:read', 'partners:read', 'database:read', 'mailboxes:read', 'approvals:read', 'approvals:write', 'runs:write', 'learnings:write'],
  // Agent 7 reads one purpose-built summary and records its runs; it never
  // writes CRM data or approvals.
  briefing: ['briefing:read', 'runs:write'],
  creator_discovery: ['match:read', 'discovery:backup', 'runs:write', 'learnings:write'],
  brand_discovery: ['match:read', 'fit:check', 'runs:write', 'learnings:write'],
  shortlists: ['database:read', 'leads:read', 'approvals:write', 'runs:write', 'learnings:write'],
  // Agent 1 drafts posts through /api/admin/posts (checked there) and adds
  // only questions to Approvals; it never posts (Faizan, 2026-12-29).
  posting: ['posts:draft', 'approvals:write', 'runs:write'],
  // Agent 2 reads its seed, saves the data it pulls and proposes; it never
  // applies a change or publishes (people do that in Approvals / Drafts).
  seo: ['seo:read', 'seo:ingest', 'seo:propose', 'approvals:read', 'approvals:write', 'runs:write', 'learnings:write'],
  writer: ['briefs:read', 'briefs:draft', 'runs:write'],
  seo_research: ['seo:seed:read', 'seo:seed:propose', 'runs:write'],
  // Cuto: its briefing and the report on it; every fetch is logged by the
  // briefing route itself, runs:write is for its other runs. sightings:write:
  // brand sightings it verified (POST /sightings; a key made before schema 25
  // lacks it: make a new one). cuto:shortlist: its review of a pending
  // shortlist (schema 27; older keys lack it). discovery:candidates: its
  // creator and brand suggestions (schema 30; older keys lack it).
  cuto: ['cuto:fetch', 'cuto:report', 'cuto:shortlist', 'sightings:write', 'discovery:candidates', 'runs:write'],
  // The sender (agents/sender on Faizan's PC): no model, no lead write route.
  sender: ['outreach:send', 'runs:write'],
}

export function scopeAllows(scopes: readonly string[], method: string, pathname: string): boolean {
  for (const s of scopes) {
    if (!isAgentScope(s)) {continue}
    for (const r of AGENT_SCOPES[s].rules) {
      if (r.method === method && r.path.test(pathname)) {return true}
    }
  }
  return false
}

// ─── Keys ────────────────────────────────────────────────────────────────────
// iak_<8 hex prefix>_<43 base64url chars = 32 random bytes>

export const AGENT_KEY_PATTERN = /^iak_[0-9a-f]{8}_[A-Za-z0-9_-]{43}$/

export function isAgentKeyFormat(token: string): boolean {
  return AGENT_KEY_PATTERN.test(token)
}

export function agentKeyPrefix(token: string): string {
  return token.slice(0, AGENT_KEY_PREFIX.length + 8)
}

export async function hashAgentKey(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

function base64Url(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) {s += String.fromCharCode(b)}
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function generateAgentKey(): string {
  const prefix = Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('')
  return `${AGENT_KEY_PREFIX}${prefix}_${base64Url(crypto.getRandomValues(new Uint8Array(32)))}`
}

// ─── The live check ──────────────────────────────────────────────────────────

export type AgentKeyCheck =
  | { ok: true; userId: string; keyId: string; agent: string }
  | { ok: false; status: number; error: string; code: string }

const deny = (status: number, error: string, code: string): AgentKeyCheck => ({ ok: false, status, error, code })

export async function checkAgentKey(token: string, method: string, pathname: string): Promise<AgentKeyCheck> {
  if (!isAgentKeyFormat(token)) {return deny(401, 'Invalid agent key', 'agent_key_invalid')}
  if (!AGENT_API_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    return deny(403, 'Agent keys only work on the outreach, SEO and posts APIs.', 'agent_scope')
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {return deny(503, 'Could not check the agent key. Try again.', 'agent_check_failed')}
  const headers = { apikey: key, Authorization: `Bearer ${key}`, Accept: 'application/json' }

  try {
    const hash = await hashAgentKey(token)
    const res = await fetch(
      `${url}/rest/v1/agent_keys?select=id,agent,user_id,scopes,revoked_at&key_hash=eq.${hash}&limit=1`,
      { headers, cache: 'no-store' },
    )
    if (!res.ok) {return deny(503, 'Could not check the agent key. Try again.', 'agent_check_failed')}
    const rows = (await res.json()) as { id: string; agent: string; user_id: string; scopes: string[] | null; revoked_at: string | null }[]
    const row = rows[0]
    if (!row) {return deny(401, 'Invalid agent key', 'agent_key_invalid')}
    if (row.revoked_at) {return deny(401, 'This agent key was revoked.', 'agent_key_revoked')}

    const userRes = await fetch(
      `${url}/rest/v1/users?select=role,is_active,deleted_at&id=eq.${encodeURIComponent(row.user_id)}&limit=1`,
      { headers, cache: 'no-store' },
    )
    if (!userRes.ok) {return deny(503, 'Could not check the agent key. Try again.', 'agent_check_failed')}
    const user = ((await userRes.json()) as { role: string | null; is_active: boolean | null; deleted_at: string | null }[])[0]
    if (!user || user.role !== 'agent' || user.is_active === false || user.deleted_at) {
      return deny(401, 'This agent account is no longer active.', 'agent_inactive')
    }

    if (!scopeAllows(row.scopes ?? [], method, pathname)) {
      return deny(403, 'This agent key has no scope for this route.', 'agent_scope')
    }

    // Best effort, never awaited by the request: when the key was last used.
    void fetch(`${url}/rest/v1/agent_keys?id=eq.${encodeURIComponent(row.id)}`, {
      method: 'PATCH',
      headers: { ...headers, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ last_used_at: new Date().toISOString() }),
      cache: 'no-store',
    }).catch(() => undefined)

    return { ok: true, userId: row.user_id, keyId: row.id, agent: row.agent }
  } catch {
    return deny(503, 'Could not check the agent key. Try again.', 'agent_check_failed')
  }
}
