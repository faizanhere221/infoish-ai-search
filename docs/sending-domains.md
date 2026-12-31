# Sending domains and the PC sender: setup checklist

This is the setup for outreach email in approve-each mode (schema 29). You do it once per domain and once per mailbox. Nothing sends until every step for a mailbox is done and the gate on the Sending page is green.

The plan to start: **2 new sending domains with 2 mailboxes each**, plus **faizan@getinfoishai.com** and **farhan@getinfoishai.com**. Never send outreach from infoishai.com (the product domain) or from a shared address (hello@, alerts@, support@, info@ and the like): the app refuses them.

How it works, in one line: the app drafts each email into Approvals, a person approves it, and the runner on Faizan's Windows PC sends it through the mailbox's Hostinger SMTP inside the recipient's window, then reports the result. If the PC is off, approved emails wait. Every rule (who, when, how many) is checked by the app at the claim.

---

## 1. Buy the domains

- [ ] Pick 2 domains close to the brand, e.g. `getinfoishai.co`, `tryinfoishai.com`, `infoishai-team.com`. Short, best with no hyphens, `.com` or `.co`.
- [ ] Buy them at your registrar (Hostinger works: Domains → Buy domain). Turn on privacy protection and auto-renew.
- [ ] Point each domain at a simple page: a redirect to https://infoishai.com is enough (Hostinger: Domains → the domain → Redirect, 301). A domain with no website looks like spam to filters.
- [ ] Write down the purchase date. New domains need about 2 weeks before real sending; the warm-up below starts slow anyway.

## 2. Hostinger mailboxes

For each new domain:

- [ ] Hostinger hPanel → Emails → add the domain to your email plan (Business Email).
- [ ] Create 2 mailboxes, named for a real person: e.g. `faizan@<domain>` and `farhan@<domain>`. Strong unique passwords; save them in your password manager.
- [ ] Send one normal email from each mailbox to a friend and reply to it, so the mailbox has a real conversation.
- [ ] Note the webmail URL: `https://mail.hostinger.com` (the same for every Hostinger mailbox).

For faizan@ and farhan@getinfoishai.com: they exist already. Check they sit on a Hostinger plan and you have their passwords.

## 3. DNS: SPF, DKIM, DMARC

Do this for every sending domain (the 2 new ones and getinfoishai.com). In Hostinger: Domains → the domain → DNS / Nameservers → DNS records. If the domain's DNS is elsewhere, add the same records there.

- [ ] **MX**: Hostinger adds `mx1.hostinger.com` (priority 5) and `mx2.hostinger.com` (priority 10) when you add the domain to the email plan. Check both are there.
- [ ] **SPF**: one TXT record on `@`:
  `v=spf1 include:_spf.mail.hostinger.com ~all`
  Exactly one SPF record per domain. If one exists already, add the include to it; never add a second.
- [ ] **DKIM**: three CNAME records Hostinger shows under Emails → the domain → DNS settings. Copy them exactly; Hostinger often adds them itself, so check first.
  - `hostingermail-a._domainkey` → `hostingermail-a.dkim.mail.hostinger.com`
  - `hostingermail-b._domainkey` → `hostingermail-b.dkim.mail.hostinger.com`
  - `hostingermail-c._domainkey` → `hostingermail-c.dkim.mail.hostinger.com`

  The app's DNS check passes when `hostingermail-a` (or `-b`, `-c`) points to its own target. Older domains with `hostingermail1._domainkey`, `hostingermail2._domainkey`, `hostingermail3._domainkey` still pass.
- [ ] **DMARC**: one TXT record on `_dmarc`:
  `v=DMARC1; p=none; rua=mailto:faizan@getinfoishai.com; fo=1`
  Start with `p=none` (report only). After 4 clean weeks change it to `p=quarantine`.
- [ ] Wait up to an hour for DNS to spread, then check it in the app (step 5).

## 4. The mailbox in the CRM

On /admin/outreach/mailboxes (admins):

- [ ] Add the mailbox (address, owner, start date today, not personal) if it is not there.
- [ ] Set the webmail URL to `https://mail.hostinger.com`.

## 5. Turn the mailbox on for sending

On /admin/outreach/sending, "Sending mailboxes" (super admins):

