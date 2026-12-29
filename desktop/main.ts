import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, powerMonitor, powerSaveBlocker, screen, session, shell, systemPreferences, type BrowserWindowConstructorOptions, type IpcMainInvokeEvent, type MenuItemConstructorOptions, type WebContents } from 'electron'
import type { AppAbout, AppCommand, AppInfo, AppNews, Rect } from '../shared/leads.ts'
import { homeOf } from './home.ts'
import * as pages from './pages.ts'
import { addressOf, cannotWrite, closeOther, hasOwn, isOurs, isUp, keep, logOf, startServer, stopServer, type Setup, type Trouble } from './server.ts'
import * as sites from './sites.ts'

/**
 * The CRM in a window of its own. The CRM itself is the same server as always (server.ts starts it when it does not run
 * yet) and the window is a browser that only ever shows that one address. There are two of these: the app people download has everything
 * inside (inside.ts), and the one from `npm run app` is only the window of the CRM in this folder, which `made.json` names.
 */
const made = (() => { try { return JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'made.json'), 'utf8')) as { root: string; node: string } } catch { return null } })()
// Next to the app first, so the whole folder can be moved.
const beside = path.resolve(process.execPath, '../../../..')
const root = !made ? path.resolve(import.meta.dirname, '..') : fs.existsSync(path.join(beside, 'server/index.ts')) ? beside : made.root
const { CRM_DATA_DIR: dataDir, CRM_APP_DIR: appDir, CRM_PORT, CRM_WEB_PORT } = process.env
const whole = app.isPackaged && !made, mac = process.platform === 'darwin'
const setup: Setup = { root, port: Number(CRM_PORT ?? 4747), node: made?.node ?? null, dev: !made && !!CRM_WEB_PORT, notes: '' }
const ORIGIN = `http://localhost:${setup.dev ? CRM_WEB_PORT : setup.port}`, START = path.join(import.meta.dirname, 'start.html')

app.setName('Homou')
// Windows shows alerts only from an app with a name of this kind. The installer uses the same.
if (process.platform === 'win32') app.setAppUserModelId('io.homou.app')
app.setPath('userData', whole ? appDir ?? homeOf(app.getPath('appData'), 'Homou', 'Open CRM') : dataDir ? path.resolve(root, dataDir, 'desktop') : homeOf(app.getPath('appData'), 'Homou window', 'CRM'))
setup.notes = app.getPath('userData')
if (whole) setup.data = path.join(setup.notes, 'data')
// The window goes where the server is, also when another program has the same port under this name.
app.commandLine.appendSwitch('host-resolver-rules', 'MAP localhost 127.0.0.1')

let win: BrowserWindow | null = null
let quitting = false, inside: typeof import('./inside.ts') | null = null
let trouble: Trouble | null = null
/** Where the CRM runs while it is not on this computer. Only what the CRM here says, which made it. */
let online: string | null = null
async function whereIsIt() { const at = await ask<{ phase: string; address: string | null }>('/host'); if (at) online = at.phase === 'here' ? null : URL.parse(at.address ?? '')?.origin ?? null }
const isHome = (url: string) => [ORIGIN, `http://localhost:${setup.port}`, addressOf(setup.port)].includes(URL.parse(url)?.origin ?? ''), isCrm = (url: string) => isHome(url) || (!!online && URL.parse(url)?.origin === online)
const placeOf = (url: string) => /^\/w\/[a-z0-9]{8}(?=\/|$)/.exec(URL.parse(url)?.pathname ?? '')?.[0] ?? ''
const isOwnPage = (url: string) => isCrm(url) && /^\/api\/(?!google\/)/.test(URL.parse(url)!.pathname.slice(placeOf(url).length))
/** Compared as a file, because the same folder can be written in several ways in an address. */
const isStart = (url: string) => { try { return fileURLToPath(url) === START } catch { return false } }
const tell = (news: AppNews) => { if (win && isCrm(win.webContents.getURL())) win.webContents.send('crm', news) }
/** Everything that is not the CRM opens in the normal browser. */
function outside(url: string) {
  const at = URL.parse(url)
  if (at && (['http:', 'https:', 'mailto:', 'tel:'].includes(at.protocol) || url.startsWith('x-apple.systempreferences:com.apple.preference.security'))) void shell.openExternal(url)
}

