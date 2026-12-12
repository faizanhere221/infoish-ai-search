// Fetches a PDF linked in an email (a media kit or rate card), only when the
// link is a direct PDF: https, a public host name, the body starts with
// %PDF, at most maxBytes. Anything else returns a reason and the draft asks
// the creator for the details instead. Redirects are followed by hand (3 at
// most) so every hop gets the same host check.

const PDF_URL_RE = /https:\/\/[^\s<>"')\]]+?\.pdf(?:\?[^\s<>"')\]]*)?(?=[\s<>"')\]]|$)/gi

export function pdfLinks(text: string): string[] {
  return [...new Set(text.match(PDF_URL_RE) ?? [])].slice(0, 3)
}

function publicHost(u: URL): boolean {
  const h = u.hostname.toLowerCase()
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) {return false}
  if (!h.includes('.') || h === 'localhost' || /\.(local|internal|lan|home|corp|localhost)$/.test(h)) {return false}
  if (/^\d+(\.\d+){3}$/.test(h) || h.includes(':') || h.startsWith('[')) {return false} // IP literals
  return true
}

export type PdfFetch = { ok: true; url: string; data: string; bytes: number } | { ok: false; url: string; reason: string }

// 60 s: a 20 MB media kit on a slow host took longer than 15 s.
export async function fetchPdf(link: string, maxBytes: number, timeoutMs = 60_000): Promise<PdfFetch> {
  let url: URL
  try { url = new URL(link) } catch { return { ok: false, url: link, reason: 'not a valid link' } }
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    for (let hop = 0; hop < 4; hop++) {
      if (!publicHost(url)) {return { ok: false, url: link, reason: 'not a public https link' }}
      const res = await fetch(url, { redirect: 'manual', signal: ctrl.signal, headers: { Accept: 'application/pdf' } })
      if (res.status >= 300 && res.status < 400) {
        const next = res.headers.get('location')
        if (!next) {return { ok: false, url: link, reason: `redirect without a target (${res.status})` }}
        url = new URL(next, url)
        continue
      }
      if (!res.ok || !res.body) {return { ok: false, url: link, reason: `HTTP ${res.status}` }}
      const declared = Number(res.headers.get('content-length') || 0)
      if (declared > maxBytes) {return { ok: false, url: link, reason: `larger than ${Math.round(maxBytes / 1_000_000)} MB` }}
      const chunks: Uint8Array[] = []
      let total = 0
      const reader = res.body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) {break}
        total += value.byteLength
        if (total > maxBytes) {
          await reader.cancel()
          return { ok: false, url: link, reason: `larger than ${Math.round(maxBytes / 1_000_000)} MB` }
        }
        chunks.push(value)
      }
      const buf = Buffer.concat(chunks)
      if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') {return { ok: false, url: link, reason: 'not a PDF file' }}
      return { ok: true, url: link, data: buf.toString('base64'), bytes: total }
    }
    return { ok: false, url: link, reason: 'too many redirects' }
  } catch (err) {
    return { ok: false, url: link, reason: err instanceof Error && err.name === 'AbortError' ? 'timed out' : 'could not download' }
  } finally {
    clearTimeout(timer)
  }
}
