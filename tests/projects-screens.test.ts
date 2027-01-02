// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { BrowserRouter, Route, Routes } from 'react-router'
import { toast } from 'sonner'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { sqlite } from '../server/db/index.ts'
import { onTopics } from '../server/lib/bus.ts'
import { FIRST_ID } from '../shared/team.ts'
import { ConfirmProvider } from '../web/src/components/app/confirm'
import { SidebarProvider } from '../web/src/components/ui/sidebar'
import { TooltipProvider } from '../web/src/components/ui/tooltip'
import { ME, queryClient } from '../web/src/lib/queries'
import { ALL, ask, makeTeam, put, SAM, SETS, SHARED } from './team-world.ts'

type Asked = { method: string; url: string; body: any }
const P = SHARED.project, S = SHARED.segment
let root: Root | undefined, asked: Asked[], count = 0, open = 0
beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }, IntersectionObserver: class { observe() {} disconnect() {} } })
  Object.assign(window, { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), showLook: Object.assign(() => {}, { last: { glass: false } }) })
  Object.assign(Element.prototype, { scrollIntoView() {}, scrollTo() {}, hasPointerCapture: () => false, releasePointerCapture() {} })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  makeTeam()
  onTopics(topics => { for (const t of topics) void queryClient.invalidateQueries({ queryKey: [t] }) })
})
beforeEach(() => {
  asked = []; queryClient.clear()
  sqlite.exec("delete from segments; delete from projects; delete from settings where key like 'pref_active_project%'; delete from smart_lists where instr(filters, '_id')")
  put('projects', { id: P, slug: 'roofs', name: 'Roofs' }); put('segments', { id: S, project_id: P, slug: 'homes', name: 'Homes', status: 'active' })
})
afterEach(async () => { await act(async () => root?.unmount()); root = undefined; document.body.innerHTML = ''; vi.unstubAllGlobals() })
const wait = async (ms = 100) => { for (let before = -1; open || before !== count;) { before = count; await act(async () => { await new Promise(r => setTimeout(r, ms)) }) } }
const choose = (projectId: string | null) => ask(FIRST_ID, 'PUT', '/prefs/active_project', { value: projectId })
async function show(what: ReactElement, at = '/') {
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET', body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    asked.push({ method, url: url.slice(4), body }); count++; open++
    try { return await ask(FIRST_ID, method, url.slice(4), body) } finally { open-- }
  })
  window.history.replaceState(null, '', at)
  await queryClient.fetchQuery(ME)
  queryClient.setQueryData(['prefs'], await (await ask(FIRST_ID, 'GET', '/prefs')).json())
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root!.render(createElement(QueryClientProvider, { client: queryClient }, createElement(BrowserRouter, null, createElement(TooltipProvider, null, createElement(SidebarProvider, null, createElement(ConfirmProvider, null, what)))))))
  await wait()
}
const text = () => document.body.textContent!, address = () => new URLSearchParams(window.location.search)
const all = (roles: string) => [...document.querySelectorAll<HTMLElement>(roles)]
const named = (name: string | RegExp) => all('button, a, [role=option], [role=menuitem], [role=menuitemradio], [role=combobox]').filter(b => { const said = b.getAttribute('aria-label') ?? b.textContent!; return typeof name === 'string' ? said === name : name.test(said) }).at(-1)!
const click = async (el: Element) => { await act(async () => { el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })); (el as HTMLElement).click() }); await wait() }
const fill = async (el: Element, value: string) => { await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })) }) }
const last = (method: string, url: string) => asked.filter(a => a.method === method && a.url === url).at(-1)?.body
const undo = async () => { const { action } = toast.getHistory().at(-1) as unknown as { action: { onClick: () => void } }; await act(async () => action.onClick()); await wait() }

it('lets only whoever sets things up change projects and segments', async () => {
  await ask(FIRST_ID, 'PATCH', `/team/${SAM}`, { rights: { ...ALL, setup: false } })
  for (const [kind, id] of [['projects', P], ['segments', S]]) {
    for (const [method, path, body] of [['POST', `/${kind}`, { name: 'Mine' }], ['PATCH', `/${kind}/${id}`, { name: 'Mine' }], ['DELETE', `/${kind}/${id}`], ['POST', `/${kind}/${id}/back`, {}]] as const) expect([method, path, (await ask(SAM, method, path, body)).status]).toEqual([method, path, 403])
    expect((await ask(SAM, 'GET', `/${kind}`)).status).toBe(200)
  }
})

