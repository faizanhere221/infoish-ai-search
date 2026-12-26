-- ============================================================================
-- Agent 2 (SEO), schema version 1 (seo_schema_version()).
-- Run in the Supabase SQL Editor after outreach_agents_migration.sql.
-- Idempotent: safe to run more than once.
--
-- What it adds:
--   1. seo_seeds: every version of docs/seo-agent-seed.md, one active.
--      Version 1 is inserted below (a copy of the repo file on 26 Dec 2026).
--      The agent reads only the active row, never the repo file.
--   2. seo_competitors, seo_keywords: synced from the active seed
--      (seo_activate_seed(), the parsing is in src/lib/seo/seed.ts).
--   3. gsc_daily, ga4_daily, competitor_pages: data the agent pulls.
--   4. seo_proposals: what the agent proposes (tier 0-4, evidence, before/after).
--   5. seo_overrides + seo_changes_log: the live Tier 1 values per page and
--      every change with its old value (rollback, 28-day measurement).
--      seo_apply_change() enforces the hard limits (5 Tier 1 changes per
--      7 days, no page touched again within 28 days); no seed can loosen them.
--   6. seo_briefs, blog_posts: briefs and drafts. Nothing publishes except a
--      person (seo_publish_post(), at most 3 new posts per 7 days).
--   7. approvals.type: seo_proposal, brief, task.
--
-- Every id is VARCHAR(255) like users.id on the live database.
-- RLS on, service_role grants only, never anon / authenticated.
-- ============================================================================

CREATE OR REPLACE FUNCTION seo_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $$ SELECT 1 $$;

