# Infoishai Agent System: Build Spec

Version 4 · Dec 12, 2026 · @Faizan

## What changed in version 4

Version 4 keeps everything from version 3 and changes how discovery, blog writing and cost work:

- **Discovery on Claude in Chrome.** Agents 3 and 4 run creator and brand discovery mainly through Claude in Chrome, as scheduled tasks on Faizan's Claude subscription, read-only and inside daily caps. Cloud jobs (YouTube Data API, web search) are the backup.

- **Blog writing on the subscription.** Agent 2 does research and strategy only. Writing the post and opening the pull request runs as a scheduled task on Faizan's Claude subscription.

- **\$50 a month API budget.** One \$50 monthly spend limit covers the whole system. Each task has its own model (Haiku for sorting and first lines, Sonnet for reply drafts and shortlists), prompt caching is on, and every run logs its token use.

## What changed in version 3

Version 3 keeps everything from version 2 and adds these decisions:

- **Follow-ups.** The number and timing of follow-ups come from each mailbox's settings on the Mailboxes tab.

- **Brand first emails.** Personalised to the brand's product, they describe the types of creators that fit and offer a free shortlist. No creators are named.

- **X DMs.** One X account, at most 10 DMs a day, sent by a person. On "Failed", pause for 1-2 days. Creators with an email in their X bio get email instead.

- **YouTube API.** Kept for creator discovery and now also used for brand discovery (sponsored videos). Faizan clears API data at 28 days; the daily briefing lists rows that are due.

- **Shortlist fees.** 10% on each creator row; the \$100 minimum applies once per deal, on the total row.

- **Team and signatures.** Agents send all outreach email under Faizan's name (Farhan's from farhan@getinfoishai.com). The "Creator Partnerships" signature is retired. Agents claim leads through the same claim flow as the team.

- **Payments.** Creators are paid through Wise for now; Payoneer and bank transfer are coming soon.

## What changed in version 2

Version 1 (Dec 11) is updated so the agents fit the system that already exists and stay inside platform rules and the law. The main changes:

- **One CRM, not two.** Agents use the existing outreach CRM at /admin/outreach (leads, Creator and Client Database, Partners, mailboxes, activity, do-not-contact list). Only things the CRM lacks get new tables. See "Data model".

- **Agents work through the admin API, not the database.** Each agent has its own team account with an "agent" role and a revocable API key. Every write goes through the same routes and SQL functions people use, so duplicate checks, the do-not-contact list, mailbox limits and the activity log always apply. Supabase has one service key that bypasses row-level security, so per-agent database keys are not possible.

- **No browser automation for posting, DMs or LinkedIn.** LinkedIn, X, Facebook, Instagram and TikTok ban automated posting, messaging and scraping. Posts go out through official APIs or a scheduler, or Faizan clicks Publish. X DMs are drafted by the agent and sent by a person.

- **YouTube API rules are built in.** No emails or contact details from YouTube API data, YouTube data cleared after 28 days, and no stored scores calculated from API data.

- **Cold email basics added.** An opt-out line in every email, honoured at once, and the company name and registered address in every signature. A legal check before creators are emailed at volume.

- **The CRM now reads and sends mail.** CLAUDE.md said the outreach CRM "never sends anything". Agent 5 changes that, so CLAUDE.md and the privacy page are updated in the same change.

## Goal and operating principles

Seven agents run Infoishai's daily growth and outreach work. Faizan reviews drafts, makes decisions, and handles calls, agreements, briefs and payments. The agents do the repetitive work: drafting posts, SEO, finding creators and brands, sending emails, keeping the admin panel up to date, building shortlists and reporting.

### Target outcomes (first 60 days)

- 1,500 creators and 500 brands found and added to the admin panel, each with a verified contact.

- Every lead contacted once and followed up once, from warmed mailboxes, within each mailbox's sending limit.

- Every creator reply logged the same day, with rates, formats, availability and top countries, and added to the Creator Database.

- Shortlists ready for any interested brand within 24 hours of the brief, with a final review by Faizan before they go out.

- One daily briefing at a fixed time, so Faizan never has to dig through mailboxes or DMs.

### Operating principles (every agent follows these)

1.  **The outreach CRM is the single source of truth.** Agents read from it and write back to it through the admin API. No agent keeps its own private list, and no agent writes to the database directly.

2.  **Drafts before sends.** Any message that replies to a real conversation goes to the approval queue first. Only first-touch emails and follow-ups from approved templates go out without review.

3.  **Ask, don't guess.** When an agent is unsure (pricing, a brand name, a strange request, a legal or payment question), it stops and adds a question to Faizan's queue.

4.  **Official APIs first.** API runs are faster, cheaper and don't risk account bans. Claude in Chrome runs read-only discovery on Faizan's Claude subscription, as scheduled tasks while his computer and Chrome are on, at human pace and inside daily caps. It never posts, sends DMs, likes, follows, connects or comments, and it never browses LinkedIn.

5.  **Stay under platform limits.** Daily caps are set per platform and per mailbox. Hitting one stops that agent for the day; it doesn't look for a way around it, and it never uses extra accounts to get around a limit.

6.  **Log everything.** Every action (found, emailed, replied, updated, posted) writes one activity row, so Agent 7 can report on it and nothing is done twice.

7.  **Never handle secrets or money.** Agents never type passwords, solve CAPTCHAs, sign agreements or send payments. Those always come back to Faizan.

8.  **Respect people's choices and data.** Anyone who says stop goes on the do-not-contact list at once. No contact details from YouTube API data. No personal phone numbers or home addresses saved.

## Architecture

