import { ImapFlow, type ListResponse } from 'imapflow'
import { simpleParser, type AddressObject, type ParsedMail } from 'mailparser'

// Read-only IMAP. Every folder is opened with EXAMINE (readOnly: true) and
// every message is fetched with BODY.PEEK (imapflow's fetch), so reading
// never marks a message as seen, moves or deletes anything.

export interface FolderCursor {
  uidvalidity: string
  last_uid: number
}

export interface MailImage {
  filename: string
  content_type: string
  size: number
  base64: string | null // null when too big to send to the model
}

export interface MailMessage {
  mailbox_id: string
  mailbox: string
  folder: string
  uid: number
  uidvalidity: string
  message_id: string | null
  in_reply_to: string | null
  references: string[]
  date: string | null // Date header, else the server receipt time
  received_at: string | null // when the server received it (INTERNALDATE)
  from_address: string | null
  from_name: string | null
  reply_to: string | null
  to: string[]
  subject: string | null
  text: string
  quoted: string // the earlier thread quoted under the reply
  auto_submitted: boolean
  attachments: { filename: string; content_type: string; size: number }[]
  images: MailImage[]
  pdfs: MailImage[] // attached PDFs (rate cards, media kits); base64 null when over the size cap
  // Our message this one answers, found in the mailbox's Sent folder:
  // by In-Reply-To / References, else by the same subject. Its recipients
  // let a reply from an address the CRM lacks match the lead we wrote to.
  thread: ThreadInfo | null
}

export interface ThreadInfo {
  via: 'in_reply_to' | 'subject'
  sent_message_id: string | null
  sent_subject: string | null
  sent_at: string | null
  recipients: string[] // to + cc of our message, our own addresses removed
  our_text: string // the text of our sent messages in the thread (what we already told them)
}

export interface FetchWindow {
  // Live runs: new UIDs after the cursor. Dry runs: a date range. IMAP
  // SINCE / BEFORE work on whole days in the server's time zone, so the
  // caller asks for a wider range and receivedFrom / receivedBefore keep only
  // messages the server received in that exact window (INTERNALDATE).
  since?: Date
  before?: Date
  cursor?: Record<string, FolderCursor>
  receivedFrom?: Date
  receivedBefore?: Date
  limit: number
  firstRunDays: number // no cursor yet: read the last N days
  firstRunFrom?: Date // no cursor yet: read only mail received from this time (live runs, --start-from)
  maxChars: number
  maxImages: number
  maxPdfs: number
  maxPdfBytes: number
}

export interface FetchResult {
  messages: MailMessage[]
  // Cursor per folder after this fetch (the highest UID read, or kept).
  cursor: Record<string, FolderCursor>
  folders: string[]
  more: boolean // the limit stopped the fetch early
}

const IMAGE_MAX_BYTES = 3_500_000
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

function firstAddress(a: AddressObject | AddressObject[] | undefined): { address: string | null; name: string | null } {
  const list = Array.isArray(a) ? a : a ? [a] : []
  for (const obj of list) {
    for (const v of obj.value) {
      if (v.address) {return { address: v.address.toLowerCase(), name: v.name || null }}
    }
  }
  return { address: null, name: null }
}

function allAddresses(a: AddressObject | AddressObject[] | undefined): string[] {
  const list = Array.isArray(a) ? a : a ? [a] : []
  return list.flatMap((o) => o.value.map((v) => (v.address ?? '').toLowerCase()).filter(Boolean))
}

// Body text without the quoted history, for the model. Keeps the first
// part of a long message.
export function cleanBody(parsed: ParsedMail, maxChars: number): { text: string; quoted: string } {
  let text = parsed.text ?? ''
  if (!text && typeof parsed.html === 'string') {
    text = parsed.html.replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n')
      .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  }
  const lines = text.replace(/\r/g, '').split('\n')
  const out: string[] = []
  let cut = lines.length
  for (const [i, line] of lines.entries()) {
    // "On Tue, 9 Dec 2026 at 10:00, X wrote:" starts the quoted history.
    if (/^On .{5,200}wrote:\s*$/.test(line.trim()) || /^-{2,}\s*Original Message\s*-{2,}/i.test(line.trim())) {cut = i; break}
    if (/^From: .+/.test(line) && out.length > 0 && /^_{5,}|^-{5,}/.test(out[out.length - 1] ?? '')) {cut = i; break}
    if (line.startsWith('>')) {
      if (cut === lines.length) {cut = i}
      continue
    }
    out.push(line)
  }
  const cap = (t: string, max: number) => (t.length > max ? t.slice(0, max) + '\n[...cut]' : t)
  const cleaned = out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  const quoted = lines.slice(cut).map((l) => l.replace(/^>+ ?/, '')).join('\n').replace(/\n{3,}/g, '\n\n').trim()
  return { text: cap(cleaned, maxChars), quoted: cap(quoted, Math.floor(maxChars / 2)) }
}

