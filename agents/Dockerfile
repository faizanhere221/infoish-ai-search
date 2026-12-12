# Agent runner image for Railway (prepared, not deployed in Phase 1).
# Build context: the repo root, so docs/playbook.md and docs/agent-admin-map.md
# are inside the image (every run reads them).
FROM node:22-alpine
WORKDIR /app
COPY agents/package.json agents/package-lock.json ./agents/
RUN cd agents && npm ci
COPY agents ./agents
COPY docs/playbook.md docs/agent-admin-map.md ./docs/
# Pure rules shared with the app (rate formats, country merge): no imports.
COPY src/lib/outreach/database.ts ./src/lib/outreach/database.ts
WORKDIR /app/agents
# Railway cron: 0 1,7,13,19 * * * (UTC) = every 6 hours, 06:00 PKT first.
CMD ["npm", "run", "outreach"]
