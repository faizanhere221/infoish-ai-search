'use client'

import { useState } from 'react'
import { AlertTriangle, Check, Copy, KeyRound } from 'lucide-react'

// Shows a new agent key once, in full, right after it is made. It stays open
// until the person closes it with the button: no Escape, no backdrop click,
// so a stray click never loses a key. The key lives only in the parent's state
// and is dropped on close; it is never logged or stored.
// Imports only react and lucide-react, so scripts/agent-key-check.mjs can
// render it on the server and check the markup.
export function NewKeyModal({ agent, keyValue, onClose }: { agent: string; keyValue: string; onClose: () => void }) {
  const [copied, setCopied] = useState<'yes' | 'failed' | null>(null)

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(keyValue)
      setCopied('yes')
    } catch {
      setCopied('failed')
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-labelledby="new-agent-key-title">
      <div className="w-full max-w-2xl rounded-xl border border-slate-700 bg-slate-900 p-6 shadow-xl">
        <h2 id="new-agent-key-title" className="flex items-center gap-2 text-lg font-semibold text-white">
          <KeyRound className="h-5 w-5" /> New key for {agent}
        </h2>
        <p className="mt-3 flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-100">
          <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
          <span>You won&apos;t see this key again. Copy it now and put it in the agent&apos;s env (Railway or agents/.env.local). Only a hash is stored.</span>
        </p>
        <label htmlFor="new-agent-key" className="mt-4 block text-xs text-slate-400">Key ({keyValue.length} characters)</label>
        <textarea
          id="new-agent-key"
          data-testid="new-agent-key"
          readOnly
          rows={2}
          value={keyValue}
          onFocus={(e) => e.currentTarget.select()}
          spellCheck={false}
          className="mt-1 w-full resize-none break-all rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-emerald-200"
        />
        {copied === 'failed' && <p className="mt-1 text-xs text-red-400">Copy failed: click the key, select all and copy it by hand.</p>}
        <div className="mt-4 flex items-center justify-end gap-3">
          <button onClick={() => void copy()} className="flex items-center gap-2 rounded-lg border border-slate-700 px-4 py-2 text-sm text-white hover:bg-slate-800">
            {copied === 'yes' ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
            {copied === 'yes' ? 'Copied' : 'Copy'}
          </button>
          <button onClick={onClose} className="rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-700">
            I copied it, close
          </button>
        </div>
      </div>
    </div>
  )
}
