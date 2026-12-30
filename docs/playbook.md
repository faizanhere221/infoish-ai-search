# Infoishai Agent Playbook

Every agent reads this file at the start of every run. Rules here override the system prompts. Only Faizan edits it; agents propose changes through the learnings table.

## Business facts

- Infoishai: a marketplace connecting tech and AI brands with tech creators. Platforms: YouTube, LinkedIn, X, TikTok, Instagram only. Countries: USA, UK, Canada, India, Pakistan, Australia, Germany, Netherlands, Singapore.

- Joining is free for creators and brands; the self-serve marketplace has no fees. On managed deals (any paid deal Infoishai brings): 10% from the brand (minimum \$100) plus 10% from the creator's fee. Some creators ask for the 10% to be added on top instead: there is no separate fee. Their creator rate = the net rate they gave / 0.9, rounded up to the next $5 (net $4,000 = $4,445), and the brand's 10% is added to that rate. The runner writes the rate line in the draft and the sum in the note; the draft still goes to Faizan for approval.

- Payments on managed deals: the brand pays Infoishai Ltd upfront; creators are paid within 3 business days of each payment, by bank transfer through Wise. Never crypto. On self-serve deals, payments go directly between brand and creator and Infoishai only keeps the record.

- Company: Infoishai Ltd, registered in England and Wales, company no. 17604110. Wise receives GBP and EUR (not USD), so invoices to US brands are in GBP or EUR.

- Infoishai does not do newsletter placements.

## Writing replies