const me = { version: app.getVersion(), file: process.env.APPIMAGE ?? process.execPath }, blocked = cannotWrite(setup.notes)
if (blocked) { dialog.showErrorBox('Homou could not open', blocked); app.exit(1) }
else if (!app.requestSingleInstanceLock(me)) app.quit()
else {
  app.on('second-instance', (_event, _args, _dir, that) => {
    const { version, file } = (that ?? {}) as Partial<typeof me>
    // A newer version that was downloaded by hand. This one runs without a window perhaps, and nobody would find out why nothing changed.
    if (whole && version && file && version.localeCompare(me.version, undefined, { numeric: true }) > 0) { app.relaunch({ execPath: file, args: [] }); app.quit() } else show()
  })
  app.on('activate', show)
  app.on('window-all-closed', () => { /* It stays in the Dock, and what is planned still goes out. */ })
  app.on('before-quit', event => {
    quitting = true
    if (!hasOwn()) return void stopServer(setup)
    // Its server ends with it, so what is on its way goes out first. When the computer turns off, there is no time for that.
    if (!turningOff) event.preventDefault()
    win?.hide()
    void stopServer(setup).then(() => app.quit())
  })
  app.on('web-contents-created', (_event, contents) => contents.on('will-attach-webview', event => event.preventDefault()))
  void app.whenReady().then(ready)
}

async function ready() {
  if (whole) { inside = await import('./inside.ts'); if (await inside.movesHome()) return }
  if (!app.isPackaged) app.dock?.setIcon(path.join(import.meta.dirname, 'icon.png'))
  const ses = session.defaultSession, ours = (url: string | undefined) => !!url && isCrm(url)
  const may = ['notifications', 'clipboard-sanitized-write', 'clipboard-read', 'fullscreen']
  ses.setPermissionRequestHandler((contents, permission, answer, details) => {
    if (!ours(details.requestingUrl) || contents !== win?.webContents) return answer(false)
    // Calls need the microphone, and macOS asks for it once.
    if (permission === 'media') { if ((details as { mediaTypes?: string[] }).mediaTypes?.includes('video')) return answer(false); if (!mac) return answer(true); return void systemPreferences.askForMediaAccess('microphone').then(answer, () => answer(false)) }
    answer(may.includes(permission))
  })
  ses.setPermissionCheckHandler((_contents, permission, origin, details) => ours(origin) && (may.includes(permission) || (permission === 'media' && details.mediaType === 'audio')))
  ses.on('will-download', (_event, item, contents) => {
    const window = contents && BrowserWindow.fromWebContents(contents)
    sites.catchDownload(item, null)
    if (window && window !== win && !window.isVisible()) item.once('done', () => { if (!window.isDestroyed()) window.close() })
  })
  sites.startSites({ window: () => win, place: () => placeOf(win!.webContents.getURL()), ask: askPlace, isCrm, tell, outside, menu: contextMenu })
  pages.startPages({ crm: `${addressOf(setup.port)}/api`, free: () => !booting && !quitting, begins: () => stayAwake(true) })
  Menu.setApplicationMenu(menu())
  openWindow()
  await inside?.start({ data: setup.data!, notes: setup.notes, window: () => win, show, news, close: () => { quitting = true; win?.hide(); return stopServer(setup) }, open: async () => { quitting = false; show(); await boot() } })
  await boot()
  // The Dock and the sleep setting follow what the CRM knows. That it is still there is looked at more often.
  let beat = 0
  setInterval(async () => { const up = await isUp(setup.port); if (++beat % 4 === 0 || !up) void look(); if (isOurs(setup, up)) pages.askForWork() }, 5_000)
  powerMonitor.on('resume', () => void look())
  // Another program can still stop it from turning off.
  powerMonitor.on('shutdown', () => { turningOff = true; setTimeout(() => { turningOff = false }, 60_000) })
  win?.webContents.on('page-title-updated', () => void look())
}

// ---- The window ----

/**
 * It has no title bar, the page goes to the edge. The system's own buttons lie in the page's top row, which is 44 pixels high and grows with the
 * page (`--top-h`), and the page learns from the system how much room they take (web/src/index.css). On Windows and Linux it is a little wider at the least,
 * because there they lie next to the button of Ask AI.
 */