describe('without a project', () => {
  beforeEach(() => { sqlite.exec('delete from segments; delete from projects') })
  it('has no switcher', async () => {
    const { ProjectSwitcher } = await import('../web/src/features/projects/project-switcher')
    await show(createElement(ProjectSwitcher))
    expect(named(/project/i)).toBeUndefined()
  })
  it('asks the server nothing more, and contacts are as they were', async () => {
    const { default: Contacts } = await import('../web/src/pages/contacts')
    await show(createElement(Contacts), '/contacts')
    expect(asked.filter(a => /project|segment/i.test(JSON.stringify(a)))).toEqual([])
    expect(named(/^(Segment|Only)/)).toBeUndefined()
    await click(named('More actions')); expect(text()).toContain('Export everyone')
  })
})

describe('the switcher', () => {
  const switcher = async () => createElement((await import('../web/src/features/projects/project-switcher')).ProjectSwitcher)
  it('begins with all projects and leaves out what was archived', async () => {
    put('projects', { id: 'old', slug: 'old', name: 'Gutters', status: 'archived' })
    await show(await switcher()); await click(named('Project: All projects. Switch'))
    expect(all('[role=menuitemradio]').map(o => o.textContent)).toEqual(['All projects', 'Roofs', 'No project'])
    await click(named('Roofs'))
    expect(last('PUT', '/prefs/active_project')).toEqual({ value: P }); expect(named('Project: Roofs. Switch')).toBeTruthy()
    await click(named('Project: Roofs. Switch')); await click(named('No project'))
    expect(last('PUT', '/prefs/active_project')).toEqual({ value: 'none' }); expect(named('Project: No project. Switch')).toBeTruthy()
  })
  it('lets go of a project that is archived or deleted while it is chosen', async () => {
    await choose(P); await show(await switcher()); expect(named('Project: Roofs. Switch')).toBeTruthy()
    put('projects', { id: 'other', slug: 'other', name: 'Solar' })
    await ask(FIRST_ID, 'PATCH', `/projects/${P}`, { status: 'archived' }); await wait(200)
    expect(named('Project: All projects. Switch')).toBeTruthy()
    await ask(FIRST_ID, 'PATCH', `/projects/${P}`, { status: 'active' }); await ask(FIRST_ID, 'DELETE', `/projects/${P}`); await wait(200)
    expect(named('Project: All projects. Switch')).toBeTruthy()
  })
})

describe('the whole app', () => {
  it('is fetched anew when another project is chosen, also in another tab, and not when it opens', async () => {
    const { useFreshProject } = await import('../web/src/features/projects/data'), { useQuery } = await import('@tanstack/react-query'), { useActiveProject } = await import('../web/src/lib/queries')
    const Counts = () => { useFreshProject(); const { chosen } = useActiveProject(), { data } = useQuery({ queryKey: ['anything'], queryFn: () => fetch('/api/conversations/unread').then(r => r.json()) }); return createElement('p', null, `${chosen} ${data?.count}`) }
    await choose(P); await show(createElement(Counts)); const times = () => asked.filter(a => a.url === '/conversations/unread').length
    expect(times()).toBe(1); await choose('none'); await wait(200); expect(text()).toContain('none'); expect(times()).toBe(2)
  })
  it('says on a phone that it shows only one, with a way back to all', async () => {
    const { ProjectBar } = await import('../web/src/features/projects/groups')
    await choose(P); await show(createElement(ProjectBar)); expect(text()).toContain('Only Roofs'); await click(named('Show all projects')); expect(last('PUT', '/prefs/active_project')).toEqual({ value: null }); expect(text()).not.toContain('Only')
    await choose('none'); await wait(200); expect(text()).toContain('Only people without a project')
  })
})

