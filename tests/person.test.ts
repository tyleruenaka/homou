// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act, createElement, useState, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { appointmentFields, assignedFields, companyFields, contactFields, hostFields, opportunityFields, type FieldSources } from '../shared/fields.ts'
import { RIGHTS, type Me, type MemberLite, type Sees, type Shares } from '../shared/team.ts'
import { FieldInput } from '../web/src/components/app/field-input'
import { FilterBuilder } from '../web/src/components/app/filter-builder'
import { NoteList } from '../web/src/features/tasks/note-list'
import { PeopleSelect, PeopleShare, PersonAvatar, PersonFilter, PersonName, PersonPicker, sharesAddUp, usePeople } from '../web/src/components/app/person'
import { ME, queryClient, useWhose } from '../web/src/lib/queries'

let root: Root | undefined
beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } })
  Element.prototype.scrollIntoView = () => {}; Element.prototype.hasPointerCapture = () => false
  vi.stubGlobal('fetch', async () => new Response('{}', { headers: { 'content-type': 'application/json' } }))
})
beforeEach(() => { queryClient.clear(); queryClient.setQueryData(['prefs'], {}) })
afterEach(async () => { await act(async () => root?.unmount()); document.body.innerHTML = '' })

const person = (id: string, name: string, more: Partial<MemberLite> = {}): MemberLite => ({ id, name, color: '#2563EB', photoId: null, status: 'active', away: false, awayUntil: null, ...more })
const SAM = person('owner', 'Sam Rivera'), KIM = person('kim', 'Kim Lee'), JO = person('jo', 'Jo Brandt', { away: true, awayUntil: Date.UTC(2027, 0, 4, 20) }), PARK = person('park', 'Kim Park', { status: 'invited' }), LEFT = person('left', 'Lou Left', { status: 'left' }), PAUSED = person('paused', 'Pat Paused', { status: 'paused' })
const all = [SAM, KIM, JO, PARK, PAUSED, LEFT]
function here(team: MemberLite[], sees: Sees = 'all') {
  queryClient.setQueryData(ME.queryKey, { ...SAM, role: 'owner', sees, rights: Object.fromEntries(Object.keys(RIGHTS).map(r => [r, true])), alone: team.length < 2, team: team.length < 2 ? [] : team, door: 'home', online: false, lookingAs: null } as unknown as Me)
}
async function show(what: ReactElement) {
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root!.render(createElement(QueryClientProvider, { client: queryClient }, what)))
}
const field = (name: string) => document.querySelector<HTMLElement>(`[role=combobox][aria-label="${name}"]`)!
const names = () => [...document.querySelectorAll('[role=option]')].map(o => o.textContent!)
const click = (el: Element) => act(async () => { (el as HTMLElement).click() })
const button = (text: string) => [...document.querySelectorAll('button')].find(b => b.textContent!.includes(text))!

