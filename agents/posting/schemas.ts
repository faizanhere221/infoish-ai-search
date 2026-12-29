import { z } from 'zod'

// Structured answers from the model (Messages API structured output).

export const draftSchema = z.object({
  text: z.string().describe('The post, plain text, ready to paste into LinkedIn'),
  fact_refs: z.array(z.string()).describe('Ids of the facts the post uses, e.g. count:creators, note:lessons'),
  notes: z.string().describe('One or two lines for the reviewer: what you left out and why. Empty when nothing.'),
})
export type DraftAnswer = z.infer<typeof draftSchema>

export const factCheckSchema = z.object({
  unsupported: z.array(z.object({
    claim: z.string().describe('The words in the post'),
    why: z.string().describe('Why no fact supports it'),
  })).describe('Every claim the facts do not support. Empty when the post is fine.'),
})
export type FactCheckAnswer = z.infer<typeof factCheckSchema>
