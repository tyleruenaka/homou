import { toast } from 'sonner'
import { whenFree } from '@shared/host'
import { askForError } from '@/features/needs/ask'
import { START_IT, TEAM_DOOR } from './keys'
import { at, FROM_HERE, goElsewhere } from './place'

export class ApiError extends Error {
  code: string
  data: any
  constructor(message: string, code: string, data?: unknown) { super(message); this.code = code; this.data = data }
}
export const offline = () => new ApiError(`The CRM ${TEAM_DOOR ? 'does not answer' : 'is not running'}. ${START_IT}.`, 'offline')
/** The browser hears this when the sign-in has ended, or was never there. Only at the door for the team. */
export const SIGNED_OUT = 'crm-signed-out'
/** Asks for the password once more, for what the CRM wants to be sure about: roles, links, connecting an account. The window is in features/team/prove.tsx. */
export const prove: { ask?: () => Promise<boolean> } = {}
export const stopped = { forToday: false }
let over: ReturnType<typeof setTimeout> | undefined
function sayStopped(until: number) {
  stopped.forToday = true
  clearTimeout(over)
  over = undefined
  toast.dismiss('away')
  toast.error('Your CRM has stopped for today', { id: 'used_up', duration: Infinity, description: `It goes on by itself ${whenFree(until)}. What you are typing is not saved yet.` })
}
async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response
  const raw = body instanceof Blob
  try {
    res = await fetch(at(`/api${path}`), { method, headers: { ...FROM_HERE, ...(raw ? { 'content-type': body.type || 'application/octet-stream' } : body === undefined ? {} : { 'content-type': 'application/json' }) }, body: raw ? body : body === undefined ? undefined : JSON.stringify(body) })
  } catch {
    throw offline()
  }
  const json = await res.json().catch(() => null)
  // It has moved, or is about to. The page that says so is the same address, loaded anew.
  if (json?.code === 'away' && document.documentElement.dataset.away === undefined) location.reload()
  if (json?.code === 'used_up') { sayStopped(json.data?.until); json.error = json.error.replace('at midnight UTC', whenFree(json.data?.until)) }
  else if (res.ok && stopped.forToday) over ??= setTimeout(() => { stopped.forToday = false; over = undefined; toast.dismiss('used_up') }, 2000)
  if (json?.code === 'signed_out') { if (goElsewhere(json.data?.at)) return new Promise<never>(() => {}); window.dispatchEvent(new Event(SIGNED_OUT)) }
  if (json?.code === 'prove' && prove.ask) { if (await prove.ask()) return request(method, path, body); throw new ApiError('Nothing was changed', 'cancelled') }
  if (!res.ok) throw new ApiError(json?.error ?? 'Something went wrong', json?.code ?? 'internal', json?.data)
  // It is done, but it belongs to somebody else now, so there is nothing to show of it. Whoever asked must not take this for the record.
  if (json?.gone === true) throw new ApiError('Done. You do not see it any more.', 'gone')
  return json
}
export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body ?? {}),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, body),
  put: <T>(path: string, body: unknown) => request<T>('PUT', path, body),
  del: <T>(path: string) => request<T>('DELETE', path),
}
/** Builds "?a=1&b=2", skipping blank values. */
export function qs(params: Record<string, string | number | boolean | null | undefined>) {
  const out = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') out.set(k, String(v))
  const s = out.toString()
  return s ? `?${s}` : ''
}
export const uploadFile = <T>(file: File, links: Record<string, string | null | undefined> = {}) => request<T>('POST', `/files${qs({ name: file.name, ...links })}`, file.type ? file : new Blob([file], { type: 'application/octet-stream' }))
/** Clear of the Send button wherever there is a message box. */
export const besideSend = () => (innerWidth < 768 ? 'top-center' : 'bottom-left')
export const showError = (err: unknown) => {
  // Something that is not connected yet is no mistake. A window says why it is needed and leads there.
  if (err instanceof ApiError && askForError(err)) return
  // The old one can come back instead of adding a second one, whichever screen that was.
  if (err instanceof ApiError && err.code === 'deleted') return void toast.error(`${err.data.name} has that ${err.data.what} and was deleted`, { description: 'Bring them back, with everything you had about them.', duration: 15_000, action: { label: 'Bring back', onClick: () => void api.post('/trash/back', { ids: [err.data.contactId] }).then(() => toast.success(`${err.data.name} is back`), showError) } })
  if (err instanceof ApiError && err.code === 'gone') return void toast(err.message)
  if (err instanceof ApiError && err.code === 'used_up') return
  // They closed the window that asked for their password, and know it.
  if (err instanceof ApiError && err.code === 'cancelled') return
  toast.error(err instanceof Error ? err.message : 'Something went wrong', { ...(globalThis.document?.querySelector('[data-composer]') && { position: besideSend() }) })
}
