// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Account } from '../shared/accounts'
import { NEEDS } from '../shared/needs'
import type { WorkflowGraph } from '../shared/types'
import { newStep, stepDef } from '../shared/workflows'

const { asked, server } = vi.hoisted(() => ({ asked: [] as [string, string, unknown?][], server: { answer: (_method: string, _path: string, _body?: any): unknown => new Promise(() => {}) } }))
vi.mock('@/lib/api', async original => {
  const ask = (method: string) => async (path: string, body?: unknown) => { asked.push(body === undefined ? [method, path] : [method, path, body]); return server.answer(method, path, body) }
  return { ...await original<object>(), api: { get: ask('GET'), post: ask('POST'), put: ask('PUT'), patch: ask('PATCH'), del: ask('DELETE') } }
})

const LINKEDIN: Account = { id: 'account-linkedin-1', name: 'LinkedIn', url: 'https://www.linkedin.com', signedOut: false }, FORUM: Account = { id: 'account-forum-0001', name: 'Forum', url: 'https://forum.example.com/', signedOut: true }
const TEAM = { alone: false, team: [{ id: 'owner', name: 'Maya Chen', status: 'active' }, { id: 'kim', name: 'Kim Lee', status: 'active' }] }, KIM = { id: 'kim', role: 'admin', rights: {}, ...TEAM }
const HERE = { mac: false, built: false, inApp: false, unread: 0, awake: false }
let root: Root, said: any[], config: Record<string, any>, looksSignedIn: boolean, openedAt: string, endedAt: string | null

type Scene = { accounts?: Account[]; ticked?: string[]; me?: object; app?: 'new' | 'old'; about?: object; needs?: string[] }
async function show({ accounts = [], ticked, me = {}, app, about, needs = Object.keys(NEEDS) }: Scene = {}) {
  vi.resetModules()
  if (app) Object.assign(window, { crmApp: { accounts: app === 'new' || undefined, send: async (c: any) => { if (c.do === 'open') openedAt = new URL(c.url).origin; said.push(c.do === 'open' ? `open ${c.id.slice(0, 8)} ${c.url}` : ['close', 'signed-in', 'forget'].includes(c.do) ? `${c.do} ${c.id.slice(0, 8)}` : null); return c.do === 'signed-in' ? { in: looksSignedIn, url: endedAt ?? openedAt } : c.do === 'about' ? about ?? null : null }, listen: () => () => {} } })
  const { queryClient } = await import('../web/src/lib/queries'), { ItemPanel } = await import('../web/src/features/workflows/panel'), { BuilderContext, CardsContext } = await import('../web/src/features/workflows/context'), { ConfirmProvider } = await import('../web/src/components/app/confirm'), { NO_NAMES } = await import('../web/src/features/workflows/describe')
  for (const [key, data] of [[['me'], { id: 'owner', role: 'owner', alone: true, team: [], door: 'home', ...me }], [['prefs'], {}], [['accounts', 'list'], accounts], [['leads', 'app'], HERE], [['needs'], Object.fromEntries(Object.keys(NEEDS).map(k => [k, needs.includes(k) ? 'on' : 'off']))], [['contacts', 'search', ''], { rows: [{ id: 'c1', name: 'Elena Vasquez', firstName: 'Elena' }], total: 1 }]] as const) queryClient.setQueryData(key, data)
  const blank: WorkflowGraph = { triggers: [], steps: [] }, step = newStep(blank, 'ai_research')
  const first: WorkflowGraph = { triggers: [], steps: [{ ...step, config: { ...step.config, prompt: 'Look them up', ...(ticked && { accounts: ticked }) } }] }
  const Screen = () => {
    const [graph, setGraph] = useState(first)
    config = graph.steps[0].config
    const value = { workflowId: 'w1', graph, selected: step.id, names: NO_NAMES, problems: new Map(), ways: new Map(), select: () => {}, draft: { graph, edit: (fn: (g: WorkflowGraph) => WorkflowGraph) => setGraph(fn), flush: async () => {} } } as any
    return createElement(BuilderContext, { value }, createElement(CardsContext, { value }, createElement(ItemPanel)))
  }
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, null, createElement(ConfirmProvider, null, createElement(Screen))))))
  return queryClient
}
const text = (el: Element | null | undefined = document.body) => el?.textContent ?? null, dialog = () => document.querySelector('[role=dialog], [role=alertdialog]')
const named = (name: string, within: ParentNode = dialog() ?? document) => { const found = [...within.querySelectorAll<HTMLElement>('button, a, label, [role=menuitem]')].findLast(b => (b.getAttribute('aria-label') ?? [...b.childNodes].filter(n => !(n instanceof SVGElement)).map(n => n.textContent).join('')).trim() === name); if (!found) throw new Error(`Nothing is called ${name}`); return found }
const press = (name: string) => act(async () => { const el = named(name); el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })); el.click(); await new Promise(done => setTimeout(done, 20)) })
const type = (value: string) => act(async () => { const box = document.querySelector<HTMLInputElement>('#account-url')!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, value); box.dispatchEvent(new Event('input', { bubbles: true })) })
const rows = () => [...document.querySelectorAll('ul[aria-label="Accounts it can use"] li')].map(li => [text(li.querySelector('label > span')), li.querySelector('[role=checkbox]')!.getAttribute('aria-checked') === 'true', ...[...li.children].slice(1).map(x => x.getAttribute('aria-label') ?? text(x))])
const changes = () => asked.filter(([method]) => method !== 'GET')

