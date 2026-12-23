# Infoishai agents

Runners for the Infoishai Agent System (docs/agent-system-spec.md). Separate from the Next.js app: own package.json, own dependencies, excluded from the app's tsconfig. Agents never touch the database; they call the admin API with an agent key.

## Agent 5: Outreach & CRM (Phase 1, reading only)

Reads replies in the mailboxes switched on for agents (INBOX and Junk/Spam, read-only: EXAMINE + BODY.PEEK, nothing is marked read, moved or deleted), matches each to a lead, brand contact or partner, and puts every intended change in the approval queue at /admin/outreach/approvals: status changes, Creator Database rows, partner links, opt-outs and reply drafts. **It never sends email.** `draft_only: true` in `outreach/config.yaml`; the runner refuses to start without it.

Files: `outreach/prompt.md` (system prompt), `outreach/config.yaml` (models, caps, budget, signatures), `outreach/run.ts` (the run). Every run reads `docs/playbook.md` and `docs/agent-admin-map.md` and writes one `agent_runs` row.

### Setup

1. Run `supabase/outreach_agents_migration.sql` in the Supabase SQL Editor.
2. /admin/outreach/team → Agents (super admin): add the `outreach` agent, then "New key". Copy the key (shown once).
3. /admin/outreach/mailboxes → Agents: switch on the mailboxes the agent reads.
4. `cp .env.example .env.local` and fill it in (key, Anthropic key, one `IMAP_PASSWORD_<ADDRESS>` per mailbox).
5. `npm install`

### Commands

```bash
npm run outreach:dry -- --since 2026-12-09 --until 2026-12-11   # dry run: reads, prints the plan, writes nothing
npm run outreach:dry -- --since 2026-12-09 --until 2026-12-11 --no-llm   # same, no model calls ($0)
npm run outreach                                                 # live run: approvals + agent_runs
npm run typecheck
```

Model input: the email text, up to `max_images_per_reply` images, up to `max_pdfs_per_reply` attached PDFs, and PDFs linked directly in the email (https, public host, `%PDF` file, at most `max_pdf_bytes`, 20 MB; media in one request stays under 28 MB); anything else unread is listed so the draft asks for the details. `outreach/rules.ts` holds the draft check, signature and merge rules; `outreach/schemas.ts` the model outputs.

Options: `--mailbox <address>` (one mailbox), `--limit <n>` (messages), `--start-from <YYYY-MM-DD>` (live run: a folder with no saved cursor starts at 00:00 PKT that day, and its cursor is saved even when nothing is new), `--list` (dry run: print each message's 8-character key, sender, subject, first lines, attachments and thread match, then stop; no model calls), `--pick <key,key,...>` (dry run: only those messages from the window). Dates are Pakistan time on the server receipt time: `--since 2026-12-09` starts at 00:00 PKT on 9 December, and `--until` is the first day not read. A live run reads new mail after the saved cursor (the first run: the last `first_run_days` days), at most `max_replies_per_run` (50) messages.

### Cost

Classify with Haiku 5.5, extract and draft with Sonnet 5.5 (config.yaml `models`). The system prompt, playbook and admin map are cached. Token use and the estimated cost go in `agent_runs.counts` / `cost_usd`; the Approvals page shows month to date against `budget.monthly_usd` ($50). At 90% the agent skips non-urgent work; reading, brand alerts and opt-outs never pause.

### Railway

Two services from this repo, both built from `agents/Dockerfile`. **Leave Root Directory empty** (the repo root): the image copies `docs/playbook.md`, `docs/agent-admin-map.md` and `src/lib/outreach/database.ts` from outside `agents/`. Each service points at its own config file, because a config file overrides the dashboard's start command and cron:

| Service | Config file | Start command | Cron (UTC) |
|---|---|---|---|
| agent-outreach | `agents/railway.json` | `sh -c "npm run outreach; npm run briefing:alerts"` | `0 1,7,13,19 * * *` (06:00, 12:00, 18:00, 00:00 PKT) |
| agent-briefing | `agents/railway.briefing.json` | `npm run briefing` | `0 16 * * *` (21:00 PKT) |

The alerts run straight after each Agent 5 run, in the same job; `;` runs them even when Agent 5 fails. Each script reads only its own key.

Env vars (set in Railway, never in the image; names from `.env.example`):

- agent-outreach: `INFOISHAI_API_URL` (`https://infoishai.com`; the default is localhost), `AGENT_OUTREACH_KEY`, `ANTHROPIC_API_KEY`, `IMAP_HOST`, `IMAP_PORT`, one `IMAP_PASSWORD_<ADDRESS>` per mailbox switched on for agents (Mailboxes tab, "Agents" card); for the alerts step `AGENT_BRIEFING_KEY`, `BRIEFING_RECIPIENT`, `RESEND_API_KEY`.
- agent-briefing: `INFOISHAI_API_URL`, `AGENT_BRIEFING_KEY`, `ANTHROPIC_API_KEY`, `BRIEFING_RECIPIENT`, `RESEND_API_KEY`.

Email goes through the Resend HTTPS API, never SMTP: Railway Hobby blocks outbound SMTP (ports 25, 465, 587). Each send times out after 15 s (`email.send_timeout_ms`), so a stuck send fails the run instead of hanging the job.

Agent 5 stays draft-only: `draft_only: true` lives in `outreach/config.yaml` inside the image, no env var changes it, and its key has no send or lead-write scope. A mailbox switched on later needs its password added to agent-outreach, else it is skipped with "no password" in the run's counts.

## Agent 7: Daily briefing and alerts

Read-only: its key has `briefing:read` and `runs:write` only. It reads one summary route (`/api/admin/outreach/briefing`) and never writes CRM data or approvals. It emails Faizan only: `BRIEFING_RECIPIENT`, from alerts@getinfoishai.com (`briefing/config.yaml` `email`, sent through Resend with `RESEND_API_KEY`; getinfoishai.com must be verified in Resend), through `lib/mailer.ts`, which takes no recipient argument and refuses to start without exactly one valid personal address.

```bash
npm run briefing:dry                       # print today's briefing (PKT), send nothing, record nothing
npm run briefing:dry -- --date 2026-12-11  # another day
npm run briefing:dry -- --no-llm           # no model call ($0)
npm run briefing:dry -- --retention        # also print the retention job dry run (never emailed)
npm run briefing                           # send it (Railway cron 0 16 * * * UTC = 21:00 PKT)
npm run briefing:alerts                    # email new brand replies / opt-outs since the last alerts run
npm run briefing:check                     # pure tests: recipient lock, section order, alert subjects
```

Dry runs that call the model are recorded in agent_runs (`counts.dry_run`), so month-to-date cost includes them; they never save a cursor.

Sections (spec order): Needs you now, Deals, Today's numbers, Notable replies (max 5), Problems, Tomorrow, then month-to-date API cost against the budget. Code writes every number, list and link; Haiku writes only the headline and the notable-reply lines.

Alerts: run straight after each Agent 5 run (`npm run outreach; npm run briefing:alerts`). The first run only saves a starting point. One email per sender: `[Infoishai] Brand replied: <name>` or `[Infoishai] Opt-out: <name>`; more than `max_alerts_per_run` senders, or the daily limit near, become one summary email. The sender's own limit is `email.max_emails_per_day` (one slot always kept for the 21:00 briefing). Agent 5 never reads this mailbox (`reserved_mailboxes`). Contract, payment and account-warning alerts wait until the CRM records those events.
