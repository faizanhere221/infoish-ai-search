import { GoogleAuth, OAuth2Client } from 'google-auth-library'
import type { GscRow } from './rules.ts'
import { checkOAuthScopes, GOOGLE_READONLY_SCOPES, shouldFallBack, type GoogleCreds } from './google-auth.ts'

// Search Console and GA4 Data API, read-only. The service account
// (GOOGLE_SERVICE_ACCOUNT_JSON) goes first; when it is not set, its token
// request fails, or Google answers 401 / 403 for it (an account that could
// not be added to the property), the run switches to the OAuth refresh token
// (GOOGLE_OAUTH_*, google-auth.ts) for the rest of the run. google-auth-library
// signs and refreshes the tokens; nothing here prints or stores one.

const SCOPES = [...GOOGLE_READONLY_SCOPES]

export class GoogleError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

export class Google {
  private serviceAuth: GoogleAuth | null
  private oauthClient: OAuth2Client | null = null
  private oauthChecked = false
  /** Which credentials the requests use now. */
  authMode: 'service_account' | 'oauth'
  requests = 0

  constructor(private creds: GoogleCreds, private gscProperty: string, private ga4PropertyId: string) {
    this.serviceAuth = creds.serviceAccount ? new GoogleAuth({ credentials: creds.serviceAccount, scopes: SCOPES }) : null
    this.authMode = this.serviceAuth ? 'service_account' : 'oauth'
  }

  private switchToOAuth(why: string): boolean {
    if (this.authMode === 'oauth' || !this.creds.oauth) {return false}
    console.log(`Google: ${why}; using the OAuth refresh token for the rest of this run`)
    this.authMode = 'oauth'
    return true
  }

  private async oauthToken(): Promise<string> {
    const o = this.creds.oauth
    if (!o) {throw new Error('No Google OAuth credentials set')}
    if (!this.oauthClient) {
      this.oauthClient = new OAuth2Client({ clientId: o.clientId, clientSecret: o.clientSecret })
      this.oauthClient.setCredentials({ refresh_token: o.refreshToken })
    }
    let token: string | null | undefined
    try {
      token = (await this.oauthClient.getAccessToken()).token
    } catch (err) {
      // invalid_grant: the refresh token was revoked, or expired (an app in Testing expires them after 7 days).
      const msg = err instanceof Error ? err.message : String(err)
      throw new Error(`Google OAuth refresh failed (${msg.slice(0, 120)}): run agents/scripts/google-oauth.mjs again and update GOOGLE_OAUTH_REFRESH_TOKEN`)
    }
    if (!token) {throw new Error('Google OAuth returned no access token')}
    if (!this.oauthChecked) {
      // Once per run: the token must carry only the two read-only scopes.
      const info = await this.oauthClient.getTokenInfo(token)
      const { extra, missing } = checkOAuthScopes(info.scopes ?? [])
      if (extra.length) {throw new Error(`Google OAuth token has scopes beyond read-only (${extra.join(', ')}): make a new one with agents/scripts/google-oauth.mjs`)}
      if (missing.length) {throw new Error(`Google OAuth token lacks ${missing.join(', ')}: make a new one with agents/scripts/google-oauth.mjs and tick both boxes`)}
      this.oauthChecked = true
    }
    return token
  }

  private async token(): Promise<string> {
    if (this.authMode === 'service_account' && this.serviceAuth) {
      try {
        const token = await this.serviceAuth.getAccessToken()
        if (token) {return token}
        if (!this.switchToOAuth('the service account returned no access token')) {throw new Error('Google returned no access token')}
      } catch (err) {
        if (!this.switchToOAuth('the service account token request failed')) {throw err}
      }
    }
    return this.oauthToken()
  }

