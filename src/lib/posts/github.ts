// Shipped features from the repo's commit list (GitHub REST API), for the
// posting agent's inputs. Server only. The token is a fine-grained,
// read-only token (contents:read on this repo only), set on Vercel as
// POSTING_GITHUB_TOKEN; POSTING_GITHUB_REPO is "owner/name".
//
// Commits only land in post_shipped_items unticked: a person ticks the
// public ones and writes the public wording on /admin/posts/inputs. Nothing
// unticked reaches the model.

export interface GithubCommit { sha: string; subject: string; committed_at: string }

export class GithubError extends Error {
  constructor(public status: number, message: string, public code: string) {
    super(message)
  }
}

export function githubConfigured(): boolean {
  return !!process.env.POSTING_GITHUB_TOKEN && /^[\w.-]+\/[\w.-]+$/.test(process.env.POSTING_GITHUB_REPO ?? '')
}

/** Only feature commits ("feat:" / "feat(scope):") are candidates for a post. */
export function isFeatureCommit(subject: string): boolean {
  return /^feat(\([^)]*\))?!?:\s*\S/i.test(subject.trim())
}

/** Commits on the default branch since `since` (ISO), feature commits only, newest first. */
export async function fetchFeatureCommits(since: string): Promise<GithubCommit[]> {
  const token = process.env.POSTING_GITHUB_TOKEN
  const repo = process.env.POSTING_GITHUB_REPO
  if (!token || !repo || !githubConfigured()) {
    throw new GithubError(409, 'Set POSTING_GITHUB_TOKEN and POSTING_GITHUB_REPO on Vercel first (a read-only token, contents:read on this repo).', 'github_not_configured')
  }
  const out: GithubCommit[] = []
  for (let page = 1; page <= 5; page++) {
    const url = `https://api.github.com/repos/${repo}/commits?since=${encodeURIComponent(since)}&per_page=100&page=${page}`
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'infoishai-admin' },
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    })
    if (res.status === 401 || res.status === 403 || res.status === 404) {
      throw new GithubError(502, `GitHub refused the token (${res.status}). Check POSTING_GITHUB_TOKEN has contents:read on ${repo}.`, 'github_refused')
    }
    if (!res.ok) {throw new GithubError(502, `GitHub answered ${res.status}. Try again later.`, 'github_failed')}
    const rows = (await res.json()) as { sha: string; commit: { message: string; committer?: { date?: string }; author?: { date?: string } } }[]
    for (const r of rows) {
      const subject = String(r.commit?.message ?? '').split('\n')[0].trim().slice(0, 500)
      if (!isFeatureCommit(subject)) {continue}
      out.push({ sha: r.sha, subject, committed_at: r.commit?.committer?.date ?? r.commit?.author?.date ?? new Date().toISOString() })
    }
    if (rows.length < 100) {break}
  }
  return out
}
