import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

// The app whose CRM was put online: its window shows the online address, and the server on this computer has stopped. Without Electron itself.
const ONLINE = 'https://studio-crm.example.com', place = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-app-online-'))
const hoisted = vi.hoisted(() => ({ url: '', loaded: [] as string[], told: [] as { on: string }[], sent: [] as { url: string; method?: string; body: string; credentials?: string }[], handlers: new Map<string, (event: unknown, command: unknown) => unknown>(), actions: [] as string[], downloads: [] as ((event: unknown, item: unknown, contents: unknown) => void)[], status: 200, browser: [] as string[], opens: null as unknown as (link: { url: string }) => { action: string; overrideBrowserWindowOptions?: { webPreferences: object } }, saves: null as unknown as (event: unknown, item: unknown, contents: unknown) => void, made: null as unknown as (window: unknown) => void, menu: [] as { submenu: { label?: string; click: () => void }[] | unknown }[], front: null as unknown, awake: [] as string[], cleared: [] as string[] }))
vi.mock('electron', () => {
  const nothing = new Proxy(function () {} as object, { get: (_t, key) => (key === 'then' || key === Symbol.toPrimitive ? undefined : nothing), apply: () => nothing, construct: () => nothing }) as any
  const contents = (own: object) => new Proxy({ isDestroyed: () => false, getZoomFactor: () => 1, getTitle: () => '', navigationHistory: { canGoBack: () => false, canGoForward: () => false }, ...own } as Record<string, unknown>, { get: (t, key) => t[key as string] ?? nothing })
  const frame = { get url() { return hoisted.url } }, page = contents({ mainFrame: frame, getURL: () => hoisted.url, send: (_channel: string, news: { on: string }) => { hoisted.told.push(news) }, setWindowOpenHandler: (fn: typeof hoisted.opens) => { hoisted.opens = fn }, on: (what: string, fn: never) => { if (what === 'did-create-window') hoisted.made = fn; return nothing } })
  const win = new Proxy({ webContents: page, loadURL: async (url: string) => { hoisted.url = url }, contentView: { addChildView() {}, removeChildView() {} } } as Record<string, unknown>, { get: (t, key) => t[key as string] ?? nothing })
  return {
    app: new Proxy({ isPackaged: false, getVersion: () => '1.0.0', getPath: () => process.env.CRM_DATA_DIR, requestSingleInstanceLock: () => true, whenReady: async () => {} } as Record<string, unknown>, { get: (t, key) => t[key as string] ?? nothing }),
    BrowserWindow: Object.assign(function () { return win }, { fromWebContents: (of: { window?: object }) => of?.window ?? win, getFocusedWindow: () => hoisted.front }),
    WebContentsView: function () { let at = ''; return { webContents: contents({ getURL: () => at, loadURL: async (url: string) => { at = url; hoisted.loaded.push(url) } }), setVisible() {}, setBackgroundColor() {}, getVisible: () => true, setBounds() {} } },
    session: {
      defaultSession: new Proxy({ fetch: async (url: string, init: RequestInit = {}) => { hoisted.sent.push({ url, method: init.method, body: Buffer.from(init.body as Uint8Array).toString(), credentials: init.credentials }); return Response.json({ id: 'file-1' }, { status: hoisted.status }) }, on: (what: string, fn: never) => { if (what === 'will-download') hoisted.saves = fn } } as Record<string, unknown>, { get: (t, key) => t[key as string] ?? nothing }),
      fromPartition: (name: string) => new Proxy({ clearData: async () => { hoisted.cleared.push(name) }, on: (what: string, fn: never) => { if (what === 'will-download') hoisted.downloads.push(fn) } } as Record<string, unknown>, { get: (t, key) => t[key as string] ?? nothing }),
    },
    ipcMain: { handle: (channel: string, fn: never) => { hoisted.handlers.set(channel, fn) } }, nativeTheme: { shouldUseDarkColors: false }, screen: nothing, Menu: { sendActionToFirstResponder: (action: string) => { hoisted.actions.push(action) }, buildFromTemplate: (items: typeof hoisted.menu) => { hoisted.menu = items }, setApplicationMenu() {} }, clipboard: nothing, dialog: nothing, powerMonitor: nothing, powerSaveBlocker: { start: (how: string) => { hoisted.awake.push(how); return 7 }, stop: (id: number) => { hoisted.awake.push(`stop ${id}`) } }, shell: { openExternal: async (url: string) => { hoisted.browser.push(url) } }, systemPreferences: nothing, Tray: nothing, nativeImage: nothing,
  }
})
const work = { inApp: false, polls: 0, jobs: [] as object[], answers: [] as object[] }
/** What the CRM on this computer still answers while it is away. */
const home = http.createServer((q, r) => {
  if (q.method === 'POST') { let text = ''; q.on('data', part => { text += part }).on('end', () => { work.answers.push({ to: q.url, crm: q.headers['x-crm'], ...JSON.parse(text) }); r.end('{}') }); return }
  const asks = !!q.url?.startsWith('/api/leads/app/pages'), job = (asks && work.jobs.shift()) || null
  if (asks) work.polls++
  const said = q.url === '/api/health' ? { ok: true, app: 'homou-crm', pid: 1, inApp: work.inApp } : q.url === '/api/host' ? { phase: 'away', address: ONLINE } : q.url === '/api/leads/app' ? { unread: 0, awake: false } : asks ? { job, gone: [], some: !!job } : null
  r.writeHead(said ? 200 : 503, { 'content-type': 'application/json' }); r.end(JSON.stringify(said ?? { code: 'away' }))
})
let beat: () => Promise<void>
let page: { mainFrame: object }
const asks = (command: object, url = `${ONLINE}/leads`) => { hoisted.url = url; return hoisted.handlers.get('crm')!({ sender: page, senderFrame: page.mainFrame }, command) }
beforeAll(async () => {
  await new Promise<void>(done => home.listen(0, '127.0.0.1', done))
  Object.assign(process.env, { CRM_PORT: String((home.address() as AddressInfo).port), CRM_DATA_DIR: place })
  vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: typeof beat) => { beat = fn; return 0 }) as never)
  await import('../desktop/main.ts')
  const { BrowserWindow } = await import('electron')
  page = new BrowserWindow().webContents
  // It has looked where the CRM is, and opened its window.
  await vi.waitFor(() => expect(hoisted.url).toContain('http://localhost:'), { timeout: 10_000 })
})
afterAll(() => { home.close(); home.closeAllConnections(); vi.restoreAllMocks(); fs.rmSync(place, { recursive: true, force: true }) })

