// Which briefing a run sends: the 21:00 PKT main run or the 21:15 PKT check
// (Railway cron 0,15 16 * * * UTC). Pure, tested by briefing:check.
//
// Before the handover (a super admin's button on /admin/outreach/cuto):
//   21:00 sends the full briefing; 21:15 sends it only when 21:00 did not.
// After it, Cuto sends the briefing and this agent sends alerts plus the
// fallback: at 21:15, no good Cuto fetch of today's briefing = the full
// briefing by email, marked as the fallback. The fallback stays for good.

import type { BriefingFacts } from './types.ts'

export type BriefingSlot = 'main' | 'fallback'

export interface SlotDecision { send: boolean; fallback: boolean; reason: string }

/** 16:10 UTC (21:10 PKT) or later in the 16:00 UTC hour is the 21:15 check; anything else is the main run. */
export function slotFromClock(now: Date): BriefingSlot {
  return now.getUTCHours() === 16 && now.getUTCMinutes() >= 10 ? 'fallback' : 'main'
}

export function decideBriefing(slot: BriefingSlot, cuto: BriefingFacts['cuto']): SlotDecision {
  if (slot === 'main') {
    if (cuto?.handover_on) {return { send: false, fallback: false, reason: 'Cuto sends the briefing; the 21:15 check sends the fallback when needed' }}
    return { send: true, fallback: false, reason: 'Daily briefing' }
  }
  // 21:15. Without the Cuto facts we can't tell what was sent: the 21:00 run
  // already sent (or reported its error), so don't send a second email.
  if (!cuto) {return { send: false, fallback: false, reason: 'Cuto facts missing: nothing more to send at 21:15' }}
  if (cuto.briefing_sent_today) {return { send: false, fallback: false, reason: 'The briefing was already sent today' }}
  if (!cuto.handover_on) {return { send: true, fallback: false, reason: 'The 21:00 briefing was not sent: sending it now' }}
  if (cuto.fetch_today?.ok) {return { send: false, fallback: false, reason: `Cuto fetched today's briefing at ${cuto.fetch_today.at}` }}
  return {
    send: true, fallback: true,
    reason: cuto.fetch_today ? "Cuto's fetch of today's briefing failed: sending the fallback" : "Cuto has not fetched today's briefing by 21:15 PKT: sending the fallback",
  }
}

export const FALLBACK_NOTE = "Fallback: Cuto did not fetch today's briefing by 21:15 PKT, or its fetch failed. This is the full backend briefing."

export function fallbackSubject(subject: string): string {
  return subject.replace(/^\[Infoishai\] Briefing/, '[Infoishai] Fallback briefing')
}
