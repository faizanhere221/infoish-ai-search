-- Outreach: the company name in an email (schema stays 30).
--
-- Run after outreach_creator_followup_migration.sql.
--
-- brand_fit_checks.site_name: the brand's own name read from its homepage
-- during the fit check (og:site_name, else the part of the <title> that
-- matches the domain; src/lib/outreach/sending.ts siteNameFrom()). An empty
-- string = the page was read and had no usable name. Apollo-list brands
-- (company names built from the domain) get their email name from it; with
-- none the email waits as "needs name check". A name a person sets goes in
-- outreach_brands.extra.email_name through outreach_edit_lead() (logged).
-- No function changes.

ALTER TABLE brand_fit_checks ADD COLUMN IF NOT EXISTS site_name VARCHAR(120);

CREATE INDEX IF NOT EXISTS brand_fit_checks_site_name_idx
  ON brand_fit_checks (lead_id, created_at DESC) WHERE site_name IS NOT NULL;
