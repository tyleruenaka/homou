import { setTimeout as sleep } from 'node:timers/promises'
import { AppError, needs } from '../lib/errors.ts'
import { otherKey } from '../lib/keys.ts'
import { getSetting, removeSetting, setSecret } from '../lib/settings.ts'

type Search = { queries: string[]; kind: 'web' | 'fast' | 'people'; results: number; words: number }
type Answer = { found: { title: string; url: string; text: string; date: string | null }[]; usd: number }
type Page = { title: string; url: string; snippet: string; date?: string; last_updated?: string }
type Trouble = { code: string; message: string }

const KEY = 'search_key', TROUBLE = 'search_trouble', TOKENS_PER_WORD = 1.4
export const TRY_SEARCH: Search = { queries: ['What is a CRM?'], kind: 'fast', results: 1, words: 50 }

const savedKey = () => getSetting<string>(KEY), trouble = () => getSetting<Trouble>(TROUBLE)
export const searchReady = () => !!savedKey() && trouble()?.code !== 'not_connected'
export const searchStatus = () => { const key = savedKey(); return key ? { keyHint: key.slice(-4), trouble: trouble() } : null }

export async function connectSearch(key: string) {
  if (!/^pplx-[\w-]{20,}$/.test(key)) {
    const other = otherKey(key, 'a Perplexity key')
    throw new AppError(other ? `${other} A Perplexity key starts with pplx-.` : 'That is not a whole Perplexity key. It starts with pplx-. Copy all of it and paste it again.')
  }
  await ask(key, TRY_SEARCH)
  removeSetting(TROUBLE)
  setSecret(KEY, key)
}
export function disconnectSearch() {
  removeSetting(KEY)
  removeSetting(TROUBLE)
}

export async function searchWeb(input: Search, signal?: AbortSignal): Promise<Answer> {
  const key = savedKey()
  if (!key) throw needs('search')
  try {
    const answer = await ask(key, input, signal)
    if (trouble()) removeSetting(TROUBLE)
    return answer
  } catch (err) {
    if (err instanceof AppError && ['not_connected', 'search_credit'].includes(err.code) && savedKey() === key) setSecret(TROUBLE, { code: err.code, message: err.message } satisfies Trouble)
    throw err
  }
}

async function ask(key: string, input: Search, signal?: AbortSignal, again = true): Promise<Answer> {
  const { queries, kind, results, words } = input, late = AbortSignal.timeout(30_000)
  let res: Response, said
  try {
    res = await fetch('https://api.perplexity.ai/search', {
      method: 'POST', redirect: 'manual', signal: signal ? AbortSignal.any([signal, late]) : late, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ query: queries, search_type: kind, max_results: results, max_tokens_per_page: Math.ceil(words * TOKENS_PER_WORD) }),
    })
    said = await (res.ok ? res.json() : res.text())
  } catch (err) {
    if (signal?.aborted) throw err
    throw new AppError(late.aborted ? 'Perplexity took too long to answer. Try again.' : 'Perplexity could not be reached. Check the internet connection on this computer.', { status: 503, code: 'offline', data: 'search' })
  }
  const { ok, status } = res
  if (ok) return { found: (said.results as Page[]).map(p => ({ title: p.title, url: p.url, text: p.snippet, date: p.date ?? p.last_updated ?? null })), usd: kind === 'fast' ? 0.001 : 0.005 }
  if (status === 402 || ([401, 403, 429].includes(status) && /credit|quota/i.test(said))) throw new AppError('Your Perplexity account is out of credit. Add some there, then try again.', { status: 402, code: 'search_credit', data: 'search' })
  if (status === 401) throw new AppError('Perplexity does not accept your key. Make a new one there and paste it.', { status: 409, code: 'not_connected', data: 'search' })
  if (status === 429 && again) {
    await sleep(Math.min(Number(res.headers.get('retry-after')) || 1, 5) * 1000, undefined, { signal })
    return ask(key, input, signal, false)
  }
  if (status === 429) throw new AppError('Perplexity asks us to wait a little before searching again', { status: 429, code: 'ai_busy', data: 'search' })
  throw new AppError(`Perplexity had a problem (${status}). Try again later.`, { status: 502, code: status >= 500 ? 'offline' : 'search_failed', data: 'search' })
}