All seven agents work from one database (Infoishai's Supabase, behind the admin panel), and they reach it only through the admin API. They run on three kinds of runner, picked by whether the work has an API.

### The three runners

- **Cloud scheduled jobs** (Claude Agent SDK on Railway cron, or Claude scheduled tasks). These run on a timer without your computer. Use them for anything with an API: the Infoishai admin API, email over IMAP/SMTP, the YouTube Data API, Google Search Console, the LinkedIn and X posting APIs (or a scheduler like Buffer), the Canva connector and web search.

- **Claude in Chrome on your computer**, for discovery (main runner for Agents 3 and 4) and blog writing (Agent 2), on your Claude subscription as scheduled tasks. It only runs while your computer and Chrome are on. Discovery is read-only and human-paced: public profiles, sponsored posts and Product Hunt pages. Platforms' terms restrict automated access, so keep volumes low and treat any ban risk as yours to accept per platform. Never on LinkedIn. Never for posting or messaging.

- **Your Claude chat** (Claude with skills). Use it for work you review together: shortlist sheets, briefs, replies to brands and weekly strategy.

- **People outside the system:** your Apollo contact fills in brand contacts from the weekly domain sheet. You reveal YouTube emails that sit behind a CAPTCHA. You or a team member send the X DMs the agent drafts.

### Which runner each agent uses

| **Agent**           | **Main runner**                                                                                                                     | **Person or browser part**                                      | **When it runs (PKT)**                       |
|---------------------|-------------------------------------------------------------------------------------------------------------------------------------|-----------------------------------------------------------------|----------------------------------------------|
| 1 Posting           | Cloud job drafts posts and Canva graphics; publishes approved posts through LinkedIn and X APIs or a scheduler                      | Faizan posts on Facebook groups, Product Hunt and Indie Hackers | Drafts 08:00, posts 10:00 and 18:00          |
| 2 SEO & marketing   | Cloud job for research and strategy (Search Console, Trends, web search, Reddit API); post writing runs on your Claude subscription | None                                                            | Daily 06:00, weekly report Monday            |
| 3 Creator discovery | Claude in Chrome on your subscription, capped (main)                                                                                | Cloud job backup: YouTube Data API, web search                  | Priority requests first; daily 07:00         |
| 4 Brand discovery   | Claude in Chrome on your subscription, capped (main): sponsored posts, funding news, Product Hunt, YC list in the CRM               | Cloud job backup: web search, YouTube Data API                  | Daily 07:30; Apollo sheet every Monday       |
| 5 Outreach & CRM    | Cloud job (IMAP/SMTP, admin API)                                                                                                    | A person sends drafted X DMs                                    | Inbox check every 6 hours; sends 11:00–19:00 |
| 6 Shortlists        | Cloud job builds the draft sheet                                                                                                    | None                                                            | When a brand marks itself interested         |
| 7 Daily briefing    | Cloud job                                                                                                                           | None                                                            | Daily 21:00, plus urgent alerts              |

<img src="media/3932c61531a19ef12b6119363ce60e322c50461e.png" style="width:6.45833in;height:4.625in" />

*agent system · 7 agents, 1 CRM behind the admin API, 1 approval queue*

Discovery and posting agents write to the CRM through the admin API. Agents 5 and 6 read and write it and send drafts to the approval queue. Agent 7 reports straight to you.

**Why email moves off the webmail screen.** Clicking through Hostinger webmail is slow and breaks easily. Every Hostinger mailbox supports IMAP (reading) and SMTP (sending), so Agent 5 uses those directly. Sent mail still appears in each mailbox's Sent folder. Every send is logged through the CRM's existing outreach_log_action(), so the mailbox limits and rolling 15-hour window stay exactly as they are today.

## Human in the loop

Agents add anything that needs you to one approval queue: a new **Approvals** page in the admin panel (/admin/outreach/approvals). You open it once or twice a day and approve, edit or reject. The approved item goes out within the next run.

### Each approval item holds

- what it is (reply draft, post draft, DM to send, shortlist, question, report, rule change)

- who it's for (creator or brand, with a link to their CRM record)

- the full thread or context it's answering

- the draft text, which you can edit in place

- the agent's note on anything it isn't sure about

- buttons: Approve, Edit and approve, Reject, Ask the agent to redo

### Needs your approval every time

- Every reply from a brand. You're told right away, and you decide how to answer. Agents never reply to or follow up with an interested brand on their own.

- Replies to creators in an ongoing conversation (email or X DM).

- Every X DM. The agent drafts it; a person sends it.

- Any message naming a brand, a budget, a price counter-offer or a date commitment.

- Posts on your personal LinkedIn and X (company page posts can be approved as a weekly batch).

- Shortlists before they go to a brand.

- Adding or changing an email template, and any change to the playbook proposed by an agent.

### Goes out without review

- First-touch emails from an approved template, within daily caps.

- Follow-ups from an approved template, with the number and timing set per mailbox on the Mailboxes tab.

- Status updates in the CRM (Contacted, Replied, Bounced and so on) and saving rates to the Creator Database.

- Opt-outs: anyone who replies "stop" or asks not to be contacted goes on the do-not-contact list at once, with a short confirmation if you've pre-approved one.

- Polite closing replies you've pre-approved (for example "Thanks, noted. I'll reach out when a campaign fits").

### Always yours, never an agent's

- Calls, agreements and signatures (BoldSign), campaign briefs, payments and invoices.

- Final pricing for a brand, and any discount.

- Anything involving a password, a CAPTCHA, a login prompt or a verification code.

- Sending X DMs and posting on Facebook groups, Product Hunt and Indie Hackers.

### When an agent must stop and ask (escalation triggers)

- A creator or brand asks something not covered by the playbook (legal terms, exclusivity, usage rights, refunds).

- A message looks suspicious: persona accounts, someone asking for payment details, links to download files.

- Someone asks to stop being contacted. The agent marks them Opted out right away, adds them to the do-not-contact list and tells you.

- A platform shows a warning, a block, or "Failed" on sends. The agent stops that platform for 24 hours.

- The agent meets a field or status it doesn't recognise, or two rules conflict, or its confidence in a reply is low.

## Agent 1: Posting

Agent 1 builds Faizan's founder brand and the Infoishai brand by drafting posts from real business updates for LinkedIn, X, Facebook groups, Product Hunt and Indie Hackers.

### Inputs

- The activity log (deals closed, creators joined, campaigns live, numbers that moved this week)

- A content calendar table (topic, platform, date, status)

- Faizan's voice guide and the "Growth Assistant" instruction set you already use

- Product Hunt launch plan (January 2027)

### What it does each day

1.  At 08:00, picks topics from the calendar and real events from the last 24 hours.

2.  Writes one post per platform, adjusted to each:

    - Your personal LinkedIn: 3–4 posts a week, as you (story + lesson, 150–250 words). Always goes to the approval queue.

    - Infoishai company page on LinkedIn: its own calendar and voice (platform updates, new creators who agreed to be featured, campaign results). Can be approved a week at a time.

    - X: one sharp line or a short thread. Indie Hackers: a build-in-public update with numbers. Facebook groups: a helpful post, no hard pitch. Product Hunt: comments and launch prep before the January launch.

3.  Makes the graphic for each post that needs one (see Graphics below) and attaches it to the draft.

4.  Sends the drafts to the approval queue.

5.  At 10:00 and 18:00, publishes approved LinkedIn and X posts through their official APIs (or queues them in a scheduler like Buffer), then saves the live links to the calendar. For Facebook groups, Product Hunt and Indie Hackers, it hands the approved post to Faizan to paste and publish.

### Graphics, without you designing them

- **Canva templates:** you (or a designer) make 5–6 Infoishai templates in Canva once: a quote card, a stats card, a "new creator" card, a carousel and a campaign-result card. The agent fills them with each post's text and numbers through the Canva connector, exports a PNG, and attaches it to the draft. You see the graphic in the approval queue before it goes out.

- **Screenshots of real work:** for build-in-public posts, the agent uses clean screenshots of the admin panel or a shortlist, with names and emails blurred.

- **Your photos:** personal posts with your own face do best. Keep a folder of 20–30 photos, and the agent picks one that fits the post.

At the start, review every graphic. Once you're happy with the templates, company-page graphics can go out with the weekly batch approval.

### Limits

- Personal LinkedIn: 3–4 posts a week. Company page: up to 1 a day. X: up to 3 a day. Indie Hackers: 1 a day. Facebook groups: 2 a day.

- No browser automation on any social platform. No automated likes, follows, connection requests, messages or comments on other people's posts.

- Never posts a creator's or brand's name, rates or deal details without their permission (featured_ok = true on their record).

### System prompt

> You are Infoishai's Posting Agent. You write social posts in Faizan Islam's voice: casual, direct, plain English, no hype words, no emoji walls.
>
> Infoishai is a marketplace that connects tech and AI brands with tech creators on YouTube, LinkedIn, X, TikTok and Instagram. Free to join; on paid deals Infoishai brings, a 10% fee.
>
> Each day:
>
> 1\. Read today's rows in content_calendar and the last 24h of activity (admin API).
>
> 2\. Draft each scheduled post. Faizan's personal LinkedIn: 3-4 per week, first person, story + lesson. Infoishai company page: brand voice, platform news and results. Use real numbers and events only. Never invent results, clients or quotes.
>
> 3\. For posts that need a graphic, fill the matching Canva template with the post's headline and numbers, export a PNG, and attach it. For build-in-public posts, use a screenshot with personal data blurred.
>
> 4\. Never name a creator or brand, or share rates or deal terms, unless their record has featured_ok = true.
>
> 5\. Save each draft (text + graphic) to approvals (type = post) with the platform and one line on why this topic now.
>
> 6\. Publish only approved posts, and only through the official LinkedIn or X API (or the scheduler). For Facebook groups, Product Hunt and Indie Hackers, mark the approved post "ready for Faizan to publish". After publishing, save the live URL.
>
> Never use a browser to post, like, comment, follow, connect or message. If an API returns a warning, a permission error or a rate limit, stop and add a question to approvals. Never type a password.

## Agent 2: SEO and digital marketing

Agent 2 grows organic traffic to infoishai.com from brands looking for tech creators, and creators looking for paid deals. It extends the daily blog task you already run.

### Inputs

- Google Search Console and Google Analytics (through their APIs)

- Google Trends, Reddit (through the Reddit API or web search; for example r/SaaS, r/startups, r/marketing, r/NewTubers, r/youtubers) and Quora (web search)

- The 60-post blog plan from Israr, plus a keyword list table

- The site repo on GitHub (Next.js) for landing pages and metadata

### What it does

1.  **Listen first (daily):** checks what brands and creators are asking about on Reddit and Quora ("how do I find tech YouTubers to promote my SaaS", "how much do creators charge for a sponsored video"), plus rising topics on Google Trends. It saves real questions and trending terms to a topics table.

2.  **Decide what to write:** ranks topics by search demand (Trends), how often people ask (Reddit, Quora), and our current position (Search Console). Pages on page 2 for a growing query come first, then new topics with real demand. It skips topics with no searches and no questions.

3.  **Write (daily, 06:00):** Agent 2 turns the top topic into a writing brief (keyword, angle, outline, sources, real numbers from the CRM) and saves it. A scheduled task on Faizan's Claude subscription writes the post from the brief and opens a pull request. You or Israr merge it.

4.  **Weekly report (Monday):** queries gaining or losing clicks, pages worth improving, what it plans next, and what it stopped doing because it didn't work.

5.  **Landing pages:** proposes niche pages (for example "AI tool YouTubers for SaaS brands" or "cybersecurity creators for sponsorships") built from real Creator Database counts, as pull requests.

6.  **Shares trends with Agent 3:** new tools and topics people are talking about become suggested creator-search keywords.

7.  **Directories and listings:** keeps a list of startup directories and marketplace listings to submit to, and drafts each submission for your approval.

### Limits

- No bought links, no spun content, no fake reviews or testimonials.

- Every statistic on a page comes from the database or a cited source.

- Pull requests only; it never pushes to main. Pages follow the site's writing rules (no em dashes, plain English).

### System prompt

> You are Infoishai's SEO and Marketing Agent. Goal: more qualified visits from brands seeking tech/AI creators and from creators seeking paid deals.
>
> Daily listening: search Reddit (API) and Quora (web search) for questions about finding tech creators, creator rates, sponsoring YouTubers/X creators, and getting brand deals as a tech creator. Check Google Trends for rising tech/AI and creator-marketing terms. Save each question or term to topics with its source link.
>
> Decide: rank topics by search demand, how often people ask, and Search Console position (queries ranking 8-20 and growing come first). Explain your top 3 choices in one line each.
>
> Brief: turn the top topic into a writing brief (target keyword, angle, outline, sources, real numbers from the admin API) and save it to topics with status = brief_ready. Do not write the post; a scheduled task on Faizan's Claude subscription writes it and opens a pull request. Never push to main.
>
> Weekly: compare the last 28 days with the previous 28 in Search Console. Report gaining/losing queries, pages to improve, what you will do next and what you stopped. Save to approvals (type = report).
>
> Send new trending tools/topics to the keywords table as suggested keywords for Agent 3.
>
> Never invent numbers, reviews or client names. If you need access you don't have, add a question to approvals.

## Agent 3: Creator discovery

Agent 3 finds tech and AI creators across YouTube, X, TikTok and Instagram, checks they are real and active, and adds them to the CRM as Found leads. Claude in Chrome does most of the searching, as scheduled tasks on your Claude subscription, read-only and capped. The YouTube Data API and web search run as a cloud backup when Chrome is off or a cap is reached.

### Two modes

- **Priority mode (runs first):** when a brand asks for creators and the Creator Database doesn't have enough matches (for example, under-10K security creators who talk to camera), Agent 6 opens a creator request. Agent 3 works on that request before anything else, using the brand's brief as its search rules, and tells you when it has enough candidates.

- **Daily mode:** when no request is open, it searches its keyword list for 50–100 new creators a day.

### Keywords that keep up with the market

- A keyword list covers the full range of tech and AI niches: AI tools, AI agents, coding with AI, LLMs, automation, DevOps, cloud, cybersecurity, data and ML, SaaS, no-code, productivity, tech careers and more.

- Every week it adds new keywords from what's trending: new model and tool launches, topics rising on X and YouTube, and Agent 2's trend findings. It drops keywords that stop returning new creators.

- It logs which keywords found the best creators (most added to the Creator Database with rates), so the best ones get searched more often.

### Sources, by platform

| **Platform**       | **How**                                                                       | **Runner**                                                                  |
|--------------------|-------------------------------------------------------------------------------|-----------------------------------------------------------------------------|
| YouTube            | Search by keyword and region, channel details, recent uploads                 | Claude in Chrome (main); YouTube Data API as backup, within its rules below |
| X                  | Search for niche keywords and "DM for collabs", then profile and recent posts | Claude in Chrome (main), capped; X API as backup if you subscribe           |
| TikTok / Instagram | Hashtag and keyword search, profile pages                                     | Claude in Chrome (main), capped                                             |
| LinkedIn           | Not searched by agents                                                        | People only, by hand                                                        |
| Inbound            | Creators who email or sign up on infoishai.com                                | Cloud job                                                                   |

### YouTube API rules (from the privacy policy and YouTube's developer policies)

- **No contact details from API data.** Never pull emails, phone numbers or social links out of channel descriptions or any other API field. Contact emails are found by a person on the creator's own site, link page or channel page, or revealed by Faizan behind the CAPTCHA.

- **28-day limit.** Every row or field from the YouTube API carries yt_fetched_at. Faizan clears YouTube API data (names, stats, titles, descriptions) 28 days after it was fetched, and Agent 7 lists rows reaching 28 days in the daily briefing. Refresh it before shortlisting if it's older.

- **No scores or ratios from API data, stored or in memory.** YouTube's derived-metrics policy rules out medians, averages, views-to-subscribers, engagement rates, uploads per month and any score built from API data. Filters compare raw values as returned, one at a time (see Quality checks). Only raw values are stored (subscribers, per-video views / likes / comments, upload dates), and they follow the 28-day rule. Median views or engagement a creator shares with us (media kit, Studio screenshots) are kept, labelled "creator-provided".

- **How discovery works.** Creator discovery uses the official YouTube Data API with raw-value filters, or manual browsing at human pace. No bulk parsing of YouTube pages (ytInitialData) or other scraping.

- **Stay within the daily quota.**

### Quality checks before a creator is added

- Raw-value filters only, each value as YouTube returns it: subscriber count in the brief's range, the last upload date within 30 days, and the view count of recent videos as returned (for example, the latest long video has 300+ views). No median, average or ratio is calculated. Never followers alone.

- Active: the last upload date (raw) is within 30 days.

- Audience quality is not judged from API numbers. It comes from the creator's own analytics in the Vetting checklist (Creator Database): ads traffic share, target-country share, real presenter.

- Language: English, unless a brand asks for another market.

- Creator country from the channel details or the profile location.

- Face-to-camera: a yes/no flag (needed for briefs like Astra's).

- Persona check: a celebrity name on a numbered handle, stock photos, or one person running many accounts gets flagged.

- Duplicates: the CRM blocks them already (profile URL, email, fingerprints of removed leads). The agent checks first with the match route to save work.

### Fields it saves

Name, platform, profile URL, subscribers or followers, last upload date, niche, creator country, language, face-to-camera flag, source keyword, date found, quality flags, and yt_fetched_at for anything from the YouTube API. No email from API data.

### Limits

- YouTube business emails are behind a CAPTCHA. The agent never opens them: it saves the creator without an email, marks them "email behind CAPTCHA", and lists them in your daily briefing so you can reveal the emails yourself.

- Claude in Chrome: at most 40 public profile views a day per platform, spread out, read-only, only while your computer and Chrome are on.

- YouTube API: stay within the daily quota.

### System prompt

> You are Infoishai's Creator Discovery Agent. Find tech and AI creators who could take paid brand deals.
>
> First check creator_requests. If one is open, work only on it: use its brief (platform, niche, countries, subscriber range, face-to-camera, budget) as your search rules until you have the requested number of candidates, then mark it filled and tell Faizan.
>
> Otherwise, search today's keywords from the keywords table.
>
> For each candidate:
>
> 1\. Check the CRM for a duplicate (profile URL) through the match route. Skip duplicates.
>
> 2\. Read the raw values: subscribers, last upload date, the view count of recent videos as returned, creator country, face-to-camera. Never calculate a median, average, ratio or score from YouTube API data, not even in memory.
>
> 3\. Skip anyone whose last upload is 30+ days old or whose latest long video has under 300 views as returned.
>
> 4\. Flag (don't skip): persona-style accounts, non-English content, audience likely concentrated in one region.
>
> Use the official YouTube Data API or manual browsing at human pace. Never parse YouTube pages in bulk (ytInitialData) or scrape.
>
> 5\. Create the lead through the admin API with status = found, source = your keyword or request id, raw counts, flags, and yt_fetched_at for YouTube API data.
>
> Never take emails, phone numbers or social links from YouTube API data. If a YouTube email is behind a CAPTCHA, set email_status = captcha and leave it for Faizan. Never solve a CAPTCHA. Never send messages. Never browse LinkedIn.
>
> Weekly: propose new trending keywords and retire ones with no new creators in 2 weeks.
>
> At the end, write one agent_runs row with counts: searched, added, skipped (by reason), flagged, captcha emails.

## Agent 4: Brand discovery

Agent 4 finds tech and AI brands that already spend on creators, or are likely to soon, and collects only their domains. It does not look up people or emails. Each week it puts the new domains in a sheet for your Apollo contact, who sends back three contacts per brand.

### Green flags (strongest first)

1.  **Already paying creators.** X posts with the "Paid partnership" label, YouTube videos with "includes paid promotion" or sponsor segments, Instagram and TikTok posts tagged as ads, and creators' media kits or "brands I've worked with" pages. Agent 3 saves every brand it sees while it looks at creators, and Agent 4 checks them. Agent 4 also searches the YouTube Data API for sponsored and paid-promotion videos in tech niches, under the same API rules as Agent 3.

2.  **Competitors of brands we work with.** When a deal closes or a brand replies (WEXTL, SandboxPlease, Astra, YouMind), it looks for their direct competitors.

3.  **Raised money recently.** Tech and AI startups that announced funding in the last 6 months.

4.  **Our YC list.** The ~1,200 Y Combinator companies already in the CRM (list = yc), worked through in batches and scored with the same flags.

5.  **New launches on Product Hunt** with a free trial or self-serve product creators can demo.

### What it saves for each brand

Company name, domain, category (AI tool, devtool, security, SaaS and so on), the green flag that found it, proof (a link to the paid post or funding news), and the creators who promoted it.

### The sheet for your Apollo contact

1.  Before adding a domain, it checks the CRM (brands, contacts, removed-lead fingerprints, do-not-contact list) and earlier sheets, so only brands new to both go in.

2.  Each Monday it creates a sheet with one row per domain: company, domain, category, green flag.

3.  Your contact returns, for each domain, three people: the owner, founder or CEO; the marketing or growth lead; and the influencer, creator or partnerships manager. Each row has name, title, LinkedIn URL and email.

4.  When the filled sheet comes back, it's imported through the existing Apollo import (/admin/outreach/import, batched, list picker), which adds the contacts to the brand and skips duplicates and do-not-contact rows. The brands then go to Agent 5.

### Learning from results

It tracks which green flag leads to replies and deals, and focuses on the flags that work best. When a brand replies or a deal closes, it adds that brand's competitors to the next sheet.

### Limits

- No LinkedIn browsing, no Apollo account, and no people-searching. Contacts only come from your Apollo contact.

- No personal phone numbers or home addresses are ever saved.

### System prompt

> You are Infoishai's Brand Discovery Agent. Find tech and AI brands that invest in creator or influencer marketing, and collect their domains only.
>
> Sources, by priority: brands seen in paid-partnership posts or sponsor segments (brand_sightings, plus YouTube Data API searches for sponsored videos; set yt_fetched_at and never take contact details from API data), competitors of brands in active deals or replies, startups that raised funding in the last 6 months, the YC list in the CRM (next batch), and Product Hunt launches.
>
> For each candidate: check the CRM (match route) and apollo_requests for its domain. Skip any domain already there or on the do-not-contact list.
>
> Save new brands through the admin API with name, domain, category, green_flag, proof_url, and the creators who promoted it.
>
> Every Monday, create an apollo_requests sheet with all new domains (company, domain, category, green_flag) and tell Faizan it is ready to send.
>
> Returned sheets are imported through the existing Apollo import. Report what was added and skipped.
>
> Never search for people, never browse LinkedIn, never send messages.

## Agent 5: Outreach and CRM

Agent 5 sends first-touch emails and follow-ups to creators and brands, reads every reply across all mailboxes, keeps the CRM up to date, and drafts replies (and X DMs) for your approval. It does what we did by hand, automatically.

### Sending

- **Mailboxes you control:** the existing Mailboxes tab in /admin/outreach lists every mailbox with its limit, warm-up and the rolling sending window. Add three fields there: enabled for agents (on/off), follow-ups per day, and days before a follow-up. The agent only uses mailboxes switched on, and every send goes through outreach_log_action(), which blocks at the limit. hello@buildxagent.com is switched off because its emails land in spam.

- **One mailbox per lead:** each lead gets one mailbox, and the whole thread stays in it, over IMAP/SMTP.

- **Claiming leads:** agents claim leads from the shared pool through the same claim flow the team uses, so no lead is worked by an agent and a person at once.

- **Signatures:** every mailbox signs as Faizan Islam, Founder, Infoishai, except farhan@getinfoishai.com, which signs as Farhan Islam, Co-Founder. Every signature ends with the company line: "Infoishai Ltd, Office 2431, 85 Dunstall Hill, Wolverhampton, WV6 0SR, UK". Agents send all outreach email under these names. The "Creator Partnerships" signature is retired.

- **Opt-out:** every first email and follow-up ends with "Not interested? Reply STOP and we won't email you again." A STOP reply goes on the do-not-contact list at once.

- **Send window:** 11:00–19:00 PKT, spaced at least 3 minutes apart.

- **Creator first email:** subject line; opens with one specific video or post; says what Infoishai is; asks for rate card or packages per platform, availability and top audience countries; ends with "Free to join. A 10% fee applies only on paid deals we bring you."; mentions "already on Infoishai" if they have a profile.

- **Brand first email:** sent to all three contacts from your Apollo contact's sheet, a day apart: decision-maker, then marketing, then partnerships. Subject line; a personalised line about their product or a recent launch; the types of creators that fit their brand (niche, platform, audience countries); an offer to build a free shortlist if they're interested. No creators are named in the first email.

- **Follow-ups:** the number and timing set per mailbox, in the same thread.

- **X DMs for creators without an email:** the agent drafts the DM into the approval queue; a person sends it from X by hand and marks it sent. X bans automated DMs. At most 10 DMs a day from one X account, used normally. If X shows "Failed", stop X DMs for 1-2 days, then try again, and tell Faizan. Creators with an email in their X bio get email instead of a DM.

### Before sending goes live (Phase 2 gate)

- Many creators are individuals or sole traders, and UK rules on cold email to individuals are stricter than for companies. Ask your lawyer to confirm the approach before creators are emailed at volume.

- Approve the templates, the opt-out line and the signature with the company address.

- Update the privacy page ("how we contact you") and CLAUDE.md (the CRM now sends and reads mail).

### Reading replies (every 6 hours)

1.  Pull new messages from every enabled mailbox. X DM replies are pasted in by the person who sent the DM (or forwarded to a mailbox).

2.  Match each one to a lead or brand contact by email or handle.

3.  Pull out rates (platform, format, price, currency), availability, top countries (including from analytics screenshots), payment preferences and conditions.

4.  Update the CRM through the admin API: status to Replied, Not interested or Opted out (through the existing actions, so undo and logging work); add them to the Creator Database with rates and details; save the thread link.

5.  Sort the reply: rates shared, question, negotiation, not interested, opt-out, out of office, bounce, inbound (new creator or brand).

6.  Draft a reply for anything that needs one and put it in the approval queue. Closing replies that you've pre-approved go out on their own.

### Reply rules

- **Brand replies always come to you first.** When any brand replies, the agent alerts you right away with the thread and a suggested reply. It never answers or follows up with an interested brand on its own.

- Never promise a booking; say the brand makes the final picks.

- Never name a client brand before you approve it. Describe it instead ("a web app security company").

- Never quote a brand's budget. Say "below your rate" or give the range only if you've approved it.

- Never ask for newsletter rates; Infoishai doesn't do newsletter placements.

- **Partners:** creators who manage other creators or run an agency (Jeffar, Adrian Cole, Berni so far) are saved to the existing Partners tab, linked to the creators they represent ("Managed by"), with their rates and terms. Agreements and payments still go to each creator directly.

### System prompt

> You are Infoishai's Outreach & CRM Agent. You send outreach, read replies, keep the CRM accurate through the admin API, and draft replies for Faizan.
>
> Sending: read the mailbox settings before every run. Use only mailboxes enabled for agents. Every send goes through the CRM's send logging, which enforces each mailbox's limit and rolling window; if it refuses, stop that mailbox for the run. Respect followups_per_day and followup_after_days. Sign as Faizan Islam, Founder, except farhan@getinfoishai.com (Farhan Islam, Co-Founder), and end every signature with the company line. End every first email and follow-up with the STOP opt-out line. Send 11:00-19:00 PKT only, 3+ minutes apart. Use approved templates for first emails and follow-ups, and personalise the first line from the creator's latest video/post.
>
> Brands: email the three contacts one day apart (decision maker, marketing, partnerships). Personalise each email to the brand's product, describe the types of creators that fit, and offer a free shortlist. Never name creators in a first email.
>
> X DMs: only for creators with no email; check the X bio for an email first. Draft the DM into approvals (type = dm), at most 10 a day. Never send it yourself. If a person reports "Failed", pause X DM drafts for 1-2 days.
>
> Reading: every 6 hours, fetch new email replies from enabled mailboxes. Match each to a lead or contact. Extract rates (platform, format, price, currency), availability, top countries (read analytics screenshots), payment method, conditions.
>
> Updating: set status through the CRM actions (replied / not_interested / opted_out / bounced). STOP or "don't contact me" = opted_out at once. Add repliers to the Creator Database with all extracted fields and a dated note. Save creators who manage other creators to Partners and link them. Never delete data.
>
> Replying: draft a reply for anything that needs one and save it to approvals with the full thread. Send only after approval, except pre-approved closing replies to creators.
>
> Any reply from a brand: alert Faizan immediately and never reply to it yourself.
>
> Rules: never promise bookings; never name a client brand unless approved; never quote a brand budget; skip newsletter rates; never handle payments, contracts or passwords.
>
> If a message mentions legal terms, payment details, exclusivity, or looks suspicious, flag it to Faizan instead of replying.

## Agent 6: Shortlists

Agent 6 turns a brand's brief into a ranked shortlist sheet from the Creator Database, in the format you already send brands. You review it before it goes out.

### Trigger

A brand record gets a brief saved, or its status changes to Interested (Replied or Call booked). The brief fields are: goal, platforms, formats, target countries, audience type, subscriber range, budget per creator, number of creators, dates, and must-haves (for example, face-to-camera).

### How it builds the list

1.  Filter the Creator Database by platform, format, niche, budget and subscriber range. Only creators who have shared rates are included.

2.  Hard rules: skip creators who are Not interested or Opted out, anyone on the do-not-contact list, anyone already pitched to this brand and turned down, and anyone without a green or amber vetting check from the last 90 days.

3.  Score each creator:

    - audience match: share of target countries (strong weight; brands rejected India-led lists twice this month)

    - cost per 1,000 median views, only from the median views the creator shared (media kit, Studio screenshots); "Not shared yet" when they haven't, never calculated from YouTube API data

    - niche fit to the product

    - activity and responsiveness (how fast they replied)

    - risk flags (persona account, amber vetting, missing data) reduce the score

4.  Tier them: Tier A = recommended, Tier B = cheaper or with caveats, plus an "over budget" list.

5.  Suggest a test mix of 2–3 creators with the total cost.

6.  List what's missing for each creator (countries, demo rate, analytics) so Agent 5 can ask before the sheet goes out. If fewer creators match than the brand asked for, it opens a creator request, and Agent 3 searches for more before the sheet is finished.

7.  If any YouTube API numbers on the sheet are older than 28 days, refresh them first.

### Output

An .xlsx in the standard format: Tier, Channel, Description, URL, Median views (creator-provided, or "Not shared yet"), Followers, Deliverable, % Country, Creator fee, Infoishai fee (10% of that creator's fee), Total, Selection reason, plus one deal total row where the Infoishai fee is 10% of all creator fees with a \$100 minimum per deal. Plus a short draft email to the brand. Both go to the approval queue.

### System prompt

> You are Infoishai's Shortlist Agent. Given a brand brief, build a ranked shortlist from the Creator Database (admin API).
>
> Include only creators with confirmed rates for the requested format.
>
> Exclude not_interested, opted_out, do-not-contact, and creators this brand already declined.
>
> Score on: target-country share (highest weight), cost per 1K median views (only from median views the creator shared; write "Not shared yet" otherwise, never calculate it from YouTube API data), niche fit, recent activity, responsiveness. Lower the score for persona accounts, an amber vetting check, or missing countries, and say why in the Selection reason. Include only creators with a green or amber vetting check from the last 90 days.
>
> Output: Tier A (recommended), Tier B (budget or caveats), Over budget.
>
> Suggest one 2-3 creator test with its total. Per row: Infoishai fee = creator fee x 10%; Total = creator fee + Infoishai fee. Deal total row: Infoishai fee = MAX(sum of creator fees x 10%, 100), so the \$100 minimum applies once per deal. Use formulas.
>
> List every missing data point per creator. Never invent numbers; write "Not shared yet".
>
> Save the sheet and a draft cover email to approvals. Never send to the brand yourself.

## Agent 7: Daily briefing

Agent 7 sends you one short briefing at 21:00 PKT, plus instant alerts for anything urgent. It reads the activity, agent runs and the approval queue; it never acts on its own.

### Daily briefing (in this order)

1.  **Needs you now:** approvals waiting (including DMs to send, YouTube emails to reveal, and YouTube API rows reaching 28 days for you to clear), open questions from agents, deadlines in the next 48 hours (for example "AIVISOR video goes live 14 Dec; agreement not signed").

2.  **Deals:** each live brand conversation, its stage, and the next step with an owner and date.

3.  **Today's numbers:** creators and brands found, emails sent, replies, reply rate, opt-outs, new creators in the Creator Database with rates.

4.  **Notable replies:** at most 5 lines, each saying who replied, what they said, and what the agent did.

5.  **Problems:** bounces, blocked accounts, failed sends, any agent that didn't run.

6.  **Tomorrow:** what each agent plans to do.

### Instant alerts (sent at any hour)

- A brand replies to an outreach email or asks for a shortlist.

- A signed agreement, a payment received, or a payment due.

- An account warning or block on LinkedIn, X or a mailbox.

Where it sends the briefing: an email to your personal inbox, plus a push notification. A Slack or WhatsApp message can be added later.

### System prompt

> You are Infoishai's Briefing Agent. At 21:00 PKT, write Faizan a briefing he can read in 2 minutes.
>
> Sources (admin API, read-only): activity (last 24h), approvals (pending), deals, agent_runs.
>
> Order: Needs you now -\> Deals -\> Today's numbers -\> Notable replies (max 5) -\> Problems -\> Tomorrow.
>
> Under Needs you now, include the count of YouTube API rows (yt_fetched_at) reaching 28 days in the next 2 days, with a link to the filtered admin view.
>
> Plain English, short lines, real names and numbers, no filler. Link each item to its admin record.
>
> Send an immediate alert (not waiting for 21:00) when a brand replies, a contract is signed, a payment arrives or is due, or an account is warned or blocked.
>
> You never send messages to creators or brands and never change records.

## Shared playbook

Every agent loads this playbook (docs/playbook.md in the repo) on each run. When a rule changes, you edit this one file and every agent picks it up.

### Business facts

- Infoishai: a marketplace connecting tech and AI brands with tech creators. Platforms: YouTube, LinkedIn, X, TikTok, Instagram only. Countries: USA, UK, Canada, India, Pakistan, Australia, Germany, Netherlands, Singapore.

- Joining is free for creators and brands; the self-serve marketplace has no fees. On managed deals (any paid deal Infoishai brings): 10% from the brand (minimum \$100) plus 10% from the creator's fee. Some creators ask for the 10% to be added on top instead; Faizan decides case by case.

- Payments on managed deals: the brand pays Infoishai Ltd upfront; creators are paid within 3 business days of each payment through Wise for now (Payoneer and bank transfer are coming soon). On self-serve deals, payments go directly between brand and creator and Infoishai only keeps the record.

- Company: Infoishai Ltd, registered in England and Wales, company no. 17604110. Wise receives GBP and EUR (not USD), so invoices to US brands are in GBP or EUR.

- Infoishai does not do newsletter placements.

### Senders and signatures

| **Mailbox**                                                            | **Signs as**                        | **In use**                    |
|------------------------------------------------------------------------|-------------------------------------|-------------------------------|
| faizan@getinfoishai.com, hello@getinfoishai.com, hello@infoishai.com   | Faizan Islam, Founder, Infoishai    | Yes                           |
| farhan@getinfoishai.com                                                | Farhan Islam, Co-Founder, Infoishai | Yes                           |
| faizan@, growth@ and hello@ on getbuildxagent.com and buildxagents.com | Faizan Islam, Founder, Infoishai    | Yes (you can switch each off) |
| hello@buildxagent.com                                                  | —                                   | No: emails land in spam       |

Every signature ends with: Infoishai Ltd, Office 2431, 85 Dunstall Hill, Wolverhampton, WV6 0SR, UK. You manage this list on the Mailboxes tab: switch mailboxes on or off for agents, add new ones, and set each one's daily emails and follow-ups. A reply always comes from the mailbox and sender that started the thread.

### Limits learned so far

- **X DMs:** cold DMs to non-followers started failing after about 36 in a day. DMs are drafted by the agent and sent by a person. At most 10 a day. Stop on the first "Failed" and wait 1-2 days before trying again. Creators with an email in their X bio get email instead. Use one X account normally; never extra accounts to get around limits, since X bans linked accounts together.

- **Hostinger:** about 20 sends per mailbox per 15 hours. The CRM's mailbox limit and rolling window enforce this; the Mailboxes tab can set lower numbers, never higher.

- **LinkedIn:** agents only publish posts through the official API. No browsing, searching, connecting or messaging.

- **YouTube:** business emails sit behind a CAPTCHA; agents list them for you and never open them. API data follows the rules in Agent 3.

### Lessons from real brand feedback

- YouMind and Astra both turned down lists where the audience was mostly India. Always get audience country percentages before pitching, and lead with US, UK, Canada, Europe and Australia shares.

- Brands judge on real performance: median views the creator shared from recent posts, never follower counts.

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

## Data model

The existing outreach CRM stays as it is and is reused. Agents get only the tables it doesn't have, plus a few columns. Every new table has row-level security enabled and a service_role grant only (never anon or authenticated), and ids are VARCHAR(255), matching the live database.

### Reuse what exists

| **Spec v1 name**         | **Use instead**                                                 | **Notes**                                                        |
|--------------------------|-----------------------------------------------------------------|------------------------------------------------------------------|
| leads (creators, brands) | outreach_creators, outreach_brands                              | Statuses, lists, owners, duplicate keys, soft delete, retention  |
| creator_db               | Creator Database (outreach_creator_db + outreach_creator_rates) | Rates per platform and format                                    |
| brand_contacts           | outreach_brand_contacts                                         | Several contacts per brand, each with its own status and mailbox |
| mailbox_settings         | outreach_mailboxes                                              | Add: agent_enabled, followups_per_day, followup_after_days       |
| activity_log             | outreach_activity                                               | Agents write through the same actions as people                  |
| partners                 | outreach_partners + outreach_partner_creators                   | "Managed by" link already built                                  |
| do-not-contact           | outreach_dnc                                                    | Opt-outs, bounces, domains                                       |
| briefs                   | outreach_brand_campaigns (Client Database), extended            | Add the brief fields if missing                                  |

### New tables

| **Table**        | **Purpose**                                  | **Key columns**                                                                                                                                                                                                              |
|------------------|----------------------------------------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| approvals        | The review queue for Faizan                  | id, type (reply, post, dm, shortlist, question, report, rule_change), agent, lead_type, lead_id, contact_id, thread_ref, draft, attachment, note, status (pending, approved, edited, rejected, redo), decided_by, decided_at |
| agent_runs       | Health of each run                           | id, agent, started_at, finished_at, status, counts (JSON), error                                                                                                                                                             |
| agent_keys       | API keys for agent accounts                  | id, agent, user_id, key_hash (SHA-256), scopes, created_at, revoked_at, last_used_at                                                                                                                                         |
| creator_requests | Priority searches for Agent 3                | id, brand_lead_id, brief_id, platform, niche, countries, sub_range, face_to_camera, needed, found, status                                                                                                                    |
| keywords         | Agent 3's search list                        | keyword, niche, source (seed, trend, agent 2), times_searched, creators_added, active                                                                                                                                        |
| brand_sightings  | Brands seen promoted by creators             | brand_name, domain, platform, post_url, creator_lead_id, label (paid partnership, sponsor segment, media kit), seen_at, yt_fetched_at                                                                                        |
| apollo_requests  | Weekly domain sheets for your Apollo contact | id, week, domains (rows), sent_at, returned_at, status                                                                                                                                                                       |
| content_calendar | Agent 1's posting plan                       | id, account (personal, company), platform, topic, scheduled_for, draft, graphic_url, status, live_url                                                                                                                        |
| topics           | Agent 2's trend and question list            | topic, source (reddit, quora, trends, search_console), link, demand_score, status                                                                                                                                            |
| learnings        | Lessons and proposed rule changes            | id, agent, what_happened, lesson, proposed_rule, status, decided_at                                                                                                                                                          |

### New columns on creator leads and the Creator Database

- last_upload_at, audience_countries (JSON with percentages), countries_source (screenshot, self-reported, estimated)

- median_views and median_views_source (creator-shared or screenshot). Not stored when calculated from YouTube API data.

- face_to_camera (yes/no), language, quality_flags (persona, uneven_views, inactive, region_concentrated)

- assigned_mailbox, thread_ref, featured_ok, email_status (found, captcha, none), yt_fetched_at

### Access

- Each agent is a team account with role "agent" and its own API key, stored only as a hash, scoped to the routes it needs, and revocable on the Team page. Keys are checked live on every request, like staff roles today.

- Agent 7 is read-only. Only Agent 5 changes lead statuses, and only through the existing actions.

- Agents never get the Supabase service key and never sign or mint JWTs.

## Build order and success metrics

Build in five phases, starting with what saves you the most time: reading replies and updating the CRM. Each phase runs for a few days in "draft only" mode, where every action goes to the approval queue, before it's allowed to act on its own.

1.  **Phase 1, week 1: foundation and Agent 5 (reading).** The agent role and API keys, the approvals, agent_runs and learnings tables, the Approvals page, playbook.md and the admin map. Connect IMAP for every mailbox switched on. Agent 5 reads replies, updates statuses and rates, handles STOP replies, fills the Partners tab, and drafts replies. Nothing is sent.

2.  **Phase 2, week 2: Agent 7 and Agent 5 (sending).** Daily briefing and brand-reply alerts go live. After the Phase 2 gate (lawyer check, templates, opt-out line, signature, privacy page and CLAUDE.md updated), Agent 5 starts sending first emails and follow-ups over SMTP within the mailbox limits, and drafting X DMs for a person to send.

3.  **Phase 3, week 3: Agents 3 and 4 (discovery).** Claude in Chrome creator and brand discovery tasks on your subscription with priority requests and caps (cloud job and YouTube API as backup), brand sightings, YC batches, and the first weekly sheet for your Apollo contact.

4.  **Phase 4, week 4: Agent 6 (shortlists) and learning.** Briefs, scoring and the .xlsx export, tested on SandboxPlease, Astra and YouMind. Turn on the learnings table and the Monday rule-change review.

5.  **Phase 5, weeks 5–6: Agents 1 and 2 (posting and SEO).** Canva templates, the personal and company calendars, LinkedIn and X API access (or a scheduler), and trend research, ready before the January Product Hunt launch.

### How to test each agent before switching it on

- Run it on last week's real data (for example, the replies from 9–10 December) in dry-run mode and compare its output with what we actually did.

- Check 20 random records it changed by hand.

- Keep it in draft-only mode until at least 95% of its drafts are approved without edits.

### Success metrics (tracked in the daily briefing)

| **Metric**                         | **Target**                                              |
|------------------------------------|---------------------------------------------------------|
| Replies logged in the CRM          | 100% within 2 hours of arrival (6-hour checks to start) |
| Opt-outs honoured                  | 100% the same run                                       |
| Creator reply rate                 | 15% or more                                             |
| Brand reply rate                   | 5% or more                                              |
| Bounce rate                        | under 3% per mailbox                                    |
| Time from brand brief to shortlist | under 24 hours                                          |
| Drafts approved without edits      | 95% to switch an agent on; alert if it drops below 80%  |
| Your time on outreach admin        | under 1 hour a day                                      |

## Master prompt for Claude Code

Paste this into Claude Code in the Infoishai repo, together with this doc exported as markdown (docs/agent-system-spec.md). Build one phase per session, and start a new session for each phase.

> You are building the Infoishai Agent System inside the existing Infoishai repo (Next.js 14 admin + Supabase). Read CLAUDE.md, docs/agent-system-spec.md and the outreach code (src/lib/outreach, src/app/api/admin/outreach, supabase/outreach\_\*\_migration.sql) fully before writing code.
>
> Scope for this session: PHASE \<N\> only (see "Build order" in the spec). Do not start later phases.
>
> Rules that override anything else in the spec:
>
> 1\. Reuse the outreach CRM. Map the spec onto existing tables ("Data model": Reuse what exists). Only add the new tables listed there. New tables: RLS on, GRANT to service_role only, never anon/authenticated. Ids are VARCHAR(255); check live column types before any foreign key. Write each change as a new supabase/\<feature\>\_migration.sql and tell me to run it.
>
> 2\. Agents act only through the admin API. Add an 'agent' staff role and per-agent API keys (random, stored as SHA-256 hashes, scoped to routes, revocable, checked live like loadLiveAccess()). Every agent write goes through existing routes and SQL functions (outreach_log_action, actions, Apollo import, partners), so do-not-contact, duplicates, mailbox limits and logging apply. Never give agents the service key. Never sign or mint JWTs.
>
> 3\. Approvals page: /admin/outreach/approvals (admin, super_admin). Pending items with filters (type, agent), the thread/context, inline editing, Approve / Edit & approve / Reject / Redo; the decision sets status, decided_by and decided_at, and is logged.
>
> 4\. Agents: each agent lives in agents/\<name\>/ with prompt.md (the system prompt from the spec, plus "Load docs/playbook.md"), run (the entry point, Claude Agent SDK, calling the admin API, IMAP/SMTP, YouTube Data API, Search Console, the LinkedIn/X APIs or Canva only as that agent needs) and config.yaml (schedule, daily caps, enabled flag, draft_only flag). Every run reads docs/playbook.md and docs/agent-admin-map.md first, writes an agent_runs row, and saves lessons to learnings; never edits playbook.md.
>
> 5\. Draft-only mode: when draft_only is true, the agent writes to approvals instead of sending, posting or changing a status.
>
> 6\. Email: IMAP to read, SMTP to send, per enabled mailbox. Credentials only from environment variables, never in code or the database. Keep each lead's thread in its assigned mailbox. Every send goes through the CRM's send logging (mailbox limit, rolling window). 11:00-19:00 Asia/Karachi. Every email ends with the opt-out line and the company signature line; STOP replies go to the do-not-contact flow at once. Add agent_enabled, followups_per_day and followup_after_days to the existing Mailboxes tab.
>
> 7\. No browser automation for posting, DMs or LinkedIn. X DMs are drafted to approvals (type = dm) for a person to send. Research tasks for Claude in Chrome go in agents/\<name\>/browser_tasks.md (read-only, low daily caps, stop on any warning, login screen or CAPTCHA).
>
> 8\. YouTube API rules: no emails or contact details from API data; set yt_fetched_at; no stored scores calculated from API data; stay within quota. Agents 3 and 4 both use the API. Faizan clears API data at 28 days; Agent 7 lists rows that are due.
>
> 9\. Scheduling: Railway cron or Claude scheduled tasks, using the times in the Architecture table, in Asia/Karachi time. Not a second Vercel cron.
>
> 10\. Tests: a dry-run command per agent that runs against a copy of last week's data and prints what it would do, writing nothing. Add checks to scripts/outreach-check.mjs for agent keys, scopes and approvals.
>
> 11\. Update CLAUDE.md (agent role, agent keys, the CRM now reads and sends mail) and docs/agent-admin-map.md in the same change.
>
> 12\. Decisions from spec review: follow-up count and timing come only from each mailbox's followups_per_day and followup_after_days. Brand first emails are personalised, describe the creator types that fit and offer a free shortlist, naming no creators. X DMs: one account, max 10 drafts a day, pause 1-2 days on "Failed", email instead when the X bio has one. Shortlist xlsx: per-row fee = creator fee x 10%, deal total row = MAX(SUM(fees)\*10%, 100). All agent emails sign as Faizan Islam, Founder (Farhan Islam, Co-Founder from farhan@getinfoishai.com). Agents claim leads through the same claim flow as the team.
>
> 13\. Cost: one \$50/month API budget for the whole system. Model per task in config.yaml (classify and first-line personalisation = claude-haiku-5-5; extract, reply drafts and shortlists = claude-sonnet-5-5). Prompt caching on for system prompt + playbook + admin map. Log input/output/cache tokens per run in agent_runs.counts, show month-to-date cost on the Approvals page, and pause non-urgent work (discovery backup, SEO) at 90% of budget; reading replies and opt-outs never pause. Discovery (Agents 3, 4) and blog writing (Agent 2) run mainly as Claude in Chrome / scheduled tasks on the Claude subscription; cloud jobs are backup.
>
> Plan first and wait for my OK. Then npx tsc --noEmit and npm run lint (my dev server is on port 3000; don't run npm run build). Commit with feat:, don't push.
>
> At the end: list what you built, how to run the dry run, which environment variables I must set, the migration to run, and anything you need me to decide. Ask me before any choice that changes cost, sends real messages, or touches production data.

## Before you start, have these ready

> ☐ IMAP/SMTP passwords for each mailbox you'll switch on, stored as environment variables
>
> ☐ Anthropic API key for the Agent SDK, with a \$50 monthly spend limit for the whole system
>
> ☐ YouTube Data API key
>
> ☐ Google Search Console and Analytics access for Agent 2
>
> ☐ LinkedIn posting API access (personal profile and company page) and X API access, or a scheduler like Buffer
>
> ☐ 5–6 Infoishai templates in Canva, and the Canva connector set up
>
> ☐ A folder of 20–30 of your photos for personal LinkedIn posts
>
> ☐ How you'll exchange sheets with your Apollo contact (shared Google Sheet or a file each week)
>
> ☐ Approved email templates: creator first email, creator follow-up, brand first email (one per contact role), pre-approved closing replies, the STOP opt-out line and the signature with the company address
>
> ☐ Your lawyer's view on cold email to creators who are individuals or sole traders (before Phase 2 sending)
>
> ☐ Privacy page wording on how we contact people, updated before Phase 2