beforeEach(() => {
  said = []; asked.length = 0; looksSignedIn = true; endedAt = null; server.answer = () => new Promise(() => {})
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }, PointerEvent: globalThis.PointerEvent ?? MouseEvent, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
  Object.assign(Element.prototype, { scrollIntoView() {}, hasPointerCapture: () => false, animate: () => {} }); document.elementFromPoint = () => null
})
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ''; delete (window as { crmApp?: unknown }).crmApp })

describe('the accounts of a step', () => {
  it('says what they are for while there is none', async () => {
    await show()
    expect(text()).toMatch(/Without one, AI looks at the public web only\. With one it can also read a site you are signed in to, such as LinkedIn\.Add an account/)
    expect(text()).not.toMatch(/Go on by itself|Uses your accounts/)
  })
  it('ticks them, says what that means, and then asks whether people go on by themselves', async () => {
    await show({ accounts: [LINKEDIN, FORUM] })
    expect(rows()).toEqual([['LinkedIn', false, 'Signed in', 'More for LinkedIn'], ['Forum', false, 'Signed out', 'Sign in', 'More for Forum']])
    await act(async () => document.querySelector<HTMLElement>('li [role=checkbox]')!.click())
    expect(config.accounts).toEqual([LINKEDIN.id])
    expect(text()).toMatch(/Uses your accounts, so your computer has to be on with Homou open\. If it is off, people wait here\.Go on by itself when your computer is back/)
    await act(async () => document.querySelector<HTMLElement>('li [role=checkbox]')!.click())
    expect(config.accounts).toBeUndefined()
    expect(text()).not.toMatch(/Go on by itself|Uses your accounts/)
  })
  it('lets one that was removed be taken out', async () => {
    await show({ accounts: [LINKEDIN], ticked: ['account-gone-0001'] })
    expect(rows()[1]).toEqual(['Removed account', true])
    await act(async () => document.querySelectorAll<HTMLElement>('li [role=checkbox]')[1].click())
    expect([rows().length, config.accounts]).toEqual([1, undefined])
  })
  it('removes one after saying what stops, and brings it back when the server says no', async () => {
    const remove = async () => { await press('More for LinkedIn'); await act(async () => named('Remove', document.querySelector('[role=menu]')!).click()) }
    await show({ accounts: [LINKEDIN, FORUM], ticked: [LINKEDIN.id] }); await remove()
    expect(text(dialog())).toMatch(/Remove LinkedIn\?.*Steps that use it stop working until you choose another account there/)
    await press('Cancel'); expect(changes()).toEqual([])
    server.answer = method => { if (method === 'DELETE') throw new Error('No') ; return [LINKEDIN, FORUM] }
    await remove(); await press('Remove')
    expect(changes()).toEqual([['DELETE', `/accounts/${LINKEDIN.id}`]])
    await vi.waitFor(() => act(async () => { expect([rows().length, config.accounts]).toEqual([2, [LINKEDIN.id]]) }))
    server.answer = () => [FORUM]
    await remove(); await press('Remove')
    expect([rows().map(r => r[0]), config.accounts]).toEqual([['Forum'], undefined])
  })
})