describe('contacts in a project', () => {
  const contacts = async () => createElement((await import('../web/src/pages/contacts')).default)
  beforeEach(async () => { for (const who of ['kim', 'sam'] as const) await ask(FIRST_ID, 'PATCH', `/contacts/${SETS[who].contact}`, { segmentId: S }); await choose(P) })
  it('say so, count as a list, and are saved as one', async () => {
    await show(await contacts(), `/contacts?segment=${S}`)
    expect(last('POST', '/contacts/query')).toMatchObject({ segmentId: S })
    expect([named(/^Only Roofs/).textContent, named(/^Segment/).textContent]).toEqual(['Only Roofs', 'SegmentHomes'])
    await click(named('More actions')); expect(text()).toContain('Export this list'); expect(text()).not.toMatch(/(Export|Add|Call) everyone/)
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) }); await wait()
    await click(named('Save this view as a new list')); await fill(document.querySelector('input[aria-label="List name"]')!, 'Roofs for homes'); await click(named('Save list'))
    expect(last('POST', '/lists').filters).toEqual({ match: 'all', conditions: [{ field: 'contact.project_id', op: 'includes_any', value: [P] }, { field: 'contact.segment_id', op: 'includes_any', value: [S] }] })
  })
  it('let go of the segment and of what was ticked with the project', async () => {
    await show(await contacts(), `/contacts?segment=${S}`)
    await click(document.querySelector('[aria-label="Select all 2"]')!); expect(text()).toContain('2 selected')
    await click(named(/^Only Roofs/))
    expect(last('PUT', '/prefs/active_project')).toEqual({ value: null })
    expect([address().get('segment'), text().includes('selected')]).toEqual([null, false])
    const asks = last('POST', '/contacts/query'); expect([asks.projectId, asks.segmentId]).toEqual([undefined, undefined])
  })
  it('do not go by a segment that is not there any more', async () => {
    await show(await contacts(), '/contacts?segment=gone')
    expect(address().get('segment')).toBeNull(); expect(last('POST', '/contacts/query')).not.toHaveProperty('segmentId')
    expect(named(/^Segment/).textContent).toBe('SegmentAll')
  })
})

it('shows every pipeline in every project, and adds to the project from a column', async () => {
  const { default: Opportunities } = await import('../web/src/pages/opportunities')
  put('projects', { id: 'other', slug: 'other', name: 'Solar' }); put('pipelines', { id: 'solar', name: 'Solar jobs', project_id: 'other', position: 9 })
  await choose(P); await show(createElement(Opportunities), `/opportunities?segment=${S}`)
  await click(named('Pipeline: Sales. Switch')); expect(all('[role=menuitemradio]').map(o => o.textContent)).toEqual(['Sales', 'Solar jobs'])
  await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) }); await wait()
  await click(named('Add to New')); await fill(document.querySelector('input[aria-label="Opportunity name"]')!, 'New roof'); await click(named('Add'))
  expect(last('POST', '/opportunities')).toMatchObject({ name: 'New roof', segmentId: S }); expect(sqlite.prepare("select project_id from opportunities where name = 'New roof'").pluck().get()).toBe(P); expect(address().get('segment')).toBe(S); expect(text()).toContain('New roof')
  sqlite.exec("delete from pipelines where id = 'solar'")
})

it('sets the project along with the segment, and takes the segment off with the project', async () => {
  const { GroupRows } = await import('../web/src/features/projects/groups'), changes: object[] = []
  put('projects', { id: 'other', slug: 'other', name: 'Solar' })
  const pick = async (id: string, option: string) => { await click(document.getElementById(id)!); await click(all('[role=option]').find(o => o.textContent === option)!) }
  const rows = (now: object) => createElement(GroupRows, { id: 'x', onChange: patch => { changes.push(patch) }, ...now })
  await show(rows({})); await pick('x-segment', 'Roofs: Homes')
  await act(async () => root!.unmount()); document.body.innerHTML = ''
  await show(rows({ projectId: P, segmentId: S })); await pick('x-project', 'Solar'); await pick('x-project', 'None')
  expect(changes).toEqual([{ segmentId: S, projectId: P }, { projectId: 'other', segmentId: null }, { projectId: null, segmentId: null }])
})

it('brings a deleted stage back with Undo, once', async () => {
  const { PipelineSettings } = await import('../web/src/features/settings/pipelines'), stages = () => sqlite.prepare('select name from stages where pipeline_id = ? order by position').pluck().all(SHARED.pipeline)
  await show(createElement(PipelineSettings)); expect(stages()).toEqual(['New', 'Later'])
  await click(named('Delete Later')); expect(stages()).toEqual(['New'])
  await undo(); expect(stages()).toEqual(['New', 'Later'])
})

