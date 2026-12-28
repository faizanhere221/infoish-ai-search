'use client'

import { useState } from 'react'
import { Ban, Loader2 } from 'lucide-react'
import { BLOCK_NOTE_MAX, BLOCK_REASON_LABELS, BLOCK_REASONS, blockReasonText, validateBlock, type BlockInfo } from '@/lib/outreach/blocks'
import { karachiToday } from '@/lib/outreach/rules'
import { readJson, useOutreach } from '@/components/admin/outreach/OutreachContext'
import { buttonClass, ghostButtonClass, inputClass, selectClass } from '@/components/admin/outreach/ui'

// "Blocked" for every staff member; the reason in the tooltip only when the
// API sent it (admins). Never rendered outside /admin/outreach.
export function BlockedBadge({ block }: { block: BlockInfo | undefined }) {
  if (!block) {return null}
  const why = blockReasonText(block)
  return (
    <span title={why ? `Blocked from campaigns: ${why}` : 'Blocked from campaigns'}
      className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-red-950/70 px-2 py-0.5 text-[11px] font-medium text-red-300">
      <Ban className="h-3 w-3" /> Blocked
    </span>
  )
}

// The block state of one creator lead, with Block / Unblock for admins. Used
// in the lead panel and on the Creator Database entry.
export function BlockPanel({ leadId, block: given, onChanged }: { leadId: string; block: BlockInfo | undefined; onChanged?: () => void }) {
  const { me, toast, ownerName, bump } = useOutreach()
  // Kept here too, so the panel shows the new state before the page reloads.
  const [block, setBlock] = useState<BlockInfo | undefined>(given)
  const isAdmin = !!me?.is_admin
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState<string>('paid_engagement')
  const [note, setNote] = useState('')
  const [date, setDate] = useState(karachiToday())
  const [unblockNote, setUnblockNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const url = `/api/admin/outreach/leads/creators/${encodeURIComponent(leadId)}/block`

  if (!block && !isAdmin) {return null}

  const submit = async (method: 'POST' | 'DELETE') => {
    setError(null)
    const body = method === 'POST' ? { reason, note: note.trim() || null, blocked_on: date } : { note: unblockNote.trim() || null }
    if (method === 'POST') {
      const { errors } = validateBlock(body, karachiToday())
      const first = Object.values(errors)[0]
      if (first) {setError(first); return}
    }
    setBusy(true)
    const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const d = await readJson<{ message?: string; block?: { reason: BlockInfo['reason']; note: string | null; blocked_on: string; blocked_by: string | null } }>(res)
    setBusy(false)
    if (!res.ok) {setError(d.error ?? 'Save failed'); return}
    toast('success', d.message ?? 'Saved')
    setBlock(method === 'POST' && d.block ? { blocked: true, reason: d.block.reason, note: d.block.note, blocked_on: d.block.blocked_on, blocked_by: d.block.blocked_by } : undefined)
    setOpen(false)
    setNote('')
    setUnblockNote('')
    bump()
    onChanged?.()
  }

  if (block) {
    const why = blockReasonText(block)
    return (
      <div className="rounded-lg border border-red-900 bg-red-950/40 px-3 py-2 text-sm text-red-200">
        <div className="flex flex-wrap items-center gap-2">
          <BlockedBadge block={block} />
          <span>Blocked from campaigns. Not offered for shortlists, claims or follow-ups.</span>
        </div>
        {why && (
          <p className="mt-1 text-xs text-red-200/80">
            {why}{block.blocked_on ? `, since ${block.blocked_on}` : ''}{block.blocked_by ? ` (by ${ownerName(block.blocked_by)})` : ''}
          </p>
        )}
        {isAdmin && (
          open ? (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <input value={unblockNote} onChange={(e) => setUnblockNote(e.target.value)} maxLength={BLOCK_NOTE_MAX}
                placeholder="Why unblock (optional)" className={inputClass + ' max-w-xs'} />
              <button onClick={() => void submit('DELETE')} disabled={busy} className={buttonClass}>
                {busy && <Loader2 className="h-4 w-4 animate-spin" />} Unblock
              </button>
              <button onClick={() => setOpen(false)} className={ghostButtonClass}>Cancel</button>
            </div>
          ) : (
            <button onClick={() => setOpen(true)} className={ghostButtonClass + ' mt-2'}>Unblock</button>
          )
        )}
        {error && <p className="mt-1 text-xs text-red-300">{error}</p>}
      </div>
    )
  }

  return (
    <div className="text-sm">
      {open ? (
        <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/40 p-3">
          <p className="text-xs text-slate-400">
            Blocked creators are left out of shortlists, the claim pool, follow-ups and agent drafts. Opt-outs and replies still record. This is not the do-not-contact list.
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="text-xs text-slate-400">Reason
              <select value={reason} onChange={(e) => setReason(e.target.value)} className={selectClass + ' mt-1 w-full'}>
                {BLOCK_REASONS.map((r) => <option key={r} value={r}>{BLOCK_REASON_LABELS[r]}</option>)}
              </select>
            </label>
            <label className="text-xs text-slate-400">Date
              <input type="date" value={date} max={karachiToday()} onChange={(e) => setDate(e.target.value)} className={inputClass + ' mt-1'} />
            </label>
          </div>
          <label className="block text-xs text-slate-400">Note{reason === 'other' ? ' (needed for Other)' : ' (optional)'}
            <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={BLOCK_NOTE_MAX} rows={2} className={inputClass + ' mt-1'} />
          </label>
          {error && <p className="text-xs text-red-300">{error}</p>}
          <div className="flex gap-2">
            <button onClick={() => void submit('POST')} disabled={busy} className={buttonClass}>
              {busy && <Loader2 className="h-4 w-4 animate-spin" />} Block from campaigns
            </button>
            <button onClick={() => { setOpen(false); setError(null) }} className={ghostButtonClass}>Cancel</button>
          </div>
        </div>
      ) : (
        <button onClick={() => setOpen(true)} className={ghostButtonClass + ' hover:border-red-700 hover:text-red-300'}>
          <Ban className="h-4 w-4" /> Block from campaigns
        </button>
      )}
    </div>
  )
}
