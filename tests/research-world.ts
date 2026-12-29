import { vi } from 'vitest'
import type { PageAnswer, PageJob } from '../shared/accounts.ts'
import type { ModelRequest } from '../server/ai/models.ts'
import { setSecret } from '../server/lib/settings.ts'
import { answerJob, nextJob } from '../server/services/pages.ts'

type Hit = { title: string; url: string; snippet: string; date?: string }
type Asked = { query: string[]; search_type: string; max_results: number; max_tokens_per_page: number }
export const LINKED = { id: 'account-linkedin', name: 'LinkedIn', url: 'https://www.linkedin.com/' }, INSTA = { id: 'account-instagram', name: 'Instagram', url: 'https://www.instagram.com/' }
export const PROFILE = 'https://www.linkedin.com/in/maya-chen'
export const BIKES: Hit = { title: 'Acme opens a second shop', url: 'https://news.example.com/acme', snippet: 'Acme Bikes opened in Austin.', date: '2026-10-01' }

const no = (status: number, type: string, message: string) => () => new Response(JSON.stringify({ error: { type, message } }), { status })
export const found = (...results: Hit[]) => () => Response.json({ id: '1', results })
export const NO_CREDIT = no(401, 'insufficient_quota', 'You exceeded your current quota, add credits.'), REFUSED = no(401, 'invalid_api_key', 'Invalid API key provided.'), DOWN = no(500, 'server_error', 'Oops')
export const perplexity = { asked: [] as Asked[], answer: found(BIKES) as () => Response }
export function fakePerplexity() {
  const real = globalThis.fetch
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (new URL(url).host !== 'api.perplexity.ai') return real(url, init)
    perplexity.asked.push(JSON.parse(String(init.body)))
    return perplexity.answer()
  })
}
export const withKey = () => setSecret('search_key', `pplx-example${'1'.repeat(20)}`)

export const page = (text: string, more: object = {}): PageAnswer => ({ url: PROFILE, title: 'Maya Chen', text, links: [], signedOut: false, ...more })
export const desktop = { jobs: [] as PageJob[], answer: (_: PageJob): PageAnswer | null => page('Runs Acme Bikes'), stop: new AbortController() }
export function appOn() {
  desktop.stop.abort()
  const { signal } = desktop.stop = new AbortController()
  void (async () => {
    while (!signal.aborted) {
      const { job, some } = await nextJob(signal), answer = job && desktop.answer(job)
      if (!some) return
      if (job) desktop.jobs.push(job)
      if (answer) answerJob(job.id, answer)
    }
  })()
}
export const appOff = () => desktop.stop.abort()

export const use = (r: ModelRequest, name: string, args: unknown) => r.tools!.find(t => t.name === name)!.run(args)