it('opens a lead platform inside the window also while the window shows the CRM online', () => {
  expect(asks({ do: 'open', id: 'apollo', url: 'https://platform.example.com/' })).toMatchObject({ id: 'apollo', loading: true })
  expect(hoisted.loaded).toEqual(['https://platform.example.com/'])
  for (const command of [{ do: 'place', rect: { x: 0, y: 80, width: 900, height: 600 } }, { do: 'reload', id: 'apollo' }, { do: 'zoom', id: 'apollo', by: 1 }, { do: 'keep', ids: ['apollo'] }]) expect(() => asks(command), command.do).not.toThrow()
})
it('still lets nobody else ask, and keeps what is about the data here for the CRM here', () => {
  expect(() => asks({ do: 'open', id: 'apollo', url: 'https://platform.example.com/' }, 'https://somebody.example.org/')).toThrow('Only the CRM can ask that')
  expect(() => asks({ do: 'open', id: 'apollo', url: `${ONLINE}/settings` })).toThrow('not a web address')
  expect(() => asks({ do: 'dictate', on: true }, 'https://somebody.example.org/')).toThrow('Only the CRM can ask that')
  expect(hoisted.actions).toEqual([])
  expect(() => asks({ do: 'bring' })).toThrow('only works while the CRM runs on this computer')
})
it('signs in to an account in the window of the CRM online too, and closes it again', async () => {
  const id = 'account-made-up-1', { polls } = work
  expect(asks({ do: 'open', id, url: 'https://social.example.com/' })).toMatchObject({ id })
  expect(hoisted.loaded.pop()).toBe('https://social.example.com/')
  await expect(asks({ do: 'signed-in', id })).resolves.toEqual({ in: false, url: 'https://social.example.com' })
  asks({ do: 'close', id })
  await expect(async () => asks({ do: 'signed-in', id })).rejects.toThrow('not open')
  await vi.waitFor(() => expect(work.polls).toBe(polls + 1))
  await asks({ do: 'forget', id })
  expect(hoisted.cleared).toEqual([`persist:${id}`])
})
it('reads pages for the CRM on this computer from its beat, and keeps the computer awake until five minutes after', async () => {
  await vi.waitFor(() => expect(beat).toBeTypeOf('function'))
  work.jobs.push({ id: 'page-1', run: 'run-1', account: { id: 'account-made-up-1', url: 'https://social.example.com' }, do: 'scroll' })
  expect(hoisted.awake).toEqual([])
  await beat()
  await vi.waitFor(() => expect(work.answers).toEqual([{ to: '/api/leads/app/pages/page-1', crm: '1', problem: 'No page of this account is open' }]))
  expect(hoisted.awake).toEqual(['prevent-app-suspension'])
  const now = Date.now(), later = vi.spyOn(Date, 'now'), look = async () => { for (let i = 0; i < 4; i++) await beat(); await new Promise(done => setTimeout(done, 200)) }
  await look()
  expect(hoisted.awake).toEqual(['prevent-app-suspension'])
  later.mockReturnValue(now + 301_000); await look()
  expect(hoisted.awake).toEqual(['prevent-app-suspension', 'stop 7'])
  const { polls } = work
  work.inApp = true; later.mockReturnValue(now + 900_000); await look()
  expect(work.polls).toBe(polls)
  work.inApp = false; await look()
  expect(work.polls).toBe(polls + 1)
  later.mockRestore()
})
it('starts and stops the dictation of the Mac for the CRM online too', () => {
  asks({ do: 'dictate', on: true }); asks({ do: 'dictate', on: false })
  expect(hoisted.actions).toEqual(['startDictation:', 'stopDictation:'])
})
it('comes to the front when somebody clicks a notification, also with its window closed and the CRM online', async () => {
  const { BrowserWindow } = await import('electron'), did: string[] = []
  Object.assign(new BrowserWindow(), { show: () => did.push('show'), focus: () => did.push('focus') })
  asks({ do: 'show' })
  expect(did).toEqual(['show', 'focus'])
})
it('brings an export into the CRM online, as whoever is signed in there', async () => {
  const done: ((event: unknown, state: string) => void)[] = [], item = { getFilename: () => 'people.csv', getMimeType: () => 'text/csv', setSavePath: (to: string) => { fs.writeFileSync(to, 'Name,Email\nAna,ana@example.com') }, on() {}, once: (_what: string, fn: never) => { done.push(fn) } }
  hoisted.url = `${ONLINE}/leads`
  hoisted.downloads[0](null, item, null)
  done[0](null, 'completed')
  await vi.waitFor(() => expect(hoisted.told.at(-1)).toEqual({ on: 'export', fileId: 'file-1', name: 'people.csv', place: '' }))
  expect(hoisted.sent).toEqual([{ url: `${ONLINE}/api/leads/files?name=people.csv&site=apollo`, method: 'POST', body: 'Name,Email\nAna,ana@example.com', credentials: 'include' }])
  asks({ do: 'open', id: 'apollo', url: 'https://app.example.org/' }, `${ONLINE}/w/ab12cd34/leads`)
  hoisted.url = `${ONLINE}/leads`
  hoisted.downloads[0](null, item, null)
  done[1](null, 'completed')
  await vi.waitFor(() => expect(hoisted.sent.at(-1)!.url).toBe(`${ONLINE}/w/ab12cd34/api/leads/files?name=people.csv&site=apollo`))
})

