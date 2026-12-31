# Infoishai Outreach Templates

Approved templates. First emails and follow-ups from this file wait on the Approvals page, one by one (approve each), and go out inside mailbox limits and send windows.

**Sending (schema 29, `src/lib/outreach/sending.ts`).** Emails the app sends through the PC runner (agents/sender) run in approve-each mode: every first email and follow-up waits on Approvals as an `outreach_email` item, and a person approves or edits it. For brands the first line is not written by a model: it comes from one stored brand signal through a fixed sentence (`firstLine()`), with the signal's source on the card; no signal, no email. Templates 4a, 4b, 4c and 5 are rendered word for word by `renderBrandFirst()` / `renderBrandFollowUp()`, then the STOP line, the mailbox signature and the company line (Infoishai Ltd and the registered office). Follow-up 1 leaves `{fresh_line}` out (no new stored fact for it). Creator first emails come with step 4 and use the creator fee line below.

## How to use this file

- `{placeholders}` are filled by the agent from the CRM. Never leave one empty: if a value is missing, skip the lead and add a question item.
- `{personal_line}` is the only part the model writes. One sentence, about one real, recent video or post of theirs (or, for brands, one real product, launch or funding fact). Max 30 words. No praise words, no claims about results.
- `{fresh_line}` (follow-ups) must add something new and real: a newer video of theirs, or an open brief in their niche described without the brand name. If nothing new and real exists, leave the line out. Never "just checking in".
- The signature and company line are added by code from the mailbox. Don't write them in the body.
- Every cold first email and follow-up ends "Best,", the signature, the company address, then the STOP line as the very last line (`closingBlock()` in src/lib/outreach/sending.ts). The template blocks below show the STOP line where it was first written; the code puts it last. Replies in a thread don't need either.
- The writing check runs on the filled email: no em dashes, no hype words (the "Hype words" line in docs/playbook.md). Everyday words (can, may, just, that, very, really, could, maybe and the like) are never refused by code.
- Who gets an email: brand contacts only at a work email (no gmail and the like). A creator's email on a personal domain is fine when it was found on their own public About page, website or link page, and the lead records where (`extra.email_found_on`: `about_page`, `website` or `link_page`, and `extra.email_found_url`). Never an email from YouTube API data.
- STOP, "remove me", unsubscribe: on the do-not-contact list at once, and nothing goes back. No confirmation email.
- Payment wording for creators: "bank transfer through Wise". Never crypto.
- Sender names: `{sender_first_name}` = Faizan, or Farhan for farhan@getinfoishai.com. `{sender_title}` = founder, or co-founder for Farhan.

## Shared lines

STOP line (every first email and follow-up):

> Not interested? Reply STOP and we won't email you again.

Creator marketplace and fee line (creator first email and creator follow-ups only). Two versions:

Not on Infoishai yet:

> Joining the Infoishai marketplace is free: create your profile at infoishai.com/creators and brands find and contact you directly. On paid deals we bring you, a 10% fee comes out of your rate.

Already has a profile on infoishai.com/creators:

> You already have a free profile on Infoishai, so brands find and contact you there directly. On paid deals we bring you, a 10% fee comes out of your rate.

The marketplace is free for creators. The 10% fee applies only to managed deals Infoishai brings, and comes out of the creator's rate.

Creator fee line for emails the sender sends (step 4, approved 2026-12, `CREATOR_FEE_LINE` in `src/lib/outreach/sending.ts`):

> Free to join. On paid managed deals we bring you, Infoishai's fee is 10% of the creator fee.

---

## 1. Creator first email

**Subject:** Paid collabs for {channel_name} ({niche} brands)

```
Hi {first_name},

{personal_line}

I'm {sender_first_name}, {sender_title} of Infoishai. We connect tech and AI brands with creators for paid deals on YouTube, X, LinkedIn, TikTok and Instagram.

We're building creator shortlists for tech and AI brands. To include you, please send:
- Your rates or packages, per platform and format
- Your top 3 audience countries

{marketplace_fee_line}

Not interested? Reply STOP and we won't email you again.
```

`{marketplace_fee_line}`: use the "already has a profile" version if the creator is on infoishai.com/creators, otherwise the "not on Infoishai yet" version (see Shared lines).

Emails the sender sends (`creator_first_v1`, `renderCreatorFirst()` in src/lib/outreach/sending.ts): `{personal_line}` is a fixed sentence, `I watched your video "<title>".` (`post` off YouTube and TikTok), from the video a person noted at the Check queue, never written by a model. `{marketplace_fee_line}` is the sender's creator fee line (Shared lines). `{sender_title}` is written mid-sentence ("co-founder").

