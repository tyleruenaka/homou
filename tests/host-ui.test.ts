import { QueryClientProvider } from '@tanstack/react-query'
import { createElement as h, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { aMonth, goodFor, nextFreeDay, outgrown, SIZES, whenFree, type HostView } from '../shared/host.ts'
import { USED_UP } from '../host/cloudflare/limits.ts'
import { vercel } from '../server/host/vercel.ts'
import { FIRST_ID, type Me } from '../shared/team.ts'

vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
vi.stubGlobal('window', {})
vi.stubGlobal('location', { search: '?stay', hash: '', pathname: '/', assign: () => {} })
const toasts = vi.hoisted(() => ({ said: [] as [string, { id?: string; description?: string }?][], gone: [] as string[] }))
vi.mock('sonner', () => ({ toast: Object.assign(() => {}, { error: (...a: [string]) => { toasts.said.push(a) }, success: () => {}, dismiss: (id: string) => { toasts.gone.push(id) } }) }))
const { ME, queryClient } = await import('../web/src/lib/queries')
const { api, showError } = await import('../web/src/lib/api')
const { ConfirmProvider } = await import('../web/src/components/app/confirm')
const { HOST } = await import('../web/src/features/settings/online-going')
const { Away } = await import('../web/src/features/settings/online-away')
const { OnlineSettings } = await import('../web/src/features/settings/online'), { Sizes, Estimates } = await import('../web/src/features/settings/memory'), { VercelSettings } = await import('../web/src/features/settings/vercel')

const VIEW: HostView = { phase: 'away', online: false, host: { key: 'vercel', name: 'Vercel' }, address: 'https://crm.example.com', since: 1, lines: ['Stopping it for a moment'], share: null, busy: false, problem: null, version: '1.1.0', onlineVersion: '1.0.0', cards: [vercel.card], leftover: false, runsOn: false, up: true, domain: null, connected: { vercel: { account: 'Example Studio' } }, stored: null, usage: null }
/** What stands on the page of the computer. */
function page(el: ReactElement, more: Partial<HostView>) {
  queryClient.setQueryData(HOST, { ...VIEW, ...more })
  const html = renderToStaticMarkup(h(QueryClientProvider, { client: queryClient }, h(MemoryRouter, null, h(ConfirmProvider, null, el))))
  return { text: html.replace(/<svg.*?<\/svg>/g, '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' '), buttons: [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map(m => m[1].replace(/<[^>]*>/g, '')), field: /aria-label="A new token for Vercel"/.test(html) }
}
beforeEach(() => { queryClient.clear(); queryClient.setQueryData(ME.queryKey, { id: FIRST_ID } as Me) })

describe('the page of the computer while the CRM runs online', () => {
  it('asks for a new token when the old one is not taken, and says where to make one', () => {
    for (const phase of ['away', 'updating'] as const) {
      const { field, buttons, text } = page(h(Away), { phase, problem: 'Vercel does not accept this token. Copy the whole token again, or make a new one.' })
      expect([field, buttons.includes('Try again'), text.includes('Make one at Vercel')], phase).toEqual([true, true, true])
    }
    expect(page(h(Away), { problem: 'Vercel has paused the project.' })).toMatchObject({ field: false, buttons: expect.arrayContaining(['Try again']) })
    expect(page(h(Away), {})).toMatchObject({ field: false, buttons: expect.not.arrayContaining(['Try again']) })
  })
  it('says that a copy still costs money only while it does', () => {
    expect(page(h(OnlineSettings), { phase: 'here', leftover: true, runsOn: true }).text).toContain('costs money')
    expect(page(h(OnlineSettings), { phase: 'here', leftover: true }).text).not.toContain('costs money')
  })
})

describe('the memory at Vercel', () => {
  const [small, next] = SIZES, memory = { gb: small.gb, region: 'iad1', next: null, problem: null }, places: [string, ReactElement, Partial<HostView>][] = [['the page of the computer', h(Away), {}], ['the card online', h(VercelSettings), { online: true }]]
  it('is on the page of the computer and on the card online, with a way to change it', () => {
    for (const [where, el, more] of places) {
      const { text, buttons } = page(el, { ...more, memory })
      expect([text.includes(`${small.gb} GB of memory Recommended for ${goodFor(small)}. About ${aMonth(small.gb, 'iad1')} a month (estimate).`), buttons.includes('Change'), /Homou gets slow|Only the person/.test(text)], where).toEqual([true, true, false])
      expect(page(el, more).text, where).not.toContain('GB of memory')
      queryClient.setQueryData(ME.queryKey, { id: 'another-owner' } as Me)
      expect(page(el, { ...more, memory }), where).toMatchObject({ text: expect.stringContaining('Only the person who set Homou up can change this.'), buttons: expect.not.arrayContaining(['Change']) })
      queryClient.setQueryData(ME.queryKey, { id: FIRST_ID } as Me)
      expect(page(el, { ...more, memory, workspaces: small.to + 1 }).text, where).toContain(outgrown(small.gb, small.to + 1))
    }
  })
  it('says what is on its way, or why that did not come', () => {
    for (const [where, el, more] of places) {
      const coming = page(el, { ...more, memory: { ...memory, next: next.gb } })
      expect([coming.text.includes(`A new machine with ${next.gb} GB is starting. Everything goes on meanwhile`), coming.buttons.includes('Change')], where).toEqual([true, false])
      expect(page(el, { ...more, memory: { ...memory, problem: 'It did not come.' } }), where).toMatchObject({ text: expect.stringContaining('It did not come.'), buttons: expect.arrayContaining(['Change']) })
    }
  })
  it('has a row for each size, with a range of prices while nobody knows the region', () => {
    const rows = (region: string | null) => page(h(Sizes, { value: small.gb, onChange: () => {}, region, has: small.gb }), {}).text
    for (const s of SIZES) for (const region of ['fra1', null]) expect(rows(region)).toContain(`About ${aMonth(s.gb, region)} a month (estimate) Recommended for ${goodFor(s)}`)
    expect(rows('fra1').match(/ now /g)).toHaveLength(1)
    expect(rows('fra1')).toContain(`${small.gb} GB now`)
    expect(page(h(Estimates), {}).text.trim()).toBe('These are estimates. Vercel sets the prices and bills you directly, not Homou. Your cost depends on your region and how much you use, and Vercel can change its prices. Check current prices at Vercel Last checked December 28, 2026')
  })
  it('is an estimate wherever a price of Vercel stands', () => {
    expect(vercel.card.price).toBe(`From about ${aMonth(SIZES[0].gb)} a month at Vercel, depending on your region, with their Pro plan included (estimate)`)
    expect(vercel.card.facts.join(' ').match(/[^ ]+ [^ ]*\$\d+/g)).toEqual(['about $20', 'about $20'])
    for (const connected of [{}, VIEW.connected]) expect(page(h(VercelSettings), { phase: 'here', connected }).text).toMatch(/\(estimate\)\..*These are estimates\. Vercel sets the prices.*Last checked/)
  })
})

describe('the free day at Cloudflare', () => {
  it('shows how much of it is used, and nothing where there is no such limit', () => {
    const until = nextFreeDay(), online = { online: true, host: { key: 'cloudflare', name: 'Cloudflare' } } as const, { text } = page(h(OnlineSettings), { ...online, usage: { share: 0.629, until } })
    expect(text).toContain('free limit for today: 62% used')
    expect(text).toContain(`Starts again ${whenFree(until)}`)
    expect(page(h(OnlineSettings), online).text).not.toContain('free limit')
  })
  it('says once that the CRM has stopped, however much fails, and takes it back when it works again', async () => {
    const until = nextFreeDay(), answer = (status: number, body: unknown) => vi.stubGlobal('fetch', async () => Response.json(body, { status }))
    answer(503, { error: USED_UP, code: 'used_up', data: { until } })
    for (let i = 0; i < 3; i++) await api.get('/tags').catch(showError)
    expect(new Set(toasts.said.map(([title, o]) => `${o?.id}: ${title}`))).toEqual(new Set(['used_up: Your CRM has stopped for today']))
    expect(toasts.said[0][1]!.description).toContain(`goes on by itself ${whenFree(until)}`)
    await expect(api.get('/tags')).rejects.toThrow(`by itself ${whenFree(until)}.`)
    vi.useFakeTimers()
    toasts.gone.length = 0
    answer(200, [])
    await api.get('/tags')
    answer(503, { error: USED_UP, code: 'used_up', data: { until } })
    await api.get('/tags').catch(showError)
    vi.advanceTimersByTime(5000)
    expect(toasts.gone).not.toContain('used_up')
    answer(200, [])
    await api.get('/tags'); await api.get('/tags')
    vi.advanceTimersByTime(5000)
    expect(toasts.gone.filter(id => id === 'used_up')).toHaveLength(1)
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
})
