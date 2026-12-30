-- Outreach: brief budget basis and the deal fee minimum in other currencies
-- (schema 28). Run after supabase/outreach_briefs_migration.sql (schema 27).
--
-- brand_briefs.budget_basis:
--   per_creator (default): budget_max is the most one creator costs. A
--     creator whose single rate plus Infoishai's 10% is above it is left out;
--     the shortlist is not cut to a total across rows.
--   total: budget_max is the whole deal (creator fees plus Infoishai's fee),
--     the rows are taken in order while the total stays within it.
-- The rules live in src/lib/outreach/shortlist.ts (rankCandidates(),
-- pickShortlist(), shortlistTotals()); nothing in SQL reads the column.
--
-- The managed-deal fee minimum outside USD is the setting
-- outreach_settings.managed_fee_minimums = {"GBP": 80, "EUR": 90, ...}
-- (super admins on the Team page; no row = the defaults GBP 80, EUR 90).
-- USD stays fixed at $100 (Terms, "Managed Deals"). A key in
-- outreach_settings needs no migration; this file seeds the defaults so
-- they show as saved. Idempotent.

DO $$
BEGIN
  IF outreach_schema_version() < 27 THEN
    RAISE EXCEPTION 'Run supabase/outreach_briefs_migration.sql first (schema 27), then this file.';
  END IF;
END $$;

ALTER TABLE brand_briefs ADD COLUMN IF NOT EXISTS budget_basis TEXT NOT NULL DEFAULT 'per_creator';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'brand_briefs_budget_basis_check') THEN
    ALTER TABLE brand_briefs ADD CONSTRAINT brand_briefs_budget_basis_check CHECK (budget_basis IN ('per_creator', 'total'));
  END IF;
END $$;

INSERT INTO outreach_settings (key, value, updated_at)
VALUES ('managed_fee_minimums', '{"GBP": 80, "EUR": 90}'::jsonb, now())
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION outreach_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $fn$ SELECT 28 $fn$;

REVOKE ALL ON FUNCTION outreach_schema_version() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION outreach_schema_version() TO service_role;

NOTIFY pgrst, 'reload schema';
