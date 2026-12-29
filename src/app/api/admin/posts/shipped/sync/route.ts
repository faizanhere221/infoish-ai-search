import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { fetchFeatureCommits, GithubError } from '@/lib/posts/github'
import { getPostsCaller, needsPostingMigration, postsAdminOnly, postsUnauthorized } from '@/lib/posts/server'
import { rateLimit } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// POST /api/admin/posts/shipped/sync (admins)
// Reads feature commits ("feat: ...") from GitHub since the newest one
// stored (or the last 30 days) and adds the new ones unticked. Ticking and
// the public wording stay with a person.
export async function POST(request: NextRequest) {
  const caller = getPostsCaller(request)
  if (!caller) {return postsUnauthorized()}
  if (!caller.isAdmin) {return postsAdminOnly()}

  try {
    const limited = await rateLimit(`posts_github_sync:${caller.userId}`, 10, 3_600_000)
    if (!limited.allowed) {return NextResponse.json({ error: 'Too many syncs. Try again in an hour.' }, { status: 429 })}
    const supabase = createServerSupabase()
    const missing = await needsPostingMigration(supabase)
    if (missing) {return missing}

    const { data: newest, error: nErr } = await supabase.from('post_shipped_items').select('committed_at')
      .eq('source', 'github').order('committed_at', { ascending: false }).limit(1).maybeSingle()
    if (nErr) {throw nErr}
    const since = newest?.committed_at ?? new Date(Date.now() - 30 * 86_400_000).toISOString()
    const commits = await fetchFeatureCommits(since)

    const { data: have, error: hErr } = commits.length
      ? await supabase.from('post_shipped_items').select('commit_sha').in('commit_sha', commits.map((c) => c.sha))
      : { data: [], error: null }
    if (hErr) {throw hErr}
    const known = new Set(((have ?? []) as { commit_sha: string }[]).map((r) => r.commit_sha))
    const rows = commits.filter((c) => !known.has(c.sha)).map((c) => ({
      source: 'github', commit_sha: c.sha, commit_subject: c.subject, committed_at: c.committed_at, is_public: false,
    }))
    let added = 0
    if (rows.length) {
      const { error } = await supabase.from('post_shipped_items').insert(rows)
      if (!error) {
        added = rows.length
      } else if (error.code === '23505') {
        // Another sync at the same time: add one by one, skipping duplicates.
        for (const r of rows) {
          const { error: e1 } = await supabase.from('post_shipped_items').insert(r)
          if (!e1) {added++} else if (e1.code !== '23505') {throw e1}
        }
      } else {
        throw error
      }
    }
    return NextResponse.json({ message: added ? `${added} new feature commit${added === 1 ? '' : 's'} to review` : 'No new feature commits', added, read: commits.length })
  } catch (err) {
    if (err instanceof GithubError) {return NextResponse.json({ error: err.message, code: err.code }, { status: err.status })}
    captureError(err, { route: 'POST /api/admin/posts/shipped/sync' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
