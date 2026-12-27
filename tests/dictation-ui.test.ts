// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { COMPANIES, type CompanyKey } from '../shared/models.ts'
import { DICTATION } from '../shared/needs.ts'

const world = vi.hoisted(() => ({ app: undefined as { dictates?: boolean } | undefined, told: [] as unknown[] }))
vi.mock('../web/src/features/leads/app', () => ({ get macApp() { return world.app }, tellApp: (command: unknown) => { world.told.push(command); return Promise.resolve() } }))
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
window.matchMedia = ((q: string) => ({ matches: q === '(pointer: fine)', addEventListener() {}, removeEventListener() {} })) as never
const { queryClient } = await import('../web/src/lib/queries')
const { MODELS_KEY } = await import('../web/src/features/models/data')
const { Composer } = await import('../web/src/features/chat/composer')
const { draftOf, setDraft } = await import('../web/src/features/chat/store')

class Hears {
  static all: Hears[] = []
  onresult?: (e: unknown) => void; onerror?: (e: unknown) => void; onend?: () => void; did = ''; lang = ''
  constructor() { Hears.all.push(this) }
  start() { this.did = 'start' }
  stop() { this.did = 'stop'; this.onend?.() }
  abort() { this.did = 'abort'; this.onend?.() }
  says(...parts: string[]) { act(() => this.onresult?.({ results: parts.map(transcript => [{ transcript }]) })) }
}
class Records {
  static last: Records
  state = 'inactive'; mimeType = 'audio/webm'; ondataavailable?: (e: unknown) => void; onstop?: () => void
  constructor() { Records.last = this }
  start() { this.state = 'recording' }
  stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob(['sound']) }); this.onstop?.() }
}
const released = vi.fn(), sent: { audio: string; mime: string; seconds: number }[] = [], onSend = vi.fn()
let root: Root, answer: () => Response
const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
const box = () => document.querySelector('textarea')!
const press = (key: string) => act(async () => { box().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
const click = (label: string) => act(async () => { button(label)!.click() })
async function show(threadId = 't1', listens: CompanyKey | null = null) {
  queryClient.setQueryData(MODELS_KEY, { companies: COMPANIES.map(key => ({ key, connected: key === 'claude' })), models: [], uses: { smart: null, fast: null, best: null }, chosen: { smart: null, fast: null }, listens })
  await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, null, createElement(Composer, { threadId, onSend, onStop() {}, placeholder: 'Ask' })))))
}
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  Object.assign(window, { SpeechRecognition: Hears })
  vi.stubGlobal('MediaRecorder', Records)
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [{ stop: released }] }) } })
  answer = () => Response.json({ text: 'call Maya' })
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => { if (url.endsWith('/ai/models')) return new Promise(() => {}); if (!url.endsWith('/ai/listen')) return url.includes('/ai/threads/') ? Response.json([]) : Response.json({ error: 'Not here' }, { status: 404 }); sent.push(JSON.parse(init!.body as string)); return answer() })
  world.app = undefined; world.told = []; Hears.all = []; sent.length = 0; released.mockClear(); onSend.mockClear()
  queryClient.setDefaultOptions({ queries: { staleTime: Infinity, retry: false } })
  document.body.innerHTML = '<div></div>'
  root = createRoot(document.body.firstElementChild!)
  setDraft('t1', { text: 'Please', files: [] }); setDraft('t2', { text: '', files: [] })
})
afterEach(async () => { await act(async () => root.unmount()); queryClient.clear() })

