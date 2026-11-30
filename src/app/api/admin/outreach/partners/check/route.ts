import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { NEEDS_PARTNERS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, unauthorized } from '@/lib/outreach/server'
import { partnerKeyCheck } from '@/lib/outreach/partners-server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const schema = z.object({
  email: z.string().max(255).optional(),
  linkedin: z.string().max(2000).optional(),
  website: z.string().max(2000).optional(),
  exclude: z.string().max(255).optional(),
})

// GET ?email=&linkedin=&website=&exclude=P-0001: live duplicate and DNC
// check for the partner form (any lead, contact or partner holding a key).
export async function GET(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}

  try {
    const parsed = schema.safeParse(Object.fromEntries(request.nextUrl.searchParams))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).partners) {return NextResponse.json(NEEDS_PARTNERS_MIGRATION, { status: 409 })}
    const result = await partnerKeyCheck(supabase, parsed.data, parsed.data.exclude ?? null)
    return NextResponse.json(result)
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/partners/check' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
