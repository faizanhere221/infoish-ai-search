#!/usr/bin/env node
// One-time: make the Google OAuth refresh token Agent 2 uses when the
// service account can't be added to Search Console / GA4.
//
//   cd agents && node scripts/google-oauth.mjs
//
// Needs GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET (a "Desktop app"
// OAuth client) in the environment or agents/.env.local. It opens Google's
// consent screen in your browser, catches the answer on 127.0.0.1, swaps the
// code for tokens (PKCE + state check) and prints the refresh token ONCE to
// this terminal. It writes no file and logs nothing else: copy the token into
// Railway (GOOGLE_OAUTH_REFRESH_TOKEN) and agents/.env.local yourself.
// Read-only scopes only: webmasters.readonly and analytics.readonly.
// Sign in with the Google account that can see the Search Console property
// and the GA4 property.

import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { CodeChallengeMethod, OAuth2Client } from 'google-auth-library'

const SCOPES = [
  'https://www.googleapis.com/auth/webmasters.readonly',
  'https://www.googleapis.com/auth/analytics.readonly',
]
const TIMEOUT_MS = 5 * 60_000

const AGENTS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
function fromEnvFile(name) {
  const file = path.join(AGENTS_DIR, '.env.local')
  if (!existsSync(file)) {return ''}
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line.startsWith(`${name}=`)) {continue}
    let v = line.slice(name.length + 1).trim()
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {v = v.slice(1, -1)}
    return v
  }
  return ''
}
const env = (name) => (process.env[name] ?? '').trim() || fromEnvFile(name)

const clientId = env('GOOGLE_OAUTH_CLIENT_ID')
const clientSecret = env('GOOGLE_OAUTH_CLIENT_SECRET')
if (!clientId || !clientSecret) {
  console.error('Set GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET (environment or agents/.env.local) first.')
  process.exit(1)
}

function openBrowser(url) {
  const [cmd, args] = process.platform === 'win32'
    ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]]
  try {
    spawn(cmd, args, { stdio: 'ignore', detached: true }).unref()
  } catch {
    // The URL is printed below too.
  }
}

const server = createServer()
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const redirectUri = `http://127.0.0.1:${server.address().port}/callback`

const client = new OAuth2Client({ clientId, clientSecret, redirectUri })
const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync()
const state = randomBytes(16).toString('hex')
const authUrl = client.generateAuthUrl({
  access_type: 'offline', // a refresh token
  prompt: 'consent', // a new refresh token even if you agreed before
  scope: SCOPES,
  include_granted_scopes: false,
  state,
  code_challenge_method: CodeChallengeMethod.S256,
  code_challenge: codeChallenge,
})

const code = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('No answer from Google in 5 minutes')), TIMEOUT_MS)
  server.on('request', (req, res) => {
    const url = new URL(req.url ?? '/', redirectUri)
    if (url.pathname !== '/callback') {
      res.writeHead(404).end()
      return
    }
    const done = (status, text) => {
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }).end(text)
    }
    if (url.searchParams.get('state') !== state) {
      done(400, 'State mismatch. Close this tab and run the script again.')
      return
    }
    clearTimeout(timer)
    const error = url.searchParams.get('error')
    if (error) {
      done(400, `Google said: ${error}. Close this tab.`)
      reject(new Error(`Consent refused: ${error}`))
      return
    }
    done(200, 'Done. Close this tab and go back to the terminal.')
    resolve(url.searchParams.get('code'))
  })
  console.log('Opening Google consent in your browser. If it does not open, paste this URL:\n')
  console.log(authUrl)
  console.log('')
  openBrowser(authUrl)
}).finally(() => server.close())

if (!code) {
  console.error('Google sent no code. Run the script again.')
  process.exit(1)
}

const { tokens } = await client.getToken({ code, codeVerifier, redirect_uri: redirectUri })
const granted = (tokens.scope ?? '').split(/\s+/).filter(Boolean)
const missing = SCOPES.filter((s) => !granted.includes(s))
const extra = granted.filter((s) => !SCOPES.includes(s) && !/^(openid|email|profile)$|userinfo\./.test(s))
if (extra.length) {
  console.error(`The token has scopes beyond read-only (${extra.join(', ')}). Not printed. Check the OAuth client and run again.`)
  process.exit(1)
}
if (missing.length) {
  console.error(`Not every box was ticked: missing ${missing.join(', ')}. Not printed. Run again and allow both.`)
  process.exit(1)
}
if (!tokens.refresh_token) {
  console.error('Google sent no refresh token. Remove "Infoishai" (the app) at myaccount.google.com/permissions and run again.')
  process.exit(1)
}

console.log('Scopes granted: Search Console read-only, Analytics read-only.')
console.log('Refresh token (shown once, not saved anywhere; copy it now into GOOGLE_OAUTH_REFRESH_TOKEN):\n')
console.log(tokens.refresh_token)
console.log('')
