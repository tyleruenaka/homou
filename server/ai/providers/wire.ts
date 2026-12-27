import { setTimeout as sleep } from 'node:timers/promises'

export type Json = Record<string, any>
/** Tests shorten these. `silence`: how long a company may say nothing at all before it counts as stuck. `again`: the waits before it is asked once more. */
export const pace = { silence: 120_000, again: [500, 2_000], list: 20_000 }

/** What a company answered when it said no, or what it sent in the middle of an answer that went wrong. */
export class SaidNo extends Error {
  status: number
  body: Json
  headers: Headers
  constructor(status: number, body: unknown, headers = new Headers()) {
    super(`HTTP ${status}`)
    this.status = status; this.headers = headers
    this.body = body && typeof body === 'object' ? body as Json : { error: String(body ?? '') }
  }
}
/** The answer stopped before it was finished, or nothing came for a long time. */
export class CutOff extends Error { constructor() { super('The answer stopped halfway') } }

const parsed = (text: string) => { try { return JSON.parse(text) } catch { return text.slice(0, 2000) } }
/** Some repeat the key when they say no. It goes no further than here, not even into the log. */
const withoutKey = (text: string, headers: Record<string, string>) => ['authorization', 'x-goog-api-key'].flatMap(h => headers[h]?.replace('Bearer ', '') || []).reduce((t, key) => t.replaceAll(key, '[key]'), text)
async function open(url: string, init: RequestInit & { headers: Record<string, string> }) {
  const res = await fetch(url, { redirect: 'manual', ...init })
  if (!res.ok) throw new SaidNo(res.status, parsed(withoutKey(await res.text(), init.headers)), res.headers)
  return res
}
export async function postForm(url: string, headers: Record<string, string>, body: FormData): Promise<Json> { return (await open(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(pace.silence) })).json() }
export async function getJson(url: string, headers: Record<string, string>, body?: Json): Promise<Json> {
  const res = await open(url, { method: body ? 'POST' : 'GET', headers: { ...headers, ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(pace.list) })
  return await res.json() as Json
}

async function* lines(body: ReadableStream<Uint8Array>) {
  const text = new TextDecoder()
  let rest = ''
  for await (const chunk of body) {
    rest += text.decode(chunk, { stream: true })
    const whole = rest.split(/\r?\n/)
    rest = whole.pop()!
    yield* whole
  }
  yield rest
  yield ''
}
/** Server-sent events and one JSON object per line, both as plain objects. */
async function* events(body: ReadableStream<Uint8Array>): AsyncGenerator<Json> {
  let data: string[] = []
  for await (const line of lines(body)) {
    if (line.startsWith('{')) yield JSON.parse(line)
    else if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
    else if (!line && data.length) { const whole = data.join('\n'); data = []; if (whole !== '[DONE]') yield JSON.parse(whole) }
  }
}
/** An error that arrives as part of an answer that began well. */
function failure(e: Json): SaidNo | null {
  const error = e.type === 'response.failed' ? e.response?.error ?? {} : e.type === 'error' ? e.error ?? e : e.error ?? e.choices?.[0]?.error
  return error ? new SaidNo(Number(error.code) || 200, { error }) : null
}

export type Ask = { url: string; headers: Record<string, string>; body: Json; signal: AbortSignal; silence?: number; /** The wait before it is worth asking again. Null: not worth it. */ again: (err: unknown) => number | null }
/** One question and its answer as it comes in. Asked again only while nothing of the answer has arrived, so nothing is ever said or done twice. */
export async function* stream({ url, headers, body, signal, silence = pace.silence, again }: Ask): AsyncGenerator<Json> {
  for (let tries = 0; ; tries++) {
    const quiet = new AbortController()
    let timer = setTimeout(() => quiet.abort(), silence), begun = false
    try {
      const res = await open(url, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.any([signal, quiet.signal]) })
      const all = res.headers.get('content-type')?.startsWith('application/json') ? [await res.json() as Json] : events(res.body!)
      for await (const e of all) {
        clearTimeout(timer)
        timer = setTimeout(() => quiet.abort(), silence)
        const no = failure(e)
        if (no) throw new SaidNo(no.status, parsed(withoutKey(JSON.stringify(no.body), headers)))
        begun = true
        yield e
      }
      return
    } catch (err) {
      const stuck = quiet.signal.aborted && !signal.aborted, wait = begun || stuck || signal.aborted || tries >= pace.again.length ? null : again(err)
      if (wait === null) throw stuck ? new CutOff() : err
      await sleep(Math.max(wait, pace.again[tries]), undefined, { signal })
    } finally { clearTimeout(timer) }
  }
}