describe('who can add an account, and where', () => {
  it('leads to the app from a browser', async () => {
    await show(); await press('Add an account')
    expect(text(dialog())).toMatch(/^You need the Homou desktop app for this.*Your sign-in never leaves that computer/)
    expect(named('Get the app').getAttribute('href')).toBe('https://homou.io/#download')
  })
  it('asks for a newer app where this one cannot sign in', async () => {
    await show({ app: 'old' }); await press('Add an account')
    expect(text(dialog())).toMatch(/^Update the app first.*run "npm run app" again/)
  })
  it('leads to the updates in the app people download', async () => {
    await show({ app: 'old', about: { version: '1.0.0', update: { state: 'current', version: null }, withComputer: false } }); await press('Add an account')
    expect(text(dialog())).not.toMatch(/Terminal/); expect(named('See updates').getAttribute('href')).toBe('/settings/data')
  })
  it('tells a teammate whom to ask, also in the app, and lets them neither sign in nor remove', async () => {
    await show({ me: KIM, app: 'new', accounts: [LINKEDIN, FORUM], ticked: [LINKEDIN.id] })
    expect(rows()).toEqual([['LinkedIn', true, 'Signed in'], ['Forum', false, 'Signed out']])
    expect(text()).toMatch(/Uses accounts that Maya Chen signed in to, so that computer has to be on with Homou open\. If it is off, people wait here\./)
    await press('Add an account'); expect(text(dialog())).toMatch(/^Ask Maya Chen to add an account/)
  })
})

