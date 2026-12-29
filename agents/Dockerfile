# Agent runner image for Railway (five services: agents/railway.json,
# agents/railway.briefing.json, agents/railway.seo.json, agents/railway.posting.json,
# agents/railway.posting-redo.json).
# Build context: the repo root, so docs/playbook.md and docs/agent-admin-map.md
# are inside the image (every run reads them).
FROM node:22-alpine
WORKDIR /app
COPY agents/package.json agents/package-lock.json ./agents/
RUN cd agents && npm ci
COPY agents ./agents
COPY docs/playbook.md docs/agent-admin-map.md docs/posting-voice.md ./docs/
# Pure rules shared with the app (rate formats, country merge, vetting; SEO limits,
# Tier 1 value rules, measurement): no imports beyond each other.
COPY src/lib/outreach/database.ts src/lib/outreach/vetting.ts ./src/lib/outreach/
COPY src/lib/seo/limits.ts src/lib/seo/values.ts src/lib/seo/measure.ts src/lib/seo/technical.ts src/lib/seo/untrusted.ts ./src/lib/seo/
# The versioned price table and the budget lanes (cost ledger): every agent prices and estimates with them.
COPY src/lib/costs/prices.ts src/lib/costs/budget.ts ./src/lib/costs/
# Queue caps and stale-item rules (the briefing's queue lines, Agent 5's pause on creator-reply drafts).
COPY src/lib/queue/rules.ts ./src/lib/queue/
# Away mode rules (the briefing's away and return-triage lines).
COPY src/lib/away/rules.ts ./src/lib/away/
# Agent 1's writing checks (banned words, dashes, pricing, links, length, the week plan); imports seo/values.ts and seo/technical.ts.
COPY src/lib/posts/rules.ts ./src/lib/posts/
WORKDIR /app/agents
# Default command (Agent 5). Each Railway service sets its own start command and cron.
CMD ["npm", "run", "outreach"]
