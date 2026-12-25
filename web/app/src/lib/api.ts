// Talking to the Worker's JSON API (web/src/api.js). Reads go through React Query;
// saves post FormData (the same fields the old forms sent) and get { ok, message }.
import { toast } from 'sonner'

export class SignedOut extends Error {}

export async function getJSON<T>(path: string): Promise<T> {
  const res = await fetch(path, { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
  if (res.status === 401) throw new SignedOut()
  if (!res.ok) throw new Error(`${res.status}`)
  return res.json()
}

export type Result = { ok: boolean; message?: string; redirect?: string }

export async function post(path: string, data?: FormData | Record<string, string | string[] | number | boolean | undefined>, { quiet = false } = {}): Promise<Result> {
  let body: FormData
  if (data instanceof FormData) body = data
  else {
    body = new FormData()
    for (const [k, v] of Object.entries(data || {})) {
      if (v === undefined || v === false) continue
      if (Array.isArray(v)) v.forEach((x) => body.append(k, x))
      else body.append(k, String(v))
    }
  }
  try {
    const res = await fetch(path, { method: 'POST', body, credentials: 'same-origin' })
    const r: Result = res.headers.get('Content-Type')?.includes('json') ? await res.json() : { ok: res.ok }
    if (!quiet && r.message) (r.ok ? toast.success : toast.error)(r.message)
    if (r.redirect) window.location.href = r.redirect
    return r
  } catch {
    toast.error('Network problem — please try again.')
    return { ok: false }
  }
}

export const fmtDate = (d?: string | null) =>
  d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : ''

export function ago(d?: string | null) {
  if (!d) return ''
  const s = (Date.now() - new Date(d).getTime()) / 1000
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  if (s < 86400 * 7) return `${Math.round(s / 86400)} d ago`
  return fmtDate(d)
}
