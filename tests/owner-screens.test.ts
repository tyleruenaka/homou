// @vitest-environment jsdom
import fs from 'node:fs'
import path from 'node:path'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { COMPANIES, plainName, type CompanyKey, type Model, type ModelsView } from '../shared/models.ts'
import { NEEDS } from '../shared/needs.ts'
import { MODELS_KEY } from '../web/src/features/models/data'
import { ModelPicker } from '../web/src/features/models/picker'
import { ByItself } from '../web/src/features/needs/by-itself'
import { ConfirmProvider } from '../web/src/components/app/confirm'
import { SidebarProvider } from '../web/src/components/ui/sidebar'
import { TooltipProvider } from '../web/src/components/ui/tooltip'
import { noteOf, PersonState } from '../web/src/features/workflows/parts'
import HomePage from '../web/src/pages/home'
import { NEED_STATES, queryClient } from '../web/src/lib/queries'

vi.mock('../web/src/features/conversations/email-body', () => ({ EmailBody: () => null }))
vi.mock('../web/src/features/conversations/email-editor', () => ({ EmailEditor: () => null }))

const SRC = path.resolve(import.meta.dirname, '../web/src'), read = (file: string) => fs.readFileSync(path.join(SRC, file), 'utf8')
const html = (el: ReactNode) => renderToStaticMarkup(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, null, el)))
afterEach(() => queryClient.clear())

