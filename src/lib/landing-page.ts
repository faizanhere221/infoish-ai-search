// First landing page of a new account (v4.1 section 9: signups by landing
// page and user type). First-party and consent-gated: the path is kept on
// the visitor's device (localStorage) only after they accept analytics
// cookies, and sent once with the signup. Without consent nothing is kept
// and the account's first_landing_page stays empty.

import { CONSENT_COOKIE_NAME } from '@/lib/analytics'
import { cleanLandingPath } from '@/lib/landing-path'

export { cleanLandingPath }

export const LANDING_STORAGE_KEY = 'infoishai_landing'

// The first path this tab opened. The root layout mounts once and stays
// mounted across client navigation, so this survives until a full reload.
let firstPath: string | null = null

function hasAnalyticsConsent(): boolean {
  return typeof document !== 'undefined' && new RegExp(`(?:^|; )${CONSENT_COOKIE_NAME}=all(?:;|$)`).test(document.cookie)
}

/** Called once on the first page view, and again when the visitor accepts analytics cookies. */
export function rememberLandingPage(): void {
  if (typeof window === 'undefined') {return}
  if (firstPath === null) {firstPath = cleanLandingPath(window.location.pathname)}
  if (!firstPath || !hasAnalyticsConsent()) {return}
  try {
    if (!window.localStorage.getItem(LANDING_STORAGE_KEY)) {window.localStorage.setItem(LANDING_STORAGE_KEY, firstPath)}
  } catch {
    // Storage blocked: nothing to keep.
  }
}

/** The path to send with a signup (consent given), or null. */
export function landingPageForSignup(): string | null {
  if (typeof window === 'undefined' || !hasAnalyticsConsent()) {return null}
  try {
    return cleanLandingPath(window.localStorage.getItem(LANDING_STORAGE_KEY)) ?? firstPath
  } catch {
    return firstPath
  }
}
