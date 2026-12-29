import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow, dialog, session, WebContentsView, type BrowserWindowConstructorOptions, type Session, type WebContents, type WebPreferences } from 'electron'
import type { AppNews, Rect, SiteState } from '../shared/leads.ts'

/**
 * The lead platforms. Each is an ordinary page of its own in a browser view that lies in the window, with storage of its
 * own, so a sign-in lasts and one platform never sees another, or the CRM.
 */
export type Host = { window: () => BrowserWindow | null; place: () => string; ask: (place: string, path: string, init: RequestInit) => Promise<Response>; isCrm: (url: string) => boolean; tell: (news: AppNews) => void; outside: (url: string) => void; menu: (contents: WebContents) => void }
type Site = { view: WebContentsView; home: string; state: SiteState; looking: string }

const ZOOMS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2]
const sites = new Map<string, Site>(), sessions = new Map<string, Session>(), saved = new Map<string, string>(), places = new Map<string, string>()
let host: Host, shown: string | null = null
export const startSites = (h: Host) => { host = h }
export const quiet = new WeakSet<WebContents>()
export const isAccount = (id: string) => /^account-[\w-]{8,48}$/.test(id)

const isWeb = (url: string) => ['http:', 'https:'].includes(URL.parse(url)?.protocol ?? '')
const hostOf = (url: string) => URL.parse(url)?.hostname ?? ''
/** app.example.com and www.example.com belong together. So do two pages of example.co.uk. */
const family = (url: string) => { const u = URL.parse(url), parts = (u?.hostname ?? '').split('.'); return parts.length < 3 ? u?.host ?? '' : parts.slice(parts.at(-1)!.length === 2 && parts.at(-2)!.length <= 3 ? -3 : -2).join('.') }
export const sameFamily = (a: string, b: string) => !!a && family(a) === family(b)

const why = (code: number, url: string) => {
  const at = hostOf(url) || 'The site'
  if (code === -106 || code === -21) return 'There is no internet connection right now'
  if (code === -105 || code === -137) return `There is no website at ${at}`
  if (code === -118 || code === -7) return `${at} did not answer in time`
  if (code <= -200 && code > -300) return `${at} has a problem with its security certificate, so it was not opened`
  return `${at} could not be opened`
}
function tell(site: Site, patch: Partial<SiteState> = {}) {
  const { view, state } = site
  if (view.webContents.isDestroyed()) return
  const { navigationHistory: history } = view.webContents
  Object.assign(state, { url: view.webContents.getURL() || state.url, title: view.webContents.getTitle(), back: history.canGoBack(), forward: history.canGoForward() }, patch)
  host.tell({ on: 'site', state: { ...state } })
}

// ---- Rules for every page that comes from outside ----