describe('signing in, in the app', () => {
  const both = (saved: unknown[] = []) => { server.answer = (method, path, body) => (method !== 'POST' ? new Promise(() => {}) : path === '/accounts' ? saved.concat({ ...body, signedOut: false }) : [{ ...FORUM, signedOut: false }]) }
  it('opens the real page, saves the account after Done, ticks it and closes the page', async () => {
    both(); await show({ app: 'new' }); await press('Add an account'); await press('LinkedIn')
    expect(text(dialog())).toMatch(/^Sign in to LinkedInSign in like you normally do, then click Done\./); expect(text(dialog())).not.toMatch(/Other owners/)
    expect(dialog()!.querySelector('[data-platform]')).not.toBeNull(); expect(said).toContain('open account- https://www.linkedin.com'); expect(changes()).toEqual([])
    await press('Done')
    const [[method, path, body]] = changes() as [string, string, Account][]
    expect([method, path, body]).toEqual(['POST', '/accounts', { id: expect.stringMatching(/^account-/), name: 'LinkedIn', url: 'https://www.linkedin.com' }])
    expect([dialog(), config.accounts, rows()]).toEqual([null, [body.id], [['LinkedIn', true, 'Signed in', 'More for LinkedIn']]])
    expect(said.filter(Boolean).slice(-2)).toEqual(['signed-in account-', 'close account-'])
  })
  it('saves it where the sign-in ended, also for one that is there and has moved since', async () => {
    endedAt = 'https://x.com'; both(); await show({ app: 'new' }); await press('Add an account'); await type('twitter.com'); await press('Open'); await press('Done')
    expect(changes()).toEqual([['POST', '/accounts', expect.objectContaining({ url: 'https://x.com' })]])
    await act(async () => root.unmount()); document.body.innerHTML = ''; asked.length = 0
    endedAt = 'https://forum.example.net'; await show({ app: 'new', accounts: [FORUM] }); await press('Sign in'); await press('Done')
    expect(changes()).toEqual([['POST', '/accounts', { id: FORUM.id, name: 'Forum', url: 'https://forum.example.net' }]]); expect(said).not.toContain('forget account-')
  })
  it('says when it still looks like a sign-in page, and takes it anyway only when asked to', async () => {
    looksSignedIn = false; both(); await show({ app: 'new' }); await press('Add an account'); await press('LinkedIn'); await press('Done')
    expect(text(dialog())).toMatch(/This still looks like a sign-in page/); expect(changes()).toEqual([])
    await press('Use it anyway'); expect(changes().map(c => c[1])).toEqual(['/accounts']); expect(dialog()).toBeNull(); expect(said).not.toContain('forget account-')
  })
  it('stays open when the server does not take it', async () => {
    server.answer = method => { if (method === 'POST') throw new Error('No'); return new Promise(() => {}) }
    await show({ app: 'new' }); await press('Add an account'); await press('LinkedIn'); await press('Done')
    expect(text(dialog())).toMatch(/^Sign in to LinkedIn/); expect(said).not.toContain('close account-')
  })
  it('closes the page and saves nothing when the window is closed', async () => {
    both(); await show({ app: 'new' }); await press('Add an account'); await press('LinkedIn')
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect([dialog(), said.filter(Boolean).slice(-2), changes()]).toEqual([null, ['close account-', 'forget account-'], []])
  })
  it('forgets a new sign-in that was not saved, however the window goes away, and never one that is there', async () => {
    const leave = { close: () => press('Close'), page: () => act(async () => { dispatchEvent(new Event('pagehide')) }), screen: () => act(async () => root.render(null)) }, forgotten = () => said.includes('forget account-')
    for (const [how, go] of Object.entries(leave)) for (const signedIn of [true, false]) {
      looksSignedIn = signedIn; said = []; both(); server.answer = method => { if (method === 'POST') throw new Error('No'); return new Promise(() => {}) }
      await show({ app: 'new', accounts: [FORUM] }); await press('Add an account'); await press('LinkedIn'); await press('Done'); expect(forgotten()).toBe(false)
      await go(); expect(forgotten(), how).toBe(true)
      await act(async () => root.unmount()); document.body.innerHTML = ''; said = []
      await show({ app: 'new', accounts: [FORUM] }); await press('Sign in'); await press('Done'); await go()
      expect([said.includes('close account-'), forgotten()], how).toEqual([true, false])
      await act(async () => root.unmount()); document.body.innerHTML = ''
    }
    root = createRoot(document.body)
  })
  it('keeps the sign-in when the window is closed while it is being saved, and forgets it when that did not work', async () => {
    for (const works of [true, false]) {
      let answer = () => {}
      said = []; server.answer = (method, _, body) => (method !== 'POST' ? new Promise(() => {}) : new Promise((yes, no) => { answer = () => (works ? yes([{ ...body, signedOut: false }]) : no(new Error('No'))) }))
      await show({ app: 'new' }); await press('Add an account'); await press('LinkedIn'); await press('Done'); await press('Close')
      expect([dialog(), said.at(-1)]).toEqual([null, 'close account-'])
      await act(async () => { answer(); await new Promise(done => setTimeout(done, 20)) }); expect(said.includes('forget account-')).toBe(!works)
      await act(async () => root.unmount()); document.body.innerHTML = ''
    }
    root = createRoot(document.body)
  })
  it('signs in again to one that is signed out, and leaves the tick alone', async () => {
    both(); await show({ app: 'new', accounts: [FORUM] }); await press('Sign in')
    expect(said).toContain('open account- https://forum.example.com/'); await press('Done')
    expect(changes()).toEqual([['POST', `/accounts/${FORUM.id}/in`]]); expect(rows()).toEqual([['Forum', false, 'Signed in', 'More for Forum']]); expect(config.accounts).toBeUndefined()
  })
  it('takes any address, and uses the account that is there for the same site', async () => {
    both([LINKEDIN]); await show({ app: 'new', accounts: [LINKEDIN] }); await press('Add an account')
    expect(() => named('LinkedIn')).toThrow(); expect(named('Instagram')).toBeTruthy()
    await type('not an address'); await press('Open'); expect(text(dialog())).toMatch(/^Add an account/)
    await type('http://app.example.com/login'); await press('Open')
    expect(text(dialog())).toMatch(/^Sign in to Example/); expect(said).toContain('open account- https://app.example.com')
    await press('Close'); await press('Add an account'); await type('uk.linkedin.com/in/someone'); await press('Open'); await press('Done')
    expect(changes()).toEqual([['POST', `/accounts/${LINKEDIN.id}/in`]]); expect(config.accounts).toEqual([LINKEDIN.id])
  })
  it('says that other owners can use it too, once there is a team', async () => {
    await show({ app: 'new', me: TEAM }); await press('Add an account'); await press('LinkedIn')
    expect(text(dialog())).toMatch(/Other owners can use it too\./)
  })
})