const lights = (zoom: number) => ({ x: 18, y: Math.round(22 * zoom) - 7 })
// The opening is played on black, also while somebody tries the light look in it.
const corner = (zoom: number) => ({ color: '#00000000', symbolColor: style.opening || nativeTheme.shouldUseDarkColors ? '#f4f4f5' : '#18181b', height: Math.round(43 * zoom) })
const LEAST = { width: mac ? 480 : 540, height: 640 }
function lineUp() {
  if (!win) return
  const zoom = win.webContents.getZoomFactor()
  if (mac) win.setWindowButtonPosition(lights(zoom)); else win.setTitleBarOverlay(corner(zoom))
}
const PLACE = path.join(setup.notes, 'window.json')
function openWindow() {
  type Place = { x?: number; y?: number; width: number; height: number; full?: boolean }
  let at: Place = { width: 1440, height: 900 }
  try {
    const kept = JSON.parse(fs.readFileSync(PLACE, 'utf8')) as Required<Place>, { workArea: a } = screen.getDisplayMatching(kept)
    // The screen it was on may be gone.
    at = kept.x < a.x + a.width - 80 && kept.x + kept.width > a.x + 80 && kept.y >= a.y - 1 && kept.y < a.y + a.height - 80 ? kept : { width: kept.width, height: kept.height }
  } catch { /* the first time */ }
  win = new BrowserWindow({
    titleBarStyle: 'hidden', ...(mac ? { titleBarOverlay: true, trafficLightPosition: lights(1) } : { titleBarOverlay: corner(1), icon: path.join(import.meta.dirname, 'icon-full.png'), autoHideMenuBar: true }),
    x: at.x, y: at.y, width: Math.max(LEAST.width, at.width), height: Math.max(LEAST.height, at.height), minWidth: LEAST.width, minHeight: LEAST.height, show: false, title: 'Homou', ...behind(),
    webPreferences: { preload: path.join(import.meta.dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: true, ...(style.opening && { autoplayPolicy: 'no-user-gesture-required' as const }) },
  })
  if (mac && !style.glass) win.setVibrancy(null)
  if (at.full) win.maximize()
  const { webContents: page } = win
  win.once('ready-to-show', () => { if (!inside?.openedQuietly()) win?.show() })
  let timer: NodeJS.Timeout | undefined
  const later = () => { clearTimeout(timer); timer = setTimeout(() => { if (win && !win.isDestroyed() && !win.isFullScreen()) keep(PLACE, JSON.stringify({ ...win.getNormalBounds(), full: win.isMaximized() })) }, 400) }
  win.on('resize', later).on('move', later)
  // Like any Mac app: closing the window puts it away, and the Dock brings it back as it was. Elsewhere its icon next to the clock does.
  const away = () => { if (win?.isFullScreen()) { leaving = true; win.once('leave-full-screen', () => { if (leaving) win?.hide() }); win.setFullScreen(false) } else win?.hide() }
  win.on('close', event => { if (quitting) return; event.preventDefault(); const said = inside?.sayItStays(); if (mac) away(); else void Promise.resolve(said).then(away) })
  win.on('closed', () => { win = null })

  const stay = (event: { preventDefault(): void; url: string }) => {
    const { url } = event
    if (isCrm(url) || isStart(url)) return
    event.preventDefault()
    // It may have moved online just now, and that is where the page goes on.
    void whereIsIt().then(() => { if (isCrm(url)) return void win?.loadURL(url).catch(() => {}); outside(url); tell({ on: 'outside', host: URL.parse(url)?.hostname ?? '' }) })
  }
  // The online CRM cannot be reached. This computer says so, and knows the ways on.
  page.on('did-fail-load', (_event, code, _text, url, main) => { if (main && code !== -3 && isCrm(url) && !isHome(url)) void win?.loadURL(`${ORIGIN}/?stay`).catch(() => {}) })
  // The page opens in the size it had last.
  page.on('dom-ready', lineUp)
  page.on('will-navigate', stay)
  page.on('will-redirect', event => { if (event.isMainFrame) stay(event) })
  opens(page)
  page.on('did-start-navigation', event => { if (event.isMainFrame && !event.isSameDocument) sites.hideSites() })
  page.on('render-process-gone', (_event, { reason }) => { if (reason !== 'clean-exit') void page.reload() })
  contextMenu(page)
}
function opens(contents: WebContents) {
  contents.setWindowOpenHandler(({ url }) => {
    if (!isOwnPage(url)) { outside(url); return { action: 'deny' } }
    return { action: 'allow', overrideBrowserWindowOptions: { width: 1100, height: 780, show: false, title: 'Homou', autoHideMenuBar: true, ...(!mac && { icon: path.join(import.meta.dirname, 'icon-full.png') }), webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true } } }
  })
  contents.on('did-create-window', window => {
    const page = window.webContents, stay = (event: { preventDefault(): void; url: string }) => { if (!isOwnPage(event.url)) { event.preventDefault(); outside(event.url) } }
    page.on('will-navigate', stay)
    page.on('will-redirect', event => { if (event.isMainFrame) stay(event) })
    page.once('did-navigate', () => window.show())
    page.on('did-fail-load', (_event, code, _text, _url, main) => { if (main && code !== -3) { window.destroy(); tell({ on: 'failed', text: 'That did not open. Check your internet connection, then try again.' }) } })
    opens(page)
    contextMenu(page)
  })
}
/** It was closed in full screen, which takes a moment. Whoever opens it again in that moment wants to see it. */
let leaving = false
function show() {
  if (!win) return
  leaving = false
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}
/**
 * Light, dark and glass. The page decides, and what it said last is kept, so the window opens in it without a flash. Behind glass the system
 * puts the desktop, softened. Of Apple's materials this one lets the most through, and the page adds its own tint (web/src/index.css, measured
 * against it). It stays like that when another window is in front: grey instead of glass would look broken. A Mac window has to be made with
 * it: one that gets it later turns black around everything that floats on the glass.
 */
