-- SEO step 4: URL inventory (docs/infoishai-agent-system-hybrid-v4-1-amendment.md
-- sections 4 and 6, "seo_url_inventory"). Run after seo_tier1_safety_migration.sql.
-- seo_schema_version() = 7.
--
-- One row per URL we have or plan: static pages, blog posts (code and
-- database), drafts waiting for review and briefs (planned slugs).
-- "Sync" on /admin/seo/inventory adds new ones and updates where they
-- come from; it never overwrites what a person classified (intent,
-- cluster, status, primary, competing page, note).
--
-- Rules the app enforces with it:
--   * one primary URL per intent + cluster (unique index below);
--   * no new brief for an intent + cluster a kept URL already covers
--     (POST /api/admin/seo/briefs, 409 seo_intent_covered);
--   * no Tier 1 edit on a page marked merge / redirect_proposed /
--     archive or with a competing page (409 seo_page_competing: propose
--     a Tier 2 consolidation task instead);
--   * the go-live gate: no intent + cluster with competing pages and no
--     primary, and no row in merge / redirect_proposed without a decision.
--     Unreviewed rows that compete with nothing don't block it.
--
-- Creator profiles (/creators/<slug>) and campaign pages (/campaigns/<slug>)
-- are dynamic and user-owned: never in the inventory (CHECK below), only
-- in the technical scan.

CREATE OR REPLACE FUNCTION seo_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $$ SELECT 7 $$;

CREATE TABLE IF NOT EXISTS seo_url_inventory (
  path             TEXT PRIMARY KEY CHECK (path ~ '^/[a-z0-9/_-]*$' AND path !~ '^/(creators|campaigns)/.'),
  -- Where the row comes from: static_page, blog_post (published database
  -- post), draft (pending review), brief (planned slug), manual.
  source           VARCHAR(20) NOT NULL DEFAULT 'manual'
                   CHECK (source IN ('static_page', 'blog_post', 'draft', 'brief', 'manual')),
  title            TEXT,
  canonical_path   TEXT,
  indexable        BOOLEAN NOT NULL DEFAULT true,
  intent           VARCHAR(20) NOT NULL DEFAULT 'unknown'
                   CHECK (intent IN ('informational', 'commercial', 'transactional', 'navigational', 'unknown')),
  cluster          VARCHAR(500),
  status           VARCHAR(20) NOT NULL DEFAULT 'unreviewed'
                   CHECK (status IN ('unreviewed', 'keep', 'refresh', 'merge', 'redirect_proposed', 'archive', 'salvage')),
  is_primary       BOOLEAN NOT NULL DEFAULT false,
  competing_path   TEXT,
  -- merge / redirect_proposed: what Faizan decided (approved = do it, into
  -- target_path; declined = the page stays). NULL = not decided yet.
  decision         VARCHAR(10) CHECK (decision IS NULL OR decision IN ('approved', 'declined')),
  target_path      TEXT,
  decided_at       TIMESTAMPTZ,
  decided_by       VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  note             TEXT,
  -- Gone from its source (a brief rejected, a draft archived): kept for the record.
  missing          BOOLEAN NOT NULL DEFAULT false,
  first_seen_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_reviewed_at TIMESTAMPTZ,
  last_reviewed_by VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (competing_path IS NULL OR competing_path <> path),
  CHECK (target_path IS NULL OR target_path <> path),
  CHECK (decision IS DISTINCT FROM 'approved' OR target_path IS NOT NULL OR status NOT IN ('merge', 'redirect_proposed')),
  CHECK (NOT is_primary OR (cluster IS NOT NULL AND intent <> 'unknown' AND status IN ('keep', 'refresh')))
);
CREATE UNIQUE INDEX IF NOT EXISTS seo_url_inventory_one_primary
  ON seo_url_inventory (intent, lower(cluster)) WHERE is_primary;
CREATE INDEX IF NOT EXISTS seo_url_inventory_cluster_idx ON seo_url_inventory (lower(cluster), intent);
CREATE INDEX IF NOT EXISTS seo_url_inventory_status_idx ON seo_url_inventory (status);

ALTER TABLE seo_url_inventory ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON seo_url_inventory FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.seo_url_inventory TO service_role;

GRANT EXECUTE ON FUNCTION seo_schema_version() TO service_role;
