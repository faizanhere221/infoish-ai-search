// How big each structured-output schema is, as sent to the API
// (zodOutputFormat, the same helper lib/claude.ts uses). The API compiles
// each schema to a grammar and refuses one that is too large ("The compiled
// grammar is too large"). The limit is not published, so SCHEMA_LIMITS are
// set just above today's working schemas; outreach:schema-check asks the API.
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import type { z } from 'zod'
import { classifySchema, draftSchema, extractSchema, lessonSchema, vettingSchema } from './schemas.ts'

export const AGENT5_SCHEMAS: Record<string, z.ZodType> = { classifySchema, extractSchema, vettingSchema, draftSchema, lessonSchema }

export interface SchemaSize { chars: number; nullable: number; anyOf: number; enums: number }

export function schemaSize(schema: z.ZodType): SchemaSize {
  const f = zodOutputFormat(schema as never) as { schema?: unknown }
  const j = JSON.stringify(f.schema ?? f)
  const count = (re: RegExp) => (j.match(re) ?? []).length
  return { chars: j.length, nullable: count(/"null"/g), anyOf: count(/"anyOf"/g), enums: count(/"enum"/g) }
}

// extractSchema with the vetting block (28 Dec 2026): 17 nullable, 10 anyOf,
// and every call failed. Split (1 Jan 2027) the largest is extractSchema at
// 13 nullable, 6 anyOf, 7 enums, 3,948 chars, which the API accepts.
export const SCHEMA_LIMITS: SchemaSize = { chars: 6000, nullable: 14, anyOf: 7, enums: 10 }

export function schemaProblems(name: string, s: SchemaSize, limits: SchemaSize = SCHEMA_LIMITS): string[] {
  return (Object.keys(limits) as (keyof SchemaSize)[])
    .filter((k) => s[k] > limits[k])
    .map((k) => `${name}: ${k} ${s[k]} over the limit ${limits[k]}`)
}