/** Electron takes these from the page that opens a window. Without a title nobody sees where they are, so a page gets no say in them. */
const PLAIN: BrowserWindowConstructorOptions = {
  frame: true, titleBarStyle: 'default', titleBarOverlay: false, transparent: false, opacity: 1, alwaysOnTop: false, closable: true, movable: true, minimizable: true, focusable: true, skipTaskbar: false, hiddenInMissionControl: false,
  fullscreen: false, simpleFullscreen: false, kiosk: false, enableLargerThanScreen: false, modal: false, parent: undefined, type: undefined, icon: undefined,
}
// Whoever opens one dialog after the other can be made to stop.
export const PREFS: WebPreferences = { safeDialogs: true, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, spellcheck: true }
export function sessionOf(id: string): Session {
  const known = sessions.get(id)
  if (known) return known
  const ses = session.fromPartition(isAccount(id) ? `persist:${id}` : `persist:lead-${id}`)
  sessions.set(id, ses)
  // Copy buttons work. Camera, microphone, location, notifications and the rest are a no, without a question.
  const may = (contents: WebContents | null, permission: string) => permission === 'clipboard-sanitized-write' && !(contents && quiet.has(contents))
  ses.setPermissionRequestHandler((contents, permission, answer) => answer(may(contents, permission)))
  ses.setPermissionCheckHandler(may)
  ses.on('will-download', (event, item, contents) => {
    if (contents && quiet.has(contents)) return event.preventDefault()
    const window = contents && BrowserWindow.fromWebContents(contents)
    catchDownload(item, isAccount(id) ? null : id)
    // It was only opened to start the download.
    if (window && window !== host.window() && !contents.getURL().startsWith('http')) item.once('done', () => { if (!window.isDestroyed()) window.close() })
  })
  return ses
}
/** What pages may open, and where links lead. `home` says which platform it belongs to. */
function guard(contents: WebContents, id: string, home: () => string) {
  host.menu(contents)
  contents.on('will-navigate', event => { if (!isWeb(event.url) || host.isCrm(event.url)) { event.preventDefault(); if (/^mailto:/i.test(event.url)) host.outside(event.url) } })
  contents.on('will-redirect', event => { if (event.isMainFrame && host.isCrm(event.url)) event.preventDefault() })
  contents.on('will-prevent-unload', event => {
    const window = BrowserWindow.fromWebContents(contents) ?? host.window()
    const ask = { type: 'question' as const, buttons: ['Leave', 'Stay'], defaultId: 1, cancelId: 1, message: 'Leave this page?', detail: `${hostOf(contents.getURL())} says that something on it is not saved yet.` }
    if ((window ? dialog.showMessageBoxSync(window, ask) : dialog.showMessageBoxSync(ask)) === 0) event.preventDefault()
  })
  contents.setWindowOpenHandler(({ url, disposition }) => {
    if (/^mailto:/i.test(url)) host.outside(url)
    if ((url !== 'about:blank' && !isWeb(url)) || host.isCrm(url)) return { action: 'deny' }
    // A small window is a sign-in and shows itself. What would be a tab stays hidden until it is clear what it is.
    return { action: 'allow', overrideBrowserWindowOptions: { ...PLAIN, show: disposition === 'new-window', width: disposition === 'new-window' ? undefined : 1100, height: disposition === 'new-window' ? undefined : 780, title: hostOf(url), autoHideMenuBar: true, webPreferences: { ...PREFS, session: contents.session } } }
  })
  contents.on('did-create-window', (window, { disposition }) => {
    const page = window.webContents
    guard(page, id, home)
    // There is no address bar, so the title says where you are.
    page.on('page-title-updated', (event, title) => { event.preventDefault(); window.setTitle([title, hostOf(page.getURL())].filter(Boolean).join(', ')) })
    if (disposition === 'new-window') return
    page.on('did-navigate', (_event, url) => {
      if (window.isVisible() || !isWeb(url)) return
      // The platform's own pages need its sign-in. Everything else belongs in the normal browser.
      if (sameFamily(url, home())) return window.show()
      host.outside(url)
      window.destroy()
    })
    // Nothing came of it.
    setTimeout(() => { if (!window.isDestroyed() && !window.isVisible()) window.destroy() }, 60_000).unref()
  })
}

// ---- Downloads ----

