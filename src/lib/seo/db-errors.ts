// Database errors that mean a migration is missing or only partly applied
// (a table or column the code expects is not there). Pure, no imports:
// scripts/seo-check.mjs tests it.
//
//   42P01   undefined_table
//   42703   undefined_column
//   42883   undefined_function
//   PGRST202 / PGRST204 / PGRST205   PostgREST: function / column / table not in its schema cache

const MISSING_CODES = new Set(['42P01', '42703', '42883', 'PGRST202', 'PGRST204', 'PGRST205'])

export function isMissingSchemaError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code
  return typeof code === 'string' && MISSING_CODES.has(code)
}

/**
 * The JSON answer for a missing table / column: 409 with the migration to
 * run, instead of a bare 500. null for any other error. Names the files,
 * never the database message.
 */
export function missingSchemaBody(err: unknown, files: string[]): { error: string; code: 'seo_migration_needed' } | null {
  if (!isMissingSchemaError(err)) {return null}
  return {
    error: `The database is missing part of an SEO migration. Run ${files.map((f) => `supabase/${f}`).join(', then ')} in the Supabase SQL Editor (safe to run again).`,
    code: 'seo_migration_needed',
  }
}