  private async post<T>(url: string, body: unknown): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      const token = await this.token()
      this.requests++
      const res = await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      })
      if (res.ok) {return (await res.json()) as T}
      const text = await res.text()
      const msg = (() => {
        try { return String((JSON.parse(text) as { error?: { message?: string } }).error?.message ?? text) } catch { return text }
      })().slice(0, 300)
      if (shouldFallBack(res.status) && this.authMode === 'service_account' && this.switchToOAuth(`Google refused the service account (${res.status})`)) {
        continue
      }
      if ((res.status === 429 || res.status >= 500) && attempt < 4) {
        await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt))
        continue
      }
      throw new GoogleError(res.status, `${res.status} ${msg}`)
    }
  }

  private gscUrl() {
    return `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(this.gscProperty)}/searchAnalytics/query`
  }

  /** Query x page x country for one day (Search Console's one-day request), every row. */
  async gscDay(date: string): Promise<(GscRow & { country: string })[]> {
    const out: (GscRow & { country: string })[] = []
    for (let startRow = 0; ; startRow += 25_000) {
      const r = await this.post<{ rows?: { keys: string[]; clicks: number; impressions: number; ctr: number; position: number }[] }>(this.gscUrl(), {
        startDate: date, endDate: date, type: 'web', dimensions: ['query', 'page', 'country'], rowLimit: 25_000, startRow,
      })
      const rows = r.rows ?? []
      for (const x of rows) {
        out.push({ query: x.keys[0], page: x.keys[1], country: (x.keys[2] || 'zzz').toLowerCase(), clicks: x.clicks, impressions: x.impressions, ctr: x.ctr, position: x.position })
      }
      if (rows.length < 25_000) {return out}
    }
  }

  /** Query x page over a date range (detection), every row. */
  async gscRange(from: string, to: string): Promise<GscRow[]> {
    const out: GscRow[] = []
    for (let startRow = 0; ; startRow += 25_000) {
      const r = await this.post<{ rows?: { keys: string[]; clicks: number; impressions: number; ctr: number; position: number }[] }>(this.gscUrl(), {
        startDate: from, endDate: to, type: 'web', dimensions: ['query', 'page'], rowLimit: 25_000, startRow,
      })
      const rows = r.rows ?? []
      for (const x of rows) {out.push({ query: x.keys[0], page: x.keys[1], clicks: x.clicks, impressions: x.impressions, ctr: x.ctr, position: x.position })}
      if (rows.length < 25_000) {return out}
    }
  }

  /** One page's totals over a date range (the 28 days before / after a change). */
  async gscPageTotals(pageUrl: string, from: string, to: string): Promise<{ clicks: number; impressions: number; ctr: number; position: number | null }> {
    const r = await this.post<{ rows?: { clicks: number; impressions: number; ctr: number; position: number }[] }>(this.gscUrl(), {
      startDate: from, endDate: to, type: 'web',
      dimensionFilterGroups: [{ filters: [{ dimension: 'page', operator: 'equals', expression: pageUrl }] }],
    })
    const row = r.rows?.[0]
    if (!row) {return { clicks: 0, impressions: 0, ctr: 0, position: null }}
    return { clicks: row.clicks, impressions: row.impressions, ctr: Math.round(row.ctr * 10_000) / 10_000, position: Math.round(row.position * 10) / 10 }
  }

  private async ga4Report(body: Record<string, unknown>): Promise<{ dims: string[]; metrics: number[] }[]> {
    const url = `https://analyticsdata.googleapis.com/v1beta/properties/${encodeURIComponent(this.ga4PropertyId)}:runReport`
    const out: { dims: string[]; metrics: number[] }[] = []
    for (let offset = 0; ; offset += 10_000) {
      const r = await this.post<{ rows?: { dimensionValues: { value: string }[]; metricValues: { value: string }[] }[]; rowCount?: number }>(url, { ...body, limit: 10_000, offset })
      for (const x of r.rows ?? []) {out.push({ dims: x.dimensionValues.map((d) => d.value), metrics: x.metricValues.map((m) => Number(m.value) || 0) })}
      if (!r.rowCount || offset + 10_000 >= r.rowCount) {return out}
    }
  }

  /**
   * GA4 for a date range (one day when ingesting): landing page x source x medium, sessions, engaged sessions,
   * and signup_complete events split by its user_type parameter (custom
   * dimension customEvent:user_type). Before that dimension is registered
   * in GA4, every signup counts as other (userTypeMissing: true).
   */
  async ga4Range(from: string, to: string): Promise<{ rows: { landing_page: string; source: string; medium: string; sessions: number; engaged_sessions: number; signups_brand: number; signups_creator: number; signups_other: number }[]; userTypeMissing: boolean }> {
    const dims = [{ name: 'landingPage' }, { name: 'sessionSource' }, { name: 'sessionMedium' }]
    const dateRanges = [{ startDate: from, endDate: to }]
    const sessions = await this.ga4Report({ dateRanges, dimensions: dims, metrics: [{ name: 'sessions' }, { name: 'engagedSessions' }] })
    const signupFilter = { filter: { fieldName: 'eventName', stringFilter: { value: 'signup_complete' } } }
    let userTypeMissing = false
    let signups: { dims: string[]; metrics: number[] }[]
    try {
      signups = await this.ga4Report({ dateRanges, dimensions: [...dims, { name: 'customEvent:user_type' }], metrics: [{ name: 'eventCount' }], dimensionFilter: signupFilter })
    } catch (err) {
      if (!(err instanceof GoogleError && err.status === 400)) {throw err}
      userTypeMissing = true
      signups = (await this.ga4Report({ dateRanges, dimensions: dims, metrics: [{ name: 'eventCount' }], dimensionFilter: signupFilter }))
        .map((r) => ({ dims: [...r.dims, '(not set)'], metrics: r.metrics }))
    }
    const key = (d: string[]) => `${d[0]}\u0000${d[1]}\u0000${d[2]}`
    const m = new Map<string, { landing_page: string; source: string; medium: string; sessions: number; engaged_sessions: number; signups_brand: number; signups_creator: number; signups_other: number }>()
    const get = (d: string[]) => {
      const k = key(d)
      let row = m.get(k)
      if (!row) {
        row = { landing_page: (d[0] || '(not set)').slice(0, 2000), source: (d[1] || '').slice(0, 255), medium: (d[2] || '').slice(0, 255), sessions: 0, engaged_sessions: 0, signups_brand: 0, signups_creator: 0, signups_other: 0 }
        m.set(k, row)
      }
      return row
    }
    for (const r of sessions) {
      const row = get(r.dims)
      row.sessions += r.metrics[0]
      row.engaged_sessions += r.metrics[1]
    }
    for (const r of signups) {
      const row = get(r.dims)
      const t = (r.dims[3] || '').toLowerCase()
      if (t === 'brand') {row.signups_brand += r.metrics[0]}
      else if (t === 'creator') {row.signups_creator += r.metrics[0]}
      else {row.signups_other += r.metrics[0]}
    }
    return { rows: Array.from(m.values()), userTypeMissing }
  }
}
