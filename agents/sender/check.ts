// The PC sender's pure checks: npm run sender:check (no network, no model, no email).
import assert from 'node:assert/strict'
import { classifySmtpError, displayName, listUnsubscribe, makeMessageId, pageFacts, productLine, pruneJournal, recoverActions, sameSite, smtpPasswordVar } from './rules.ts'

let passed = 0
function check(name: string, fn: () => void) {
  fn()
  passed++
  console.log(`PASS  ${name}`)
}

check('SMTP errors: 5xx at RCPT TO = rejected (bounce), other 5xx failed, 4xx retry, no answer while sending = unknown', () => {
  assert.equal(classifySmtpError({ responseCode: 550, command: 'RCPT TO' }, 'send'), 'rejected')
  assert.equal(classifySmtpError({ responseCode: 554, command: 'DATA' }, 'send'), 'failed')
  assert.equal(classifySmtpError({ responseCode: 451, command: 'RCPT TO' }, 'send'), 'retry')
  assert.equal(classifySmtpError({ code: 'EAUTH', command: 'AUTH LOGIN', responseCode: 535 }, 'verify'), 'retry', 'a wrong password sends nothing')
  assert.equal(classifySmtpError({ code: 'ETIMEDOUT', command: 'CONN' }, 'verify'), 'retry')
  assert.equal(classifySmtpError({ code: 'ECONNECTION', command: 'CONN' }, 'send'), 'unknown', 'a dropped connection mid-send is never resent')
  assert.equal(classifySmtpError({ code: 'EENVELOPE', command: 'API' }, 'send'), 'failed')
})

check('journal: a crash after the SMTP answer reports it; a crash before reports unknown; done entries need nothing', () => {
  const at = '2027-01-04T10:00:00Z'
  const acts = recoverActions([
    { id: 'a', claim_token: 't1', stage: 'sent', outcome: 'sent', message_id: '<m@x.co>', at },
    { id: 'b', claim_token: 't2', stage: 'claimed', at },
    { id: 'c', claim_token: 't3', stage: 'done', outcome: 'sent', at },
  ])
  assert.deepEqual(acts.map((a) => [a.id, a.outcome]), [['a', 'sent'], ['b', 'unknown']])
  assert.equal(acts[0].message_id, '<m@x.co>')
  const pruned = pruneJournal([{ id: 'old', claim_token: 'x', stage: 'done', at: '2026-12-01T00:00:00Z' }, { id: 'open', claim_token: 'y', stage: 'claimed', at: '2026-12-01T00:00:00Z' }], new Date('2027-01-04T00:00:00Z'))
  assert.deepEqual(pruned.map((e) => e.id), ['open'], 'open entries stay however old')
})

check('headers: From name from the signature, our Message-ID on the mailbox domain, STOP unsubscribe, password var', () => {
  assert.equal(displayName('Faizan Islam, Founder, Infoishai', 'faizan@trysend.co'), 'Faizan Islam')
  assert.equal(displayName(null, 'farhan@trysend.co'), 'farhan')
  assert.equal(displayName('Faizan Islam\nFounder, Infoishai', 'faizan@trysend.co'), 'Faizan Islam', 'first line of a multi-line signature')
  assert.equal(displayName('Farhan Islam\r\nCo-Founder, Infoishai', 'farhan@trysend.co'), 'Farhan Islam')
  assert.match(makeMessageId('abc-123', 'faizan@trysend.co', 'ff00'), /^<abc-123\.ff00@trysend\.co>$/)
  assert.equal(listUnsubscribe('faizan@trysend.co'), '<mailto:faizan@trysend.co?subject=STOP>')
  assert.equal(smtpPasswordVar('faizan@getinfoishai.com'), 'SMTP_PASSWORD_FAIZAN_GETINFOISHAI_COM')
})

check('homepage: the product line is the page\'s own words (meta, og, h1, title), scripts ignored, the same site only', () => {
  const html = `<html><head><title>Acme</title><meta name="description" content="Acme turns support tickets into answers with AI &amp; your docs."><meta property="og:description" content="OG text here for Acme and more"></head>
    <body><script>var x = "<h1>no</h1>"</script><h1>Answers <b>fast</b></h1><p>Hello</p></body></html>`
  const f = pageFacts(html)
  assert.equal(f.title, 'Acme')
  assert.equal(f.meta_description, 'Acme turns support tickets into answers with AI & your docs.')
  assert.equal(f.h1, 'Answers fast')
  assert.deepEqual(productLine(f, 'Acme'), { text: 'Acme turns support tickets into answers with AI & your docs.', source: 'meta_description' })
  assert.equal(productLine({ title: 'Acme', og_site_name: null, meta_description: null, og_description: null, h1: 'Acme', text: '' }, 'Acme'), null, 'the name alone is no line')
  assert.equal(f.og_site_name, null)
  assert.equal(pageFacts('<head><meta property="og:site_name" content="Acme &amp; Co"><title>Home | Acme</title></head>').og_site_name, 'Acme & Co', 'og:site_name read for the email name')
  assert.ok(sameSite('https://acme.com/', 'https://www.acme.com/home'))
  assert.ok(!sameSite('https://acme.com/', 'https://parked.example/acme'))
  assert.ok(!sameSite('https://acme.com/', 'http://acme.com/'))
})

console.log(`\n${passed} passed`)
