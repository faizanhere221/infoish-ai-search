import { AdminApi, ApiError } from '../lib/api.ts'
import type { BriefInput, DueChange, DueMeasurement, ProposalInput, SeedResponse, SeoContext } from './types.ts'

// The routes Agent 2 calls under /api/admin/seo (scopes seo:read,
// seo:ingest, seo:propose). Runs, approvals and learnings go through the
// outreach section with the same key (AdminApi).

export type PostResult = { ok: true; duplicate: boolean; shadow: boolean; id: string | null } | { ok: false; status: number; error: string; code: string | null }

export class SeoApi {
  private api: AdminApi

  constructor(baseUrl: string, key: string) {
    this.api = new AdminApi(baseUrl, key, 'seo')
  }

  seed() { return this.api.request<SeedResponse>('GET', '/seed') }
  context() { return this.api.request<SeoContext>('GET', '/context') }
  // `measurements` from schema 3; before it only `changes` (then nothing is measured: the verdicts need the migration).
  dueChanges() { return this.api.request<{ changes?: DueChange[]; measurements?: DueMeasurement[] }>('GET', '/changes?due=1') }

  ingestGsc(date: string, rows: unknown[], refreshKeywords: boolean) {
    return this.api.request<{ rows: number; keywords_refreshed: number | null }>('POST', '/ingest/gsc', { date, rows, refresh_keywords: refreshKeywords })
  }

  ingestGa4(date: string, rows: unknown[]) {
    return this.api.request<{ rows: number }>('POST', '/ingest/ga4', { date, rows })
  }

  ingestCompetitor(body: { competitor_id: string; pages?: unknown[]; error?: string | null; flag?: string[]; checks?: { url: string; summary: string }[] }) {
    return this.api.request<{ new: { url: string; title: string | null }[]; seen: number; removed: number }>('POST', '/ingest/competitors', body)
  }

  // Technical check results (schema 5): 409 before seo_technical_migration.sql.
  issues(body: { run_id: string | null; checked_types: string[]; pages_checked: number; issues: unknown[] }) {
    return this.api.request<{ result: { new: number; seen: number; reopened: number; resolved: number; tasks: number; alerts: number; shadow: boolean } }>('POST', '/issues', body)
  }

  measure(proposalId: string, body: unknown) {
    return this.api.request<{ message: string }>('POST', `/changes/${encodeURIComponent(proposalId)}/measure`, body)
  }

  // A refused proposal (limits, content rules, cooldown) is a normal answer, not a crash.
  async propose(p: ProposalInput): Promise<PostResult> {
    return this.post('/proposals', p, (r) => (r as { proposal?: { id?: string } }).proposal?.id ?? null)
  }

  async brief(b: BriefInput): Promise<PostResult> {
    return this.post('/briefs', b, (r) => (r as { brief?: { id?: string } }).brief?.id ?? null)
  }

  private async post(path: string, body: unknown, id: (r: unknown) => string | null): Promise<PostResult> {
    try {
      const r = await this.api.request<{ duplicate?: boolean; shadow?: boolean }>('POST', path, body)
      return { ok: true, duplicate: !!r.duplicate, shadow: !!r.shadow, id: id(r) }
    } catch (err) {
      if (err instanceof ApiError && (err.status === 400 || err.status === 409)) {
        const b = (err.body ?? {}) as { error?: string; code?: string }
        return { ok: false, status: err.status, error: b.error ?? err.message, code: b.code ?? null }
      }
      throw err
    }
  }
}
