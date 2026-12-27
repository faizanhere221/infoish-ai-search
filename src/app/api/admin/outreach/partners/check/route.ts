import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { NEEDS_PARTNERS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, leadAccess, unauthorized } from '@/lib/outreach/server'
import { partnerAccess, partnerKeyCheck, partnerLinkedLeadIds } from '@/lib/outreach/partners-server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const schema = z.object({
  email: z.string().max(255).optional(),
  linkedin: z.string().max(2000).optional(),
  website: z.string().max(2000).optional(),
  exclude: z.string().max(255).optional(),
  introduced_by: z.string().regex(/^C-\d+$/).optional(),
})

// GET ?email=&linkedin=&website=&exclude=P-0001&introduced_by=C-0123: live
// duplicate and DNC check for the partner form (any lead, contact or partner
// holding a key). From schema 22 the email of the "Introduced by" creator, or
// of a creator the partner (exclude) is linked to, comes back in `shared`
// instead: saving keeps it and links that creator.
export async function GET(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}

  try {
    const parsed = schema.safeParse(Object.fromEntries(request.nextUrl.searchParams))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const supabase = createServerSupabase()
    const features = await outreachFeatures(supabase)
    if (!features.partners) {return NextResponse.json(NEEDS_PARTNERS_MIGRATION, { status: 409 })}
    const shareWith: string[] = []
    if (features.partnerSharedEmail) {
      const intro = parsed.data.introduced_by
      if (intro && (await leadAccess(supabase, caller, 'creator', intro))) {shareWith.push(intro)}
      const ex = parsed.data.exclude
      if (ex && (await partnerAccess(supabase, caller, ex))) {shareWith.push(...(await partnerLinkedLeadIds(supabase, ex)))}
    }
    const result = await partnerKeyCheck(supabase, parsed.data, parsed.data.exclude ?? null, shareWith)
    return NextResponse.json(result)
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/partners/check' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