// "Re: Fwd: Brand collabs for X" -> "Brand collabs for X"
export function baseSubject(s: string | null): string {
  let out = (s ?? '').trim()
  for (let i = 0; i < 5; i++) {
    const next = out.replace(/^\s*(re|fwd?|aw|sv|antw)\s*(\[\d+\])?\s*:\s*/i, '')
    if (next === out) {break}
    out = next
  }
  return out.trim()
}

function sentFolder(list: ListResponse[]): string | null {
  return (list.find((f) => f.specialUse === '\\Sent')
    ?? list.find((f) => /^(sent|sent items|sent messages|sent mail)$/i.test(f.name)))?.path ?? null
}

// Finds our sent message for each reply (read-only, envelopes only).
async function lookupThreads(client: ImapFlow, own: string, messages: MailMessage[]): Promise<void> {
  if (messages.length === 0) {return}
  const path = sentFolder(await client.list())
  if (!path) {return}
  const lock = await client.getMailboxLock(path, { readOnly: true, description: 'agent-outreach thread lookup' })
  try {
    // Envelope plus our own text (quoted history cut), read-only (BODY.PEEK).
    const envelopeOf = async (uid: number) => {
      for await (const msg of client.fetch(String(uid), { uid: true, envelope: true, source: true }, { uid: true })) {
        const env = msg.envelope
        if (!env) {return null}
        const rcpt = [...(env.to ?? []), ...(env.cc ?? [])]
          .map((a) => (a.address ?? '').toLowerCase())
          .filter((a) => a && a !== own)
        let text = ''
        if (msg.source) {
          try { text = cleanBody(await simpleParser(msg.source), 6000).text } catch { text = '' }
        }
        return { message_id: env.messageId ?? null, subject: env.subject ?? null, sent_at: env.date ? new Date(env.date).toISOString() : null, recipients: [...new Set(rcpt)], text }
      }
      return null
    }
    for (const m of messages) {
      // In-Reply-To first, then References newest first. Every one of our
      // messages in the chain counts: a later reply of ours may have gone to
      // the new address only, while the first one went to the CRM's address.
      const ids = [m.in_reply_to, ...[...m.references].reverse()].filter((v): v is string => !!v)
      let found: ThreadInfo | null = null
      for (const id of [...new Set(ids)].slice(0, 6)) {
        const uids = await client.search({ header: { 'message-id': id } }, { uid: true })
        if (!uids || !uids.length) {continue}
        const env = await envelopeOf(uids[uids.length - 1])
        if (!env || !env.recipients.length) {continue}
        if (found) {
          found.recipients = [...new Set([...found.recipients, ...env.recipients])].slice(0, 10)
          found.our_text = `${found.our_text}\n\n---\n\n${env.text}`.slice(0, 20_000)
        } else {
          found = { via: 'in_reply_to', sent_message_id: env.message_id, sent_subject: env.subject, sent_at: env.sent_at, recipients: env.recipients, our_text: env.text }
        }
      }
      if (!found) {
        // Fallback: our latest message with the same subject, sent before the reply.
        const base = baseSubject(m.subject)
        if (base.length >= 8) {
          const uids = (await client.search({ subject: base }, { uid: true })) || []
          for (const uid of [...uids].sort((a, b) => b - a).slice(0, 5)) {
            const env = await envelopeOf(uid)
            if (!env || !env.recipients.length || baseSubject(env.subject) !== base) {continue}
            if (m.received_at && env.sent_at && env.sent_at > m.received_at) {continue}
            found = { via: 'subject', sent_message_id: env.message_id, sent_subject: env.subject, sent_at: env.sent_at, recipients: env.recipients, our_text: env.text }
            break
          }
        }
      }
      m.thread = found
    }
  } finally {
    lock.release()
  }
}

async function findFolders(client: ImapFlow, wanted: string[]): Promise<string[]> {
  const list: ListResponse[] = await client.list()
  const out: string[] = []
  for (const w of wanted) {
    if (w.toUpperCase() === 'INBOX') {
      out.push('INBOX')
      continue
    }
    if (w === '\\Junk') {
      const junk = list.find((f) => f.specialUse === '\\Junk')
        ?? list.find((f) => /^(junk|spam|junk e-?mail|bulk mail)$/i.test(f.name))
      if (junk) {out.push(junk.path)}
      continue
    }
    const named = list.find((f) => f.path === w)
    if (named) {out.push(named.path)}
  }
  return [...new Set(out)]
}

