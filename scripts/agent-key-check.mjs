#!/usr/bin/env node
// New agent key: the create-key response carries the full key and the Team
// page shows it, in full, in a modal. Plain Node (22.18+ for TypeScript type
// stripping); the TSX is compiled with the repo's own typescript package.
//
//   node scripts/agent-key-check.mjs              (npm run test:agent-keys, no writes)
//   node scripts/agent-key-check.mjs --http --confirm=agent-keys
//
// Without flags: the key format, the modal's server-rendered markup (the
// whole key, the "won't see this again" note, Copy, the close button, no
// Escape or backdrop close) and how AgentsCard opens and clears it.
// --http (needs a running server at BASE_URL and SUPER_ADMIN_TOKEN in
// .env.test.local): for each active agent of seo, writer, seo_research and
// cuto it makes a key labelled "agent-key-check", checks the response holds
// the full key (no-store, prefix matches, never in the list) and REVOKES it
// at once. It WRITES: one agent_keys row per agent (left revoked) and two
// admin activity log rows each. Keys are never printed.

import { readFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import assert from 'node:assert/strict'

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const requireFromRepo = createRequire(path.join(REPO_ROOT, 'package.json'))
const tsUrl = (rel) => path.join(REPO_ROOT, rel).replace(/\\/g, '/').replace(/^([A-Za-z]):/, 'file:///$1:')
const read = (rel) => readFileSync(path.join(REPO_ROOT, rel), 'utf8').replace(/\r\n/g, '\n')

let passCount = 0
let failCount = 0
async function check(name, fn) {
  try {
    await fn()
    passCount += 1
    console.log(`PASS  ${name}`)
  } catch (err) {
    failCount += 1
    console.log(`FAIL  ${name}\n      ${err instanceof Error ? err.message.split('\n').join('\n      ') : String(err)}`)
  }
}

const access = await import(tsUrl('src/lib/agent-access.ts'))

// Compiles a TSX component with typescript and loads it as CommonJS, its
// imports (react, lucide-react) resolved from the repo.
function loadComponent(rel) {
  const ts = requireFromRepo('typescript')
  const out = ts.transpileModule(read(rel), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', out)(requireFromRepo, mod, mod.exports)
  return mod.exports
}

await check('key format: generateAgentKey() gives a whole 56-character iak_ key', () => {
  for (let i = 0; i < 20; i++) {
    const key = access.generateAgentKey()
    assert.equal(key.length, 56)
    assert.ok(access.AGENT_KEY_PATTERN.test(key))
    assert.equal(access.agentKeyPrefix(key), key.slice(0, 12))
  }
})

await check('AgentsCard: its key pattern is the same as AGENT_KEY_PATTERN', () => {
  const src = read('src/components/admin/outreach/AgentsCard.tsx')
  const m = src.match(/const FULL_AGENT_KEY = (\/.*\/)\n/)
  assert.ok(m, 'FULL_AGENT_KEY not found')
  assert.equal(m[1], String(access.AGENT_KEY_PATTERN))
  assert.ok(!/from '@\/lib\/agent-access'/.test(src), 'AgentsCard is a client component: it must not import agent-access (server code)')
})

await check('NewKeyModal: renders the whole key, the note, Copy and the close button', () => {
  const React = requireFromRepo('react')
  const { renderToStaticMarkup } = requireFromRepo('react-dom/server')
  const { NewKeyModal } = loadComponent('src/components/admin/outreach/NewKeyModal.tsx')
  const key = access.generateAgentKey()
  const html = renderToStaticMarkup(React.createElement(NewKeyModal, { agent: 'seo', keyValue: key, onClose: () => {} }))
  const box = html.match(/<textarea[^>]*data-testid="new-agent-key"[^>]*>([^<]*)<\/textarea>/)
  assert.ok(box, 'no key box in the markup')
  assert.equal(box[1], key, 'the key box does not hold the whole key')
  assert.ok(/readOnly|readonly/.test(box[0]), 'the key box is not read-only')
  assert.ok(html.includes('56 characters'))
  assert.ok(html.includes('New key for seo'))
  assert.ok(/You won(&#x27;|&apos;|')t see this key again/.test(html), 'no "you won\'t see this again" note')
  assert.ok(/>Copy<\/button>/.test(html.replace(/<svg[\s\S]*?<\/svg>/g, '')), 'no Copy button')
  assert.ok(html.includes('I copied it, close'))
  assert.ok(html.includes('role="dialog"') && html.includes('aria-modal="true"'))
  assert.ok(!html.includes('…'), 'the key is cut with an ellipsis')
})

await check('NewKeyModal: closes only through its button (no Escape, no backdrop click)', () => {
  const src = read('src/components/admin/outreach/NewKeyModal.tsx')
  assert.ok(!/useEscapeKey|keydown/i.test(src), 'Escape closes the modal')
  assert.equal((src.match(/onClick=\{onClose\}/g) ?? []).length, 1, 'onClose is wired to more than the close button')
  assert.ok(!/console\.|localStorage|sessionStorage/.test(src), 'the key is logged or stored')
})

await check('AgentsCard: opens the modal with the response key and clears it only on close', () => {
  const src = read('src/components/admin/outreach/AgentsCard.tsx')
  assert.ok(src.includes('<NewKeyModal agent={shownKey.agent} keyValue={shownKey.key} onClose={() => setShownKey(null)} />'))
  assert.equal((src.match(/setShownKey\(null\)/g) ?? []).length, 1, 'something else clears the shown key')
  assert.ok(/setShownKey\(\{ agent: pending\.account\.agent, key \}\)/.test(src))
  assert.ok(!/console\.|localStorage|sessionStorage/.test(src), 'the key is logged or stored')
  // The modal is outside the loading / ready branches, so the reload after
  // a new key never unmounts it.
  assert.ok(src.indexOf('{shownKey && <NewKeyModal') > src.lastIndexOf('</div>\n      )}'))
})

await check('create-key route: returns the key once, no-store, logs only the prefix', () => {
  const src = read('src/app/api/admin/outreach/agents/[userId]/keys/route.ts')
  assert.ok(/\{ message: [^}]*, key, agent_key: row \}/.test(src))
  assert.ok(src.includes("'Cache-Control': 'no-store'"))
  const log = src.slice(src.indexOf('logAdminAction('), src.indexOf('})', src.indexOf('logAdminAction(')))
  assert.ok(!/\bkey\b(?!_prefix)/.test(log.replace(/agent_key|key_prefix/g, '')), 'the admin log gets the key')
})

// ─── HTTP ────────────────────────────────────────────────────────────────────

function loadEnvFile(filePath) {
  const env = {}
  if (!existsSync(filePath)) {return env}
  for (const rawLine of readFileSync(filePath, 'utf-8').split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) {continue}
    const eq = line.indexOf('=')
    if (eq === -1) {continue}
    let value = line.slice(eq + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {value = value.slice(1, -1)}
    env[line.slice(0, eq).trim()] = value
  }
  return env
}

if (process.argv.includes('--http')) {
  if (!process.argv.includes('--confirm=agent-keys')) {
    console.error('--http makes and revokes one key per agent. Run with --http --confirm=agent-keys.')
    process.exit(1)
  }
  const fileEnv = loadEnvFile(path.join(REPO_ROOT, '.env.test.local'))
  const getEnv = (k) => process.env[k] ?? fileEnv[k] ?? ''
  const BASE_URL = (getEnv('BASE_URL') || 'http://localhost:3000').replace(/\/+$/, '')
  const TOKEN = getEnv('SUPER_ADMIN_TOKEN')
  if (!TOKEN) {
    console.error('SUPER_ADMIN_TOKEN is not set in .env.test.local.')
    process.exit(1)
  }
  const headers = { Cookie: `auth_token=${TOKEN}`, 'Content-Type': 'application/json' }
  const listRes = await fetch(`${BASE_URL}/api/admin/outreach/agents`, { headers })
  if (!listRes.ok) {
    console.error(`GET /agents returned ${listRes.status}: SUPER_ADMIN_TOKEN expired?`)
    process.exit(1)
  }
  const list = await listRes.json()
  for (const agent of ['seo', 'writer', 'seo_research', 'cuto']) {
    const account = list.agents.find((a) => a.agent === agent && a.is_active)
    if (!account) {
      console.log(`SKIP  ${agent}: no active account`)
      continue
    }
    let keyId = null
    await check(`HTTP ${agent}: create-key response holds the full key`, async () => {
      const res = await fetch(`${BASE_URL}/api/admin/outreach/agents/${encodeURIComponent(account.user_id)}/keys`, {
        method: 'POST', headers, body: JSON.stringify({ label: 'agent-key-check', reason: 'agent-key-check: key display test, revoked at once' }),
      })
      const body = await res.json().catch(() => ({}))
      keyId = body.agent_key?.id ?? null
      assert.equal(res.status, 201, `status ${res.status}: ${body.error ?? ''}`)
      assert.equal(typeof body.key, 'string', 'no key in the response')
      assert.equal(body.key.length, 56, `key is ${body.key.length} characters, not 56`)
      assert.ok(access.AGENT_KEY_PATTERN.test(body.key), 'key does not match the iak_ pattern')
      assert.equal(body.agent_key.key_prefix, body.key.slice(0, 12))
      assert.equal(res.headers.get('cache-control'), 'no-store')
      const again = await (await fetch(`${BASE_URL}/api/admin/outreach/agents`, { headers })).text()
      assert.ok(!again.includes(body.key), 'the key shows up in the agents list')
      assert.ok(again.includes(body.agent_key.id))
    })
    if (keyId) {
      await check(`HTTP ${agent}: test key revoked`, async () => {
        const res = await fetch(`${BASE_URL}/api/admin/outreach/agent-keys/${encodeURIComponent(keyId)}`, {
          method: 'DELETE', headers, body: JSON.stringify({ reason: 'agent-key-check: test key' }),
        })
        assert.equal(res.status, 200, `revoke returned ${res.status}: revoke it on the Team page`)
      })
    }
  }
}

console.log(`\n${passCount} passed, ${failCount} failed`)
process.exit(failCount ? 1 : 0)