it('writes along with the browser, after what was typed, and keeps what is typed meanwhile', async () => {
  await show(); await click('Dictate')
  const [ear] = Hears.all
  ear.says('call'); ear.says('call Maya', ' tomorrow')
  expect(box().value).toBe('Please call Maya tomorrow')
  act(() => setDraft('t1', { text: 'Please call Maya tomorrow!' }))
  ear.says('call Maya', ' tomorrow', ' and Sam')
  expect(box().value).toBe('Please call Maya tomorrow! and Sam')
  act(() => setDraft('t1', { text: 'Ask Ana.' }))
  ear.says('call Maya', ' tomorrow', ' and Sam at ten')
  expect(box().value).toBe('Ask Ana. at ten')
  await press('Escape')
  expect(ear.did).toBe('stop')
  expect(button('Dictate')).not.toBeNull()
  expect(onSend).not.toHaveBeenCalled()
})
it('stops when the question is sent, and nothing said late lands in the empty box', async () => {
  await show(); await click('Dictate')
  const [ear] = Hears.all
  ear.says('call Maya'); await press('Enter')
  expect([onSend.mock.calls.length, ear.did]).toEqual([1, 'abort'])
  act(() => setDraft('t1', { text: '' }))
  ear.says('call Maya now')
  expect(box().value).toBe('')
})
it('has the company with a key write it down, and Enter ends the recording before anything is sent', async () => {
  await show('t1', 'openai')
  expect(button('Dictate')!.title).toBe('Dictate. OpenAI writes it down')
  await click('Dictate')
  expect([Hears.all.length, button('Send')!.disabled]).toEqual([0, true])
  await press('Enter')
  await vi.waitFor(async () => { await act(async () => {}); expect(box().value).toBe('Please call Maya') })
  expect(sent).toMatchObject([{ audio: btoa('sound'), mime: 'audio/webm' }])
  expect(onSend).not.toHaveBeenCalled()
  await vi.waitFor(async () => { await act(async () => {}); expect(button('Send')!.disabled).toBe(false) })
  expect(released).toHaveBeenCalledTimes(2)
})
it('puts the cursor in the box, where Enter and Esc are heard, but not when you went on elsewhere', async () => {
  const other = document.body.appendChild(document.createElement('input'))
  await show('t1', 'openai')
  button('Dictate')!.focus(); await click('Dictate')
  expect(document.activeElement).toBe(box())
  other.focus(); await click('Stop dictating')
  await vi.waitFor(async () => { await act(async () => {}); expect([box().value, button('Dictate')?.disabled]).toEqual(['Please call Maya', false]) })
  expect(document.activeElement).toBe(other)
})
it('keeps a recording during which the computer slept', async () => {
  await show('t1', 'openai'); await click('Dictate')
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_000)
  await click('Stop dictating')
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  now.mockRestore()
  expect(sent[0].seconds).toBe(300)
})
it('waits until it is known who listens, so that nobody else hears it', async () => {
  await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, null, createElement(Composer, { threadId: 't1', onSend, onStop() {}, placeholder: 'Ask' })))))
  expect(button('Dictate')!.disabled).toBe(true)
  await show('t1', 'openai')
  expect([button('Dictate')!.disabled, button('Dictate')!.title]).toEqual([false, 'Dictate. OpenAI writes it down'])
})
it('stays off when it could not be found out who listens', async () => {
  const other = fetch
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => (url.endsWith('/ai/models') ? Response.json({ error: 'Not now' }, { status: 503 }) : other(url, init)))
  await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, null, createElement(Composer, { threadId: 't1', onSend, onStop() {}, placeholder: 'Ask' })))))
  await vi.waitFor(() => expect(queryClient.getQueryState(MODELS_KEY)?.status).toBe('error'))
  await act(async () => {})
  expect(button('Dictate')!.disabled).toBe(true)
})
it('writes it into the chat it was said in, also when another one is open by then', async () => {
  await show('t1', 'groq'); await click('Dictate'); await show('t2', 'groq')
  await vi.waitFor(async () => { await act(async () => {}); expect(draftOf('t1').text).toBe('Please call Maya') })
  expect([box().value, button('Dictate')!.disabled]).toEqual(['', false])
})
it('has the Mac write it down in the app, where the browser\'s own never works', async () => {
  world.app = { dictates: true }
  await show(); await click('Dictate')
  expect([Hears.all.length, world.told, document.activeElement]).toEqual([0, [{ do: 'dictate', on: true }], box()])
  expect(document.body.textContent).toContain('System Settings, under Keyboard')
  act(() => setDraft('t1', { text: 'Please call' }))
  expect(document.body.textContent).not.toContain('System Settings')
  await press('Enter')
  expect(world.told.at(-1)).toEqual({ do: 'dictate', on: false })
})
it('says what is missing where nothing can listen, or only pretends to', async () => {
  world.app = {}
  await show(); await click('Dictate')
  expect(document.body.textContent).toContain(DICTATION)
  expect(document.querySelector('a')!.getAttribute('href')).toBe('/settings/connections#openai')
  expect([Hears.all.length, world.told]).toEqual([0, []])
  await click('Dictate')
  expect(document.body.textContent).not.toContain(DICTATION)
  await click('Dictate'); act(() => setDraft('t1', { text: 'Please call' }))
  expect(document.body.textContent).not.toContain(DICTATION)
  await click('Dictate')
  expect(document.body.textContent).toContain(DICTATION)
  world.app = undefined
  await show('t2'); await click('Dictate')
  act(() => { Hears.all[0].onerror!({ error: 'network' }); Hears.all[0].onend!() })
  expect(document.body.textContent).toContain(DICTATION)
  await click('Dictate')
  expect([Hears.all.length, document.body.textContent!.includes(DICTATION)]).toEqual([2, false])
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  act(() => { Hears.all[1].onerror!({ error: 'network' }); Hears.all[1].onend!() })
  online.mockRestore()
  expect(document.body.textContent).not.toContain(DICTATION)
})