-- ── 1. seo_seeds ─────────────────────────────────────────────────────────────
-- status: proposed (pasted, waiting in Approvals), active (exactly one),
-- superseded (an older active one), rejected.
CREATE TABLE IF NOT EXISTS seo_seeds (
  id           VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  version      INTEGER      NOT NULL,
  content      TEXT         NOT NULL CHECK (length(content) BETWEEN 1 AND 200000),
  status       VARCHAR(20)  NOT NULL DEFAULT 'proposed'
               CHECK (status IN ('proposed', 'active', 'superseded', 'rejected')),
  source       VARCHAR(20)  NOT NULL DEFAULT 'paste' CHECK (source IN ('repo', 'paste')),
  note         TEXT,
  approval_id  VARCHAR(255) REFERENCES approvals(id) ON DELETE SET NULL,
  created_by   VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
  activated_at TIMESTAMPTZ,
  activated_by VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  -- Set when seo_competitors / seo_keywords were synced from this version.
  synced_at    TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS seo_seeds_version_key ON seo_seeds (version);
CREATE UNIQUE INDEX IF NOT EXISTS seo_seeds_one_active ON seo_seeds ((true)) WHERE status = 'active';
ALTER TABLE seo_seeds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON seo_seeds FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.seo_seeds TO service_role;

-- ── 2. seo_competitors, seo_keywords ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS seo_competitors (
  id              VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  name            VARCHAR(255) NOT NULL,
  domain          VARCHAR(255) NOT NULL,
  why             TEXT,
  -- twice_weekly: the table in the seed; monthly: the "Also watch" line.
  watch           VARCHAR(20)  NOT NULL DEFAULT 'twice_weekly' CHECK (watch IN ('twice_weekly', 'monthly')),
  active          BOOLEAN      NOT NULL DEFAULT true,
  seed_version    INTEGER,
  sitemap_url     TEXT,
  rss_url         TEXT,
  last_checked_at TIMESTAMPTZ,
  last_error      TEXT,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS seo_competitors_domain_key ON seo_competitors (lower(domain));
ALTER TABLE seo_competitors ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON seo_competitors FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.seo_competitors TO service_role;

-- keyword: as written in the seed, "{country}" kept as a placeholder.
-- country: ISO code when the keyword names one country, else NULL.
-- gsc_*: our own Search Console numbers for the keyword (last 28 days),
-- updated by the Monday run.
CREATE TABLE IF NOT EXISTS seo_keywords (
  id              VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  keyword         VARCHAR(500) NOT NULL,
  keyword_norm    VARCHAR(500) NOT NULL,
  cluster         VARCHAR(500) NOT NULL,
  audience        VARCHAR(10)  NOT NULL CHECK (audience IN ('brand', 'creator')),
  country         VARCHAR(2),
  priority        SMALLINT     NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 5),
  active          BOOLEAN      NOT NULL DEFAULT true,
  seed_version    INTEGER,
  gsc_position    NUMERIC(6, 2),
  gsc_impressions INTEGER,
  gsc_clicks      INTEGER,
  gsc_page        TEXT,
  gsc_updated_at  TIMESTAMPTZ,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS seo_keywords_key ON seo_keywords (keyword_norm, audience, (coalesce(country, '')));
CREATE INDEX IF NOT EXISTS seo_keywords_active_idx ON seo_keywords (active, audience, priority);
ALTER TABLE seo_keywords ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON seo_keywords FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.seo_keywords TO service_role;

-- ── 3. Data the agent pulls ──────────────────────────────────────────────────
-- One Search Console row per day x page x query x country (GSC's own
-- lowercase ISO alpha-3, e.g. 'usa'). Pulled one day per request.
CREATE TABLE IF NOT EXISTS gsc_daily (
  date        DATE          NOT NULL,
  page        TEXT          NOT NULL,
  query       TEXT          NOT NULL,
  country     VARCHAR(3)    NOT NULL,
  clicks      INTEGER       NOT NULL DEFAULT 0 CHECK (clicks >= 0),
  impressions INTEGER       NOT NULL DEFAULT 0 CHECK (impressions >= 0),
  ctr         NUMERIC(7, 5) NOT NULL DEFAULT 0,
  position    NUMERIC(7, 2) NOT NULL DEFAULT 0,
  PRIMARY KEY (date, page, query, country)
);
CREATE INDEX IF NOT EXISTS gsc_daily_page_idx ON gsc_daily (page, date);
CREATE INDEX IF NOT EXISTS gsc_daily_query_idx ON gsc_daily (query, date);
ALTER TABLE gsc_daily ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON gsc_daily FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.gsc_daily TO service_role;

-- GA4: landing page x source / medium per day. Signups come from the
-- signup_complete event and its user_type parameter (brand / creator).
CREATE TABLE IF NOT EXISTS ga4_daily (
  date             DATE         NOT NULL,
  landing_page     TEXT         NOT NULL,
  source           VARCHAR(255) NOT NULL,
  medium           VARCHAR(255) NOT NULL,
  sessions         INTEGER      NOT NULL DEFAULT 0 CHECK (sessions >= 0),
  engaged_sessions INTEGER      NOT NULL DEFAULT 0 CHECK (engaged_sessions >= 0),
  signups_brand    INTEGER      NOT NULL DEFAULT 0 CHECK (signups_brand >= 0),
  signups_creator  INTEGER      NOT NULL DEFAULT 0 CHECK (signups_creator >= 0),
  signups_other    INTEGER      NOT NULL DEFAULT 0 CHECK (signups_other >= 0),
  PRIMARY KEY (date, landing_page, source, medium)
);
CREATE INDEX IF NOT EXISTS ga4_daily_page_idx ON ga4_daily (landing_page, date);
ALTER TABLE ga4_daily ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ga4_daily FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ga4_daily TO service_role;

-- Competitor URLs from their public sitemaps / RSS. removed_at: gone from
-- the sitemap. flagged: the diff picked it for a web search check
-- (max 20 a month, counted in agent_runs).
CREATE TABLE IF NOT EXISTS competitor_pages (
  id            VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  competitor_id VARCHAR(255) NOT NULL REFERENCES seo_competitors(id) ON DELETE CASCADE,
  url           TEXT         NOT NULL,
  source        VARCHAR(10)  NOT NULL DEFAULT 'sitemap' CHECK (source IN ('sitemap', 'rss')),
  title         TEXT,
  lastmod       TIMESTAMPTZ,
  first_seen_at TIMESTAMPTZ  NOT NULL DEFAULT now(),
  last_seen_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
  removed_at    TIMESTAMPTZ,
  flagged       BOOLEAN      NOT NULL DEFAULT false,
  checked_at    TIMESTAMPTZ,
  check_summary TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS competitor_pages_url_key ON competitor_pages (competitor_id, url);
CREATE INDEX IF NOT EXISTS competitor_pages_seen_idx ON competitor_pages (competitor_id, first_seen_at DESC);
ALTER TABLE competitor_pages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON competitor_pages FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.competitor_pages TO service_role;

-- ── 4. seo_proposals ─────────────────────────────────────────────────────────
-- kind:
--   title, description, faq, internal_links  Tier 1, applied by seo_apply_change()
--   page, refresh, schema, broken_link        Tier 2, a task for a person
--   tier3                                     Tier 3 (robots, canonicals, redirects,
--                                             slugs, noindex, deletions, pricing claims)
--   task                                      Tier 4, escalated to Faizan
--   report, measurement                       Tier 0
-- before / after: the values shown as a diff. evidence: the GSC / GA4 rows.
CREATE TABLE IF NOT EXISTS seo_proposals (
  id          VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  tier        SMALLINT     NOT NULL CHECK (tier BETWEEN 0 AND 4),
  kind        VARCHAR(30)  NOT NULL CHECK (kind IN (
                'title', 'description', 'faq', 'internal_links',
                'page', 'refresh', 'schema', 'broken_link', 'tier3', 'task',
                'report', 'measurement')),
  path        TEXT,
  query       TEXT,
  title       TEXT         NOT NULL,
  rationale   TEXT,
  evidence    JSONB        NOT NULL DEFAULT '{}'::jsonb,
  before      JSONB,
  after       JSONB,
  status      VARCHAR(20)  NOT NULL DEFAULT 'pending'
              CHECK (status IN ('pending', 'approved', 'rejected', 'applied', 'rolled_back', 'done')),
  approval_id VARCHAR(255) REFERENCES approvals(id) ON DELETE SET NULL,
  run_id      VARCHAR(255) REFERENCES agent_runs(id) ON DELETE SET NULL,
  dedupe_key  VARCHAR(255),
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
  decided_at  TIMESTAMPTZ,
  decided_by  VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  -- A Tier 1 kind is always tier 1; nothing below tier 1 is ever applied.
  CONSTRAINT seo_proposals_tier1_kinds CHECK (
    (kind IN ('title', 'description', 'faq', 'internal_links')) = (tier = 1))
);
CREATE UNIQUE INDEX IF NOT EXISTS seo_proposals_dedupe_key ON seo_proposals (dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS seo_proposals_status_idx ON seo_proposals (status, created_at DESC);
CREATE INDEX IF NOT EXISTS seo_proposals_path_idx ON seo_proposals (path, created_at DESC);
ALTER TABLE seo_proposals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON seo_proposals FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.seo_proposals TO service_role;

-- ── 5. seo_overrides + seo_changes_log ───────────────────────────────────────
-- One row per public path ('/blog/x'). A NULL field = the value in code.
-- faq: [{q, a}]; internal_links: [{href, label}] (internal paths only).
CREATE TABLE IF NOT EXISTS seo_overrides (
  path           VARCHAR(500) PRIMARY KEY CHECK (path ~ '^/[a-z0-9/_-]*$'),
  title          VARCHAR(200),
  description    VARCHAR(400),
  faq            JSONB,
  internal_links JSONB,
  updated_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_by     VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL
);
ALTER TABLE seo_overrides ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON seo_overrides FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.seo_overrides TO service_role;

-- One row per field changed. old_value / new_value are the override values
-- (NULL old_value = the page used its value in code). measure: the 28-day
-- before / after GSC numbers, written by the monthly measurement.
CREATE TABLE IF NOT EXISTS seo_changes_log (
  id             VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  proposal_id    VARCHAR(255) REFERENCES seo_proposals(id) ON DELETE SET NULL,
  path           VARCHAR(500) NOT NULL,
  field          VARCHAR(30)  NOT NULL CHECK (field IN ('title', 'description', 'faq', 'internal_links')),
  old_value      JSONB,
  new_value      JSONB,
  code_value     JSONB,
  applied_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  applied_by     VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  rolled_back_at TIMESTAMPTZ,
  rolled_back_by VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  measured_at    TIMESTAMPTZ,
  measure        JSONB,
  outcome        VARCHAR(10)  CHECK (outcome IS NULL OR outcome IN ('win', 'loss', 'neutral'))
);
CREATE INDEX IF NOT EXISTS seo_changes_log_path_idx ON seo_changes_log (path, applied_at DESC);
CREATE INDEX IF NOT EXISTS seo_changes_log_applied_idx ON seo_changes_log (applied_at DESC);
ALTER TABLE seo_changes_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON seo_changes_log FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.seo_changes_log TO service_role;

-- ── 6. seo_briefs, blog_posts ────────────────────────────────────────────────
-- status: proposed (waiting in Approvals), approved, drafting, drafted,
-- published, rejected. The writing task (its own key, briefs:read +
-- briefs:draft) can only move approved / drafting → drafted.
CREATE TABLE IF NOT EXISTS seo_briefs (
  id           VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  slug         VARCHAR(200) NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  title        VARCHAR(300) NOT NULL,
  keyword      VARCHAR(500) NOT NULL,
  audience     VARCHAR(10)  NOT NULL CHECK (audience IN ('brand', 'creator')),
  country      VARCHAR(2),
  angle        TEXT,
  outline      JSONB        NOT NULL DEFAULT '[]'::jsonb,
  sources      JSONB        NOT NULL DEFAULT '[]'::jsonb,
  facts        JSONB        NOT NULL DEFAULT '[]'::jsonb,
  internal_links JSONB      NOT NULL DEFAULT '[]'::jsonb,
  status       VARCHAR(20)  NOT NULL DEFAULT 'proposed'
               CHECK (status IN ('proposed', 'approved', 'drafting', 'drafted', 'published', 'rejected')),
  proposal_id  VARCHAR(255) REFERENCES seo_proposals(id) ON DELETE SET NULL,
  approval_id  VARCHAR(255) REFERENCES approvals(id) ON DELETE SET NULL,
  run_id       VARCHAR(255) REFERENCES agent_runs(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
  approved_at  TIMESTAMPTZ,
  approved_by  VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  drafted_at   TIMESTAMPTZ,
  published_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS seo_briefs_slug_key ON seo_briefs (slug) WHERE status <> 'rejected';
CREATE INDEX IF NOT EXISTS seo_briefs_status_idx ON seo_briefs (status, created_at);
ALTER TABLE seo_briefs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON seo_briefs FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.seo_briefs TO service_role;

-- Database-backed blog posts, rendered at /blog/[slug]. body: structured
-- blocks (src/lib/seo/blocks.ts), never raw HTML. Only seo_publish_post()
-- sets status 'published', called by a person from the admin.
CREATE TABLE IF NOT EXISTS blog_posts (
  id           VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  slug         VARCHAR(200) NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  title        VARCHAR(300) NOT NULL,
  meta_title   VARCHAR(200),
  description  VARCHAR(400) NOT NULL,
  excerpt      VARCHAR(600),
  category     VARCHAR(100),
  body         JSONB        NOT NULL DEFAULT '[]'::jsonb,
  status       VARCHAR(20)  NOT NULL DEFAULT 'pending_review'
               CHECK (status IN ('pending_review', 'published', 'archived')),
  brief_id     VARCHAR(255) REFERENCES seo_briefs(id) ON DELETE SET NULL,
  author       VARCHAR(100) NOT NULL DEFAULT 'Infoishai Team',
  review_note  TEXT,
  created_by_key VARCHAR(255) REFERENCES agent_keys(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ,
  published_by VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS blog_posts_slug_key ON blog_posts (slug);
CREATE INDEX IF NOT EXISTS blog_posts_status_idx ON blog_posts (status, published_at DESC);
ALTER TABLE blog_posts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON blog_posts FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.blog_posts TO service_role;

-- ── 7. approvals.type ────────────────────────────────────────────────────────
-- seo_proposal: a Tier 1 change (applied on approval) or a Tier 2/3 task
-- brief:        a writing brief (approving sets seo_briefs.status = approved)
-- task:         a Tier 4 task for Faizan (approving only records it)
ALTER TABLE approvals DROP CONSTRAINT IF EXISTS approvals_type_check;
ALTER TABLE approvals ADD CONSTRAINT approvals_type_check CHECK (type IN (
  'reply', 'post', 'dm', 'shortlist', 'question', 'report', 'rule_change',
  'status_change', 'database_update', 'partner_link', 'opt_out',
  'seo_proposal', 'brief', 'task'));

-- ── 8. Functions ─────────────────────────────────────────────────────────────

-- Makes p_seed_id the active seed and syncs competitors and keywords in one
-- transaction. p_competitors: [{name, domain, why, watch}];
-- p_keywords: [{keyword, keyword_norm, cluster, audience, country, priority}]
-- (parsed by src/lib/seo/seed.ts). Rows missing from the new seed are
-- switched off (active = false), never deleted, so their history stays.
CREATE OR REPLACE FUNCTION seo_activate_seed(
  p_seed_id     VARCHAR,
  p_competitors JSONB,
  p_keywords    JSONB,
  p_user        VARCHAR
) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_seed seo_seeds%ROWTYPE;
  v_comp INTEGER := 0;
  v_kw   INTEGER := 0;
  v_off_comp INTEGER := 0;
  v_off_kw   INTEGER := 0;
BEGIN
  -- One activation at a time.
  PERFORM pg_advisory_xact_lock(hashtext('seo_activate_seed'));
  SELECT * INTO v_seed FROM seo_seeds WHERE id = p_seed_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'seed not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_seed.status NOT IN ('proposed', 'active') THEN
    RAISE EXCEPTION 'seed is %', v_seed.status USING ERRCODE = 'P0001';
  END IF;

  UPDATE seo_seeds SET status = 'superseded' WHERE status = 'active' AND id <> p_seed_id;
  UPDATE seo_seeds
     SET status = 'active',
         activated_at = coalesce(activated_at, now()),
         activated_by = coalesce(activated_by, p_user),
         synced_at = now()
   WHERE id = p_seed_id;

  INSERT INTO seo_competitors (name, domain, why, watch, active, seed_version, updated_at)
  SELECT c->>'name', lower(c->>'domain'), c->>'why', coalesce(c->>'watch', 'twice_weekly'), true, v_seed.version, now()
    FROM jsonb_array_elements(coalesce(p_competitors, '[]'::jsonb)) c
  ON CONFLICT (lower(domain)) DO UPDATE
     SET name = EXCLUDED.name, why = EXCLUDED.why, watch = EXCLUDED.watch,
         active = true, seed_version = EXCLUDED.seed_version, updated_at = now();
  GET DIAGNOSTICS v_comp = ROW_COUNT;

  UPDATE seo_competitors SET active = false, updated_at = now()
   WHERE active AND lower(domain) NOT IN (
     SELECT lower(c->>'domain') FROM jsonb_array_elements(coalesce(p_competitors, '[]'::jsonb)) c);
  GET DIAGNOSTICS v_off_comp = ROW_COUNT;

  INSERT INTO seo_keywords (keyword, keyword_norm, cluster, audience, country, priority, active, seed_version, updated_at)
  SELECT k->>'keyword', k->>'keyword_norm', k->>'cluster', k->>'audience',
         nullif(k->>'country', ''), coalesce((k->>'priority')::smallint, 3), true, v_seed.version, now()
    FROM jsonb_array_elements(coalesce(p_keywords, '[]'::jsonb)) k
  ON CONFLICT (keyword_norm, audience, (coalesce(country, ''))) DO UPDATE
     SET keyword = EXCLUDED.keyword, cluster = EXCLUDED.cluster, priority = EXCLUDED.priority,
         active = true, seed_version = EXCLUDED.seed_version, updated_at = now();
  GET DIAGNOSTICS v_kw = ROW_COUNT;

  UPDATE seo_keywords kw SET active = false, updated_at = now()
   WHERE kw.active AND NOT EXISTS (
     SELECT 1 FROM jsonb_array_elements(coalesce(p_keywords, '[]'::jsonb)) k
      WHERE k->>'keyword_norm' = kw.keyword_norm AND k->>'audience' = kw.audience
        AND coalesce(nullif(k->>'country', ''), '') = coalesce(kw.country, ''));
  GET DIAGNOSTICS v_off_kw = ROW_COUNT;

  RETURN jsonb_build_object('version', v_seed.version, 'competitors', v_comp, 'keywords', v_kw,
                            'competitors_off', v_off_comp, 'keywords_off', v_off_kw);
END;
$$;

-- Applies an approved Tier 1 proposal. p_values: {title?, description?,
-- faq?, internal_links?} (validated in src/lib/seo/apply.ts);
-- p_code_values: the same fields as the page has them in code, for the
-- record. The hard limits live here, not in the seed:
--   * at most 5 Tier 1 proposals applied in any 7 days (rolled back ones count)
--   * no path changed again within 28 days of its last change
CREATE OR REPLACE FUNCTION seo_apply_change(
  p_proposal_id VARCHAR,
  p_values      JSONB,
  p_code_values JSONB,
  p_user        VARCHAR
) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_prop  seo_proposals%ROWTYPE;
  v_over  seo_overrides%ROWTYPE;
  v_week  INTEGER;
  v_last  TIMESTAMPTZ;
  v_field TEXT;
  v_old   JSONB;
  v_count INTEGER := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('seo_apply_change'));
  SELECT * INTO v_prop FROM seo_proposals WHERE id = p_proposal_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'proposal not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_prop.status = 'applied' THEN
    RETURN jsonb_build_object('already', true);
  END IF;
  IF v_prop.tier <> 1 OR v_prop.status NOT IN ('pending', 'approved') OR v_prop.path IS NULL THEN
    RAISE EXCEPTION 'only a pending Tier 1 proposal can be applied' USING ERRCODE = 'P0001';
  END IF;

  SELECT count(DISTINCT proposal_id) INTO v_week FROM seo_changes_log
   WHERE applied_at > now() - interval '7 days' AND proposal_id IS NOT NULL;
  IF v_week >= 5 THEN
    RAISE EXCEPTION 'seo_week_limit' USING ERRCODE = 'P0001', DETAIL = v_week::text;
  END IF;

  SELECT max(applied_at) INTO v_last FROM seo_changes_log WHERE path = v_prop.path;
  IF v_last IS NOT NULL AND v_last > now() - interval '28 days' THEN
    RAISE EXCEPTION 'seo_page_cooldown' USING ERRCODE = 'P0001',
      DETAIL = to_char((v_last + interval '28 days') AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD');
  END IF;

  SELECT * INTO v_over FROM seo_overrides WHERE path = v_prop.path FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO seo_overrides (path, updated_by) VALUES (v_prop.path, p_user) RETURNING * INTO v_over;
  END IF;

  FOR v_field IN SELECT jsonb_object_keys(coalesce(p_values, '{}'::jsonb)) LOOP
    IF v_field NOT IN ('title', 'description', 'faq', 'internal_links') THEN
      RAISE EXCEPTION 'unknown field %', v_field USING ERRCODE = '22023';
    END IF;
    v_old := CASE v_field
      WHEN 'title' THEN to_jsonb(v_over.title)
      WHEN 'description' THEN to_jsonb(v_over.description)
      WHEN 'faq' THEN v_over.faq
      ELSE v_over.internal_links END;
    INSERT INTO seo_changes_log (proposal_id, path, field, old_value, new_value, code_value, applied_by)
    VALUES (p_proposal_id, v_prop.path, v_field, v_old, p_values->v_field, p_code_values->v_field, p_user);
    v_count := v_count + 1;
  END LOOP;
  IF v_count = 0 THEN
    RAISE EXCEPTION 'nothing to apply' USING ERRCODE = '22023';
  END IF;

  UPDATE seo_overrides SET
    title = CASE WHEN p_values ? 'title' THEN p_values->>'title' ELSE title END,
    description = CASE WHEN p_values ? 'description' THEN p_values->>'description' ELSE description END,
    faq = CASE WHEN p_values ? 'faq' THEN p_values->'faq' ELSE faq END,
    internal_links = CASE WHEN p_values ? 'internal_links' THEN p_values->'internal_links' ELSE internal_links END,
    updated_at = now(), updated_by = p_user
  WHERE path = v_prop.path;

  UPDATE seo_proposals SET status = 'applied', decided_at = coalesce(decided_at, now()),
         decided_by = coalesce(decided_by, p_user)
   WHERE id = p_proposal_id;

  RETURN jsonb_build_object('path', v_prop.path, 'fields', v_count);
END;
$$;

-- One-click rollback of every field one proposal changed: each field goes
-- back to its old value, only if no later change touched that field.
-- A rollback does not reset the 28-day page limit.
CREATE OR REPLACE FUNCTION seo_rollback_change(
  p_proposal_id VARCHAR,
  p_user        VARCHAR
) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_row   seo_changes_log%ROWTYPE;
  v_count INTEGER := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('seo_apply_change'));
  FOR v_row IN SELECT * FROM seo_changes_log
                WHERE proposal_id = p_proposal_id AND rolled_back_at IS NULL FOR UPDATE LOOP
    IF EXISTS (SELECT 1 FROM seo_changes_log l
                WHERE l.path = v_row.path AND l.field = v_row.field
                  AND l.applied_at > v_row.applied_at AND l.rolled_back_at IS NULL) THEN
      RAISE EXCEPTION 'seo_newer_change' USING ERRCODE = 'P0001', DETAIL = v_row.field;
    END IF;
    UPDATE seo_overrides SET
      title = CASE WHEN v_row.field = 'title' THEN v_row.old_value #>> '{}' ELSE title END,
      description = CASE WHEN v_row.field = 'description' THEN v_row.old_value #>> '{}' ELSE description END,
      faq = CASE WHEN v_row.field = 'faq' THEN v_row.old_value ELSE faq END,
      internal_links = CASE WHEN v_row.field = 'internal_links' THEN v_row.old_value ELSE internal_links END,
      updated_at = now(), updated_by = p_user
    WHERE path = v_row.path;
    UPDATE seo_changes_log SET rolled_back_at = now(), rolled_back_by = p_user WHERE id = v_row.id;
    v_count := v_count + 1;
  END LOOP;
  IF v_count = 0 THEN
    RETURN jsonb_build_object('already', true);
  END IF;
  UPDATE seo_proposals SET status = 'rolled_back' WHERE id = p_proposal_id;
  RETURN jsonb_build_object('fields', v_count);
END;
$$;

-- Publishes a reviewed draft. Called only by an admin from /admin/seo/drafts.
-- At most 3 new posts published in any 7 days (the seed's 2-3 new
-- indexable pages a week, hard limit here).
CREATE OR REPLACE FUNCTION seo_publish_post(p_post_id VARCHAR, p_user VARCHAR) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_post blog_posts%ROWTYPE;
  v_week INTEGER;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('seo_publish_post'));
  SELECT * INTO v_post FROM blog_posts WHERE id = p_post_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'post not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_post.status = 'published' THEN
    RETURN jsonb_build_object('already', true, 'slug', v_post.slug);
  END IF;
  SELECT count(*) INTO v_week FROM blog_posts
   WHERE status = 'published' AND published_at > now() - interval '7 days';
  IF v_week >= 3 THEN
    RAISE EXCEPTION 'seo_publish_limit' USING ERRCODE = 'P0001', DETAIL = v_week::text;
  END IF;
  UPDATE blog_posts SET status = 'published', published_at = now(), published_by = p_user, updated_at = now()
   WHERE id = p_post_id;
  UPDATE seo_briefs SET status = 'published', published_at = now() WHERE id = v_post.brief_id;
  RETURN jsonb_build_object('slug', v_post.slug);
END;
$$;

-- Search Console totals for a date range (the briefing's week over week
-- line, the weekly report). Aggregated in SQL: PostgREST caps responses at
-- 1,000 rows.
CREATE OR REPLACE FUNCTION seo_gsc_totals(p_from DATE, p_to DATE) RETURNS JSONB
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'clicks', coalesce(sum(clicks), 0),
    'impressions', coalesce(sum(impressions), 0),
    'days', count(DISTINCT date),
    'last_date', max(date))
  FROM gsc_daily WHERE date BETWEEN p_from AND p_to;
$$;

-- Our position per seed keyword over the last 28 days of gsc_daily:
-- queries equal to the keyword (case-insensitive), impression-weighted
-- position, the page with the most impressions. Keywords with a
-- {country} placeholder are matched per country name by the agent instead.
CREATE OR REPLACE FUNCTION seo_refresh_keyword_positions() RETURNS INTEGER
LANGUAGE plpgsql AS $$
DECLARE
  v_count INTEGER;
BEGIN
  WITH agg AS (
    SELECT lower(g.query) AS q,
           sum(g.clicks) AS clicks,
           sum(g.impressions) AS impressions,
           CASE WHEN sum(g.impressions) > 0 THEN sum(g.position * g.impressions) / sum(g.impressions) END AS position
      FROM gsc_daily g
     WHERE g.date > current_date - 31
     GROUP BY lower(g.query)
  ), top_page AS (
    SELECT DISTINCT ON (lower(g.query)) lower(g.query) AS q, g.page
      FROM gsc_daily g
     WHERE g.date > current_date - 31
     GROUP BY lower(g.query), g.page
     ORDER BY lower(g.query), sum(g.impressions) DESC
  )
  UPDATE seo_keywords k
     SET gsc_clicks = coalesce(a.clicks, 0),
         gsc_impressions = coalesce(a.impressions, 0),
         gsc_position = round(a.position::numeric, 2),
         gsc_page = t.page,
         gsc_updated_at = now()
    FROM seo_keywords k2
    LEFT JOIN agg a ON a.q = k2.keyword_norm
    LEFT JOIN top_page t ON t.q = k2.keyword_norm
   WHERE k.id = k2.id AND k.active AND position('{country}' IN k.keyword) = 0;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

-- One competitor's sitemap / RSS URLs as seen today. p_pages:
-- [{url, source, title?, lastmod?}]. New URLs are inserted (returned as
-- `new`), known ones get last_seen_at = now(); a URL not seen for 10 days
-- is marked removed. Several calls per run are fine (chunks).
CREATE OR REPLACE FUNCTION seo_ingest_competitor_pages(p_competitor_id VARCHAR, p_pages JSONB) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_new JSONB;
  v_seen INTEGER;
  v_removed INTEGER;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM seo_competitors WHERE id = p_competitor_id) THEN
    RAISE EXCEPTION 'competitor not found' USING ERRCODE = 'P0002';
  END IF;

  WITH incoming AS (
    SELECT DISTINCT ON (p->>'url') p->>'url' AS url,
           coalesce(nullif(p->>'source', ''), 'sitemap') AS source,
           nullif(left(p->>'title', 500), '') AS title,
           CASE WHEN p->>'lastmod' ~ '^\d{4}-\d{2}-\d{2}' THEN (p->>'lastmod')::timestamptz END AS lastmod
      FROM jsonb_array_elements(coalesce(p_pages, '[]'::jsonb)) p
     WHERE p->>'url' ~ '^https?://'
  ), ins AS (
    INSERT INTO competitor_pages (competitor_id, url, source, title, lastmod)
    SELECT p_competitor_id, url, source, title, lastmod FROM incoming
    ON CONFLICT (competitor_id, url) DO NOTHING
    RETURNING url, title, lastmod
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('url', url, 'title', title, 'lastmod', lastmod)), '[]'::jsonb) INTO v_new FROM ins;

  UPDATE competitor_pages c
     SET last_seen_at = now(), removed_at = NULL,
         lastmod = coalesce(i.lastmod, c.lastmod), title = coalesce(i.title, c.title)
    FROM (SELECT p->>'url' AS url, nullif(left(p->>'title', 500), '') AS title,
                 CASE WHEN p->>'lastmod' ~ '^\d{4}-\d{2}-\d{2}' THEN (p->>'lastmod')::timestamptz END AS lastmod
            FROM jsonb_array_elements(coalesce(p_pages, '[]'::jsonb)) p) i
   WHERE c.competitor_id = p_competitor_id AND c.url = i.url;
  GET DIAGNOSTICS v_seen = ROW_COUNT;

  UPDATE competitor_pages SET removed_at = now()
   WHERE competitor_id = p_competitor_id AND removed_at IS NULL AND last_seen_at < now() - interval '10 days';
  GET DIAGNOSTICS v_removed = ROW_COUNT;

  UPDATE seo_competitors SET last_checked_at = now(), last_error = NULL, updated_at = now() WHERE id = p_competitor_id;
  RETURN jsonb_build_object('new', v_new, 'seen', v_seen, 'removed', v_removed);
END;
$$;

REVOKE ALL ON FUNCTION seo_ingest_competitor_pages(VARCHAR, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION seo_ingest_competitor_pages(VARCHAR, JSONB) TO service_role;
REVOKE ALL ON FUNCTION seo_gsc_totals(DATE, DATE) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION seo_refresh_keyword_positions() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION seo_gsc_totals(DATE, DATE) TO service_role;
GRANT EXECUTE ON FUNCTION seo_refresh_keyword_positions() TO service_role;

REVOKE ALL ON FUNCTION seo_activate_seed(VARCHAR, JSONB, JSONB, VARCHAR) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION seo_apply_change(VARCHAR, JSONB, JSONB, VARCHAR) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION seo_rollback_change(VARCHAR, VARCHAR) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION seo_publish_post(VARCHAR, VARCHAR) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION seo_activate_seed(VARCHAR, JSONB, JSONB, VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION seo_apply_change(VARCHAR, JSONB, JSONB, VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION seo_rollback_change(VARCHAR, VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION seo_publish_post(VARCHAR, VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION seo_schema_version() TO service_role;

-- ── 9. Seed version 1 ────────────────────────────────────────────────────────
-- A copy of docs/seo-agent-seed.md as of 26 Dec 2026. status 'active' with
-- synced_at NULL: the first read through the app (GET /api/admin/seo/seed
-- or /admin/seo/research) parses it and syncs competitors and keywords.
INSERT INTO seo_seeds (version, content, status, source, note, activated_at)
SELECT 1, $seed$# SEO agent seed (Agent 2)

Source: competitor and keyword research, 26 Dec 2026. The agent reads this file on every run as its starting knowledge. Keep it updated as the agent learns (it proposes edits via Approvals, type rule_change).

## Goal

Grow organic signups from two audiences:
- Brands: AI and SaaS companies looking for tech creators to sponsor.
- Creators: tech creators (YouTube, LinkedIn, X, TikTok, Instagram) looking for sponsors.

Countries: USA, UK, Canada, India, Pakistan, Australia, Germany, Netherlands, Singapore. Priority for SERP checks: US, UK, India, Pakistan.

Our edge: first-party data from our own marketplace and managed deals (real rates, real creators, real sponsor activity). Competitors mostly publish estimates. Never publish numbers we do not have.

## Competitors to track (twice a week: sitemap/RSS diff)

| Competitor | Domain | Why we track it |
|---|---|---|
| Sponsorship.so | sponsorship.so | Programmatic "top technology YouTubers" data pages, same intent as us |
| Passionfroot | passionfroot.me | Closest business model (B2B creator marketplace) |
| ThoughtLeaders | thoughtleaders.io | YouTube/podcast sponsorship network, strong on creator side |
| Cloutfind | cloutfind.com | Programmatic /niches/{niche} pages with live counts |
| CollabPals | collabpals.com | Programmatic /hire/{niche} pages |
| DevSponsors | devsponsors.com | Developer/tech creator directory with prices |
| TechInfluencerMarketing.com | techinfluencermarketing.com | Data-led content (AI companies sponsoring YouTubers) |
| Modash | modash.io | Owns the "influencer pricing calculator" results |
| Favikon | favikon.com | Owns the LinkedIn / B2B creator angle |

Also watch (monthly): YouTube Creator Partnerships (Google's own tool, formerly BrandConnect), agency listicles (Clickstrike, Influexify, GrowthMatrix, launchvideo), rate sites (ytcalculators, SponsorBloom, OutlierKit).

## Keyword clusters (starting universe; volumes unverified, checked by Faizan in the twice-monthly research)

Brand side:
- find tech YouTubers to sponsor / sponsor AI YouTubers / hire developer influencers -> niche landing pages with real creators
- top AI YouTubers in {country} / tech influencers in {country} -> country x niche pages (only with enough real creators)
- how much does it cost to sponsor a tech YouTuber / LinkedIn influencer post price -> brand cost guide + calculator
- B2B SaaS influencer marketing / developer influencer marketing / AI influencer marketing -> pillar guides
- Passionfroot alternatives / YouTube Creator Partnerships vs marketplace / Modash alternatives for B2B -> honest comparison pages
- which AI companies sponsor YouTubers / brands that sponsor tech creators -> brand data pages
- influencer brief template SaaS / creator contract template / UTM tracking for creator campaigns -> templates

Creator side:
- how to get sponsors for YouTube channel / sponsorships for small tech channels -> guide + "brands hiring on Infoishai"
- tech YouTuber sponsorship rates / how much should tech creators charge / LinkedIn creator rates -> rate guide + calculator
- brands that sponsor tech YouTubers / {brand} YouTube sponsorship -> brand pages
- tech creator media kit template / sponsorship email template -> templates
- YouTube Creator Partnerships eligibility -> explainer
- how to get brand deals in Pakistan / India as a tech creator / receiving payments from US brands -> country creator guides

Avoid head terms like "influencer marketing platform". Watch for "2027" year-stamped queries from January.

## Data sources (allowed)

- Google Search Console API (our rankings, CTR, pages). Free.
- GA4 Data API (landing pages, signups by brand vs creator). Free.
- Google Trending Now RSS (filter for AI/tech). Free.
- Competitor public sitemaps and RSS (respect robots.txt).
- Anthropic web search: max 20 searches/month, only to check a competitor page the sitemap diff flagged.
- Competitor and keyword research: supplied by Faizan twice a month as a new version of this seed.

Never: scrape Google Search results, use pytrends or unofficial Trends scraping, use the Google Custom Search JSON API, use DataForSEO or SerpApi.

## Change tiers

- Tier 0, automatic: data pulls, rank tracking, competitor diffs, reports, draft briefs.
- Tier 1, one-click approve: title/meta rewrites (high impressions, low CTR), internal links between existing pages, FAQ additions from existing facts. (Broken link fixes are Tier 2 for now, since links live in page code.) Max 5 per week. Don't touch the same page again for 28 days.
- Tier 2, human edit + approve: broken link fixes, new blog posts, post refreshes, new landing or programmatic pages, schema changes. Max 2-3 new indexable pages per week.
- Tier 3, never automatic: robots.txt, canonicals, redirects, slugs, noindex, deleting pages, pricing or fee claims.
- Tier 4, escalate to Faizan as a task: backlinks, guest posts, PR/data stories, partnerships, creator interviews and case studies, product features (rate calculator, public profiles), recruiting creators for thin pages.

## Content rules

- Google allows AI-assisted content but bans scaled content made to manipulate rankings. Every AI draft is fact-checked by a human before publishing.
- No page per query variant. One strong page per intent.
- Programmatic pages (country x niche, brand pages) only with at least 10 real, verified creator profiles or real data. Otherwise don't create the page; propose a Tier 4 task to recruit creators.
- No invented stats, testimonials, logos or results. Only first-party numbers Faizan has confirmed.
- Pricing copy: self-serve marketplace is free for brands and creators; managed campaigns: brands pay a 10% fee ($100 minimum) and creators pay 10% of their fee. Never say "no platform fees" without this distinction. Never mention escrow or Stripe payouts.
- Plain English, short sentences, no em dashes, avoid the banned-words list in docs/playbook.md. We don't do newsletter placements.

## Measurement

For every applied change, compare GSC clicks, CTR and position for the page over the 28 days before and after. Report wins and losses monthly. Down-weight proposal types that keep failing.

## First 30-day priorities

1. Fix pricing copy: make "free marketplace" vs "10% on managed deals" clear everywhere.
2. Tech creator rate calculator (YouTube, LinkedIn, X), using our own deal data where possible. Dev task.
3. "Brands that sponsor AI/tech creators" pages.
4. Country x niche creator pages only where we have enough creators; recruit for the rest.
5. Comparison pages: Infoishai vs Passionfroot, vs YouTube Creator Partnerships, vs Modash.
6. Refresh our two posts that already rank (SaaS influencer platforms, tech creator rates) with 2027 data in January.
$seed$, 'active', 'repo', 'Loaded from docs/seo-agent-seed.md', now()
WHERE NOT EXISTS (SELECT 1 FROM seo_seeds);