const SMALL = ['/api/files/1/content', '/w/ab12cd34/api/files/1/content', '/api/calendars/1/preview?show=pick', '/api/widget/preview?show=privacy', '/api/supabase/sql']
it('opens what the CRM answers with itself in a window of the app, which is signed in', () => {
  hoisted.browser.length = 0
  for (const at of SMALL) {
    const { action, overrideBrowserWindowOptions } = hoisted.opens({ url: ONLINE + at })
    expect([at, action, overrideBrowserWindowOptions?.webPreferences]).toEqual([at, 'allow', { contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true }])
  }
  expect(hoisted.browser).toEqual([])
})
it('leaves Google, whole screens and everybody else to the normal browser', () => {
  hoisted.browser.length = 0
  const links = [`${ONLINE}/api/google/go?ticket=x`, `${ONLINE}/w/ab12cd34/api/google/open`, `${ONLINE}/w/ab12cd34/contacts/1`, `http://localhost:${process.env.CRM_PORT}/api/google/open`, `${ONLINE}/contacts/1`, 'https://example.com/', ...SMALL.map(at => `https://somebody.example.org${at}`)]
  for (const url of links) expect([url, hoisted.opens({ url }).action]).toEqual([url, 'deny'])
  expect(hoisted.browser).toEqual(links)
})
function small() {
  const heard: Record<string, (...args: any[]) => void> = {}, listen = (what: string, fn: never) => { heard[what] = fn }
  const window: any = { seen: false, gone: 0, show: () => { window.seen = true }, isVisible: () => window.seen, isDestroyed: () => false, close: () => { window.gone++ }, destroy: () => { window.gone++ } }
  window.webContents = { window, on: listen, once: listen, setWindowOpenHandler() {} }
  hoisted.made(window)
  return { window, heard }
}
it('shows the small window once there is something in it, and lets it go nowhere else', () => {
  const { window, heard } = small(), go = (url: string) => { let stopped = false; heard['will-navigate']({ url, preventDefault: () => { stopped = true } }); return stopped }
  hoisted.browser.length = 0
  expect(window.seen).toBe(false)
  heard['did-navigate'](); expect(window.seen).toBe(true)
  expect([go(`${ONLINE}/api/widget/preview?show=terms`), go('https://example.com/')]).toEqual([false, true])
  expect(hoisted.browser).toEqual(['https://example.com/'])
})
it('says so when it cannot be reached, and leaves no empty window behind', () => {
  const { window, heard } = small()
  hoisted.url = `${ONLINE}/leads`
  heard['did-fail-load'](null, -3, '', '', true); expect(window.gone).toBe(0)
  heard['did-fail-load'](null, -106, '', '', true); expect(window.gone).toBe(1)
  expect(hoisted.told.at(-1)).toMatchObject({ on: 'failed' })
})
it('closes a window that only started a download, and never the one with the CRM', () => {
  const { window } = small(), { webContents: main } = page as unknown as { webContents?: object }
  const download = (contents: unknown) => { const done: (() => void)[] = []; hoisted.saves(null, { getFilename: () => 'letter.docx', getMimeType: () => '', setSavePath() {}, on() {}, once: (_what: string, fn: never) => { done.push(fn) } }, contents); return done.length }
  expect([download(window.webContents), download(main ?? page)]).toEqual([2, 1])
  window.seen = true
  expect(download(window.webContents)).toBe(1)
})
it('reloads, zooms and goes back in the small window when that one is in front', () => {
  const { window } = small(), did: string[] = [], press = (label: string) => hoisted.menu.flatMap(m => (Array.isArray(m.submenu) ? m.submenu : [])).find(i => i.label === label)!.click()
  Object.assign(window.webContents, { reload: () => did.push('reload'), getZoomLevel: () => 0, setZoomLevel: (to: number) => did.push(`zoom ${to}`), navigationHistory: { goBack: () => did.push('back') } })
  hoisted.front = window
  for (const label of ['Reload', 'Zoom in', 'Back']) press(label)
  hoisted.front = null
  press('Reload')
  expect(did).toEqual(['reload', 'zoom 0.5', 'back'])
})