describe('the rest of the step', () => {
  it('needs Perplexity only for the public web', async () => {
    await show({ needs: [], accounts: [LINKEDIN] }); expect(text()).toMatch(/This needs AI.*This needs Perplexity/)
    await act(async () => root.unmount()); document.body.innerHTML = ''
    await show({ needs: [], accounts: [LINKEDIN], ticked: [LINKEDIN.id] }); expect(text()).toMatch(/This needs AI/); expect(text()).not.toMatch(/This needs Perplexity/)
  })
  it('keeps the model under More options, and offers none that cannot look things up', async () => {
    const client = await show(), able = { tools: true, pictures: true, pdf: true }, model = (id: string, can = able) => ({ id, company: 'openai', name: id, top: true, tier: null, price: null, can, context: 100_000 })
    await act(async () => { client.setQueryData(['ai', 'models'], { companies: [{ key: 'openai', connected: true, mode: 'key', problem: null, listedAt: 1 }], models: [model('openai/reads'), model('openai/writes', { ...able, tools: false })], uses: { smart: 'openai/reads', fast: 'openai/reads', best: 'openai/reads' }, chosen: {} }) })
    expect(document.querySelector('#cfg-model')).toBeNull()
    await press('More options'); expect(text(document.querySelector('#cfg-model'))).toBe('openai/readsQuick jobs')
    await act(async () => document.querySelector<HTMLElement>('#cfg-model')!.click())
    expect([...document.querySelectorAll('[role=option]')].filter(o => o.getAttribute('aria-disabled') === 'true').map(text)).toEqual([expect.stringMatching(/^openai\/writesCannot look things up/)])
  })
  it('says that it takes minutes, and shows what was found without the words of the log', async () => {
    let done = (_: unknown) => {}
    server.answer = (method, path) => (path === '/workflows/w1/test' ? new Promise(resolve => { done = resolve }) : new Promise(() => {}))
    await show(); await press('Try it')
    expect(text()).toMatch(/Looking things up\. This can take a few minutes\./)
    await act(async () => done({ logs: [{ status: 'done', detail: 'AI found: Acme opened a second office' }] }))
    expect(text(document.querySelector('[aria-label="Try it"]'))).toMatch(/Acme opened a second office/); expect(text()).not.toMatch(/AI found:/)
  })
  it('has a line on its card, an icon of its own, and is found by what people look for', async () => {
    await show({ needs: Object.keys(NEEDS).filter(k => k !== 'search') })
    const { stepLine, NO_NAMES } = await import('../web/src/features/workflows/describe'), { ICONS } = await import('../web/src/features/workflows/icons'), { StepPicker } = await import('../web/src/features/workflows/picker'), { missingFor, notYet } = await import('../web/src/features/workflows/needs')
    const { queryClient } = await import('../web/src/lib/queries'), blank: WorkflowGraph = { triggers: [], steps: [] }, step = newStep(blank, 'ai_research'), states = queryClient.getQueryData<any>(['needs'])
    const line = (more: object) => stepLine({ ...step, config: { ...step.config, ...more } }, blank, NO_NAMES)
    expect([line({}), line({ prompt: 'Look up {{contact.name}}' }), stepDef('ai_research')!.icon in ICONS]).toEqual(['Say what to find out', 'Look up [Name]', true])
    const missing = (more: object, off = {}) => missingFor({ ...blank, steps: [{ ...step, ...more }] }, { ...states, ...off })
    expect([missing({}), missing({}, { ai: 'off' }), missing({ config: { accounts: [LINKEDIN.id] } }), missing({ disabled: true })]).toEqual([['search'], ['ai', 'search'], [], []])
    expect(notYet(['search'], true)?.said).toBe('This needs Perplexity. Until then people wait at that step, and go on by themselves.')
    await act(async () => { root.unmount(); document.body.innerHTML = ''; root = createRoot(document.body.appendChild(document.createElement('div'))) })
    await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, null, createElement(StepPicker, { onPick: () => {}, onPaste: () => {}, leaveOut: [] })))))
    const search = document.querySelector<HTMLInputElement>('[cmdk-input]')!
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'linkedin'); search.dispatchEvent(new Event('input', { bubbles: true })) })
    expect([...document.querySelectorAll('[cmdk-item]')].map(text)).toEqual(['AI researchAI looks things up on the web for later stepsNeeds Perplexity'])
  })
})
