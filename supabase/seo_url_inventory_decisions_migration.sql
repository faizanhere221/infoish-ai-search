-- SEO step 4 follow-up: merge / redirect decisions and no profile pages in
-- the URL inventory. Run after seo_url_inventory_migration.sql (any version
-- of it); safe to run more than once. seo_schema_version() is unchanged.
--
-- Why: seo_url_inventory_migration.sql was edited after it had already run
-- on production (decision columns, the profile-page rule). Its
-- CREATE TABLE IF NOT EXISTS then skipped the table, so production lacked
-- decision / target_path / decided_at / decided_by and every inventory
-- request failed with "column does not exist" (42703). This file adds what
-- that edit added, each step only when it is missing.

ALTER TABLE seo_url_inventory ADD COLUMN IF NOT EXISTS decision VARCHAR(10);
ALTER TABLE seo_url_inventory ADD COLUMN IF NOT EXISTS target_path TEXT;
ALTER TABLE seo_url_inventory ADD COLUMN IF NOT EXISTS decided_at TIMESTAMPTZ;
ALTER TABLE seo_url_inventory ADD COLUMN IF NOT EXISTS decided_by VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL;

-- Creator profiles and campaign pages are never in the inventory (only in
-- the technical scan). Rows like that, if any, go first.
DELETE FROM seo_url_inventory WHERE path ~ '^/(creators|campaigns)/.';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'seo_url_inventory_decision_check') THEN
    ALTER TABLE seo_url_inventory ADD CONSTRAINT seo_url_inventory_decision_check
      CHECK (decision IS NULL OR decision IN ('approved', 'declined'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'seo_url_inventory_target_not_self') THEN
    ALTER TABLE seo_url_inventory ADD CONSTRAINT seo_url_inventory_target_not_self
      CHECK (target_path IS NULL OR target_path <> path);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'seo_url_inventory_approved_target') THEN
    ALTER TABLE seo_url_inventory ADD CONSTRAINT seo_url_inventory_approved_target
      CHECK (decision IS DISTINCT FROM 'approved' OR target_path IS NOT NULL OR status NOT IN ('merge', 'redirect_proposed'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'seo_url_inventory_no_profiles') THEN
    ALTER TABLE seo_url_inventory ADD CONSTRAINT seo_url_inventory_no_profiles
      CHECK (path !~ '^/(creators|campaigns)/.');
  END IF;
END $$;
