'use client'

import { Suspense } from 'react'
import Link from 'next/link'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { LeadsTable } from '@/components/admin/outreach/LeadsTable'

export default function OutreachBrandsPage() {
  useDocumentTitle('Outreach brands')
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold text-white">Brand leads</h1>
        <Link href="/admin/outreach/brands/top" className="rounded-lg border border-slate-700 px-3 py-1.5 text-sm text-slate-300 hover:bg-slate-800 hover:text-white">
          Top to contact
        </Link>
      </div>
      <Suspense fallback={<p className="text-sm text-slate-500">Loading…</p>}>
        <LeadsTable leadType="brand" />
      </Suspense>
    </div>
  )
}
