'use client'

import { useId, useState } from 'react'

type AddOn = {
  key: 'usage' | 'exclusivity' | 'rush'
  label: string
  hint: string
  defaultPercent: number
}

// Default percentages are the low end of the ranges published by Outlier Kit and 1of10
// (see the Sources section of the post). Readers edit them.
const ADD_ONS: AddOn[] = [
  {
    key: 'usage',
    label: 'Usage rights (your ads or site reuse the content)',
    hint: 'Published range: +25% to +100%',
    defaultPercent: 25,
  },
  {
    key: 'exclusivity',
    label: 'Exclusivity (no named competitors for a period)',
    hint: 'Published range: +20% to +50% or more',
    defaultPercent: 20,
  },
  {
    key: 'rush',
    label: 'Rush delivery (under 7 days)',
    hint: 'Published range: +25% to +50%',
    defaultPercent: 25,
  },
]

const FORMATS = [
  { value: '1', label: 'Standard post or integration (1x)' },
  { value: '1.5', label: 'Dedicated video (1.5x, published range 1.3x to 4x)' },
  { value: '0.7', label: 'Short mention (0.7x, published range 0.5x to 0.9x)' },
  { value: '0.5', label: 'Short-form video, Shorts or Reels (0.5x, published range 0.25x to 0.6x)' },
]

const usd = (value: number) =>
  `$${Math.round(value).toLocaleString('en-US', { maximumFractionDigits: 0 })}`

function toNumber(raw: string): number {
  const parsed = Number(raw.replace(/,/g, ''))
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0
}

const inputClass =
  'w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900 focus:border-blue-500 focus:ring-blue-500'

export default function CostCalculator() {
  const id = useId()
  const [views, setViews] = useState('20000')
  const [cpm, setCpm] = useState('40')
  const [posts, setPosts] = useState('1')
  const [format, setFormat] = useState('1')
  const [enabled, setEnabled] = useState<Record<AddOn['key'], boolean>>({
    usage: false,
    exclusivity: false,
    rush: false,
  })
  const [percents, setPercents] = useState<Record<AddOn['key'], string>>({
    usage: '25',
    exclusivity: '20',
    rush: '25',
  })

  const viewCount = toNumber(views)
  const cpmValue = toNumber(cpm)
  const postCount = Math.max(1, Math.round(toNumber(posts)))
  const multiplier = toNumber(format)

  const basePerPost = (viewCount / 1000) * cpmValue * multiplier
  const addOnPercent = ADD_ONS.reduce(
    (sum, addOn) => sum + (enabled[addOn.key] ? toNumber(percents[addOn.key]) : 0),
    0,
  )
  const perPost = basePerPost * (1 + addOnPercent / 100)
  const total = perPost * postCount
  const effectiveCpm = viewCount > 0 ? (perPost / viewCount) * 1000 : 0

  return (
    <div className="not-prose bg-white rounded-lg p-6 shadow-sm border mb-6">
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor={`${id}-views`} className="block text-sm font-semibold text-gray-900 mb-1">
            Expected views per post
          </label>
          <input
            id={`${id}-views`}
            inputMode="numeric"
            value={views}
            onChange={(event) => setViews(event.target.value)}
            className={inputClass}
          />
          <p className="text-xs text-gray-500 mt-1">Median of the last 10 comparable posts.</p>
        </div>
        <div>
          <label htmlFor={`${id}-cpm`} className="block text-sm font-semibold text-gray-900 mb-1">
            CPM in USD (cost per 1,000 views)
          </label>
          <input
            id={`${id}-cpm`}
            inputMode="decimal"
            value={cpm}
            onChange={(event) => setCpm(event.target.value)}
            className={inputClass}
          />
          <p className="text-xs text-gray-500 mt-1">Example input. Replace it with a rate for your niche.</p>
        </div>
        <div>
          <label htmlFor={`${id}-format`} className="block text-sm font-semibold text-gray-900 mb-1">
            Deliverable format
          </label>
          <select
            id={`${id}-format`}
            value={format}
            onChange={(event) => setFormat(event.target.value)}
            className={inputClass}
          >
            {FORMATS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`${id}-posts`} className="block text-sm font-semibold text-gray-900 mb-1">
            Number of posts
          </label>
          <input
            id={`${id}-posts`}
            inputMode="numeric"
            value={posts}
            onChange={(event) => setPosts(event.target.value)}
            className={inputClass}
          />
        </div>
      </div>

      <fieldset className="mt-6">
        <legend className="text-sm font-semibold text-gray-900 mb-2">Add-ons (percent of the base fee)</legend>
        <div className="space-y-3">
          {ADD_ONS.map((addOn) => (
            <div key={addOn.key} className="flex flex-wrap items-center gap-3">
              <input
                id={`${id}-${addOn.key}`}
                type="checkbox"
                checked={enabled[addOn.key]}
                onChange={(event) => setEnabled({ ...enabled, [addOn.key]: event.target.checked })}
                className="h-4 w-4 rounded border-gray-300 text-blue-600"
              />
              <label htmlFor={`${id}-${addOn.key}`} className="text-sm text-gray-800 flex-1 min-w-[12rem]">
                {addOn.label}
                <span className="block text-xs text-gray-500">{addOn.hint}</span>
              </label>
              <input
                aria-label={`${addOn.label} percent`}
                inputMode="decimal"
                value={percents[addOn.key]}
                onChange={(event) => setPercents({ ...percents, [addOn.key]: event.target.value })}
                className="w-20 rounded-lg border border-gray-300 px-2 py-1 text-sm text-gray-900"
              />
              <span className="text-sm text-gray-600">%</span>
            </div>
          ))}
        </div>
      </fieldset>

      <div className="mt-6 grid gap-4 sm:grid-cols-3" aria-live="polite">
        <div className="rounded-lg bg-blue-50 p-4">
          <p className="text-xs font-medium uppercase tracking-wide text-blue-700">Fee per post</p>
          <p className="text-2xl font-bold text-blue-900">{usd(perPost)}</p>
        </div>
        <div className="rounded-lg bg-blue-50 p-4">
          <p className="text-xs font-medium uppercase tracking-wide text-blue-700">
            Total for {postCount} {postCount === 1 ? 'post' : 'posts'}
          </p>
          <p className="text-2xl font-bold text-blue-900">{usd(total)}</p>
        </div>
        <div className="rounded-lg bg-blue-50 p-4">
          <p className="text-xs font-medium uppercase tracking-wide text-blue-700">Effective CPM</p>
          <p className="text-2xl font-bold text-blue-900">{usd(effectiveCpm)}</p>
        </div>
      </div>
      <p className="text-xs text-gray-500 mt-4">
        Fee per post = views ÷ 1,000 × CPM × format multiplier × (1 + add-ons). An estimate for planning, not a
        quote. Nothing you type here leaves your browser.
      </p>
    </div>
  )
}
