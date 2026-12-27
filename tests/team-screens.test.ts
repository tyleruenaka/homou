// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { sqlite } from '../server/db/index.ts'
import { onTopics } from '../server/lib/bus.ts'
import { memberOf } from '../server/services/members.ts'
import { FIRST_ID, type MemberView } from '../shared/team.ts'
import { ConfirmProvider } from '../web/src/components/app/confirm'
import { TooltipProvider } from '../web/src/components/ui/tooltip'
import { ME, queryClient } from '../web/src/lib/queries'
import { ADA, ask, KIM, makeTeam, NOW, put, SAM, SETS } from './team-world.ts'

/** Screens of a team, on the real answers of the server. `fake` is what no test has for real, such as numbers at Twilio. */
let root: Root, sent: { method: string; url: string; body: any }[], fake: Record<string, unknown>, asked = 0, open = 0
beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } })
  Object.assign(Element.prototype, { scrollIntoView() {}, hasPointerCapture: () => false, releasePointerCapture() {} })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  makeTeam()
  onTopics(topics => { for (const t of topics) void queryClient.invalidateQueries({ queryKey: [t] }) })
})
beforeEach(() => { sent = []; fake = {}; queryClient.clear() })
afterEach(async () => { await act(async () => root?.unmount()); document.body.innerHTML = ''; vi.unstubAllGlobals() })
async function show(what: ReactElement, who = FIRST_ID, at = '/') {
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET', body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    if (method !== 'GET') sent.push({ method, url: url.slice(4), body })
    const known = Object.keys(fake).find(k => url.startsWith(`/api${k}`))
    asked++; open++
    try { return known ? Response.json(fake[known]) : await ask(who, method, url.slice(4), body) } finally { open-- }
  })
  await queryClient.fetchQuery(ME)
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, { initialEntries: [at] }, createElement(TooltipProvider, null, createElement(ConfirmProvider, null, what))))))
  await wait()
}
/** Until nothing was asked for a while: one answer often leads to the next question, and on a busy computer each takes its time. */
const wait = async (ms = 30) => { for (let before = -1; open || before !== asked;) { before = asked; await act(async () => { await new Promise(r => setTimeout(r, ms)) }) } }
const text = () => document.body.textContent!
const named = (name: string | RegExp) => [...document.querySelectorAll<HTMLElement>('button, a, [role=option], [role=menuitem], [role=combobox]')].filter(b => { const said = b.getAttribute('aria-label') ?? b.textContent!; return typeof name === 'string' ? said === name : name.test(said) }).at(-1)!
const click = async (el: Element) => { await act(async () => { el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })); (el as HTMLElement).click() }); await wait() }
/** The field with this label. */
const field = (label: string) => document.getElementById([...document.querySelectorAll('label')].find(l => l.textContent === label)!.htmlFor) as HTMLInputElement
const fill = async (el: HTMLInputElement, value: string) => { await act(async () => { el.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })) }); await act(async () => { el.blur() }); await wait() }

