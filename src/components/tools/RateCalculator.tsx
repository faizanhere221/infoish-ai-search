'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { ArrowRight, Info } from 'lucide-react'
import {
  CALC_FORMATS, CALC_NICHES, CALC_PLATFORMS, CALC_REGIONS, formatUsd, LEVEL_LABEL, lookupRate, PLATFORM_FORMATS, sizeFallbackNote,
  type Bucket, type CalcFormat, type CalcNiche, type CalcPlatform, type CalcRegion,
} from '@/lib/tools/rate-calculator'

const label = 'mb-1 block text-sm font-medium text-gray-700'
const field = 'w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-gray-900 focus:border-brand-pink focus:ring-brand-pink'

function parseAudience(v: string): number | null {
  const t = v.trim().toLowerCase().replace(/,/g, '')
  const m = /^(\d+(?:\.\d+)?)\s*([km])?$/.exec(t)
  if (!m) {return null}
  const n = Number(m[1]) * (m[2] === 'm' ? 1_000_000 : m[2] === 'k' ? 1_000 : 1)
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null
}

// The calculator form and its result. It only reads the aggregated buckets
// the server built (at least 5 creators each); it never sees a quote.
export function RateCalculator({ buckets, updatedAt }: { buckets: Bucket[]; updatedAt: string }) {
  const [platform, setPlatform] = useState<CalcPlatform>('youtube')
  const formats = CALC_FORMATS.filter((f) => PLATFORM_FORMATS[platform][f.id])
  const [format, setFormat] = useState<CalcFormat>('integration')
  const [audience, setAudience] = useState('')
  const [niche, setNiche] = useState<CalcNiche>('ai')
  const [region, setRegion] = useState<CalcRegion>('us_canada')

  const activeFormat: CalcFormat = PLATFORM_FORMATS[platform][format] ? format : formats[0].id
  const followers = parseAudience(audience)
  const result = useMemo(
    () => lookupRate(buckets, { platform, format: activeFormat, followers, niche, region }),
    [buckets, platform, activeFormat, followers, niche, region],
  )
  const fallbackNote = result.bucket ? sizeFallbackNote(platform, result.level) : null
  const updated = new Date(updatedAt).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
  const nicheName = CALC_NICHES.find((n) => n.id === niche)?.creatorsNiche
  const findHref = `/creators?platform=${platform}${nicheName ? `&niche=${encodeURIComponent(nicheName)}` : ''}`

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="space-y-4 rounded-2xl border border-gray-200 bg-white p-6 shadow-sm">
        <div>
          <label className={label} htmlFor="rc-platform">Platform</label>
          <select id="rc-platform" value={platform} onChange={(e) => setPlatform(e.target.value as CalcPlatform)} className={field}>
            {CALC_PLATFORMS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
        <div>
          <label className={label} htmlFor="rc-format">Format</label>
          <select id="rc-format" value={activeFormat} onChange={(e) => setFormat(e.target.value as CalcFormat)} className={field}>
            {formats.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </div>
        <div>
          <label className={label} htmlFor="rc-audience">Followers or subscribers on this platform</label>
          <input id="rc-audience" value={audience} onChange={(e) => setAudience(e.target.value)} placeholder="For example 25,000 or 25k" inputMode="numeric" className={field} />
          {audience && !followers && <p className="mt-1 text-xs text-red-600">Enter a number such as 25000, 25k or 1.2m.</p>}
        </div>
        <div>
          <label className={label} htmlFor="rc-niche">Niche</label>
          <select id="rc-niche" value={niche} onChange={(e) => setNiche(e.target.value as CalcNiche)} className={field}>
            {CALC_NICHES.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
          </select>
        </div>
        <div>
          <label className={label} htmlFor="rc-region">Main audience region</label>
          <select id="rc-region" value={region} onChange={(e) => setRegion(e.target.value as CalcRegion)} className={field}>
            {CALC_REGIONS.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </div>
      </div>

      <div className="space-y-4 rounded-2xl border border-gray-200 bg-white p-6 shadow-sm" aria-live="polite">
        {!followers && (
          <p className="flex items-start gap-2 text-sm text-gray-600"><Info className="mt-0.5 h-4 w-4 flex-none" /> Add your audience size for a closer match. Until then you see the range for all sizes.</p>
        )}
        {fallbackNote ? (
          <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm font-medium text-amber-800">{fallbackNote}</p>
        ) : followers && !result.exact && (
          <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">Not enough data yet for your exact match. {result.bucket ? 'Here is the nearest group with enough quotes.' : ''}</p>
        )}
        {result.bucket ? (
          <>
            <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">{result.level ? LEVEL_LABEL[result.level] : ''}</p>
            <p className="text-4xl font-bold text-gray-900">{formatUsd(result.bucket.low)} to {formatUsd(result.bucket.high)}</p>
            <p className="text-sm text-gray-600">Typical rate: {formatUsd(result.bucket.median)} per {CALC_FORMATS.find((f) => f.id === activeFormat)?.name.toLowerCase()}, in US dollars.</p>
            <p className="text-sm text-gray-600">Based on {result.bucket.quotes} real quotes creators sent Infoishai, updated {updated}.</p>
          </>
        ) : (
          <p className="text-lg font-semibold text-gray-900">Not enough data yet for this platform and format.</p>
        )}
        <p className="text-sm text-gray-600">Free marketplace for brands and creators. Managed campaigns have a 10% fee.</p>
        <div className="flex flex-col gap-3 pt-2 sm:flex-row">
          <Link href={findHref} className="inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-brand-pink to-brand-purple px-4 py-2.5 font-semibold text-white">
            Find creators in this range <ArrowRight className="h-4 w-4" />
          </Link>
          <Link href="/signup/creator" className="inline-flex items-center justify-center gap-2 rounded-lg border border-gray-300 px-4 py-2.5 font-semibold text-gray-800">
            Creator? Get listed free
          </Link>
        </div>
      </div>
    </div>
  )
}
