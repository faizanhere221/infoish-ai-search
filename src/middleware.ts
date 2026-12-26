import { NextRequest, NextResponse } from 'next/server'
import { jwtVerify } from 'jose'
import { isStaffRole, loadLiveAccess } from '@/lib/staff-access'
import { AGENT_KEY_PREFIX, checkAgentKey } from '@/lib/agent-access'

function isPublicApiRoute(pathname: string, method: string): boolean {
  if (pathname.startsWith('/api/auth/')) {return true}
  if (pathname.startsWith('/api/admin/auth/')) {return true}
  if (method === 'GET' && (pathname.startsWith('/api/creators') || pathname.startsWith('/api/brands'))) {return true}
  if (method === 'POST' && pathname === '/api/newsletter/subscribe') {return true}
  if (method === 'POST' && pathname === '/api/contact') {return true}
  if (method === 'GET' && pathname === '/api/referral/lookup') {return true}
  if (method === 'POST' && pathname === '/api/referral/track') {return true}
  if (method === 'POST' && /^\/api\/creators\/[^/]+\/view$/.test(pathname)) {return true}
  if (method === 'GET' && /^\/api\/share\/[^/]+$/.test(pathname)) {return true}
  // Cron routes carry their own bearer secret (CRON_SECRET, checked in the
  // route itself via src/lib/cron-auth.ts) — not a JWT, so letting the JWT
  // branch below see it would just fail verification and 401 before the
  // route's own check ever runs.
  if (pathname.startsWith('/api/cron/')) {return true}
  // Unsubscribe links are designed to work without being logged in — the
  // signed token in the query string (verified inside the route itself,
  // see src/lib/email/unsubscribeToken.ts) is the credential, not a JWT.
  if (pathname === '/api/email/unsubscribe') {return true}
  return false
}

// Campaign browsing (list + single detail) is publicly viewable, but unlike
// the fully-public routes above, these handlers still branch on
// x-profile-id/x-user-type to decide ownership (e.g. a brand seeing its own
// drafts). So auth here must stay *optional*, not bypassed: a present token
// is still verified and its claims trusted, while a missing/invalid one
// always falls through as anonymous — the raw client request headers are
// never trusted directly, or a caller could just spoof x-profile-id.
function isOptionalAuthApiRoute(pathname: string, method: string): boolean {
  if (method !== 'GET') {return false}
  if (pathname === '/api/campaigns') {return true}
  if (/^\/api\/campaigns\/[^/]+$/.test(pathname)) {return true}
  return false
}

const AUTH_HEADER_NAMES = ['x-user-id', 'x-user-type', 'x-profile-id', 'x-user-role', 'x-agent-key-id', 'x-agent-name']

// ── Restricted tokens ─────────────────────────────────────────────────────────
// Staff access comes from `role` only, never from user_type.
//   1. role 'outreach' (outreach team members): inside the staff area, only
//      the outreach section, /admin/outreach/* and /api/admin/outreach/*.
//      Every other admin page redirects there and every other
//      /api/admin/* route returns 403.
//      Outside the staff area the role changes nothing for a brand or
//      creator account (user_type 'brand' / 'creator'): their dashboard,
//      settings, messages and APIs work exactly as before. An outreach-only
//      account (no brand / creator account) has nothing there, so user-area
//      pages redirect to /admin/outreach, other API routes return 403 and
//      optional-auth routes treat it as logged out. user_type is used here
//      only to keep a brand's / creator's own area working, never to grant
//      staff access.
//   2. mustChangePassword (team accounts created with a temporary
//      password): only the change-password page and route until it is set.
// admin and super_admin tokens without the flag are unaffected.
//   3. role 'agent' (agent service accounts): never a JWT, never a staff
//      role for a token. Agents call the API with an agent key only (the
//      iak_ branch in the API section below).
//
// LIVE ROLE: the JWT role is only the first gate. On every /api/admin/*
// request, every /admin/* page and any request whose token claims a staff
// role, loadLiveAccess() (src/lib/staff-access.ts) reads users.role,
// is_active and deleted_at from the database, and that live role is what
// the rules above use and what x-user-role carries to the route. Someone
// removed from the team, demoted or suspended loses staff access on their
// next request, without signing in again. A failed lookup never grants
// staff access (503 on staff APIs, the no-access page on admin pages).
const NO_ACCESS_PAGE = '/admin/no-access'
const ADMIN_ROLES = ['admin', 'super_admin']
const OUTREACH_ROLE = 'outreach'
const USER_AREA_TYPES = ['brand', 'creator']
const CHANGE_PASSWORD_PAGE = '/admin/change-password'
const CHANGE_PASSWORD_API = '/api/admin/account/password'
const USER_AREA_PAGE_PREFIXES = ['/dashboard', '/settings', '/messages', '/notifications']