describe('the sheet of a teammate', async () => {
  const { PersonSheet } = await import('../web/src/features/team/person'), { usePeopleInTeam } = await import('../web/src/features/team/menu'), { useMe } = await import('../web/src/lib/queries')
  const nothing = () => {}
  const Sheet = ({ id }: { id: string }) => { const p = usePeopleInTeam()?.find(x => x.id === id), me = useMe(); return me && p ? createElement(PersonSheet, { me, p, settings: undefined, onClose: nothing, onLink: nothing, onLeave: nothing }) : null }
  it('is where an admin corrects their name, title, email, phone and hours', async () => {
    await show(createElement(Sheet, { id: KIM }), ADA)
    await fill(field('Name'), 'Kim Leeson'); await fill(field('Title'), 'Sales'); await fill(field('Email'), 'Kim.Leeson@example.com'); await fill(field('Phone'), '(415) 555-0177')
    expect(memberOf(KIM)).toMatchObject({ name: 'Kim Leeson', title: 'Sales', email: 'kim.leeson@example.com', phone: '+14155550177' })
    expect(field('Phone').value).toBe('(415) 555-0177')
    await click(named('Working days')); await click(named('Monday'))
    expect(memberOf(KIM)!.hours).toMatchObject({ mon: [{ start: '09:00', end: '17:00' }], tue: [] })
  })
  it('puts back what was refused, and keeps the name when it was only emptied', async () => {
    await show(createElement(Sheet, { id: KIM }), ADA)
    await fill(field('Email'), 'sam@example.com'); await fill(field('Name'), '  ')
    expect([field('Email').value, field('Name').value, memberOf(KIM)!.email]).toEqual(['kim.leeson@example.com', 'Kim Leeson', 'kim.leeson@example.com'])
  })
  it('only shows an owner to an admin', async () => {
    await show(createElement(Sheet, { id: FIRST_ID }), ADA)
    expect(document.querySelectorAll('input')).toHaveLength(0); expect(text()).toContain('olive@example.com')
  })
  it('gives them a number, says whose one is now, and asks before it takes it from anybody', async () => {
    const line = (sid: string, number: string, memberId?: string) => ({ sid, number, label: null, sms: true, voice: true, gone: false, isDefault: sid === 'a', memberId, texting: { state: 'registered' }, usedBy: [] })
    fake['/phone/status'] = { spoken: {}, lines: [line('a', '+14155550100'), line('b', '+14155550101'), line('c', '+14155550102', SAM)] }; fake['/phone/lines'] = { spoken: {}, lines: [line('a', '+14155550100'), line('b', '+14155550101', KIM), line('c', '+14155550102', SAM)] }
    await show(createElement(Sheet, { id: KIM })); await wait(60)
    expect(named('Assigned number').textContent).toMatch(/^Pick/); expect(text()).toContain('Until Kim has one, calls and texts go out from a number that is everybody\'s')
    await click(named('Assigned number'))
    expect([...document.querySelectorAll('[role=option]')].map(o => o.textContent)).toEqual(['(415) 555-0100The default for everybody', '(415) 555-0101', '(415) 555-0102Sam\'s now'])
    await click(named(/0102/))
    expect(sent).toEqual([]); expect(document.querySelector('[role=alertdialog]')!.textContent).toContain("Sam's calls and texts go out from another number then")
    await click(named('Cancel')); if (!named(/0101/)) await click(named('Assigned number')); await click(named(/0101/))
    expect(sent).toEqual([{ method: 'PATCH', url: '/phone/lines/b', body: { memberId: KIM } }]); expect(named('Assigned number').title).toBe('(415) 555-0101')
    await click(named(/^\(415\) 555-0101$/))
    expect(sent).toHaveLength(1); expect(document.querySelector('[role=alertdialog]')!.textContent).toContain("Kim's calls and texts go out from another number then")
    await click(named("Make it everybody's"))
    expect(sent.at(-1)).toEqual({ method: 'PATCH', url: '/phone/lines/b', body: { memberId: null } })
  })
  it('says where to get a number while there is none', async () => {
    fake['/phone/status'] = { spoken: {}, lines: [] }
    await show(createElement(Sheet, { id: KIM })); await wait(60)
    expect(text()).toContain('There is no phone number yet. Get one'); expect(named('Get one').getAttribute('href')).toBe('/settings/phone')
  })
  it('says that the greeting of a number does not go along, also when it was nobody in particular who had it', async () => {
    const line = (sid: string, number: string, more = {}) => ({ sid, number, label: null, sms: true, voice: true, gone: false, isDefault: false, greeting: null, texting: { state: 'registered' }, usedBy: [], ...more })
    fake['/phone/status'] = fake['/phone/lines'] = { spoken: { '+14155550103': { fileId: 'f', seconds: 3 } }, lines: [line('a', '+14155550100'), line('b', '+14155550101', { greeting: 'Hi, this is Robin.' }), line('c', '+14155550103'), line('d', '+14155550104', { memberId: KIM, greeting: 'Hi, this is Kim.' })] }
    await show(createElement(Sheet, { id: KIM })); await wait(60)
    const pick = async (number: RegExp) => { const option = () => [...document.querySelectorAll('[role=option]')].find(o => number.test(o.textContent!)); if (!option()) await click(named('Assigned number')); await click(option()!) }
    const asks = async (number: RegExp) => { sent = []; await pick(number); const said = document.querySelector('[role=alertdialog]')?.textContent; if (said) await click(named('Cancel')); return [said, sent.length] }
    const stays = expect.stringContaining('Its own greeting does not go along')
    expect([await asks(/0101/), await asks(/0103/), await asks(/0104/)]).toEqual([[stays, 0], [stays, 0], [stays, 0]])
    await pick(/0100/); expect([document.querySelector('[role=alertdialog]'), sent.length]).toEqual([null, 1])
  })
  it('copies what somebody else sees and may do', async () => {
    await ask(FIRST_ID, 'PATCH', `/team/${SAM}`, { sees: 'open', rights: { ...Object.fromEntries(Object.keys(memberOf(SAM)!.rights).map(r => [r, false])), write: true, calls: true } })
    await show(createElement(Sheet, { id: KIM }))
    await click(named('Same as'))
    expect([...document.querySelectorAll('[role=menuitem]')].map(o => o.textContent)).toEqual(['SRSam Rivera'])
    await click(named(/Sam Rivera/))
    const { sees, rights } = ((await (await ask(FIRST_ID, 'GET', '/team')).json()) as MemberView[]).find(p => p.id === KIM)!
    expect([sees, Object.keys(rights).filter(r => rights[r as 'calls'])]).toEqual(['open', ['write', 'calls']])
  })
})

