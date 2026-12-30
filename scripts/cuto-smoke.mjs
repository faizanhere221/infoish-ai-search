#!/usr/bin/env node
// Cuto smoke test, test mode only (docs/cuto-schema.md). Plain Node, no
// dependencies. Reads CUTO_AGENT_KEY and BASE_URL from the environment or
// .env.test.local; the key is never printed.
//
//   BASE_URL=https://infoishai.com node scripts/cuto-smoke.mjs --confirm=cuto-test
//
// It WRITES two agent_runs rows (agent cuto, counts.mode 'test'): one test
// fetch and one test report. Test rows never count for delivery, the
// comparison history or the streak, and never stop the 21:15 fallback.
// Steps:
//   1. GET /briefing/cuto?mode=test           -> the packet (row 1)
//   2. POST a faithful report, mode 'test'    -> comparison + delivery (row 2)
//   3. The same report again                  -> idempotent replay, no new row
//   4. The same key with a different body     -> 409 cuto_idempotency_conflict, no new row
// Outside 20:50 to 21:15 PKT the delivery check fails by design; the other
// four checks should pass.

import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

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

const fileEnv = loadEnvFile(path.join(REPO_ROOT, '.env.test.local'))
const getEnv = (key) => process.env[key] ?? fileEnv[key] ?? ''

if (!process.argv.includes('--confirm=cuto-test')) {
  console.error('This writes two test rows to agent_runs. Run with --confirm=cuto-test.')
  process.exit(1)
}
const BASE_URL = (getEnv('BASE_URL') || 'http://localhost:3000').replace(/\/+$/, '')
const KEY = getEnv('CUTO_AGENT_KEY')
if (!KEY.startsWith('iak_')) {
  console.error('CUTO_AGENT_KEY is missing or not an agent key (set it in .env.test.local or the environment).')
  process.exit(1)
}
const headers = { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }

let failures = 0
const step = (ok, label, detail = '') => {
  if (!ok) {failures++}
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` (${detail})` : ''}`)
}

async function call(method, urlPath, body) {
  const res = await fetch(`${BASE_URL}${urlPath}`, { method, headers, body: body ? JSON.stringify(body) : undefined })
  const json = await res.json().catch(() => ({}))
  return { status: res.status, json }
}

console.log(`Cuto smoke test against ${BASE_URL} (test mode)\n`)

// 1. Fetch
const fetched = await call('GET', '/api/admin/outreach/briefing/cuto?mode=test')
const p = fetched.json
step(fetched.status === 200 && p.mode === 'test' && typeof p.run_id === 'string', 'GET /briefing/cuto?mode=test', `status ${fetched.status}${p.code ? ` ${p.code}` : ''}`)
if (fetched.status !== 200) {
  console.log(`\nStopped: ${p.error ?? 'no packet'}`)
  process.exit(1)
}
step(p.schema_version === '1.6', 'schema_version 1.6', p.schema_version)
step(p.shortlists === null || (Array.isArray(p.shortlists?.items) && p.shortlists.items.length <= 5 && p.shortlists.items.every((i) => /^v[0-9a-f]{16}$/.test(i.shortlist_version))), 'shortlists: null or at most 5, each with its version', p.shortlists === null ? 'null' : `${p.shortlists.pending} pending`)
step(p.sender === null || (Array.isArray(p.sender?.mailboxes) && !JSON.stringify(p.sender).includes('@')), 'sender: null or mailboxes by label, no addresses', p.sender === null ? 'null' : `${p.sender.queued.approved} approved, ${p.sender.today.sent} sent today`)
step(p.top_brands === null || (Array.isArray(p.top_brands?.top) && p.top_brands.top.length <= 5), 'top_brands: null or at most 5', p.top_brands === null ? 'null' : `${p.top_brands.ready} ready, ${p.top_brands.top.length} listed`)
step(p.posts === null || (Array.isArray(p.posts?.to_post) && !JSON.stringify(p.posts).includes('"text"')), 'posts: null or no post text', p.posts === null ? 'null' : `${p.posts.to_post.length} to post`)
step((p.decisions?.top ?? []).length <= 5, 'at most 5 decisions in detail', `${p.decisions?.top?.length ?? 0} top, ${p.decisions?.others?.total ?? 0} others`)
step((p.deals?.items ?? []).length <= 20, 'at most 20 deals', `${p.deals?.items?.length ?? 0} of ${p.deals?.total ?? 0}`)
const text = JSON.stringify(p)
step(!/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(text), 'no email addresses in the packet')
const uniq = (list) => new Set(list).size === list.length
step(uniq((p.deals?.items ?? []).map((d) => d.lead_id)) && uniq((p.problems ?? []).map((x) => x.key)) && uniq((p.notable_replies ?? []).map((n) => n.reply_id)),
  'deal lead_ids, problem keys and reply_ids unique')
console.log(`      freshness ${p.freshness?.status}, stale_at ${p.freshness?.stale_at}, quiet_day ${p.quiet_day}`)

// 2. A faithful report
const deliveredAt = new Date().toISOString()
const report = {
  idempotency_key: `cuto-smoke-${Date.now()}`,
  mode: 'test',
  run_id: p.run_id,
  briefing_date: p.briefing_date,
  delivered_at: deliveredAt,
  delivery_channel: 'muse_app',
  decisions_top: p.decisions.top_ids,
  decision_count: p.decisions.total,
  others_by_type: Object.fromEntries(p.decisions.others.by_type.map((t) => [t.type, t.count])),
  numbers: Object.fromEntries(p.numbers.map((n) => [n.key, n.value])),
  deals: p.deals.items.map((d) => d.lead_id),
  notable: p.notable_replies.map((n) => n.reply_id),
  problems: p.problems.map((x) => x.key),
  stale_flagged: !!p.freshness.stale_at && Date.parse(deliveredAt) > Date.parse(p.freshness.stale_at),
}
const sent = await call('POST', '/api/admin/outreach/briefing/cuto/report', report)
step(sent.status === 200 && sent.json.mode === 'test', 'POST report (mode test)', `status ${sent.status}${sent.json.code ? ` ${sent.json.code}` : ''}`)
for (const c of sent.json.comparison?.checks ?? []) {
  const expectedFail = c.key === 'delivery' && !c.ok
  console.log(`      ${c.ok ? 'ok  ' : expectedFail ? 'fail' : 'FAIL'}  ${c.key}: ${c.detail}${expectedFail ? ' (expected outside 20:50 to 21:15 PKT)' : ''}`)
  if (!c.ok && !expectedFail) {failures++}
}
if (sent.json.delivery) {console.log(`      delivery ${sent.json.delivery.status} (test reports never confirm the real delivery)`)}

// 3. Replay
const replay = await call('POST', '/api/admin/outreach/briefing/cuto/report', report)
step(replay.status === 200 && replay.json.idempotent_replay === true && replay.json.report_id === sent.json.report_id, 'same key, same body: replay, no new row', `status ${replay.status}`)

// 4. Conflict
const conflict = await call('POST', '/api/admin/outreach/briefing/cuto/report', { ...report, decision_count: report.decision_count + 1 })
step(conflict.status === 409 && conflict.json.code === 'cuto_idempotency_conflict', 'same key, other body: 409', `status ${conflict.status} ${conflict.json.code ?? ''}`)

console.log(`\n${failures === 0 ? 'All good.' : `${failures} problem(s).`} Check /admin/outreach/cuto: today must not show this test as a fetch, delivery or match.`)
process.exit(failures === 0 ? 0 : 1)
