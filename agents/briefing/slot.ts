// Which briefing a run sends: the 21:00 PKT main run or the 21:15 PKT check
// (Railway cron 0,15 16 * * * UTC). Pure, tested by briefing:check.
//
// Before the handover (a super admin's button on /admin/outreach/cuto):
//   21:00 sends the full briefing; 21:15 sends it only when 21:00 did not.
// After it, Cuto sends the briefing and this agent sends alerts plus the
// fallback: at 21:15 the full briefing goes by email, marked as the
// fallback, unless Cuto confirmed delivery (its report for today, linked to
// a good, fresh fetch of today's packet, delivered by 21:15). A fetch alone
// never counts. A duplicate briefing is fine; a silent failure is not. The
// fallback stays for good.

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
  // 21:15. Without the Cuto facts we can't tell whether Cuto delivered:
  // send. A duplicate is better than a silent failure.
  if (!cuto) {return { send: true, fallback: true, reason: 'Could not read the Cuto delivery state: sending the fallback' }}
  if (cuto.briefing_sent_today) {return { send: false, fallback: false, reason: 'The backend already sent the briefing today' }}
  if (!cuto.handover_on) {return { send: true, fallback: false, reason: 'The 21:00 briefing was not sent: sending it now' }}
  if (cuto.delivery.confirmed) {return { send: false, fallback: false, reason: `Cuto confirmed delivery: ${cuto.delivery.detail}` }}
  return { send: true, fallback: true, reason: `Cuto delivery not confirmed (${cuto.delivery.status}: ${cuto.delivery.detail}): sending the fallback` }
}

export const FALLBACK_NOTE = "Fallback: Cuto has not confirmed delivery of today's briefing by 21:15 PKT. This is the full backend briefing; if Cuto's arrived too, this one is a duplicate."

export function fallbackSubject(subject: string): string {
  return subject.replace(/^\[Infoishai\] Briefing/, '[Infoishai] Fallback briefing')
}
