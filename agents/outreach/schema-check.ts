// npm run outreach:schema-check: sends each Agent 5 structured-output schema
// to the API once, with a one-line prompt and no media. Only the API
// compiles the grammar, so run this after changing a schema in schemas.ts
// (outreach:check only measures them). About $0.01 a run, off the cost
// ledger. Prints ok / FAILED per schema, exit 1 on any failure. Needs
// ANTHROPIC_API_KEY (agents/.env.local).
import { Claude, type Task } from '../lib/claude.ts'
import { loadOutreachConfig } from '../lib/config.ts'
import { loadEnv, requireEnv } from '../lib/env.ts'
import { AGENT5_SCHEMAS, schemaSize } from './schema-size.ts'

loadEnv()
const config = loadOutreachConfig()
const TASK: Record<string, Task> = { classifySchema: 'classify', extractSchema: 'extract', vettingSchema: 'extract', draftSchema: 'draft', lessonSchema: 'draft' }
const claude = new Claude(config, 'Schema check. Answer with empty values.', requireEnv('ANTHROPIC_API_KEY'), null)

let failed = 0
for (const [name, schema] of Object.entries(AGENT5_SCHEMAS)) {
  const size = schemaSize(schema)
  try {
    await claude.run(TASK[name] ?? 'extract', schema, 'There is no message. Fill every field with an empty, null, false or zero value.')
    console.log(`ok      ${name} (${size.nullable} nullable, ${size.anyOf} anyOf, ${size.chars} chars)`)
  } catch (err) {
    failed++
    console.log(`FAILED  ${name}: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`)
  }
}
console.log(`\ncost about $${claude.cost().toFixed(4)}`)
process.exit(failed ? 1 : 0)
