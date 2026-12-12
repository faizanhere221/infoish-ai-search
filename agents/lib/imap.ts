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
  maxChars: number
  maxImages: number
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
          // No cursor (first run, or the server reset UIDs): the last N days.
          const since = new Date(Date.now() - win.firstRunDays * 86_400_000)
          const found = await client.search({ since }, { uid: true })
          uids = found || []
        }
        uids.sort((a, b) => a - b)
        // Exact window: read only the receipt times first, then keep the
        // messages inside it (before the cap, so outside ones never use it).
        const receivedAt = new Map<number, Date>()
        if (uids.length && (win.receivedFrom || win.receivedBefore)) {
          for await (const msg of client.fetch(uids.join(","), { uid: true, internalDate: true }, { uid: true })) {
            if (msg.internalDate instanceof Date) {receivedAt.set(msg.uid, msg.internalDate)}
          }
          uids = uids.filter((u) => {
            const at = receivedAt.get(u)
            if (!at) {return true}
            return (!win.receivedFrom || at >= win.receivedFrom) && (!win.receivedBefore || at < win.receivedBefore)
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
            const parsed = await simpleParser(msg.source)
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
            const internal = msg.internalDate instanceof Date ? msg.internalDate : receivedAt.get(msg.uid) ?? null
            const date = parsed.date ?? internal
            messages.push({
              mailbox_id: mailbox.id,
              mailbox: mailbox.address,
              folder: path,
              uid: msg.uid,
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
            })
          }
        }
        if (!win.since && !win.before) {cursor[path] = { uidvalidity, last_uid: lastUid }}
      } finally {
        lock.release()
      }
    }
  } finally {
    await client.logout().catch(() => undefined)
  }
  return { messages, cursor, folders: paths, more }
}
