import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { countryCode } from '@/lib/outreach/database'
import { passOwner, validatePass } from '@/lib/outreach/discovery'
import { karachiToday, leadKeys, previouslyLabel } from '@/lib/outreach/rules'
import { NEEDS_DISCOVERY_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { findDuplicates, getOutreachCaller, loadAssignDefaults, mapDbError, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const bodySchema = z.object({ check: z.record(z.string(), z.unknown()) })

// POST /api/admin/outreach/discovery/candidates/[id]/pass (staff, with the
// candidate claimed): { check: { presenter_real: true, fake_engagement: false,
// niche_fit: true, last_upload_on, noted_video_url, noted_video_title,
// first_name?, name?, country?, email?, email_found_on?, email_found_url?,
// note?, sightings?: [...] } }. Makes the Found creator lead (list
// creators_cuto), owned by the person who checked it, or by the big creator
// owner (Team page) for a big creator; records the sightings seen on the
// page. Answers { lead_id, sightings }.
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (caller.isAgent) {return NextResponse.json({ error: 'People check candidates' }, { status: 403 })}
  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Send the check' }, { status: 400 })}
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).discovery) {return NextResponse.json(NEEDS_DISCOVERY_MIGRATION, { status: 409 })}
    const { data: cand, error: cErr } = await supabase.from('discovery_candidates')
      .select('id, kind, status, platform, channel_url, big_creator, claimed_by, claim_expires_at').eq('id', params.id).maybeSingle()
    if (cErr) {throw cErr}
    if (!cand || cand.kind !== 'creator') {return NextResponse.json({ error: 'Candidate not found' }, { status: 404 })}
    if (cand.status !== 'pending_check') {return NextResponse.json({ error: 'This candidate was already checked. Reload the queue.', code: 'outreach_discovery_closed' }, { status: 409 })}

    const { values, errors } = validatePass(parsed.data.check, cand.platform as string, karachiToday())
    if (!values) {
      const bad = Object.keys(errors)
      return NextResponse.json({ error: errors[bad[0]], fields: Object.fromEntries(bad.map((k) => [k, [errors[k]]])) }, { status: 400 })
    }
    const owner = passOwner(cand.big_creator as boolean, caller.userId, (await loadAssignDefaults(supabase)).big_creator)
    if (owner.error) {return NextResponse.json({ error: owner.error, code: 'discovery_big_creator_owner' }, { status: 409 })}

    // The same duplicate answer as adding a lead by hand ("Already used by C-0123").
    const keys = leadKeys('creator', { profile_url: cand.channel_url, email: values.email })
    const dupes = await findDuplicates(supabase, keys)
    if (dupes.size > 0) {
      const list = [...dupes.values()]
      return NextResponse.json({ error: list.map(previouslyLabel).find(Boolean) ?? 'This channel or email is already in the CRM. Fail it as a duplicate.', duplicates: list, code: 'outreach_duplicate' }, { status: 409 })
    }

    const { data, error } = await supabase.rpc('outreach_discovery_pass', {
      p_id: params.id, p_user_id: caller.userId, p_owner: owner.owner,
      p: { ...values, country: values.country ? countryCode(values.country) ?? values.country : null },
    })
    if (error) {
      const mapped = mapDbError(error)
      if (mapped) {return NextResponse.json({ error: mapped.message, code: mapped.code }, { status: mapped.status })}
      throw error
    }
    const out = data as { lead_id: string; owner_user_id: string | null; sightings: { ok: boolean }[] }
    const bad = out.sightings.filter((s) => !s.ok).length
    return NextResponse.json({
      message: `Passed: ${out.lead_id} is a Found creator lead${owner.owner === caller.userId ? ' owned by you' : ' for the big creator owner'}.${bad ? ` ${bad} sighting${bad === 1 ? '' : 's'} not saved (see sightings).` : ''}`,
      lead_id: out.lead_id, owner_user_id: out.owner_user_id, sightings: out.sightings,
    })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/discovery/candidates/[id]/pass' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
