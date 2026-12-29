import { z } from 'zod'

// Structured answers from the model (Messages API structured output).

// Field order matters: the model picks its angle, opening and facts before
// it writes the text.
export const draftSchema = z.object({
  angle: z.string().describe('One line: the single idea of this post. Different from every post in used_this_week'),
  opening_idea: z.string().describe('What the first sentence says, in a few words'),
  fact_refs: z.array(z.string()).describe('Ids of the facts the post uses, picked before writing, e.g. note:lessons, advice:general'),
  text: z.string().describe('The post, plain text, ready to paste into LinkedIn'),
  notes: z.string().describe('One or two lines for the reviewer: what you left out and why. Empty when nothing.'),
})
export type DraftAnswer = z.infer<typeof draftSchema>

export const factCheckSchema = z.object({
  unsupported: z.array(z.object({
    claim: z.string().describe('The words in the post'),
    why: z.string().describe('Why no fact supports it'),
  })).describe('Every claim the facts do not support. Empty when the post is fine.'),
  repeats_earlier: z.array(z.object({
    slot: z.string().describe('The earlier post\'s slot'),
    why: z.string().describe('The idea both first sentences share'),
  })).describe('Earlier posts whose main idea the first sentence repeats. Empty when none.'),
})
export type FactCheckAnswer = z.infer<typeof factCheckSchema>