const LOOK = path.join(setup.notes, 'look.json'), THEMES = ['light', 'dark', 'system'] as const
// A new copy starts in dark, with its opening: the window is black from the first moment, with the light that the opening goes on with.
const fresh = !fs.existsSync(path.join(setup.data ?? path.resolve(root, dataDir ?? 'data'), 'crm.db'))
let style: { glass: boolean; theme: (typeof THEMES)[number]; /** It was not seen to the end yet. */ opening?: boolean } = { glass: false, theme: fresh ? 'dark' : 'system', opening: fresh }
try { style = { ...style, ...JSON.parse(fs.readFileSync(LOOK, 'utf8')) as Partial<typeof style> } } catch { /* the first time */ }
function behind(): BrowserWindowConstructorOptions {
  nativeTheme.themeSource = style.theme
  return { ...(mac ? { visualEffectState: 'active', vibrancy: 'fullscreen-ui' } : style.glass && { backgroundMaterial: 'acrylic' }), backgroundColor: style.glass ? '#00000000' : style.opening ? '#000000' : nativeTheme.shouldUseDarkColors ? '#0f0f10' : '#ffffff' }
}
function dress(next: typeof style) {
  const changed = next.glass !== style.glass
  style = next
  keep(LOOK, JSON.stringify(style))
  const { backgroundColor } = behind()
  if (changed) { if (mac) win?.setVibrancy(style.glass ? 'fullscreen-ui' : null); else if (process.platform === 'win32') win?.setBackgroundMaterial(style.glass ? 'acrylic' : 'none') }
  win?.setBackgroundColor(backgroundColor!)
  lineUp()
}
/** The screen before the CRM is there. */
function startScreen(t: Trouble | null) {
  trouble = t
  // It may have been opened without a window, or be put away.
  if (t && whole) show()
  const { state, version } = inside?.about().update ?? {}
  return win?.loadURL(`${pathToFileURL(START).href}?${new URLSearchParams(t ? { trouble: '1', title: t.title, text: t.text, command: t.command ?? '', link: t.link?.label ?? '', log: t.log ? '1' : '', close: t.close ? '1' : '', update: state === 'ready' ? `Update to ${version}` : state === 'by-hand' ? `Get version ${version}` : '' } : { title: 'Starting Homou', text: 'This takes a few seconds.', ...(style.opening && { opening: '1' }) }).toString()}`)
}
let booting: Promise<void> | null = null
/** Starts the CRM when it does not run yet, and shows it. */
const boot = () => (booting ??= (async () => {
  // A page that is open already waits for it, with everything typed in it.
  if (!isCrm(win?.webContents.getURL() ?? '') && (whole || !await isUp(setup.port))) {
    // The CRM starts also when this screen, for whatever reason, does not come.
    await Promise.race([startScreen(null)?.catch(() => {}), new Promise(done => setTimeout(done, 3_000))])
  }
  const since = Date.now()
  await inside?.offerBefore(setup.port)
  const problem = await startServer(setup, gone).catch((err: Error): Trouble => ({ title: 'Homou did not start', text: `${err.message}. Try again.` }))
  if (problem?.other && whole) {
    const data = (await ask<{ dataDir?: string }>('/account'))?.dataDir
    if (data) problem.text = `It runs from the folder ${path.dirname(data)}, with data of its own. ${problem.close ? 'Only one of the two can run.' : 'Close it there, then try again.'}${inside?.remember(data) ? ' Once it is closed, you can take its data along.' : ''}`
  }
  // Nothing is put up again in a window that is being closed.
  if (quitting) return
  if (problem) return void await startScreen(problem)
  trouble = null
  await whereIsIt()
  if (win && !isCrm(win.webContents.getURL())) {
    const known = await ask<string[]>('/leads/app/sites')
    if (known) sites.sweep(known)
    // The light comes up slowly, and the page expects it to be there.
    if (style.opening) await new Promise(done => setTimeout(done, Math.max(0, 1_600 - (Date.now() - since))))
    await win.loadURL(`${ORIGIN}/`).catch(() => {})
  }
  void look()
})().finally(() => { booting = null }))