describe('the words of GoHighLevel', () => {
  it('lead somewhere in the search', async () => {
    Object.assign(window, { showLook: Object.assign(() => {}, { last: { glass: false } }) })
    const { fits } = await import('../web/src/features/command/command-palette'), { sectionsFor } = await import('../web/src/features/settings/sections')
    await queryClient.fetchQuery({ ...ME, queryFn: async () => (await ask(ADA, 'GET', '/me')).json() })
    const found = (typed: string) => sectionsFor(queryClient.getQueryData(ME.queryKey)).filter(s => fits(s, typed)).map(s => s.key)
    expect(Object.fromEntries(['my staff', 'audit logs', 'login as', 'round robin', 'call forwarding', 'two-way sync', 'working hours', 'contact owner'].map(w => [w, found(w)]))).toEqual({
      'my staff': ['team'], 'audit logs': ['team'], 'login as': ['team'], 'round robin': ['team', 'calendars'], 'call forwarding': ['phone'], 'two-way sync': ['profile'], 'working hours': ['profile', 'calendars'], 'contact owner': ['team'],
    })
  })
  it('find the steps, and one step has one name', async () => {
    const { StepPicker } = await import('../web/src/features/workflows/picker')
    await show(createElement(StepPicker, { onPick() {}, onPaste() {}, leaveOut: [] }))
    const items = () => [...document.querySelectorAll('[cmdk-item]')].map(o => o.querySelector('span > span')!.textContent), search = async (typed: string) => { const el = document.querySelector('input')!; await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, typed); el.dispatchEvent(new Event('input', { bubbles: true })) }); return items() }
    expect(items()).toContain('Notify'); expect(items()).not.toContain('Notify me')
    expect((await search('internal notification'))[0]).toBe('Notify'); expect((await search('remove assigned user'))[0]).toBe('Assign'); expect((await search('add contact followers'))[0]).toBe('Followers')
  })
})
it('shares out a long list of leads as one, so each of them hears of it once', async () => {
  const { addPeople } = await import('../web/src/features/workflows/people-data')
  await show(createElement('p'), ADA)
  const w = await (await ask(ADA, 'POST', '/workflows', { name: 'Outreach' })).json(), rows = Array.from({ length: 2002 }, (_, i) => ({ name: `Lead ${i}`, email: `lead${i}@example.com` }))
  const add = (from: number, more: object) => addPeople(w.id, { rows: rows.slice(from, from + 1001), unsure: 'add', ...more }, { onAsk: async () => null }), news = () => sqlite.prepare("select member_id, title from notifications where kind = 'given' order by title").all()
  sent = []; await add(0, {}); expect([sent.length, news()]).toEqual([2, []])
  await add(1001, { to: { kind: 'shared', people: [{ id: KIM, share: 1 }, { id: SAM, share: 1 }], skipAway: false } })
  expect(news()).toEqual([{ member_id: SAM, title: 'Ada Admin gave you 500 contacts' }, { member_id: KIM, title: 'Ada Admin gave you 501 contacts' }])
})
it('has a heading for every group of fields', async () => {
  const { GROUP_NAMES } = await import('../web/src/components/app/filter-builder'), fields = await import('../shared/fields.ts')
  const sources = { customFields: [], tags: [], pipelines: [], calendars: [{ id: 'demo', name: 'Demo', slug: 'demo', active: true, booking: { on: true } }], team: [{ id: KIM, name: 'Kim Lee' }, { id: SAM, name: 'Sam Rivera' }] } as unknown as Parameters<typeof fields.contactFields>[0], all = Object.values(fields).flatMap(v => (Array.isArray(v) ? v : typeof v === 'function' && /Fields$/.test(v.name) ? (v as (s: unknown) => unknown)(sources) : [])) as { path?: string }[]
  const groups = [...new Set(all.map(f => f?.path?.split('.')[0]).filter(g => g != null))]
  expect(groups).toContain('assigned'); expect(groups.filter(g => !GROUP_NAMES[g])).toEqual([])
})
it('says "your number" in the middle of a sentence', async () => {
  const { useWhichNumber } = await import('../web/src/features/phone/numbers'), number = (n: string, memberId?: string) => ({ number: n, label: null, sms: true, voice: true, problem: null, memberId })
  fake['/connections'] = { phone: { connected: true, numbers: [number('+14155550100'), number('+14155550101', KIM), number('+14155550102', SAM)] }, google: { connected: false } }
  const Line = () => { const which = useWhichNumber(); return createElement('p', null, ['0', '1', '2'].map(n => which(`+1415555010${n}`)).join(', ')) }
  await show(createElement(Line), KIM)
  expect(text()).toBe("(415) 555-0100, your number, Sam's number")
})
it('shows a changed phone number once', async () => {
  const { ActivityList } = await import('../web/src/features/contacts/activity-list')
  await ask(FIRST_ID, 'PATCH', `/contacts/${SETS.kim.contact}`, { phone: '(415) 555-0188' })
  await show(createElement(ActivityList, { contactId: SETS.kim.contact }))
  expect(text()).toContain('Phone: (415) 555-0110 (415) 555-0188'); expect(text()).not.toContain('raw')
})
it('shows what each teammate did on the overview of the reports, without anybody building it', async () => {
  const { Overview } = await import('../web/src/features/reports/overview'), { useReportRange } = await import('../web/src/features/reports/range')
  const Page = ({ who }: { who?: string }) => createElement(Overview, { range: useReportRange(), who }), heads = () => [...document.querySelectorAll('h2')].map(h => h.textContent)
  await show(createElement(Page)); await wait(200)
  expect(heads()).toContain('Teammates')
  const rows = [...document.querySelectorAll('[data-numbers] tr')].map(r => [...r.children].map(c => c.textContent))
  expect(rows[0]).toEqual(['Teammate', 'Calls', 'Texts', 'Emails', 'Answers', 'Usual reply time', 'Meetings', 'Won', 'Won value']); expect(rows.map(r => r[0])).toEqual(expect.arrayContaining(['KLKim', 'SRSam']))
  await act(async () => root.unmount()); await show(createElement(Page, { who: KIM })); await wait(200)
  expect(heads()).toContain('Sales'); expect(heads()).not.toContain('Teammates')
})