describe('nothing is said twice', () => {
  it('has one place for the news that something is connected, so the next one takes over from it', () => {
    const files = fs.readdirSync(SRC, { recursive: true }).map(String).filter(f => f.endsWith('.tsx') || f.endsWith('.ts'))
    const news = files.flatMap(f => read(f).split('\n').filter(l => /toast\.success\(`?'?[^)]*(is connected|Connected to|is in your CRM now)/.test(l)).map(l => [f, l] as const))
    expect(news.length).toBeGreaterThan(3)
    // Twilio's is only shown when the bar at the top does not say it.
    expect(news.filter(([, l]) => !/id: 'connected'/.test(l) && !/!trip\.get\(\)/.test(l)).map(([f]) => f)).toEqual([])
  })
  it('leaves out why somebody is through when that is what it says already', () => {
    expect([['Unsubscribed', 'They unsubscribed'], ['Replied', 'They replied'], ['Failed: no address', 'no address'], ['Stopped', null]].map(([where, note]) => noteOf({ where: where!, note }))).toEqual([null, null, null, null])
    expect(noteOf({ where: 'Stopped', note: 'You stopped it' })).toBe('You stopped it')
    expect(html(createElement(PersonState, { person: { status: 'unsubscribed', where: 'Unsubscribed', note: 'They unsubscribed' } })).match(/nsubscribed/g)).toHaveLength(2) // Once to read and once in the title.
  })
  it('does not name the end of a key inside its card, because the card begins with it', () => {
    expect(read('features/settings/ai-models.tsx')).not.toMatch(/keyHint/)
  })
})

it('names what writes by itself, and not what is finished', () => {
  const email = { id: 's', type: 'send_email', config: {} }, w = (id: string, name: string, more = {}) => ({ id, name, status: 'published', practice: false, finishedAt: null, draft: { triggers: [], steps: [email] }, ...more })
  queryClient.setQueryData(NEED_STATES.queryKey, Object.fromEntries(Object.keys(NEEDS).map(k => [k, 'on'])) as never)
  queryClient.setQueryData(['workflows', 'list'], [w('1', 'Welcome'), w('2', 'Autumn list', { finishedAt: 1 }), w('3', 'Trial', { practice: true })])
  queryClient.setQueryData(['agents', 'list'], [])
  const text = html(createElement(ByItself, { by: 'email' }))
  expect(text).toContain('Welcome')
  expect(text).not.toMatch(/Autumn list|Trial/)
})

it('begins every row of the setup list with one sign, and says what is left where something is half connected', () => {
  const setup = [['about', 'What you do'], ['ai', 'AI models'], ['email', 'Email and calendar'], ['texts', 'Texts and calls'], ['data', 'Data and backup']].map(([key, label]) => ({ key, label, done: false, link: '/settings/connections' }))
  const day = new Date().setHours(0, 0, 0, 0)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  queryClient.setQueryData(['dashboard', 'today', day], { waiting: [], tasks: [], appointments: [], stalled: [], counts: { newContacts7d: 0, openDeals: 0, openValueCents: 0, wonValueCents30d: 0, wonDeals30d: 0 }, setup, practiced: false })
  queryClient.setQueryData(NEED_STATES.queryKey, { ...Object.fromEntries(Object.keys(NEEDS).map(k => [k, 'off'])), phone: 'soon' } as never)
  document.body.innerHTML = html(createElement(SidebarProvider, null, createElement(HomePage)))
  const rows = [...document.querySelectorAll('[aria-label="Get set up"] li')].filter(r => r.querySelector('[aria-label="To do"]'))
  expect(rows).toHaveLength(setup.length)
  for (const r of rows) expect([...r.children].findIndex(c => c.tagName === 'SPAN'), r.textContent!).toBe(2)
  expect(rows[1].querySelector('[role=img]')!.getAttribute('aria-label')).toBe('Claude, ChatGPT, Gemini, Grok')
  expect(rows.map(r => r.querySelector('button')?.textContent)).toEqual([undefined, 'Connect', 'Connect', 'Get a number', 'Connect'])
  // A number is enough for calls. Texts to US phones wait for the registration, and the list is gone before anybody hears of it.
  const texts = (us: string) => {
    queryClient.setQueryData(['dashboard', 'today', day], (old: any) => ({ ...old, setup: setup.map(s => ({ ...s, done: s.key === 'texts' })) }))
    queryClient.setQueryData(NEED_STATES.queryKey, (old: any) => ({ ...old, phone: 'on', us_texts: us }))
    document.body.innerHTML = html(createElement(SidebarProvider, null, createElement(HomePage)))
    return [...document.querySelectorAll('[aria-label="Get set up"] li')].find(r => r.querySelector('[aria-label="Done"]'))!.querySelector('a')?.textContent
  }
  expect(texts('off')).toBe('Register to text US phones')
  expect(texts('soon')).toBeUndefined()
  document.body.innerHTML = ''
})

it('says the time of a task on Home only when it has one', async () => {
  const day = new Date().setHours(0, 0, 0, 0), at = (h: number, m: number) => new Date(day).setHours(h, m, 0, 0), task = (id: string, dueAt: number) => ({ id, title: id, type: 'todo', priority: 'none', dueAt, completedAt: null, contactId: null, contactName: null, repeat: null })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  queryClient.setQueryData(['dashboard', 'today', day], { waiting: [], tasks: [task('any time', at(23, 59)), task('at three', at(15, 0))], appointments: [], stalled: [], counts: { newContacts7d: 1, openDeals: 0, openValueCents: 0, wonValueCents30d: 0, wonDeals30d: 0 }, setup: [], practiced: false })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } })
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, null, createElement(TooltipProvider, null, createElement(ConfirmProvider, null, createElement(SidebarProvider, null, createElement(HomePage))))))))
  const rows = Object.fromEntries([...document.querySelectorAll('li')].filter(r => r.querySelector('a[href^="/tasks?open"]')).map(r => [r.querySelector('a')!.textContent, r.textContent]))
  expect(rows['any time']).toMatch(/Today$/)
  expect(rows['at three']).toMatch(/3:00 PM$/)
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

it('shows every change at once to people who want less motion', () => {
  const [, rules = ''] = /@media \(prefers-reduced-motion: reduce\) \{\n([\s\S]*?)\n\}/.exec(read('index.css')) ?? []
  // With any time at all, every element shows each change one picture late: columns jump and paddings come after.
  expect(rules).toContain('transition-duration: 0s !important')
  // What goes round for ever would stand somewhere else in every picture: waiting circles jumped and grey bars flashed.
  expect(rules).toMatch(/\*, ::before, ::after \{[^}]*animation-iteration-count: 1 !important/)
  // Grey bars still wait a moment, or they flash on every screen.
  expect(rules).toMatch(/\[data-slot='skeleton'\] \{ animation-duration: 0\.01ms, 250ms !important; \}/)
})

describe('the list of models', () => {
  const model = (company: CompanyKey, id: string, tier: Model['tier']): Model => ({ id: `${company}/${id}`, company, name: plainName(`${company}/${id}`), top: true, tier, price: { input: 2, output: 10 }, can: { tools: true, pictures: true, pdf: true }, context: 1_000_000 })
  async function open(on: readonly CompanyKey[], look: (list: HTMLElement) => Promise<void>) {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }, matchMedia: () => ({ matches: false }) })
    Element.prototype.scrollIntoView = () => {}
    const models = on.flatMap(c => [model(c, `${c}-everyday`, 'smart'), model(c, `${c}-small`, 'fast')])
    const companies = COMPANIES.map(key => ({ key, connected: on.includes(key), mode: on.includes(key) ? 'key' : null, keyHint: null, signin: null, address: null, problem: null, spentThisMonthUsd: 0, listedAt: 1 }))
    queryClient.setQueryData(MODELS_KEY, { companies, models, uses: { smart: models[0].id, fast: models[1].id, best: null }, chosen: { smart: null, fast: null } } as ModelsView)
    const root = createRoot(document.body.appendChild(document.createElement('div')))
    await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, null, createElement(ModelPicker, { value: 'smart', onChange: () => {} })))))
    await act(async () => document.querySelector<HTMLElement>('[role=combobox]')!.click())
    await look(document.querySelector<HTMLElement>('[data-slot=popover-content]')!)
    await act(async () => root.unmount()); document.body.innerHTML = ''
  }
  it('finds one by what it is good for, and offers another company only while there is one', async () => {
    await open(COMPANIES, async list => {
      const rows = () => [...list.querySelectorAll('[role=option]')].map(r => r.textContent), box = list.querySelector('input')!
      expect(rows()).toHaveLength(COMPANIES.length * 2 + 1)
      await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, 'cheap'); box.dispatchEvent(new Event('input', { bubbles: true })) })
      expect(rows()).toHaveLength(COMPANIES.length); expect(rows().every(r => /small/i.test(r!))).toBe(true)
      expect(list.textContent).not.toContain('Connect another AI')
    })
    await open(['claude', 'openai', 'gemini', 'grok', 'mistral'], async list => expect(list.textContent).toContain('Connect another AI'))
  })
  it('keeps its height when it opened upwards, so the box you type in stays where it is', async () => {
    for (const [side, kept] of [['top', '400px'], ['bottom', '']]) await open(COMPANIES, async list => {
      list.dataset.side = side; Object.defineProperty(list, 'offsetHeight', { value: 400 })
      await act(() => new Promise<void>(done => setTimeout(done, 80)))
      expect(list.style.minHeight).toBe(kept)
    })
  })
})