/** It stopped by itself. Once in a while that is mended without a word, because the page waits for it. */
const falls: number[] = []
let turningOff = false
function gone(ranFor: number, code: number | null) {
  if (quitting) return
  // It went back to a backup and wants to be started again.
  if (code === 0 && whole) return void boot()
  falls.push(Date.now())
  if (ranFor > 10_000 && falls.filter(at => Date.now() - at < 600_000).length < 4) void boot()
  else void startScreen({ title: 'Homou stopped', text: 'Start it again. If that does not help, the details say what went wrong.', log: true })
}

// ---- What the CRM knows ----

/** To the CRM that is in the window. Online it wants to know who it is, and the window is signed in there. */
const askPlace = (place: string, at: string, init: RequestInit) => { const to = `${place}/api${at}`; return isHome(win!.webContents.getURL()) ? fetch(`${addressOf(setup.port)}${to}`, init) : session.defaultSession.fetch(`${online}${to}`, { ...init, credentials: 'include' }) }
async function ask<T>(at: string): Promise<T | null> { try { const res = await fetch(`${addressOf(setup.port)}/api${at}`, { signal: AbortSignal.timeout(5_000) }); return res.ok ? await res.json() as T : null } catch { return null } }
let awake: number | null = null, missed = 0
async function look() {
  if (booting || quitting) return
  const info = await ask<AppInfo>('/leads/app')
  if (!info) {
    // Its own says when it ends. Until then it is only busy.
    if (hasOwn()) return
    // Someone else's server was closed, such as the one in a Terminal window. This app takes over.
    if (await isUp(setup.port) || trouble) { missed = 0; return }
    if (++missed < 2) return void setTimeout(() => void look(), 2_000)
    missed = 0
    return void boot()
  }
  missed = 0
  app.setBadgeCount(info.unread)
  stayAwake(info.awake || pages.atWork())
}
function stayAwake(on: boolean) {
  if (on && awake == null) awake = powerSaveBlocker.start('prevent-app-suspension')
  if (!on && awake != null) { powerSaveBlocker.stop(awake); awake = null }
}

// ---- What the pages may ask. Everything is checked here, whatever the page sends. ----

