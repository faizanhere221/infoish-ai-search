import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// The agents/ folder (this file lives in agents/lib).
export const AGENTS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..')
// The repo root: docs/playbook.md and docs/agent-admin-map.md live there.
export const REPO_DIR = join(AGENTS_DIR, '..')

// Loads agents/.env.local, then agents/.env, without overriding variables
// already set (Railway sets them in the environment). No dependency.
export function loadEnv(): void {
  for (const name of ['.env.local', '.env']) {
    const file = join(AGENTS_DIR, name)
    if (!existsSync(file)) {continue}
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/)
      if (!m || process.env[m[1]] !== undefined) {continue}
      let value = m[2]
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1)
      } else {
        value = value.replace(/\s+#.*$/, '')
      }
      process.env[m[1]] = value
    }
  }
}

export function requireEnv(name: string): string {
  const v = process.env[name]
  if (!v) {throw new Error(`Missing env var ${name} (set it in agents/.env.local)`)}
  return v
}

// IMAP password for one mailbox: IMAP_PASSWORD_<ADDRESS>, upper case, every
// character that is not a letter or digit replaced with _.
// faizan@getinfoishai.com -> IMAP_PASSWORD_FAIZAN_GETINFOISHAI_COM
export function imapPasswordVar(address: string): string {
  return `IMAP_PASSWORD_${address.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`
}