Follow-up 1 from the sender (`creator_followup_v1`, section 2): `{fresh_line}` is one of the two lines in `CREATOR_FRESH_LINES` (src/lib/outreach/sending.ts, edit them there): "Brands on Infoishai are looking for creators in {niche} right now." when an open creator request lists the creator's niche (the niche only, never the brand), else "We're building creator shortlists for AI and SaaS brands this month." Sent once, 4 business days after the first email, same thread and mailbox. No follow-up 2 from the sender.

## 2. Creator follow-up 1

Same thread. Sent after `followup_after_days`, only if no reply.

**Subject:** (same thread, Re:)

```
Hi {first_name},

{fresh_line}

If paid deals with tech and AI brands interest you, reply with your rates or packages and your top 3 audience countries.

{marketplace_fee_line}

Not interested? Reply STOP and we won't email you again.
```

## 3. Creator follow-up 2 (last one)

Only if the mailbox allows 2 or more follow-ups per lead.

```
Hi {first_name},

Last note from me on this. {fresh_line}

If the timing is off, no problem. Reply any time with your rates and top 3 audience countries, and we'll keep you in mind for future tech and AI deals.

Not interested? Reply STOP and we won't email you again.
```

---

## 4. Brand first emails

Sent to the three contacts one day apart: decision maker, then marketing, then partnerships. If anyone at the company replies, stop the rest and alert Faizan. No creator names in any brand first email.

`{creator_types}`: the agent writes this from the brand's product: niche + platforms + audience countries. Example: "AI tool and coding creators on YouTube and X, with audiences in the US, UK and Canada". Max 25 words.

### 4a. Decision maker (founder, CEO)

**Subject:** Tech creators for {company}

```
Hi {first_name},

{personal_line}

I run Infoishai. We match tech and AI brands with creators on YouTube, X, LinkedIn, TikTok and Instagram, and run paid deals for you from shortlist to payment.

For {company}, the best fit looks like {creator_types}.

Want a free shortlist of 3 to 5 creators who fit, with their rates, median views and audience countries? Reply "yes" and I'll put it together.

Not interested? Reply STOP and we won't email you again.
```

### 4b. Marketing or growth lead

**Subject:** Creator shortlist for {company}

```
Hi {first_name},

{personal_line}

I'm {sender_first_name} from Infoishai. We find tech creators for brands like {company} and handle the deal: outreach, rates, brief checks and payment to the creator.

For {company}, I'd start with {creator_types}.

Want a free shortlist of 3 to 5 creators who fit, with their rates, median views and audience countries? Reply "yes" and I'll put it together.

Not interested? Reply STOP and we won't email you again.
```

### 4c. Partnerships or influencer lead

**Subject:** More tech creators for {company}

```
Hi {first_name},

{personal_line}

I'm {sender_first_name} from Infoishai. We work with tech and AI creators on YouTube, X, LinkedIn, TikTok and Instagram, and we collect their rates and audience countries up front.

If you're adding creators for {company}, {creator_types} look like a good fit.

Want a free shortlist of 3 to 5 creators who fit, with their rates, median views and audience countries? Reply "yes" and I'll put it together.

Not interested? Reply STOP and we won't email you again.
```

## 5. Brand follow-up 1

Same thread, each contact. Sent after `followup_after_days`, only if nobody at the company replied.

```
Hi {first_name},

{fresh_line}

The offer stands: a free shortlist of 3 to 5 tech creators for {company}, with rates and audience countries. Reply "yes" and I'll send it.

Not interested? Reply STOP and we won't email you again.
```

`{fresh_line}` for brands: a real, new fact. Either a real count from the Creator Database ("We now have {n} {niche} creators with shared rates and audience data."), or a new launch or funding round of theirs. If neither, leave it out.

---

## 6. Pre-approved closing replies (go out without review)

Only for creators, and only when the reply clearly fits one of these. Anything else gets a draft for approval.

**6a. Not interested**

```
Thanks for letting me know, {first_name}. I won't follow up on this. If anything changes, reply any time.
```

**6b. Not now / later**

```
Thanks, noted. I'll reach out when a paid deal fits your channel.
```

**After STOP, "remove me" or unsubscribe: no reply.** The address goes on the do-not-contact list at once, and we send nothing, not even a confirmation.

No reply for: out of office, auto-replies, bounces, emoji reactions.

---

## 7. X DM (drafted by the agent, sent by a person)

Only for creators with no email in their bio. Max 10 a day.

```
Hi {first_name}, {personal_line} I'm {sender_first_name} from Infoishai. We connect tech and AI brands with creators for paid deals. Want in? Send your rates or packages and your top 3 audience countries. Free profile at infoishai.com/creators so brands find you directly; on paid deals we bring you, 10% comes out of your rate.
```

Keep under 500 characters after filling.