// One message from its raw source (shared by the cursor fetch and the
// pending-draft fetch by UID).
async function parseMessage(
  source: Buffer, uid: number, internal: Date | null,
  mailbox: { id: string; address: string }, path: string, uidvalidity: string,
  win: Pick<FetchWindow, 'maxChars' | 'maxImages' | 'maxPdfs' | 'maxPdfBytes'>,
): Promise<MailMessage> {
  const parsed = await simpleParser(source)
  const from = firstAddress(parsed.from)
  const replyTo = firstAddress(parsed.replyTo)
  const header = (k: string) => {
    const v = parsed.headers.get(k)
    return typeof v === 'string' ? v : v && typeof v === 'object' && 'value' in v ? String((v as { value: unknown }).value) : null
  }
  const body = cleanBody(parsed, win.maxChars)
  const auto = header('auto-submitted')
  const images: MailImage[] = []
  for (const a of parsed.attachments) {
    if (images.length >= win.maxImages) {break}
    if (!IMAGE_TYPES.has(a.contentType)) {continue}
    images.push({
      filename: a.filename ?? 'image',
      content_type: a.contentType,
      size: a.size,
      base64: a.size <= IMAGE_MAX_BYTES ? a.content.toString('base64') : null,
    })
  }
  const pdfs: MailImage[] = []
  for (const a of parsed.attachments) {
    if (pdfs.length >= win.maxPdfs) {break}
    const isPdf = a.contentType === 'application/pdf' || /\.pdf$/i.test(a.filename ?? '')
    if (!isPdf) {continue}
    pdfs.push({
      filename: a.filename ?? 'file.pdf',
      content_type: 'application/pdf',
      size: a.size,
      base64: a.size <= win.maxPdfBytes ? a.content.toString('base64') : null,
    })
  }
  const date = parsed.date ?? internal
  return {
    mailbox_id: mailbox.id,
    mailbox: mailbox.address,
    folder: path,
    uid: uid,
    uidvalidity,
    message_id: parsed.messageId ?? null,
    in_reply_to: parsed.inReplyTo ?? null,
    references: Array.isArray(parsed.references) ? parsed.references : parsed.references ? [parsed.references] : [],
    date: date ? date.toISOString() : null,
    received_at: internal ? internal.toISOString() : null,
    from_address: from.address,
    from_name: from.name,
    reply_to: replyTo.address,
    to: allAddresses(parsed.to),
    subject: parsed.subject ?? null,
    text: body.text,
    quoted: body.quoted,
    auto_submitted: !!auto && auto.toLowerCase() !== 'no',
    attachments: parsed.attachments.map((a) => ({ filename: a.filename ?? 'file', content_type: a.contentType, size: a.size })),
    images,
    pdfs,
    thread: null,
  }
}

export async function fetchMailbox(
  mailbox: { id: string; address: string },
  conn: { host: string; port: number; password: string },
  folders: string[],
  win: FetchWindow,
): Promise<FetchResult> {
  const client = new ImapFlow({
    host: conn.host,
    port: conn.port,
    secure: conn.port === 993,
    auth: { user: mailbox.address, pass: conn.password },
    logger: false,
  })
  const messages: MailMessage[] = []
  const cursor: Record<string, FolderCursor> = { ...(win.cursor ?? {}) }
  let more = false
  await client.connect()
  let paths: string[] = []
  try {
    paths = await findFolders(client, folders)
    for (const path of paths) {
      if (messages.length >= win.limit) {
        more = true
        break
      }
      const lock = await client.getMailboxLock(path, { readOnly: true, description: 'agent-outreach read' })
      try {
        const box = client.mailbox
        if (!box) {continue}
        const uidvalidity = String(box.uidValidity)
        const prev = cursor[path]
        let uids: number[] = []
        if (win.since || win.before) {
          const found = await client.search({ ...(win.since ? { since: win.since } : {}), ...(win.before ? { before: win.before } : {}) }, { uid: true })
          uids = found || []
        } else if (prev && prev.uidvalidity === uidvalidity) {
          const found = await client.search({ uid: `${prev.last_uid + 1}:*` }, { uid: true })
          // "n:*" always returns the last message even when n is past it.
          uids = (found || []).filter((u) => u > prev.last_uid)
        } else {
          // No cursor (first run, or the server reset UIDs): from --start-from
          // (a day earlier for IMAP's whole days, then the exact time below),
          // else the last N days.
          const since = win.firstRunFrom
            ? new Date(win.firstRunFrom.getTime() - 86_400_000)
            : new Date(Date.now() - win.firstRunDays * 86_400_000)
          const found = await client.search({ since }, { uid: true })
          uids = found || []
        }
        uids.sort((a, b) => a - b)
        const startFrom = !win.since && !win.before && !(prev && prev.uidvalidity === uidvalidity) ? win.firstRunFrom : undefined
        const receivedFrom = win.receivedFrom ?? startFrom
        // Exact window: read only the receipt times first, then keep the
        // messages inside it (before the cap, so outside ones never use it).
        const receivedAt = new Map<number, Date>()
        if (uids.length && (receivedFrom || win.receivedBefore)) {
          for await (const msg of client.fetch(uids.join(","), { uid: true, internalDate: true }, { uid: true })) {
            if (msg.internalDate instanceof Date) {receivedAt.set(msg.uid, msg.internalDate)}
          }
          uids = uids.filter((u) => {
            const at = receivedAt.get(u)
            if (!at) {return true}
            return (!receivedFrom || at >= receivedFrom) && (!win.receivedBefore || at < win.receivedBefore)
          })
        }
        const room = win.limit - messages.length
        if (uids.length > room) {
          more = true
          uids = uids.slice(0, room)
        }
        let lastUid = prev && prev.uidvalidity === uidvalidity ? prev.last_uid : 0
        if (uids.length) {
          for await (const msg of client.fetch(uids.join(','), { uid: true, source: true, internalDate: true }, { uid: true })) {
            lastUid = Math.max(lastUid, msg.uid)
            if (!msg.source) {continue}
            const internal = msg.internalDate instanceof Date ? msg.internalDate : receivedAt.get(msg.uid) ?? null
            messages.push(await parseMessage(msg.source, msg.uid, internal, mailbox, path, uidvalidity, win))
          }
        }
        // --start-from with nothing read past it: start after the newest
        // message in the folder, so older mail is never read later.
        if (startFrom && !more && typeof box.uidNext === 'number') {lastUid = Math.max(lastUid, box.uidNext - 1)}
        if (!win.since && !win.before) {cursor[path] = { uidvalidity, last_uid: lastUid }}
      } finally {
        lock.release()
      }
    }
    // Thread lookup in Sent, for replies (a failure only skips it).
    try {
      await lookupThreads(client, mailbox.address.toLowerCase(), messages.filter((m) => m.in_reply_to || m.references.length || /^\s*re\s*:/i.test(m.subject ?? '')))
    } catch {
      // Thread matching is a fallback; the reply is still read and matched by sender.
    }
  } finally {
    await client.logout().catch(() => undefined)
  }
  return { messages, cursor, folders: paths, more }
}

