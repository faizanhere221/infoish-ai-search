import nodemailer from 'nodemailer'

// The only email sending in the agent system: Agent 7's briefing and
// alerts, to Faizan only. There is no way to name another recipient: the
// address comes from BRIEFING_RECIPIENT alone, the send call takes no "to",
// and there is no Cc or Bcc. Outreach email is not sent anywhere (Phase 1).

const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/

export type RecipientCheck = { ok: true; address: string } | { ok: false; error: string }

// Exactly one valid address, and not one of our own mailboxes or domains.
export function checkRecipient(raw: string | undefined, ownDomains: readonly string[], ownAddresses: readonly string[] = []): RecipientCheck {
  const v = (raw ?? '').trim()
  if (!v) {return { ok: false, error: 'BRIEFING_RECIPIENT is not set in agents/.env.local' }}
  if (/[,;<>\s"']/.test(v)) {return { ok: false, error: 'BRIEFING_RECIPIENT must be exactly one plain address (no lists, names or spaces)' }}
  if (!EMAIL_RE.test(v) || v.length > 254) {return { ok: false, error: 'BRIEFING_RECIPIENT is not a valid email address' }}
  const address = v.toLowerCase()
  const domain = address.slice(address.lastIndexOf('@') + 1)
  if (ownDomains.map((d) => d.toLowerCase()).includes(domain) || ownAddresses.map((a) => a.toLowerCase()).includes(address)) {
    return { ok: false, error: 'BRIEFING_RECIPIENT is one of our own mailboxes; use your personal inbox' }
  }
  return { ok: true, address }
}

// Header-safe subject: one line, no control characters.
export function cleanSubject(s: string): string {
  return s.replace(/[\r\n\t\u0000-\u001f\u007f]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, 200)
}

export interface OwnerMailerOptions {
  from: string
  password: string
  host: string
  port: number
  recipient: string // already checked with checkRecipient()
}

export interface OwnerMailer {
  readonly recipient: string
  readonly from: string
  sendToOwner(subject: string, text: string): Promise<{ messageId: string }>
  close(): void
}

export function createOwnerMailer(o: OwnerMailerOptions): OwnerMailer {
  const transport = nodemailer.createTransport({
    host: o.host,
    port: o.port,
    secure: o.port === 465,
    auth: { user: o.from, pass: o.password },
    disableFileAccess: true,
    disableUrlAccess: true,
  })
  return {
    recipient: o.recipient,
    from: o.from,
    async sendToOwner(subject: string, text: string) {
      const info = await transport.sendMail({
        from: { name: 'Infoishai agents', address: o.from },
        to: o.recipient,
        envelope: { from: o.from, to: [o.recipient] },
        subject: cleanSubject(subject),
        text,
      })
      // Belt and braces: the server must have accepted only the one address.
      const accepted = ((info.accepted ?? []) as (string | { address?: string })[])
        .map((a) => String(typeof a === 'string' ? a : a.address ?? '').toLowerCase())
      if (accepted.some((a) => a !== o.recipient)) {throw new Error('SMTP accepted an unexpected recipient')}
      return { messageId: String(info.messageId ?? '') }
    },
    close() { transport.close() },
  }
}
