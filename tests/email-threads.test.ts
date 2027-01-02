// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { Thread } from '../web/src/features/conversations/thread'
import { queryClient } from '../web/src/lib/queries'

vi.mock('../web/src/features/conversations/composer', () => ({ Composer: () => null, focusComposer: () => {} }))

const mail = (n: number, more: object) => ({ id: `m${n}`, contactId: 'c1', channel: 'email', direction: 'out', status: 'sent', source: 'me', provider: 'gmail', threadId: 't1', subject: 'Re: Quote', body: `Email ${n}`, html: null, files: [], createdAt: Date.UTC(2027, 0, n), ...more })
let root: Root, messages: object[]
const until = (done: () => void) => act(async () => { await vi.waitFor(done) })
async function open() {
  vi.stubGlobal('fetch', async (url: string) => Response.json(url.includes('/messages?') ? messages : url.endsWith('/conversation') ? { id: 'v1', contactId: 'c1', unread: 0 } : url.endsWith('/contacts/c1') ? { id: 'c1', name: 'Mia Fox', firstName: 'Mia', email: 'mia@example.com', additionalEmails: [], dnd: {}, tags: [] } : url.endsWith('/me') ? { id: 'owner', alone: true, team: [], rights: { write: true } } : url.endsWith('/connections') ? { phone: { connected: false, numbers: [] }, google: { connected: false } } : []))
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => { root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, null, createElement(Thread, { contactId: 'c1' })))) })
  await until(() => expect(document.querySelector('article')).not.toBeNull())
}
const cards = () => [...document.querySelectorAll('article')].map(a => [a.querySelector('header')!.textContent, ...[...a.querySelectorAll('section')].map(s => /(Email|Text) \d/.exec(s.textContent!)?.[0])])
const click = (name: string) => act(async () => { [...document.querySelectorAll<HTMLElement>('button')].find(b => b.textContent === name || b.ariaLabel === name)!.click() })

beforeAll(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }, IntersectionObserver: class { observe() {} disconnect() {} } }) })
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ''; queryClient.clear(); vi.unstubAllGlobals() })

it('keeps the emails of one thread on one card, where its newest one is', async () => {
  messages = [mail(1, { subject: 'Quote' }), mail(2, { threadId: 't2', subject: 'Invoice' }), mail(3, {}), mail(4, { direction: 'in', status: 'received' })]
  await open()
  expect(cards()).toEqual([['Invoice', 'Email 2'], ['Quote', 'Email 4']])
  await click('2 earlier emails')
  expect(cards()).toEqual([['Invoice', 'Email 2'], ['Quote', 'Email 1', 'Email 3', 'Email 4']])
  expect([...document.querySelectorAll('section > div > [aria-expanded]')].map(b => b.getAttribute('aria-expanded'))).toEqual(['false', 'false', 'false', 'true'])
  await click('Quote')
  expect(cards()[1]).toEqual(['Quote', 'Email 4'])
})
it('never puts emails together that have no thread, and always shows one that did not go out', async () => {
  messages = [mail(1, { threadId: '' }), mail(2, { threadId: null }), mail(3, {}), mail(4, { status: 'failed', error: 'No' }), mail(5, {})]
  await open()
  expect(cards()).toEqual([['Re: Quote', 'Email 1'], ['Re: Quote', 'Email 2'], ['Re: Quote', 'Email 4', 'Email 5']])
  expect(document.body.textContent).toContain('1 earlier email')
})
it('shows the whole thread in a larger window', async () => {
  messages = [mail(1, { subject: 'Quote' }), mail(2, {})]
  await open(); await click('Open larger')
  expect([...document.querySelectorAll('[role=dialog] section')]).toHaveLength(2)
})