const from = (event: IpcMainInvokeEvent, ok: (url: string) => boolean) => event.sender === win?.webContents && event.senderFrame === win.webContents.mainFrame && ok(event.senderFrame.url)
ipcMain.handle('start', async (event, what: unknown) => {
  if (!from(event, isStart)) return
  if (what === 'again') await boot()
  if (what === 'close' && trouble?.close) {
    const was = trouble
    await startScreen(null)
    if (await closeOther(setup.port)) await boot(); else await startScreen({ ...was, text: 'It did not close. Close it where you started it, or restart your computer, then try again.', close: false })
  }
  if (what === 'copy' && trouble?.command) clipboard.writeText(trouble.command)
  if (what === 'link' && trouble?.link) outside(trouble.link.url)
  if (what === 'log') await shell.openPath(logOf(setup))
  if (what === 'update') newVersion()
})
ipcMain.handle('crm', (event, command: unknown) => {
  if (!from(event, isCrm)) throw new Error('Only the CRM can ask that')
  // What is about the data on this computer is only for the CRM that runs on it.
  if (!isHome(event.senderFrame!.url) && !ANYWHERE.includes((command as { do?: string })?.do ?? '')) throw new Error('That only works while the CRM runs on this computer')
  return obey(command as Record<string, unknown>)
})
const ANYWHERE = ['outside', 'about', 'check', 'update', 'with-computer', 'look', 'home', 'open', 'place', 'picture', 'back', 'forward', 'reload', 'stop', 'go', 'zoom', 'find', 'keep', 'close', 'signed-in', 'forget', 'reveal', 'dictate', 'show']
const word = (v: unknown, max = 4000) => { if (typeof v !== 'string' || v.length > max) throw new Error('That is not text'); return v }
const idOf = (v: unknown) => { if (!/^[\w-]{1,64}$/.test(word(v))) throw new Error('That is not a platform'); return v as string }
const web = (v: unknown) => { const url = word(v); if (!['http:', 'https:'].includes(URL.parse(url)?.protocol ?? '') || isCrm(url)) throw new Error('That is not a web address'); return url }
const step = (v: unknown) => { if (v !== -1 && v !== 0 && v !== 1) throw new Error('That is not a step'); return v }
const rectOf = (v: unknown): Rect | null => {
  if (v == null) return null
  const { x, y, width, height } = v as Rect
  if (![x, y, width, height].every(n => Number.isFinite(n) && Math.abs(n) < 20_000)) throw new Error('That is not a place')
  return { x, y, width, height }
}
function obey(c: Record<string, unknown>): unknown {
  switch (c?.do as AppCommand['do']) {
    case 'open': return sites.openSite(idOf(c.id), web(c.url))
    case 'place': return sites.placeSite(rectOf(c.rect))
    case 'picture': return sites.pictureOfSite()
    case 'back': case 'forward': case 'reload': case 'stop': return sites.move(idOf(c.id), c.do as 'back')
    case 'go': return sites.go(idOf(c.id), web(c.url))
    case 'zoom': return sites.zoom(idOf(c.id), step(c.by))
    case 'find': return sites.find(idOf(c.id), word(c.text, 500), step(c.step))
    case 'keep': if (!Array.isArray(c.ids)) throw new Error('That is not a list'); return sites.closeOthers(c.ids.map(idOf))
    case 'close': sites.closeSite(idOf(c.id)); return pages.askSoon()
    case 'signed-in': return pages.signedIn(idOf(c.id))
    case 'forget': return sites.forget(idOf(c.id))
    case 'outside': return outside(web(c.url))
    case 'show': show(); return win?.webContents.focus()
    case 'about': return inside?.about() ?? null
    case 'check': return void inside?.check()
    case 'update': return newVersion()
    case 'with-computer': return inside?.openWithComputer(c.on === true)
    case 'look': { const theme = THEMES.find(t => t === c.theme); if (!theme) throw new Error('That is not a look'); return dress({ glass: c.glass === true, theme, opening: c.opening === true }) }
    case 'bring': return void ask<{ pending: boolean }>('/setup').then(setup => inside?.bring(!setup?.pending))
    case 'home': return void win?.loadURL(`${ORIGIN}/?stay`).catch(() => {})
    case 'dictate': if (c.on === true) win?.webContents.focus(); return Menu.sendActionToFirstResponder(c.on === true ? 'startDictation:' : 'stopDictation:')
    case 'reveal': { const file = sites.savedFile(word(c.key)); if (file) shell.showItemInFolder(file); return }
    default: throw new Error('That is not something the app does')
  }
}

const newVersion = () => { if (inside?.about().update.state === 'by-hand') outside(inside.downloads()); else void inside?.renew() }
/** How the app stands. The starting screen offers a new version too, because that may be what mends it. */
function news(about: AppAbout) {
  tell({ on: 'about', about })
  if (trouble && ['ready', 'by-hand'].includes(about.update.state)) void startScreen(trouble)
}

// ---- Menus ----

