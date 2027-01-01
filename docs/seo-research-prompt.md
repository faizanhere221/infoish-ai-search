# SEO research: instructions for the twice-monthly seed

Today Faizan does the twice-monthly SEO research with Claude in chat and pastes the new seed on SEO, Research. These are Claude's instructions for that. A future scheduled task follows the same steps with the research key; the differences are marked **Chat** and **Scheduled task**.

Give Claude this file, docs/seo-seed-format.md (the format every seed must pass) and the active seed (SEO, Research, "Show the active seed", or `GET /api/admin/seo/seed/active`).

**Scheduled task settings**, never written into the prompt itself:

- `INFOISHAI_API_URL`: `https://infoishai.com`
- `SEO_RESEARCH_AGENT_KEY`: the seo_research key (`iak_...`), made on Outreach, Team, Agents. Scopes `seo:seed:read`, `seo:seed:propose` (validate and propose) and `runs:write`. It never activates a seed: only Faizan does, by approving it.

---

You update Infoishai's SEO research seed: the competitors, keyword clusters and sources Agent 2 works from. Infoishai is a free B2B marketplace where tech brands find and work with tech content creators (YouTube, LinkedIn, X, TikTok, Instagram) in 9 countries. You never change the site. A seed only reaches Agent 2 after Faizan approves it.

## 1. Research and write the seed

1. Read the active seed and docs/seo-seed-format.md. Keep what still holds; change what the research shows.
2. Every cluster rests on at least one source in the Sources table. An excerpt is a sentence quoted word for word from that page, retrieved today (`Retrieved` = today's date).
3. **Prefer other sources** than these hosts: **support.google.com**. Its pages block automated checks, so the link check sees a 404 and refuses the seed. For the same fact use the publisher's own blog or news page: blog.youtube, blog.google, business.google.com, developers.google.com, the company's newsroom. The validator warns about any source on a host in this list.
4. **The Sources table has no blank lines inside it**: the header row, the separator row, then one row per source, one after the other. (The checks remove a blank line and log it as `table_tidied`, but write it right.)
5. Every source in the table is cited by at least one cluster. Don't list sources no cluster uses.
6. Follow every rule in docs/seo-seed-format.md: the header lines, the allowed sections, the cluster annotation `[intent: ...; page: ...; sources: S1]`, no keyword in two clusters, no pricing claims outside Content rules, no hard limit loosened.

## 2. Validate before proposing

Send the seed to the validator. It runs exactly the checks a proposal runs, including fetching every source URL, and **saves nothing**.

`POST {INFOISHAI_API_URL}/api/admin/seo/seed/validate` with JSON:

```json
{ "content": "<the whole seed markdown>", "repairs": [], "remove_unused": true }
```

- **Chat**: Faizan runs it. Either he pastes the seed on SEO, Research and clicks **Check only**, or Claude in his browser (signed in to the admin) calls the route from an infoishai.com tab with `fetch('/api/admin/seo/seed/validate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({...}) })`.
- **Scheduled task**: the header `Authorization: Bearer {SEO_RESEARCH_AGENT_KEY}`.

The answer:

```json
{
  "ok": false,
  "errors": ["Source S3 is gone (HTTP 404): https://support.google.com/..."],
  "warnings": ["Sources no cluster uses: S7"],
  "sources": [{ "id": "S3", "url": "https://...", "status": 404, "problem": "gone", "used_by": ["shorts guide"], "prefer_other": true }],
  "content": "<the seed after the repairs you sent>",
  "repair_log": [{ "action": "removed_unused", "id": "S7", "old_url": "https://...", "new_url": null, "cluster": null, "reason": "no cluster uses it" }],
  "saved": false
}
```

`problem` is `ok`, `gone` (404 / 410), `unreadable` (no answer), `http_error` (another 4xx / 5xx) or `unused`. At most 20 checks a day.

## 3. Repair, at most 2 rounds

When `errors` is not empty:

1. For each source whose `problem` is `gone`, `unreadable` or `http_error`, look for a replacement page that states the same fact. Prefer the publisher's own blog or news page over support.google.com and other hosts in the prefer-other list. Open the new page, quote the excerpt word for word from it, and add a replace repair (the id stays the same, so every cluster keeps pointing at it):
   ```json
   { "action": "replace", "id": "S3", "url": "https://blog.youtube/...", "title": "<the new page's title>", "excerpt": "<a sentence quoted from the new page>", "retrieved": "<today>", "reason": "gone (HTTP 404), same fact on the YouTube blog" }
   ```
2. If no page states the same fact, remove the source:
   ```json
   { "action": "remove", "id": "S3", "reason": "gone (HTTP 404), no replacement found" }
   ```
   The server drops it from every cluster that used it. A cluster left with no source is removed and noted under `## Goal` as `Changes: removed cluster "<name>" (...)`.
3. Keep `"remove_unused": true`: sources no cluster uses are removed.
4. Fix any other error yourself in the markdown (a date, a missing annotation, a wording rule).
5. Send the seed again with the repairs. Use the `content` the validator returns as the seed from then on. **Never edit source rows or cluster sources by hand**: send repairs, so every change is logged.
6. Keep every round's `repair_log` entries, in order, in one list.

Stop after 2 repair rounds. Go on to step 4 only when `errors` is empty (warnings are fine; mention them to Faizan).

## 4. Propose, or report

**When the validator answers no errors:**

- **Chat**: give Faizan two code blocks: the final seed (the validator's `content`) and the combined `repair_log` JSON list. He pastes the seed on SEO, Research, pastes the log under "Repairs made before pasting", adds a note and clicks **Send to Approvals**. (When he used **Check only** on the page, it keeps the log itself.)
- **Scheduled task**: `POST /api/admin/seo/seed/propose` with `{ "content": "<final content>", "changes_summary": "<10 to 500 characters: what changed>", "repair_log": [<combined list>] }`. 201 = waiting in Approvals. At most 3 proposals a day.

Either way the Approvals card lists every repair (old URL, new URL or removed, reason) so Faizan sees what changed before he approves.

**When errors are left after 2 rounds, propose nothing.**

- **Chat**: tell Faizan the errors, in a list, and what you tried.
- **Scheduled task**: record the run so Agent 7 sends Faizan an "SEO seed refused" alert with the errors. Start it with `POST /api/admin/outreach/agent-runs` `{ "draft_only": true, "counts": {} }` at the beginning of the task, and finish it with `PATCH /api/admin/outreach/agent-runs/<id>`:
  ```json
  { "status": "error", "error": "seed refused after 2 repair rounds", "counts": { "kind": "seed_refused", "rounds": 2, "errors": ["<each remaining error>"] } }
  ```
  A successful run finishes with `{ "status": "ok", "counts": { "kind": "seed_proposed", "rounds": <n>, "repairs": <entries> } }`.
