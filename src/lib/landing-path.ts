// The first landing page check, shared by the browser (src/lib/landing-page.ts)
// and the register route. Pure, no imports (scripts/seo-check.mjs tests it).

const MAX_LEN = 300

/** A same-site path without query or hash, or null. Matches the users_first_landing_page_check constraint. */
export function cleanLandingPath(raw: unknown): string | null {
  if (typeof raw !== 'string') {return null}
  const path = raw.split(/[?#]/)[0].trim()
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('..')) {return null}
  if (path.length > MAX_LEN || !/^\/[A-Za-z0-9/_.~%-]*$/.test(path)) {return null}
  return path
}
