import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { loadSiteNotes, saveSiteNotes, SITE_NOTES_MAX } from '@/lib/seo/measure-server'
import { getSeoCaller, seoForbidden, seoUnauthorized } from '@/lib/seo/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const addSchema = z.object({
  from: day,
  to: day,
  note: z.string().trim().min(3).max(300),
}).strict().refine((v) => v.from <= v.to, { message: 'The end date is before the start date', path: ['to'] })

// /api/admin/seo/site-notes (admins): dated notes for the measurement
// (a release, an outage, a campaign, a tracking break). A change whose
// 28-day windows overlap a note is measured "inconclusive" unless the
// effect is large and consistent (measureVerdict()). Kept in
// outreach_settings.seo_site_notes, at most 200.
//   GET                      the notes, newest first
//   POST {from, to, note}    add one
//   DELETE ?id=              remove one
export async function GET(request: NextRequest) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!caller.isAdmin) {return seoForbidden()}
  try {
    const notes = await loadSiteNotes(createServerSupabase())
    return NextResponse.json({ notes: notes.slice().sort((a, b) => b.from.localeCompare(a.from)) })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/seo/site-notes' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!caller.isAdmin) {return seoForbidden()}
  try {
    const parsed = addSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const supabase = createServerSupabase()
    const notes = await loadSiteNotes(supabase)
    if (notes.length >= SITE_NOTES_MAX) {return NextResponse.json({ error: `At most ${SITE_NOTES_MAX} notes: remove an old one first` }, { status: 409 })}
    const note = { id: crypto.randomUUID(), ...parsed.data, by: caller.userId, at: new Date().toISOString() }
    await saveSiteNotes(supabase, [...notes, note], caller.userId)
    return NextResponse.json({ message: 'Note added', note }, { status: 201 })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/seo/site-notes' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!caller.isAdmin) {return seoForbidden()}
  try {
    const id = (request.nextUrl.searchParams.get('id') ?? '').slice(0, 64)
    const supabase = createServerSupabase()
    const notes = await loadSiteNotes(supabase)
    const left = notes.filter((n) => n.id !== id)
    if (left.length === notes.length) {return NextResponse.json({ error: 'Note not found' }, { status: 404 })}
    await saveSiteNotes(supabase, left, caller.userId)
    return NextResponse.json({ message: 'Note removed' })
  } catch (err) {
    captureError(err, { route: 'DELETE /api/admin/seo/site-notes' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