/** A right click, which a browser view does not have by itself. */
function contextMenu(contents: WebContents) {
  contents.on('context-menu', (_event, p) => {
    const { editFlags: can } = p, link = /^https?:/i.test(p.linkURL) ? p.linkURL : null, items: MenuItemConstructorOptions[] = []
    if (p.misspelledWord) items.push(...p.dictionarySuggestions.slice(0, 5).map(w => ({ label: w, click: () => contents.replaceMisspelling(w) })), { label: 'Add to dictionary', click: () => { contents.session.addWordToSpellCheckerDictionary(p.misspelledWord) } }, { type: 'separator' })
    if (link) items.push(...(isOwnPage(link) ? [] : [{ label: 'Open link in your browser', click: () => outside(link) }]), { label: 'Copy link', click: () => clipboard.writeText(link) }, { type: 'separator' })
    if (p.isEditable) items.push({ role: 'cut', enabled: can.canCut }, { role: 'copy', enabled: can.canCopy }, { role: 'paste', enabled: can.canPaste }, { role: 'selectAll' })
    else if (p.selectionText.trim()) items.push({ role: 'copy' })
    else if (!link) items.push({ label: 'Back', enabled: contents.navigationHistory.canGoBack(), click: () => contents.navigationHistory.goBack() }, { label: 'Reload', click: () => contents.reload() })
    Menu.buildFromTemplate(items).popup()
  })
}
function menu() {
  const both = (onSite: (id: string) => void, onPage: (page: WebContents) => void) => () => {
    const front = BrowserWindow.getFocusedWindow(), id = sites.siteInUse(true)
    if (front && front !== win) onPage(front.webContents); else if (id) onSite(id); else if (win) { show(); onPage(win.webContents) }
  }
  /** Presses a key in the CRM, which knows what it means. */
  const press = (keyCode: string) => () => { show(); win?.webContents.focus(); for (const type of ['keyDown', 'keyUp'] as const) win?.webContents.sendInputEvent({ type, keyCode, modifiers: [mac ? 'meta' : 'control'] }) }
  const size = (by: -1 | 0 | 1) => both(id => sites.zoom(id, by), page => { page.setZoomLevel(by ? Math.max(-3, Math.min(4, page.getZoomLevel() + by / 2)) : 0); lineUp() })
  const onSite = (key: 'find' | 'address') => () => { if (sites.siteInUse(false)) { win?.webContents.focus(); tell({ on: 'key', key }) } }
  const versions: MenuItemConstructorOptions[] = whole ? [{ label: 'Check for updates', click: () => { show(); tell({ on: 'go', to: '/settings/data#app' }); void inside?.check() } }] : []
  return Menu.buildFromTemplate([
    ...(mac ? [{ label: 'Homou', submenu: [{ role: 'about' as const }, ...versions, { type: 'separator' as const }, { role: 'services' as const }, { type: 'separator' as const }, { role: 'hide' as const }, { role: 'hideOthers' as const }, { role: 'unhide' as const }, { type: 'separator' as const }, { role: 'quit' as const }] }] : []),
    { label: 'File', submenu: mac ? [{ role: 'close' }] : [...versions, { role: 'close' }, { type: 'separator' }, /* Without a title bar no menu is shown, so on Windows too there has to be a key. */ { role: 'quit', accelerator: 'Ctrl+Q' }] },
    { role: 'editMenu' },
    { label: 'View', submenu: [
      { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: both(id => sites.move(id, 'reload'), page => page.reload()) }, { type: 'separator' },
      { label: 'Actual size', accelerator: 'CmdOrCtrl+0', click: size(0) }, { label: 'Zoom in', accelerator: 'CmdOrCtrl+Plus', click: size(1) }, { label: 'Zoom in', accelerator: 'CmdOrCtrl+=', visible: false, acceleratorWorksWhenHidden: true, click: size(1) }, { label: 'Zoom out', accelerator: 'CmdOrCtrl+-', click: size(-1) }, { type: 'separator' },
      { role: 'togglefullscreen' }, ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' as const }]),
    ] },
    { label: 'Go', submenu: [
      { label: 'Back', accelerator: 'CmdOrCtrl+[', click: both(id => sites.move(id, 'back'), page => page.navigationHistory.goBack()) }, { label: 'Forward', accelerator: 'CmdOrCtrl+]', click: both(id => sites.move(id, 'forward'), page => page.navigationHistory.goForward()) }, { type: 'separator' },
      // Outside the Mac the page hears these keys by itself. Pressing them for it would come back here, again and again.
      { label: 'Search the CRM', accelerator: 'CmdOrCtrl+K', registerAccelerator: mac, click: press('K') }, { label: 'Ask AI', accelerator: 'CmdOrCtrl+J', registerAccelerator: mac, click: press('J') }, { type: 'separator' },
      { label: 'Find on the page', accelerator: 'CmdOrCtrl+F', click: onSite('find') }, { label: 'Address', accelerator: 'CmdOrCtrl+L', click: onSite('address') },
    ] },
    { role: 'windowMenu' },
  ])
}