describe('the log of the team', async () => {
  const { TeamLog } = await import('../web/src/features/team/log'), lines = () => [...document.querySelectorAll('[role=dialog] ul.divide-y > li')].map(l => l.textContent!)
  const pick = async (label: string, option: RegExp) => { await click(named(label)); await click(named(option)); await wait(60) }
  it('answers what somebody did today, with what it said before', async () => {
    await ask(KIM, 'PATCH', `/contacts/${SETS.kim.contact}`, { jobTitle: 'Buyer' }); await ask(KIM, 'PATCH', `/contacts/${SETS.kim.contact}`, { jobTitle: 'Head of buying' })
    await ask(FIRST_ID, 'POST', `/team/${SAM}/pause`); await ask(FIRST_ID, 'POST', `/team/${SAM}/resume`)
    await show(createElement(TeamLog, { open: true, onClose() {} })); await wait(60)
    expect(lines().join('\n')).toContain('You paused Sam Rivera'); expect(lines().join('\n')).toMatch(/Kim · Contact updated.*Job title: Head of buying/)
    await pick('Whose', /Kim Leeson/)
    expect(lines().length).toBeGreaterThan(0); expect(lines().filter(l => !/^KLKim/.test(l))).toEqual([])
    await pick('What to show', /^Signing in$/)
    expect(lines().join()).not.toContain('Contact updated')
  })
  it('counts a change to very many people as one line, and loses none of them', async () => {
    const at = NOW + 60_000
    for (let i = 0; i < 230; i++) { const id = put('contacts', { id: `many-${i}`, first_name: `Many ${i}` }); put('activities', { id: `tag-${i}`, type: 'tag_added', title: 'Tag added: summer', contact_id: id, member_id: KIM, created_at: at, meta: {} }) }
    const saved: string[] = []; vi.stubGlobal('Blob', class { constructor(parts: string[]) { saved.push(parts.join('')) } }); Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL() {} }); vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    await show(createElement(TeamLog, { open: true, onClose() {} })); await wait(60)
    await pick('What to show', /^Changes and messages$/)
    for (const seen of ['100', '200', '230']) { expect(lines()[0]).toContain(`${seen} contacts`); if (seen !== '230') { await click(named('Show older')); await wait(60) } }
    await click(named('Save as a spreadsheet')); await wait(300)
    const rows = saved.at(-1)!.split('\r\n')
    expect(rows[0]).toBe('\uFEFFWhen,Who,What,Contact,Details'); expect(new Set(rows.filter(r => r.includes('summer'))).size).toBe(230)
    expect(rows.find(r => r.includes('Head of buying'))).toMatch(/Kim Leeson,Contact updated,Kimmarker Person,.*Job title from nothing to Head of buying/)
  })
})
it('has followers among the empty fields, and as a line of their own once there is one', async () => {
  const { ContactDetails } = await import('../web/src/features/contacts/contact-details'), contact = await (await ask(FIRST_ID, 'GET', `/contacts/${SETS.nobody.contact}`)).json(), labels = () => [...document.querySelectorAll('.inline-field > label')].map(l => l.textContent)
  await show(createElement(ContactDetails, { contact })); await wait(60)
  expect(labels()).not.toContain('Followers')
  await click(named(/empty fields$/))
  expect(labels().filter(l => l === 'Followers')).toHaveLength(1)
  await click(named('Add followers')); await click(named('Followers')); await click(named(/Sam Rivera/)); await wait(60)
  expect(await (await ask(FIRST_ID, 'GET', `/contacts/${SETS.nobody.contact}/followers`)).json()).toMatchObject([{ id: SAM, why: 'hand' }])
  await click(named('Done'))
  expect(labels().slice(0, 2)).toEqual(['Assigned to', 'Followers']); expect(labels().filter(l => l === 'Followers')).toHaveLength(1)
})
it('says that somebody is away before what else is missing', async () => {
  const { TeamSettings } = await import('../web/src/features/settings/team')
  await ask(FIRST_ID, 'PATCH', `/team/${ADA}`, { awayUntil: NOW + 5 * 86_400_000 })
  fake['/connections'] = { phone: { connected: false, numbers: [] }, google: { connected: true } }; fake['/phone/status'] = { lines: [] }
  await show(createElement(TeamSettings)); await wait(60)
  const row = [...document.querySelectorAll('li')].find(l => l.textContent!.includes('Ada Admin'))!.textContent
  expect(row).toMatch(/Away until/); expect(row).not.toContain('No mailbox')
  const own = document.querySelector('li')!; expect(own.textContent).toContain('Olive OwnerYouOwner')
  await click(own.querySelector('button')!); expect(document.querySelector('[role=dialog]')!.textContent).toContain('Assigned number'); expect(named('My profile').getAttribute('href')).toBe('/settings/profile')
})
it('has the menu and a way out on a page somebody has no right for', async () => {
  const { guarded } = await import('../web/src/features/team/door'), { SidebarProvider } = await import('../web/src/components/ui/sidebar')
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  await ask(FIRST_ID, 'PATCH', `/team/${KIM}`, { rights: { ...Object.fromEntries(Object.keys(memberOf(KIM)!.rights).map(r => [r, true])), automations: false } })
  await show(createElement(SidebarProvider, null, createElement(guarded(() => createElement('p', null, 'All automations'), 'automations'))), KIM)
  expect(text()).toContain('You need the right "Automations and AI agents" for this'); expect(text()).toContain('Ask Olive Owner or another admin.'); expect(text()).not.toContain('All automations')
  expect(named('Go to Home').getAttribute('href')).toBe('/'); expect(named('Toggle Sidebar')).toBeTruthy()
})
describe('a signature with a picture', () => {
  const LOGO = '<img src="data:image/png;base64,AAAA" alt="Acme" width="160">'
  it('keeps it, and can add one', async () => {
    const { Signature } = await import('../web/src/features/settings/business')
    await show(createElement(Signature, { value: `<p>Kim ${LOGO}</p>`, onSave() {} }))
    expect(document.querySelector('[role=textbox] img')!.getAttribute('src')).toBe('data:image/png;base64,AAAA'); expect(named('Picture')).toBeTruthy()
  })
  it('is plain words as a merge tag, never code', async () => {
    await ask(FIRST_ID, 'PATCH', `/team/${KIM}`, { signature: `<p><strong>Kim Lee</strong><br>Sales &amp; more</p><p>${LOGO}</p>` })
    const fill = async (html: boolean) => ((await (await ask(FIRST_ID, 'POST', '/messages/fill', { contactId: SETS.kim.contact, texts: ['Bye {{assigned.signature}}'], html })).json()) as { texts: string[] }).texts[0]
    expect([await fill(false), await fill(true)]).toEqual(['Bye Kim Lee\nSales & more', 'Bye Kim Lee<br>Sales &amp; more'])
  })
})
it('reads the open conversation that a call has left unread, once its line is clicked', async () => {
  const { default: Conversations } = await import('../web/src/pages/conversations'), { Route, Routes } = await import('react-router'), { SidebarProvider } = await import('../web/src/components/ui/sidebar'), { saveCall } = await import('../server/services/messages.ts'), { eventsSettled } = await import('../server/lib/bus.ts')
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} })); vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  const contactId = SETS.nobody.contact, unread = async () => ((await (await ask(FIRST_ID, 'GET', '/conversations?view=all')).json()) as { id: string; contactId: string; unread: number }[]).find(c => c.contactId === contactId)!
  const talked = async (sid: string) => { for (const status of ['in_progress', 'completed'] as const) { saveCall({ providerSid: sid, contactId, direction: 'in', status, durationSec: 20, fromNumber: '+14155550190', toNumber: '+14155550100' }); await eventsSettled(); await wait(150) } }
  await talked('CA-first'); const { id } = await unread()
  await show(createElement(SidebarProvider, null, createElement(Routes, null, createElement(Route, { path: '/conversations/:id', element: createElement(Conversations) }))), FIRST_ID, `/conversations/${id}?view=all`); await wait(100)
  expect((await unread()).unread).toBe(0)
  // It was open all the time. Somebody called, so it waits to be looked at.
  await talked('CA-second'); expect((await unread()).unread).toBeGreaterThan(0)
  await click(document.querySelector('[data-thread][aria-current=true]')!); await wait(60)
  expect((await unread()).unread).toBe(0)
})
it('leaves the name of an automation its room: next to little of it, only the main button stays in the bar', async () => {
  const { default: Workflow } = await import('../web/src/pages/workflow'), { Route, Routes } = await import('react-router'), { SidebarProvider } = await import('../web/src/components/ui/sidebar')
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  const { id } = await (await ask(FIRST_ID, 'POST', '/workflows', { name: 'Welcome new leads' })).json() as { id: string }, before = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth')!
  const bar = () => [...document.querySelectorAll('header button')].map(b => b.getAttribute('aria-label') ?? b.textContent).filter(b => b !== 'Toggle Sidebar'), menu = async () => { await act(async () => { named('More').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) }); await wait(); return [...document.querySelectorAll('[role=menuitem]')].map(o => o.textContent) }
  try {
    for (const [room, buttons, rest] of [[299, ['Turn on', 'More'], ['Add people', 'Test', 'Duplicate', 'Delete']], [900, ['Test', 'Turn on', 'More'], ['Add people', 'Duplicate', 'Delete']]] as const) {
      Object.defineProperty(Element.prototype, 'clientWidth', { configurable: true, get: () => room })
      await show(createElement(SidebarProvider, null, createElement(Routes, null, createElement(Route, { path: '/workflows/:id', element: createElement(Workflow) }))), FIRST_ID, `/workflows/${id}?tab=settings`); await wait(200)
      expect([bar(), await menu()]).toEqual([buttons, rest])
      await act(async () => root.unmount()); document.body.innerHTML = ''
    }
  } finally { Object.defineProperty(Element.prototype, 'clientWidth', before) }
})