- [ ] **Check DNS**. MX, SPF, DKIM and DMARC must all pass; the card lists what is missing.
- [ ] Fill in the **first name** (Faizan / Farhan), **title** (Founder / Co-Founder) and **signature**, the approved text only: `Faizan Islam, Founder, Infoishai` on Faizan's mailboxes, `Farhan Islam, Co-Founder, Infoishai` on farhan@getinfoishai.com (approved by Farhan on 2026-12-30). The company line (Infoishai Ltd and the registered office) and the STOP line are added to every email by the app.
- [ ] Set the caps: brands a day (at most 10) and creators a day (at most 5). Start at 5 and 3.
- [ ] **Turn on sending**. The app refuses it while anything above is missing.

Warm-up is automatic from the first email a mailbox sends: week 1 = 2 brands + 1 creator a day, week 2 = 3 + 2, week 3 = 5 + 3, then one more of each a week up to the caps. A paused mailbox's warm-up waits while it is paused.

## 6. The gate before the first send

On /admin/outreach/sending, "Before the first send" (super admins tick the first two):

- [ ] The privacy policy wording on how we contact people is approved and live on /privacy.
- [ ] Opt-out handling is checked live: send a STOP reply to one of our mailboxes from a test address and see the opt-out item reach Approvals, then the address on the do-not-contact list after you approve it.
- [ ] Every sending mailbox has its name, title and signature (checked by the app).
- [ ] DNC and fingerprint checks at the claim (checked by the app once the migration has run).

Then set "Brand emails" to **Approve each**. Creator emails stay off until step 4.

## 7. The PC runner (Windows)

On Faizan's PC, in the repo:

- [ ] Node 20 or newer (`node -v`).
- [ ] `cd agents` then `npm ci`.
- [ ] In `agents/.env.local` (never committed):
  ```
  INFOISHAI_API_URL=https://infoishai.com
  SENDER_AGENT_KEY=iak_...            # Team page → Agents → add "sender" → New key (scopes outreach:send, runs:write)
  SMTP_PASSWORD_FAIZAN_GETINFOISHAI_COM=...   # one per sending mailbox: SMTP_PASSWORD_<ADDRESS>, upper case, every non letter / digit as _
  SMTP_PASSWORD_FARHAN_GETINFOISHAI_COM=...
  # The homepage fit check (optional):
  FIT_AGENT_KEY=iak_...               # the brand_discovery agent's key (scopes include fit:check)
  ANTHROPIC_API_KEY=...
  ```
  `IMAP_PASSWORD_<ADDRESS>` works too when the SMTP one is not set (Hostinger uses the same password for both).
- [ ] Test without sending: `npm run sender:dry` (reads the status and the fit list, sends nothing).
- [ ] One real pass: `npm run sender`. Check the Sending page: "Runner last ran" moves.

### Task Scheduler (every 10 minutes)

- [ ] Start → Task Scheduler → Create Task (not "Basic Task").
- [ ] General: name `Infoishai sender`; "Run only when user is logged on" (simplest; the PC must be on and signed in); tick "Run with highest privileges" off.
- [ ] Triggers → New: "On a schedule", Daily, start today 08:00; tick "Repeat task every" **10 minutes** "for a duration of" **Indefinitely**; Enabled.
- [ ] Actions → New: "Start a program", Program: `E:\Infoishai Project\infoish-ai-search\agents\sender\run-sender.cmd` (your path), Start in: `E:\Infoishai Project\infoish-ai-search\agents`.
- [ ] Settings: "If the task is already running" → **Do not start a new instance**; "Stop the task if it runs longer than" 30 minutes.
- [ ] Conditions: untick "Start the task only if the computer is on AC power" on a laptop.
- [ ] Run it once by hand (right click → Run) and check `agents\sender\sender.log`.

The runner also keeps its own lock (`agents/sender/.lock`) so two passes never overlap, and a journal (`agents/sender/.journal.json`) so a crash mid-send is reported on the next pass: an email the SMTP server accepted is reported as sent; one with no answer is reported "not sure it went" and never resent. Check those on the Sending page against the mailbox's Sent folder.

## 8. Adding a mailbox later

Same steps 2 to 5 for the new mailbox (and 1 and 3 for a new domain). Add its `SMTP_PASSWORD_<ADDRESS>` to `agents/.env.local`. Capacity grows by itself: today's capacity is the sum of every sending mailbox's warm-up cap, and the first emails waiting on Approvals stop at this number.

## What pauses sending

- A super admin clicks "Pause all sending" (Sending page).
- The bounce gate: 3 or more bounces and over 5% of the last 50 sends, or any spam complaint. Per mailbox too. Resume restarts the count.
- A spam complaint recorded on an email (super admins): sending pauses, the mailbox pauses and the address goes on the do-not-contact list.
- Away mode holds first emails once its first-touch days (0 to 3) have passed; follow-ups to people we already wrote to still go.
