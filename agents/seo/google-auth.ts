// Which Google credentials Agent 2 uses (pure: no network). A service
// account (GOOGLE_SERVICE_ACCOUNT_JSON) first; an OAuth refresh token
// (GOOGLE_OAUTH_CLIENT_ID + GOOGLE_OAUTH_CLIENT_SECRET +
// GOOGLE_OAUTH_REFRESH_TOKEN, made once with agents/scripts/google-oauth.mjs)
// as the fallback, for when Google refuses to add a new service account to
// Search Console or GA4 ("email not found"). Read-only scopes only.

export const GOOGLE_READONLY_SCOPES = [
  'https://www.googleapis.com/auth/webmasters.readonly',
  'https://www.googleapis.com/auth/analytics.readonly',
] as const

const OAUTH_VARS = ['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET', 'GOOGLE_OAUTH_REFRESH_TOKEN'] as const

export interface OAuthCreds {
  clientId: string
  clientSecret: string
  refreshToken: string
}

export interface GoogleCreds {
  serviceAccount: Record<string, unknown> | null
  oauth: OAuthCreds | null
}

/** Reads the credentials from env. Throws a plain message (never a value) when they are missing or half set. */
export function googleCredsFromEnv(env: Record<string, string | undefined>): GoogleCreds {
  let serviceAccount: Record<string, unknown> | null = null
  const raw = env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim()
  if (raw) {
    try {
      serviceAccount = JSON.parse(raw) as Record<string, unknown>
    } catch {
      throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON (paste the whole key file as one line)')
    }
    if (serviceAccount.type !== 'service_account') {throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is not a service account key')}
  }

  const set = OAUTH_VARS.filter((n) => env[n]?.trim())
  let oauth: OAuthCreds | null = null
  if (set.length === OAUTH_VARS.length) {
    oauth = {
      clientId: env.GOOGLE_OAUTH_CLIENT_ID!.trim(),
      clientSecret: env.GOOGLE_OAUTH_CLIENT_SECRET!.trim(),
      refreshToken: env.GOOGLE_OAUTH_REFRESH_TOKEN!.trim(),
    }
  } else if (set.length > 0) {
    const missing = OAUTH_VARS.filter((n) => !set.includes(n))
    throw new Error(`Google OAuth is half set: missing ${missing.join(', ')}`)
  }

  if (!serviceAccount && !oauth) {
    throw new Error('No Google credentials: set GOOGLE_SERVICE_ACCOUNT_JSON, or GOOGLE_OAUTH_CLIENT_ID + GOOGLE_OAUTH_CLIENT_SECRET + GOOGLE_OAUTH_REFRESH_TOKEN')
  }
  return { serviceAccount, oauth }
}

/**
 * Scopes an OAuth token may carry. Only the two read-only scopes count;
 * openid / email / profile are harmless sign-in scopes Google sometimes adds.
 * Returns the scopes that are not allowed (empty = fine) and whether both
 * read-only scopes are there.
 */
export function checkOAuthScopes(granted: string[]): { extra: string[]; missing: string[] } {
  const harmless = new Set(['openid', 'email', 'profile', 'https://www.googleapis.com/auth/userinfo.email', 'https://www.googleapis.com/auth/userinfo.profile'])
  const allowed = new Set<string>(GOOGLE_READONLY_SCOPES)
  return {
    extra: granted.filter((s) => !allowed.has(s) && !harmless.has(s)),
    missing: GOOGLE_READONLY_SCOPES.filter((s) => !granted.includes(s)),
  }
}

/** A Google answer from the service account that means "this account has no access here": switch to OAuth. */
export function shouldFallBack(status: number): boolean {
  return status === 401 || status === 403
}