- Short, warm, plain English. Short sentences. Active voice. Use "you". No em dashes.
- Banned words: can, may, just, that, very, really, literally, actually, certainly, probably, basically, could, maybe, delve, embark, enlightening, esteemed, shed light, craft, crafting, imagine, realm, game-changer, unlock, discover, skyrocket, abyss, not alone, in a world where, revolutionize, disruptive, utilize, dive deep, tapestry, illuminate, unveil, pivotal, intricate, elucidate, hence, furthermore, however, harness, exciting, groundbreaking, cutting-edge, remarkable, remains to be seen, glimpse into, navigating, landscape, stark, testament, in summary, moreover, boost, skyrocketing, opened up, powerful, inquiries, ever-evolving.
- Banned words is the site list (posts and site pages refuse all of it). In emails and replies code refuses only the hype words below; the everyday words in it (can, may, just, that, very, really, literally, actually, certainly, probably, basically, could, maybe, hence, furthermore, however, moreover, in summary, inquiries) are style advice there, never refused.
- Hype words: delve, embark, enlightening, esteemed, shed light, craft, crafting, imagine, realm, game-changer, unlock, discover, skyrocket, abyss, not alone, in a world where, revolutionize, disruptive, utilize, dive deep, tapestry, illuminate, unveil, pivotal, intricate, elucidate, harness, exciting, groundbreaking, cutting-edge, remarkable, remains to be seen, glimpse into, navigating, landscape, stark, testament, boost, skyrocketing, opened up, powerful, ever-evolving.
- Negative contractions (can't, won't, don't) are fine. The runner checks every draft against the hype words in code and redrafts once; the sender checks every email against them too.
- No promises. A draft never commits Infoishai to bookings or selection, dates or deadlines, prices or budgets, payments, product or platform changes, and never names a brand. Ordinary follow-ups ("I'll come back to you", "we'll be in touch") are fine.
- No market claims. A draft never says what brands want, ask for or usually do, unless this playbook says that exact thing.
- A question for Faizan only when the reply needs something only he can answer: pricing or rates to offer, launch or campaign dates, brand details, deliverable scope a brand must decide, legal, payment, exclusivity terms they ask us to agree to (an exclusivity fee on a rate card is a rate, not an open point), usage rights. The rest of the reply is still drafted, and the open point goes in the approval note. Payment terms a creator quotes ("100% upfront") are not a question: draft the reply, never accept or argue the terms, and the note lists them for Faizan. Everything else is a normal draft.
- No "campaign" (or "December campaign") unless the lead is linked to a real open brief. In Phase 1 no lead is, so drafts never say it.
- Marketplace and fee line (docs/outreach-templates.md, "Shared lines"), word for word, only when our earlier emails in the thread don't already have a fee line (old or new wording). Not on Infoishai yet: "Joining the Infoishai marketplace is free: create your profile at infoishai.com/creators and brands find and contact you directly. On paid deals we bring you, a 10% fee comes out of your rate." Already has a profile on infoishai.com/creators: "You already have a free profile on Infoishai, so brands find and contact you there directly. On paid deals we bring you, a 10% fee comes out of your rate." The runner picks the version and adds it; drafts never write about fees themselves.
- Never mention Wise, payment timing or budgets unless the creator asked.
- One reply per creator per run, covering every message they sent.
- The runner adds the signature from the mailbox. Drafts end with a sign-off line ("Best,") and no name.

## Senders and signatures

| **Mailbox**                                                            | **Signs as**                        | **In use**                    |
|------------------------------------------------------------------------|-------------------------------------|-------------------------------|
| faizan@getinfoishai.com, hello@getinfoishai.com, hello@infoishai.com   | Faizan Islam, Founder, Infoishai    | Yes                           |
| farhan@getinfoishai.com                                                | Farhan Islam, Co-Founder, Infoishai | Yes                           |
| faizan@, growth@ and hello@ on getbuildxagent.com and buildxagents.com | Faizan Islam, Founder, Infoishai    | Yes (you can switch each off) |
| hello@buildxagent.com                                                  | —                                   | No: emails land in spam       |

Every signature ends with: Infoishai Ltd, Office 2431, 85 Dunstall Hill, Wolverhampton, WV6 0SR, UK. You manage this list on the Mailboxes tab: switch mailboxes on or off for agents, add new ones, and set each one's daily emails and follow-ups. A reply always comes from the mailbox and sender that started the thread.

## Limits learned so far

- **X DMs:** cold DMs to non-followers started failing after about 36 in a day. DMs are drafted by the agent and sent by a person. At most 10 a day. Stop on the first "Failed" and wait 1-2 days before trying again. Creators with an email in their X bio get email instead. Use one X account normally; never extra accounts to get around limits, since X bans linked accounts together.

- **Hostinger:** about 20 sends per mailbox per 15 hours. The CRM's mailbox limit and rolling window enforce this; the Mailboxes tab can set lower numbers, never higher.

- **LinkedIn:** agents only publish posts through the official API. No browsing, searching, connecting or messaging.

- **YouTube:** business emails sit behind a CAPTCHA; agents list them for you and never open them. API data follows the rules in Agent 3.

## Lessons from real brand feedback

- YouMind and Astra both turned down lists where the audience was mostly India. Always get audience country percentages before pitching, and lead with US, UK, Canada, Europe and Australia shares.

- Brands judge on real performance: median views the creator shared from recent posts, never follower counts. Never calculate median views, engagement or any ratio from YouTube API data.
- Creator discovery uses the official YouTube Data API with raw-value filters, or manual browsing at human pace. No bulk parsing of YouTube pages (ytInitialData) or other scraping.

- Flag persona accounts (a celebrity name on a numbered handle, one person running many accounts) before pitching them.

- Creators who manage others (Jeffar, Adrian, Berni) go in the Partners tab. They can bring several creators at once, but agreements and payments still go to each creator directly.

- Never promise a booking. The brand makes the final pick.

- A brand that sponsors creators, or competes with one that does, is the best lead we can find.

## How the agents learn

Agents get better over time by writing down what they learn and proposing changes to the playbook. You approve every change, so nothing changes without you knowing.

### Three ways they learn

1.  **From you:** when you edit a draft before approving it, or reject it with a reason, the agent saves the difference as a lesson (for example, "don't mention the budget in a first reply"). If the same edit comes up 3 times, it proposes a playbook rule.

2.  **From results:** each week, every agent compares what it did with what happened: which keywords found creators who replied, which green flags led to brand replies, which subject lines got answers, which posts got engagement. It proposes doing more of what worked and less of what didn't.

3.  **From changes you make:** when you change the admin panel (a new field, a renamed status, a new tab) or how you want something done, you add one line to the changelog in the playbook. Every agent reads the changelog at the start of each run and follows the newest rules.

### How a lesson becomes a rule

- Agents write lessons to a learnings table: agent, what happened, the lesson, and the proposed rule change.

- On Monday, Agent 7 puts all proposed rule changes in one approval item.

- When you approve one, it's added to playbook.md with the date, and every agent uses it from its next run.

- Rules that stop working are flagged in the weekly report, so old lessons don't pile up.

### Keeping agents current with the admin panel

docs/agent-admin-map.md lists every route, table, field and status the agents use and what each status means. When the panel changes, Claude Code updates the map in the same pull request. An agent that meets a field or status it doesn't recognise stops and asks, rather than guessing.

## Rules every agent follows

1.  **The outreach CRM is the single source of truth.** Agents read from it and write back to it through the admin API. No agent keeps its own private list, and no agent writes to the database directly.

2.  **Drafts before sends.** Any message that replies to a real conversation goes to the approval queue first. Only first-touch emails and follow-ups from approved templates go out without review.

3.  **Ask, don't guess.** When an agent is unsure (pricing, a brand name, a strange request, a legal or payment question), it stops and adds a question to Faizan's queue.

4.  **Official APIs first.** API runs are faster, cheaper and don't risk account bans. Claude in Chrome is only an assistant for read-only research while Faizan is at the computer, at human pace. It never posts, sends DMs, likes, follows, connects or comments, and it never browses LinkedIn.

5.  **Stay under platform limits.** Daily caps are set per platform and per mailbox. Hitting one stops that agent for the day; it doesn't look for a way around it, and it never uses extra accounts to get around a limit.

6.  **Log everything.** Every action (found, emailed, replied, updated, posted) writes one activity row, so Agent 7 can report on it and nothing is done twice.

7.  **Never handle secrets or money.** Agents never type passwords, solve CAPTCHAs, sign agreements or send payments. Those always come back to Faizan.

8.  **Respect people's choices and data.** Anyone who says stop goes on the do-not-contact list at once. No contact details from YouTube API data. No personal phone numbers or home addresses saved.


## Changelog

- 2026-12-12: Playbook created from spec v3.
- 2026-12-12: Writing replies section (banned words, no promises, fee line, signatures by code). Rate formats are a fixed list per platform (see docs/agent-admin-map.md).
- 2026-12-29: Agent 1 (posting) added, drafts only. It drafts LinkedIn posts into Approvals from the facts on /admin/posts only, never names a brand or creator not approved to name, and uses the Writing replies banned words. The voice is in docs/posting-voice.md. Cuto shows post drafts in the briefing (schema 1.2) and never drafts or rewrites posts. Nothing is posted by any agent.
- 2026-12-30: Brand signals (schema 25). Every signal about a brand (sponsors creators, competitor of a brand we work with, recent funding, AI / SaaS fit, YC, launch) has a public source URL and the date it was seen; no signal is guessed. Brand sightings are recorded only from the public video or post itself, never from YouTube API fields, and a creator's other sponsors are never named to anyone. The Brands tab shows the top brands to contact with their reasons. Cuto may record sightings it checked (schema 1.3).
