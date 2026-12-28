-- Seed: block six creators from campaigns. Run AFTER
-- outreach_creator_block_migration.sql (schema 24). You run this yourself.
--
-- Step 1: run only the PREVIEW query below (select it and press Run).
--   It matches by normalised channel URL (outreach_creators.profile_url_norm)
--   and writes nothing. Check: 6 rows, the right names, already_blocked false.
--
-- Step 2: run the whole file in ONE SQL Editor run, with the two SET lines
--   filled in. Without them it stops before writing. It blocks each match
--   through outreach_creator_block() (same checks as the admin button) and
--   skips any creator already blocked, so a second run changes nothing.
--
-- Undo one: the Unblock button on the lead, or
--   SELECT outreach_creator_unblock('C-xxxx', '<your user id>', 'seed undo');

-- ===== PREVIEW (writes nothing) =====
WITH wanted(url_norm, reason) AS (VALUES
  ('youtube.com/@joinaititan',   'paid_engagement'),
  ('youtube.com/@joinaiunboxed', 'paid_engagement'),
  ('youtube.com/@joinaimatrix',  'paid_engagement'),
  ('youtube.com/@joinaicaptain', 'paid_engagement'),
  ('youtube.com/@jointheaigirl', 'paid_engagement'),
  ('youtube.com/@aiwithselin',   'not_real_presenter')
)
SELECT w.url_norm, w.reason, c.lead_id, c.name, c.profile_url, c.status,
       c.deleted_at IS NOT NULL AS deleted,
       CASE WHEN c.lead_id IS NULL THEN NULL
            ELSE outreach_creator_blocked(c.lead_id, c.profile_url_norm) END AS already_blocked
FROM wanted w
LEFT JOIN outreach_creators c ON c.profile_url_norm = w.url_norm
ORDER BY w.reason, w.url_norm;

-- ===== WRITE (needs both SET lines in the same run) =====
-- SET outreach.confirm_block_seed = 'BLOCK';
-- SET outreach.block_seed_admin_email = '<your admin email>';

DO $$
DECLARE
  v_admin TEXT;
  v_email TEXT := nullif(btrim(current_setting('outreach.block_seed_admin_email', true)), '');
  v_today DATE := (now() AT TIME ZONE 'Asia/Karachi')::date;
  r RECORD;
  v_done INTEGER := 0;
  v_skip INTEGER := 0;
  v_missing TEXT[] := '{}';
BEGIN
  IF coalesce(current_setting('outreach.confirm_block_seed', true), '') <> 'BLOCK' THEN
    RAISE NOTICE 'Preview only. To write, add SET outreach.confirm_block_seed = ''BLOCK''; and SET outreach.block_seed_admin_email in the same run.';
    RETURN;
  END IF;
  IF outreach_schema_version() < 24 THEN
    RAISE EXCEPTION 'Run outreach_creator_block_migration.sql first (schema 24).';
  END IF;
  SELECT id INTO v_admin FROM users
   WHERE lower(email) = lower(v_email) AND role IN ('admin', 'super_admin')
     AND is_active AND deleted_at IS NULL;
  IF v_admin IS NULL THEN
    RAISE EXCEPTION 'outreach.block_seed_admin_email must be an active admin or super admin account.';
  END IF;

  FOR r IN
    WITH wanted(url_norm, reason) AS (VALUES
      ('youtube.com/@joinaititan',   'paid_engagement'),
      ('youtube.com/@joinaiunboxed', 'paid_engagement'),
      ('youtube.com/@joinaimatrix',  'paid_engagement'),
      ('youtube.com/@joinaicaptain', 'paid_engagement'),
      ('youtube.com/@jointheaigirl', 'paid_engagement'),
      ('youtube.com/@aiwithselin',   'not_real_presenter')
    )
    SELECT w.url_norm, w.reason, c.lead_id, c.profile_url_norm
    FROM wanted w LEFT JOIN outreach_creators c ON c.profile_url_norm = w.url_norm
  LOOP
    IF r.lead_id IS NULL THEN
      v_missing := v_missing || r.url_norm;
    ELSIF outreach_creator_blocked(r.lead_id, r.profile_url_norm) THEN
      v_skip := v_skip + 1;
    ELSE
      PERFORM outreach_creator_block(r.lead_id, v_admin, r.reason, 'Seed: blocked list of 2026-12-28', v_today);
      v_done := v_done + 1;
    END IF;
  END LOOP;

  RAISE NOTICE 'Blocked % creators, % already blocked, no match for: %', v_done, v_skip,
    CASE WHEN cardinality(v_missing) = 0 THEN 'none' ELSE array_to_string(v_missing, ', ') END;
END;
$$;

-- ===== CHECK after the write =====
-- SELECT b.lead_id, c.name, b.reason, b.blocked_on, b.created_at
-- FROM creator_blocks b LEFT JOIN outreach_creators c USING (lead_id)
-- WHERE b.unblocked_at IS NULL ORDER BY b.created_at;