export interface UidRef { folder: string; uidvalidity: string; uid: number }

/**
 * Read given messages again by UID (pending drafts: replies saved while the
 * approval queue was full). Read-only (EXAMINE + BODY.PEEK, as above); the
 * cursor is untouched. A folder whose UIDVALIDITY changed, or a message no
 * longer there, comes back in `missing`.
 */
export async function fetchByUid(
  mailbox: { id: string; address: string },
  conn: { host: string; port: number; password: string },
  refs: UidRef[],
  win: Pick<FetchWindow, 'maxChars' | 'maxImages' | 'maxPdfs' | 'maxPdfBytes'>,
): Promise<{ messages: MailMessage[]; missing: UidRef[] }> {
  const client = new ImapFlow({
    host: conn.host,
    port: conn.port,
    secure: conn.port === 993,
    auth: { user: mailbox.address, pass: conn.password },
    logger: false,
  })
  const messages: MailMessage[] = []
  const missing: UidRef[] = []
  const byFolder = new Map<string, UidRef[]>()
  for (const r of refs) {byFolder.set(r.folder, [...(byFolder.get(r.folder) ?? []), r])}
  await client.connect()
  try {
    for (const [path, list] of byFolder) {
      let lock: Awaited<ReturnType<typeof client.getMailboxLock>>
      try {
        lock = await client.getMailboxLock(path, { readOnly: true, description: 'agent-outreach pending drafts' })
      } catch {
        missing.push(...list)
        continue
      }
      try {
        const uidvalidity = String(client.mailbox ? client.mailbox.uidValidity : '')
        const wanted = list.filter((r) => r.uidvalidity === uidvalidity)
        missing.push(...list.filter((r) => r.uidvalidity !== uidvalidity))
        const found = new Set<number>()
        if (wanted.length) {
          for await (const msg of client.fetch(wanted.map((r) => r.uid).join(','), { uid: true, source: true, internalDate: true }, { uid: true })) {
            if (!msg.source) {continue}
            found.add(msg.uid)
            const internal = msg.internalDate instanceof Date ? msg.internalDate : null
            messages.push(await parseMessage(msg.source, msg.uid, internal, mailbox, path, uidvalidity, win))
          }
        }
        missing.push(...wanted.filter((r) => !found.has(r.uid)))
      } finally {
        lock.release()
      }
    }
    try {
      await lookupThreads(client, mailbox.address.toLowerCase(), messages.filter((m) => m.in_reply_to || m.references.length || /^\s*re\s*:/i.test(m.subject ?? '')))
    } catch {
      // Thread matching is a fallback.
    }
  } finally {
    await client.logout().catch(() => undefined)
  }
  return { messages, missing }
}