it('has only you to choose while you work alone, and nothing that needs somebody else', async () => {
  here([SAM])
  const chose = vi.fn(), Others = () => createElement('i', null, usePeople().team.length)
  await show(createElement('main', null, createElement(PeopleSelect, { value: [], onChange: chose }), createElement(PeopleShare, { value: 'everyone', onChange: chose })))
  expect(document.querySelector('main')!.innerHTML).toBe('')
  await act(async () => root!.unmount())
  await show(createElement('main', null, createElement(Others), createElement(PersonAvatar, { id: null, alone: true }), createElement(PersonName, { id: null, empty: 'Unassigned' }), createElement(PersonName, { id: 'owner' }), createElement(PersonPicker, { value: null, onChange: chose, 'aria-label': 'Teammate' })))
  expect(document.querySelector('i')!.textContent).toBe('0'); expect(document.querySelector('[role=img]')!.getAttribute('title')).toBe('Unassigned'); expect(document.querySelector('main')!.textContent).toBe('0UnassignedSRYouNobody')
  await click(field('Teammate')); expect(names()).toEqual(['SRYou'])
  await click(document.querySelector('[role=option]')!); expect(chose).toHaveBeenCalledWith('owner')
})
it('takes something off with the keyboard: Enter on "Nobody" is not Enter on a name', async () => {
  here([SAM])
  const chose = vi.fn(); await show(createElement(PersonPicker, { value: 'owner', onChange: chose, 'aria-label': 'Teammate' }))
  await click(field('Teammate'))
  const key = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }); await act(async () => { button('Nobody').dispatchEvent(key) })
  expect([key.defaultPrevented, chose.mock.calls]).toEqual([false, []])
  await click(button('Nobody')); expect(chose).toHaveBeenCalledWith(null)
})
it('offers "Me" once in a filter while you work alone, and no way to name a teammate in a note', async () => {
  const fields = (team: MemberLite[]) => contactFields({ customFields: [], tags: [], pipelines: [], team }), value = (v: string[]) => ({ match: 'all' as const, conditions: [{ field: 'contact.assigned_id', op: 'includes_any' as const, value: v }] })
  const options = async (team: MemberLite[], v: string[] = []) => { here(team); await show(createElement(FilterBuilder, { value: value(v), fields: fields(team), onChange: () => {} })); await click(field('Assigned to')); const all = names(); await act(async () => root!.unmount()); document.body.innerHTML = ''; return all }
  expect(await options([SAM])).toEqual(['Me']); expect(await options([SAM], ['owner'])).toEqual(['Me', 'Sam Rivera']); expect(await options([SAM, KIM])).toEqual(['Me', 'Sam Rivera', 'Kim Lee'])
  const note = async (team: MemberLite[]) => {
    here(team); queryClient.setQueryData(['notes', { contactId: 'c1' }], []); await show(createElement(NoteList, { contactId: 'c1' }))
    const box = document.querySelector('textarea')!; await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'Hi'); box.dispatchEvent(new Event('input', { bubbles: true })) })
    const has = [!!button('Add note'), !!document.querySelector('[aria-label="Name a teammate"]')]; await act(async () => root!.unmount()); document.body.innerHTML = ''; return has
  }
  expect([await note([SAM]), await note([SAM, KIM])]).toEqual([[true, false], [true, true]])
})
it('shows everything while you work alone until you choose, also when a team had chosen something else', async () => {
  here([SAM]); queryClient.setQueryData(['prefs'], { whose_tasks: 'me' })
  const Screen = () => { const { value, who, setValue } = useWhose('tasks', 'me'); return createElement('div', null, createElement('i', null, `${value} ${who}`), createElement(PersonFilter, { value, onChange: setValue })) }, said = () => document.querySelector('i')!.textContent
  await show(createElement(Screen))
  expect(said()).toBe('all undefined')
  await act(async () => { document.querySelector('button')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  const items = [...document.querySelectorAll('[role=menuitemradio]')]; expect(items.map(i => i.textContent)).toEqual(['Mine', 'Unassigned', "Everyone's"])
  await click(items[0]); expect(said()).toBe('me me')
  await act(async () => here([SAM, KIM])); expect(said()).toBe('me me'); expect(queryClient.getQueryData(['prefs'])).toEqual({ whose_tasks: 'me', whose_alone_tasks: 'me' })
})
it('has you in a list of people that is there while you work alone, such as a field for a teammate', async () => {
  here([SAM])
  const chose = vi.fn(), Field = () => { const [v, set] = useState<unknown>(null); return createElement(FieldInput, { kind: 'member', value: v, onChange: (id: unknown) => { chose(id); set(id) } }) }
  await show(createElement(Field))
  expect(field('Teammate').textContent).toBe('Nobody')
  await click(field('Teammate')); expect(names()).toEqual(['SRYou'])
  await click(document.querySelector('[role=option]')!); expect(chose).toHaveBeenCalledWith('owner'); expect(field('Teammate').textContent).toBe('SRYou')
})
describe('the Team page while you work alone', async () => {
  const { TeamSettings } = await import('../web/src/features/settings/team')
  const page = async (more: Partial<Me> = {}, connections: unknown = { phone: { connected: true, number: '+14155550100' }, google: { connected: true, email: 'sam@example.com' } }) => { here([SAM]); queryClient.setQueryData(ME.queryKey, old => ({ ...old!, ...more })); queryClient.setQueryData(['connections'], connections); await show(createElement(MemoryRouter, null, createElement(TeamSettings))) }
  const row = () => document.querySelector('li')!
  it('has you on it, with your number and your mailbox, and a way to add somebody', async () => {
    await page()
    expect(document.querySelectorAll('li')).toHaveLength(1)
    expect(row().textContent).toBe('SRSam RiveraYouOwnersam@example.com · (415) 555-0100'); expect(button('Add teammate')).toBeTruthy(); expect(row().querySelector('button')!.textContent).toBe('Sam Rivera')
  })
  it('shows your picture', async () => {
    await page({ online: true, photoId: 'p1' })
    expect(row().querySelector('img')!.getAttribute('src')).toBe('/api/files/p1/content')
  })
  it('calls you "You" as long as you have not said your name, and has no number that is not there', async () => {
    await page({ name: '', email: null }, { phone: { connected: false, number: null }, google: { connected: false, email: null } })
    expect(row().textContent).toBe('YYouOwner')
  })
})
it('offers whoever can be given something, you first, and says what matters', async () => {
  here(all)
  const chose = vi.fn(), Field = () => { const [v, set] = useState<string | null>(null); return createElement(PersonPicker, { value: v, onChange: id => { chose(id); set(id) }, 'aria-label': 'Assigned to' }) }
  await show(createElement(Field))
  expect(field('Assigned to').textContent).toBe('Nobody')
  await click(field('Assigned to'))
  expect(names()).toEqual(['SRYou', 'JBJo BrandtAway until Jan 4', 'KLKim Lee', 'KPKim ParkNot joined yet'])
  await click([...document.querySelectorAll('[role=option]')][2])
  expect(chose).toHaveBeenLastCalledWith('kim'); expect(field('Assigned to').textContent).toBe('KLKim Lee'); expect(names()).toEqual([])
  await click(field('Assigned to')); await click(button('Nobody')); expect(chose).toHaveBeenLastCalledWith(null)
})
it('tells two people with the same first name apart, and keeps the name of who left', async () => {
  here(all)
  await show(createElement('main', null, ...['owner', 'kim', 'park', 'jo', 'left', 'gone'].map(id => createElement('p', { key: id }, createElement(PersonName, { id })))))
  expect([...document.querySelectorAll('p')].map(p => p.textContent)).toEqual(['SRYou', 'KLKim L.', 'KPKim P.', 'JBJo', 'LLLou', ''])
})
it('takes several, or everybody in the team, and gives them shares that add up', async () => {
  here(all)
  let now: Shares = []
  const Share = () => { const [v, set] = useState<Shares>([]); now = v; return createElement(PeopleShare, { value: v, onChange: set, total: 10 }) }
  await show(createElement(Share))
  await click(field('Teammates')); for (const i of [0, 1, 2]) await click([...document.querySelectorAll('[role=option]')][i])
  expect(now).toEqual([{ id: 'owner', share: 1 }, { id: 'jo', share: 1 }, { id: 'kim', share: 1 }])
  expect([...document.querySelectorAll('li')].map(l => l.textContent)).toEqual(['SRYou4', 'JBJo Brandt3', 'KLKim Lee3'])
  await click(button('Set shares')); expect((now as { share: number }[]).map(s => s.share)).toEqual([34, 33, 33]); expect(sharesAddUp(now)).toBe(true); expect(document.body.textContent).toContain('Adds up to 100')
  expect(sharesAddUp([{ id: 'a', share: 50 }, { id: 'b', share: 40 }])).toBe(false); expect(sharesAddUp('everyone')).toBe(true)
  await click(button('The same for everyone')); expect((now as { share: number }[]).map(s => s.share)).toEqual([1, 1, 1])
  await click(button('Everybody in the team')); expect(now).toBe('everyone'); expect(document.querySelectorAll('li')).toHaveLength(0)
})
it('has the menu of whose things only for who sees more than their own', async () => {
  here(all, 'own'); await show(createElement(PersonFilter, { value: 'me', onChange: () => {} })); expect(document.querySelectorAll('button')).toHaveLength(0)
  await act(async () => root!.unmount()); here(all); await show(createElement(PersonFilter, { value: 'both', onChange: () => {} })); expect(document.querySelector('button')!.getAttribute('aria-label')).toBe('Whose: Mine and unassigned')
})

describe('fields that hold a person', () => {
  const none: FieldSources = { customFields: [], tags: [], pipelines: [] }, paths = (s: FieldSources) => [contactFields, companyFields, opportunityFields, appointmentFields, assignedFields, hostFields].flatMap(f => f(s)).map(f => f.path)
  it('are only there with a team', () => {
    expect(paths(none).filter(p => /assigned|host/.test(p))).toEqual([]); expect(paths({ ...none, team: [] })).toEqual(paths(none))
    expect(paths({ ...none, team: all }).filter(p => p.endsWith('.assigned_id'))).toEqual(['contact.assigned_id', 'company.assigned_id', 'opportunity.assigned_id', 'appointment.assigned_id'])
    expect(contactFields({ ...none, team: all }).find(f => f.path === 'contact.assigned_id')).toMatchObject({ kind: 'member', options: [{ value: 'me', label: 'Me' }, { value: 'owner', label: 'Sam Rivera' }, { value: 'kim' }, { value: 'jo' }, { value: 'park' }, { value: 'paused' }, { value: 'left', label: 'Lou Left (left)' }] })
  })
})
