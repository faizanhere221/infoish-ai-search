import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { getSeoCaller, isSeoAgent, needsSeoFile, SEO_SCHEMA, seoForbidden, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'
import { TECH_ISSUE_TYPE_LIST, TECH_MAX_ISSUES_PER_REPORT, TECH_STATUSES, type TechIssueType } from '@/lib/seo/technical'
import { reportIssues } from '@/lib/seo/technical-server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'
export const maxDuration = 60

const typeEnum = z.enum(TECH_ISSUE_TYPE_LIST as [TechIssueType, ...TechIssueType[]])
const issueSchema = z.object({
  type: typeEnum,
  url: z.string().min(1).max(2000),
  key: z.string().max(300).optional(),
  summary: z.string().trim().min(3).max(500),
  affected_urls: z.array(z.string().max(2000)).max(50).optional(),
  evidence: z.record(z.unknown()).optional(),
}).strict()

const bodySchema = z.object({
  run_id: z.string().max(255).nullable().optional(),
  // The types this run checked: their open issues not reported are resolved.
  checked_types: z.array(typeEnum).max(TECH_ISSUE_TYPE_LIST.length),
  pages_checked: z.number().int().min(0).max(100_000),
  issues: z.array(issueSchema).max(TECH_MAX_ISSUES_PER_REPORT),
}).strict()

// /api/admin/seo/issues (seo_technical_migration.sql, schema 5)
//   POST (the seo agent key, scope seo:ingest): one technical check run.
//        Issues are deduplicated by fingerprint (type, path, cause), tier
//        and severity come from the type (src/lib/seo/technical.ts), open
//        issues of the checked types not seen again are resolved. In live
//        mode new / reopened critical and high issues become one task per
//        group in Approvals; Tier 3 is a task only, never a fix.
//   GET  (admins): ?status=open|acknowledged|resolved|ignored|all (default
//        open + acknowledged), ?severity=, ?type=, limit / offset.
export async function POST(request: NextRequest) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!isSeoAgent(caller)) {return NextResponse.json({ error: 'Only the SEO agent key reports technical issues' }, { status: 403 })}
  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const supabase = createServerSupabase()
    const version = await seoSchemaVersion(supabase)
    if (version < SEO_SCHEMA.technical) {return NextResponse.json(needsSeoFile('seo_technical_migration.sql'), { status: 409 })}
    const result = await reportIssues(supabase, parsed.data, { version, keyId: caller.agentKeyId })
    return NextResponse.json({ message: 'Technical check saved', result })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/seo/issues' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function GET(request: NextRequest) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!caller.isAdmin) {return seoForbidden()}
  try {
    const supabase = createServerSupabase()
    const version = await seoSchemaVersion(supabase)
    if (version < SEO_SCHEMA.technical) {return NextResponse.json({ ready: false, ...needsSeoFile('seo_technical_migration.sql') })}
    const sp = request.nextUrl.searchParams
    const limit = Math.min(Math.max(Number(sp.get('limit')) || 200, 1), 500)
    const offset = Math.max(Number(sp.get('offset')) || 0, 0)
    const status = sp.get('status') ?? ''
    let q = supabase.from('seo_technical_issues').select('*', { count: 'exact' })
    if (status === 'all') {/* every status */}
    else if ((TECH_STATUSES as readonly string[]).includes(status)) {q = q.eq('status', status)}
    else {q = q.in('status', ['open', 'acknowledged'])}
    const severity = sp.get('severity')
    if (severity && ['critical', 'high', 'medium', 'low'].includes(severity)) {q = q.eq('severity', severity)}
    const type = sp.get('type')
    if (type && (TECH_ISSUE_TYPE_LIST as string[]).includes(type)) {q = q.eq('type', type)}
    const { data, error, count } = await q.order('last_seen_at', { ascending: false }).range(offset, offset + limit - 1)
    if (error) {throw error}
    return NextResponse.json({ ready: true, issues: data ?? [], total: count ?? 0 })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/seo/issues' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