describe('segments and projects in Settings', () => {
  const screens = () => import('../web/src/features/settings/segments'), segments = async () => createElement((await screens()).SegmentSettings), projects = async () => createElement((await screens()).ProjectSettings)
  it('opens one to change it, in plain words, and its status is only a label', async () => {
    await show(await segments(), '/settings/segments'); await click(named('Homes'))
    expect(address().get('open')).toBe(S); expect(text()).toContain('Only a label. It does not start or stop anything.'); expect(text()).not.toMatch(/ICP|AEO|score|disqualif|pause/i)
    await click(document.getElementById('segment-status')!); expect(all('[role=option]').map(o => o.textContent)).toEqual(['Active', 'Testing', 'On hold', 'Not now'])
    await click(all('[role=option]')[2]); expect(last('PATCH', `/segments/${S}`)).toEqual({ status: 'paused' })
    const notes = document.getElementById('segment-notes') as HTMLTextAreaElement
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(notes, 'Call after five'); notes.dispatchEvent(new Event('input', { bubbles: true })) }); await act(async () => { notes.dispatchEvent(new FocusEvent('focusout', { bubbles: true })) }); await wait()
    expect(last('PATCH', `/segments/${S}`)).toEqual({ notes: 'Call after five' })
  })
  it('keeps "None" as the project of a new one', async () => {
    await choose(P); await show(await segments(), '/settings/segments?new=1')
    await click(document.getElementById('group-project')!); expect(document.querySelector('[role=option][data-state=checked]')!.textContent).toBe('Roofs')
    await click(all('[role=option]').find(o => o.textContent === 'None')!)
    await fill(document.getElementById('group-name')!, 'Offices'); await click(named('Add segment'))
    expect(last('POST', '/segments')).toEqual({ name: 'Offices', projectId: null })
  })
  it('asks before it deletes one that a smart list uses, and deletes any other at once', async () => {
    put('smart_lists', { id: 'no-homes', name: 'No homes', filters: { match: 'all', conditions: [{ field: 'contact.segment_id', op: 'includes_none', value: [S] }] } }); put('segments', { id: 'offices', slug: 'offices', name: 'Offices', status: 'active' })
    const left = () => sqlite.prepare('select name from segments where deleted_at is null order by name').pluck().all(), remove = async (name: string) => { await click(named(`More for ${name}`)); await click(named('Delete')) }, question = () => document.querySelector('[role=alertdialog]')?.textContent
    await show(await segments(), '/settings/segments')
    await remove('Homes'); expect(question()).toContain('Delete the segment "Homes"?1 smart list uses it and will show the wrong people.')
    await click(named('Cancel')); expect(left()).toEqual(['Homes', 'Offices'])
    await remove('Offices'); expect([question(), left()]).toEqual([undefined, ['Homes']])
    await remove('Homes'); await click(named('Delete')); expect(left()).toEqual([])
  })
  it('does not switch to a project it made, and can archive, delete and bring one back', async () => {
    const status = () => sqlite.prepare('select status from projects where id = ? and deleted_at is null').pluck().get(P), pick = async (what: string) => { await click(named('More for Roofs')); await click(named(what)) }
    await show(await projects(), '/settings/projects?new=1')
    await fill(document.getElementById('group-name')!, 'Solar'); await click(named('Add project'))
    expect(last('POST', '/projects')).toEqual({ name: 'Solar' }); expect(last('PUT', '/prefs/active_project')).toBeUndefined()
    await act(async () => root!.unmount()); document.body.innerHTML = ''; await show(await projects(), '/settings/projects')
    await pick('Archive'); expect(status()).toBe('archived')
    await pick('Bring back'); expect(status()).toBe('active')
    await pick('Delete'); expect(status()).toBeUndefined()
    await undo(); expect(status()).toBe('active')
  })
  it('stand under Contacts, also for a teammate who only looks at them', async () => {
    const { sectionsFor } = await import('../web/src/features/settings/sections'), under = async (who: string) => sectionsFor(await (await ask(who, 'GET', '/me')).json()).filter(s => s.group === 'Contacts').map(s => s.label)
    await ask(FIRST_ID, 'PATCH', `/team/${SAM}`, { rights: { ...ALL, setup: false } })
    expect([await under(FIRST_ID), await under(SAM)]).toEqual([['Tags', 'Segments', 'Projects', 'Fields', 'Custom values'], ['Segments', 'Projects']])
  })
  it('are found at their old addresses', async () => {
    await show(createElement('p'))
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const { router } = await import('../web/src/app').finally(() => vi.useRealTimers())
    for (const old of ['/segments', '/projects']) {
      await router.navigate(`${old}?open=x&q=roof`)
      const { element } = router.state.matches.at(-1)!.route
      await act(async () => root!.unmount()); document.body.innerHTML = ''
      await show(createElement(Routes, null, createElement(Route, { path: old, element }), createElement(Route, { path: '*', element: null })), `${old}?open=x&q=roof`)
      expect(window.location.pathname + window.location.search).toBe(`/settings${old}?open=x&q=roof`)
    }
  })
})