function free(name: string) {
  const dir = app.getPath('downloads'), { name: stem, ext } = path.parse(name)
  for (let i = 0; ; i++) { const to = path.join(dir, i ? `${stem} (${i})${ext}` : name); if (!fs.existsSync(to)) return to }
}
/** As every browser does: the system then checks a program before it lets it start. */
function markOutside(file: string) {
  if (process.platform === 'darwin') execFile('/usr/bin/xattr', ['-w', 'com.apple.quarantine', `0081;${Math.floor(Date.now() / 1000).toString(16)};Homou;`, file], () => {})
  if (process.platform === 'win32') try { fs.writeFileSync(`${file}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n') } catch { /* a disk that cannot keep it */ }
}
function filed(file: string) {
  markOutside(file)
  app.dock?.downloadFinished(file)
  const key = randomUUID()
  saved.set(key, file)
  host.tell({ on: 'saved', name: path.basename(file), key })
}
export const savedFile = (key: string) => saved.get(key) ?? null
/** A list of people goes into the CRM. Anything else goes to the Downloads folder, as in any browser. */
export function catchDownload(item: Electron.DownloadItem, siteId: string | null) {
  const isSheet = !!siteId && (/\.(csv|tsv)$/i.test(item.getFilename()) || /^text\/(csv|tab-separated-values)/i.test(item.getMimeType()))
  const name = `${path.basename(item.getFilename()) || 'download'}${isSheet && !/\.(csv|tsv|txt)$/i.test(item.getFilename()) ? '.csv' : ''}`
  const to = isSheet ? path.join(app.getPath('temp'), `crm-${randomUUID()}`) : free(name)
  item.setSavePath(to)
  // One that breaks off waits to be picked up again, and nobody would ever hear of it.
  let broke = false
  item.on('updated', (_event, state) => { if (state === 'interrupted') { broke = true; item.cancel() } })
  item.once('done', (_event, state) => void (async () => {
    if (state === 'cancelled' && !broke) return
    if (state !== 'completed') return host.tell({ on: 'failed', text: `${name} did not finish downloading. Try the export again.` })
    if (!isSheet) return filed(to)
    const place = places.get(siteId!) ?? host.place(), kept = await bringIn(to, name, siteId!, place)
    if (kept) { fs.rmSync(to, { force: true }); return host.tell({ on: 'export', fileId: kept, name, place }) }
    const at = free(name)
    fs.copyFileSync(to, at)
    fs.rmSync(to, { force: true })
    filed(at)
  })().catch(() => host.tell({ on: 'failed', text: `${name} could not be saved. This computer may not let the CRM use the Downloads folder.` })))
}
/** Null when there are no people in it, or the CRM does not take it. */
async function bringIn(file: string, name: string, site: string, place: string): Promise<string | null> {
  try {
    const res = await host.ask(place, `/leads/files?${new URLSearchParams({ name, site })}`, { method: 'POST', headers: { 'x-crm': '1', 'content-type': 'text/csv' }, body: new Uint8Array(fs.readFileSync(file)) })
    return res.ok ? (await res.json() as { id: string }).id : null
  } catch { return null }
}

// ---- What the page asks for ----

export function openSite(id: string, url: string): SiteState {
  const window = host.window()!, known = sites.get(id)
  places.set(id, host.place())
  if (shown && shown !== id) sites.get(shown)?.view.setVisible(false)
  shown = id
  if (known) { tell(known); return known.state }
  const view = new WebContentsView({ webPreferences: { ...PREFS, session: sessionOf(id) } }), contents = view.webContents
  const site: Site = { view, home: url, looking: '', state: { id, url, title: '', loading: true, ready: false, back: false, forward: false, zoom: 1, problem: null, found: null } }
  sites.set(id, site)
  view.setVisible(false)
  view.setBackgroundColor('#ffffff')
  window.contentView.addChildView(view)
  guard(contents, id, () => url)
  contents.on('did-start-loading', () => tell(site, { loading: true }))
  contents.on('did-stop-loading', () => tell(site, { loading: false }))
  contents.on('did-start-navigation', event => { if (event.isMainFrame && !event.isSameDocument) tell(site, { problem: null, found: null }) })
  // Each address keeps its size, as in any browser.
  contents.on('did-navigate', () => tell(site, { zoom: contents.getZoomFactor() }))
  contents.on('dom-ready', () => tell(site, { ready: true }))
  contents.on('did-navigate-in-page', (_event, _url, main) => { if (main) tell(site) })
  contents.on('page-title-updated', () => tell(site))
  // -3 is a page that was left before it was there, or that turned out to be a download.
  contents.on('did-fail-load', (_event, code, _text, at, main) => { if (main && code !== -3) tell(site, { problem: why(code, at), loading: false }) })
  contents.on('render-process-gone', (_event, { reason }) => { if (reason !== 'clean-exit') tell(site, { problem: 'This page stopped working', loading: false }) })
  contents.on('found-in-page', (_event, r) => { if (r.finalUpdate && site.looking) tell(site, { found: { at: r.activeMatchOrdinal, of: r.matches } }) })
  contents.on('zoom-changed', (_event, way) => zoom(id, way === 'in' ? 1 : -1))
  void contents.loadURL(url).catch(() => { /* did-fail-load says what happened */ })
  return site.state
}
/** Null hides it. It keeps running, so nothing is lost while you look at something else. */
export function placeSite(rect: Rect | null) {
  const site = shown ? sites.get(shown) : undefined, window = host.window()
  if (!site || !window) return
  if (!rect || rect.width < 1 || rect.height < 1) {
    if (site.view.webContents.isFocused()) window.webContents.focus()
    return site.view.setVisible(false)
  }
  // The page measures in its own pixels, which are bigger or smaller when the CRM is zoomed.
  const z = window.webContents.getZoomFactor()
  site.view.setBounds({ x: Math.round(rect.x * z), y: Math.round(rect.y * z), width: Math.round(rect.width * z), height: Math.round(rect.height * z) })
  site.view.setVisible(true)
}
export async function pictureOfSite(): Promise<string | null> {
  const site = shown ? sites.get(shown) : undefined
  if (!site) return null
  // It may be put away already, while the picture of it changes size.
  const image = await site.view.webContents.capturePage(undefined, { stayHidden: true }).catch(() => null)
  return image && !image.isEmpty() ? `data:image/jpeg;base64,${image.toJPEG(85).toString('base64')}` : null
}
export const of = (id: string) => { const site = sites.get(id); if (!site) throw new Error('That platform is not open'); return site }
export function move(id: string, way: 'back' | 'forward' | 'reload' | 'stop') {
  const site = of(id), { webContents: c } = site.view
  if (way === 'back') c.navigationHistory.goBack()
  else if (way === 'forward') c.navigationHistory.goForward()
  else if (way === 'stop') c.stop()
  // A page that never came has no address of its own to load again.
  else if (site.state.problem && !c.getURL()) void c.loadURL(site.state.url).catch(() => {})
  else c.reload()
}
export function go(id: string, url: string) {
  const site = of(id)
  if (!isWeb(url) || host.isCrm(url)) throw new Error('That is not a web address')
  site.state.url = url
  void site.view.webContents.loadURL(url).catch(() => {})
  site.view.webContents.focus()
}
export function zoom(id: string, by: -1 | 0 | 1) {
  const site = of(id), at = site.state.zoom, next = !by ? 1 : by > 0 ? ZOOMS.find(z => z > at + 0.001) ?? at : ZOOMS.findLast(z => z < at - 0.001) ?? at
  site.view.webContents.setZoomFactor(next)
  tell(site, { zoom: next })
}
export function find(id: string, text: string, step: -1 | 0 | 1) {
  const site = of(id), { webContents: c } = site.view
  if (!text) { site.looking = ''; c.stopFindInPage('clearSelection'); return tell(site, { found: null }) }
  const again = step !== 0 && site.looking === text
  site.looking = text
  c.findInPage(text, { forward: step >= 0, findNext: !again })
}
/** The platform the keyboard is in, or that is in view. */
export const siteInUse = (focused: boolean) => { const site = shown ? sites.get(shown) : undefined; return site?.view.getVisible() && (!focused || site.view.webContents.isFocused()) ? shown : null }
/** The CRM page was loaded again, so it says anew what goes where. */
export const hideSites = () => { for (const { view } of sites.values()) view.setVisible(false) }
/** Closes what was taken off the list. */
export function closeOthers(ids: string[]) {
  for (const id of sites.keys()) if (!ids.includes(id)) closeSite(id)
}
export function closeSite(id: string) {
  const view = sites.get(id)?.view
  if (!view) return
  host.window()?.contentView.removeChildView(view)
  view.webContents.close()
  sites.delete(id)
  if (shown === id) shown = null
}
const kept = () => path.join(app.getPath('userData'), 'Partitions')
/** Forgets the sign-ins of platforms that are no longer on the list. Before anything is opened, so Undo still works until the next start. */
export function sweep(ids: string[]) {
  const dir = kept()
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) if (name.startsWith('lead-') && !ids.includes(name.slice(5))) fs.rmSync(path.join(dir, name), { recursive: true, force: true })
}
export async function forget(id: string) {
  if (!isAccount(id)) return
  closeSite(id)
  const ses = sessions.get(id)
  if (ses) await ses.clearData(); else fs.rmSync(path.join(kept(), id), { recursive: true, force: true })
}
