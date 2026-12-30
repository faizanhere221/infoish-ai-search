'use client'

import Link from 'next/link'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { TopBrands } from '@/components/admin/outreach/TopBrands'

export default function OutreachTopBrandsPage() {
  useDocumentTitle('Top brands to contact')
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold text-white">Top brands to contact</h1>
        <Link href="/admin/outreach/brands" className="text-sm text-violet-300 hover:underline">All brand leads</Link>
      </div>
      <TopBrands />
    </div>
  )
}