function isUnder(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`)
}

function stripAuthHeaders(request: NextRequest): Headers {
  const headers = new Headers(request.headers)
  for (const name of AUTH_HEADER_NAMES) {headers.delete(name)}
  return headers
}

// Applied to every response the middleware returns, for every matched route
// (see config.matcher below — now all page routes, not just /api and /admin).
const CSP = [
  "default-src 'self'",
  // blob:: GA4's gtag.js bundle spins up a web worker from a blob: URL.
  // worker-src isn't set explicitly below (it used to just fall back to
  // script-src), so script-src itself needs blob: too or that worker
  // creation is a CSP violation that throws and halts page JS — including
  // CookieConsent mounting, which is how GA4 was failing to load at all.
  // GA4 hosts in script-src/img-src/connect-src follow Google's published
  // GA4 CSP list (developers.google.com/tag-platform/security/guides/csp).
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob: https://*.googletagmanager.com",
  "style-src 'self' 'unsafe-inline'",
  // Explicit worker-src so worker permissions don't rely on the script-src
  // fallback above.
  "worker-src 'self' blob:",
  // *.google-analytics.com / *.googletagmanager.com: GA4's <img> beacon
  // fallback for hits that can't go out via fetch/sendBeacon.
  "img-src 'self' data: blob: https://lh3.googleusercontent.com https://ypdspiwxsojwjzbagaip.supabase.co https://*.google-analytics.com https://*.googletagmanager.com",
  "font-src 'self'",
  // *.google-analytics.com / *.analytics.google.com: GA4 collect endpoints,
  // including regional ones (region1.* etc.). *.googletagmanager.com:
  // gtag.js fetches its container config back from there.
  "connect-src 'self' https://*.google-analytics.com https://*.analytics.google.com https://*.googletagmanager.com https://ypdspiwxsojwjzbagaip.supabase.co",
  "frame-ancestors 'none'",
].join('; ')

function withSecurityHeaders(response: NextResponse): NextResponse {
  response.headers.set('X-Frame-Options', 'DENY')
  response.headers.set('X-Content-Type-Options', 'nosniff')
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')
  response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
  response.headers.set('X-XSS-Protection', '1; mode=block')
  response.headers.set('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload')
  response.headers.set('Content-Security-Policy', CSP)
  return response
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl
  const method = request.method
  const secret = process.env.JWT_SECRET

  // Strip client-supplied identity headers from EVERY request before any
  // route logic. Every pass-through below forwards these cleaned headers;
  // only the verified-JWT branch sets them again. Previously public API
  // routes, admin pages, and page requests forwarded the raw client headers,
  // so anything reading x-user-id there trusted a spoofable value.
  const cleanHeaders = stripAuthHeaders(request)
  const passThrough = () => NextResponse.next({ request: { headers: cleanHeaders } })

  // ── Admin page routes ───────────────────────────────────────────────────────
  if (pathname.startsWith('/admin/')) {
    if (pathname === '/admin/login' || pathname === NO_ACCESS_PAGE) {return withSecurityHeaders(passThrough())}

    if (!secret) {return withSecurityHeaders(NextResponse.redirect(new URL('/admin/login', request.url)))}

    const cookieToken = request.cookies.get('auth_token')?.value
    if (!cookieToken) {return withSecurityHeaders(NextResponse.redirect(new URL('/admin/login', request.url)))}

    let verified: Awaited<ReturnType<typeof jwtVerify>>['payload']
    try {
      verified = (await jwtVerify(cookieToken, new TextEncoder().encode(secret))).payload
    } catch {
      return withSecurityHeaders(NextResponse.redirect(new URL('/admin/login', request.url)))
    }
    const payload = verified
    // First gate: the token claims a staff role.
    if (!isStaffRole(String(payload.role ?? ''))) {
      return withSecurityHeaders(NextResponse.redirect(new URL('/admin/login', request.url)))
    }
    // The real check: the role in the database right now.
    const live = await loadLiveAccess(String(payload.userId ?? ''))
    if (!live || !live.isStaff) {
      const target = new URL(NO_ACCESS_PAGE, request.url)
      if (!live) {target.searchParams.set('retry', '1')}
      return withSecurityHeaders(NextResponse.redirect(target))
    }
    const role = live.role
    if (payload.mustChangePassword === true && pathname !== CHANGE_PASSWORD_PAGE) {
      return withSecurityHeaders(NextResponse.redirect(new URL(CHANGE_PASSWORD_PAGE, request.url)))
    }
    if (role === OUTREACH_ROLE && !isUnder(pathname, '/admin/outreach') && pathname !== CHANGE_PASSWORD_PAGE) {
      return withSecurityHeaders(NextResponse.redirect(new URL('/admin/outreach', request.url)))
    }
    return withSecurityHeaders(passThrough())
  }

  // ── API routes ──────────────────────────────────────────────────────────────
  if (pathname.startsWith('/api/')) {
    if (isPublicApiRoute(pathname, method)) {return withSecurityHeaders(passThrough())}

    const optionalAuth = isOptionalAuthApiRoute(pathname, method)

    const authHeader = request.headers.get('authorization')

    // ── Agent keys (src/lib/agent-access.ts) ──────────────────────────────
    // Agents never hold a JWT. A bearer token starting with iak_ is an agent
    // key: hashed, looked up, the account's live role checked and the route
    // matched against the key's scopes, on every request. Only the
    // /api/admin/outreach/* and /api/admin/seo/* routes the scopes name are
    // reachable (AGENT_API_PREFIXES); everything else is a 403. The route
    // sees x-user-role 'agent' (getOutreachCaller() → isAgent).
    if (authHeader?.startsWith(`Bearer ${AGENT_KEY_PREFIX}`)) {
      const check = await checkAgentKey(authHeader.slice(7).trim(), method, pathname)
      if (!check.ok) {
        return withSecurityHeaders(NextResponse.json({ error: check.error, code: check.code }, { status: check.status }))
      }
      const agentHeaders = new Headers(cleanHeaders)
      agentHeaders.set('x-user-id', check.userId)
      agentHeaders.set('x-user-type', 'admin')
      agentHeaders.set('x-profile-id', '')
      agentHeaders.set('x-user-role', 'agent')
      agentHeaders.set('x-agent-key-id', check.keyId)
      agentHeaders.set('x-agent-name', check.agent)
      return withSecurityHeaders(NextResponse.next({ request: { headers: agentHeaders } }))
    }

    const cookieToken = request.cookies.get('auth_token')?.value
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : cookieToken

    if (!token || !secret) {
      if (optionalAuth) {
        return withSecurityHeaders(passThrough())
      }
      if (!token) {return withSecurityHeaders(NextResponse.json({ error: 'Authentication required' }, { status: 401 }))}
      return withSecurityHeaders(NextResponse.json({ error: 'Server misconfiguration' }, { status: 500 }))
    }

    let payload: Awaited<ReturnType<typeof jwtVerify>>['payload']
    try {
      payload = (await jwtVerify(token, new TextEncoder().encode(secret))).payload
    } catch {
      if (optionalAuth) {
        return withSecurityHeaders(passThrough())
      }
      return withSecurityHeaders(NextResponse.json({ error: 'Invalid or expired token' }, { status: 401 }))
    }

    {
      const isStaffApi = pathname.startsWith('/api/admin/')
      const tokenRole = String(payload.role ?? '')
      // First gate: staff APIs need a token that claims a staff role.
      if (isStaffApi && !isStaffRole(tokenRole)) {
        return withSecurityHeaders(NextResponse.json({ error: 'Admin access required' }, { status: 403 }))
      }
      // The real check: the live role. Only looked up when staff powers are
      // in play (a staff API, or a token claiming a staff role); a plain
      // user token costs nothing extra.
      let role = tokenRole || 'user'
      if (isStaffApi || isStaffRole(tokenRole)) {
        const live = await loadLiveAccess(String(payload.userId ?? ''))
        if (isStaffApi && !live) {
          return withSecurityHeaders(NextResponse.json({ error: 'Could not check your access. Try again.', code: 'staff_check_failed' }, { status: 503 }))
        }
        if (isStaffApi && !live?.isStaff) {
          return withSecurityHeaders(NextResponse.json({ error: 'You no longer have access.', code: 'no_staff_access' }, { status: 403 }))
        }
        // A suspended / deleted account (incl. an outreach-only account
        // deactivated when it left the team) gets nothing at all.
        if (live && !live.active) {
          if (optionalAuth) {return withSecurityHeaders(passThrough())}
          return withSecurityHeaders(NextResponse.json({ error: 'Account is deactivated' }, { status: 401 }))
        }
        // Elsewhere a failed lookup or a lost role just means no staff
        // powers: the account keeps its normal brand / creator access.
        role = live?.isStaff ? live.role : 'user'
      }

      if (payload.mustChangePassword === true && pathname !== CHANGE_PASSWORD_API) {
        return withSecurityHeaders(NextResponse.json({ error: 'Set a new password first' }, { status: 403 }))
      }

      if (role === OUTREACH_ROLE && !isUnder(pathname, '/api/admin/outreach') && pathname !== CHANGE_PASSWORD_API) {
        // Never the rest of the staff API.
        if (pathname.startsWith('/api/admin/')) {
          return withSecurityHeaders(NextResponse.json({ error: 'Not available for outreach accounts' }, { status: 403 }))
        }
        // A brand / creator on the outreach team: the rest of the app as
        // that brand / creator (falls through to the normal header injection).
        if (!USER_AREA_TYPES.includes(String(payload.userType ?? ''))) {
          // Outreach-only account. Optional-auth routes still work, as a
          // logged-out visitor would see them.
          if (optionalAuth) {return withSecurityHeaders(passThrough())}
          return withSecurityHeaders(NextResponse.json({ error: 'Not available for outreach accounts' }, { status: 403 }))
        }
      }

      // Admin-only API routes require admin or super_admin role. Outreach
      // tokens that reach this point are already limited to their section.
      if (pathname.startsWith('/api/admin/')) {
        if (!ADMIN_ROLES.includes(role) && role !== OUTREACH_ROLE) {
          return withSecurityHeaders(NextResponse.json({ error: 'Admin access required' }, { status: 403 }))
        }
      }

      const requestHeaders = new Headers(cleanHeaders)
      requestHeaders.set('x-user-id', String(payload.userId ?? ''))
      requestHeaders.set('x-user-type', String(payload.userType ?? ''))
      requestHeaders.set('x-profile-id', String(payload.profileId ?? ''))
      // The LIVE role (see loadLiveAccess above), never the token's own claim.
      requestHeaders.set('x-user-role', role)

      return withSecurityHeaders(NextResponse.next({ request: { headers: requestHeaders } }))
    }
  }

  // ── Everything else (pages) ─────────────────────────────────────────────────
  // Outreach-only accounts have no brand/creator area: send them to their
  // section. A brand or creator on the outreach team keeps its own pages.
  // Only checked when an auth cookie is present on a user-area page, so
  // public pages skip it.
  const pageToken = request.cookies.get('auth_token')?.value
  if (pageToken && secret && USER_AREA_PAGE_PREFIXES.some((p) => isUnder(pathname, p))) {
    try {
      const { payload } = await jwtVerify(pageToken, new TextEncoder().encode(secret))
      if (String(payload.role ?? '') === OUTREACH_ROLE && !USER_AREA_TYPES.includes(String(payload.userType ?? ''))) {
        return withSecurityHeaders(NextResponse.redirect(new URL('/admin/outreach', request.url)))
      }
    } catch {
      // invalid/expired cookie: the page's own client-side auth handles it
    }
  }
  return withSecurityHeaders(passThrough())
}

export const config = {
  // Previously only /api and /admin — widened so every page response also
  // gets the security headers below. Static assets are excluded since they
  // don't need these headers and this keeps the middleware off the hot path
  // for every image/font/js chunk request. Also skipped: everything under
  // /_next/, the Sentry tunnel (/monitoring, needs no auth), and public
  // files by extension (robots.txt, sitemap.xml, llms.txt, the web
  // manifest, the demo video). No page or API route ends in one of these
  // extensions; /badge/[file] serves .svg/.png, already skipped before.
  matcher: [
    '/((?!_next/|monitoring|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|avif|ico|woff2?|ttf|otf|css|js|map|txt|xml|html|webmanifest|mp4|webm|pdf)$).*)',
  ],
}
