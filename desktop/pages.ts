import path from 'node:path'
import { BrowserWindow, type Session, type WebContents } from 'electron'
import type { PageAnswer, PageJob, PageLink, PageNews } from '../shared/accounts.ts'
import * as sites from './sites.ts'

export type Work = { crm: string; free: () => boolean; begins: () => void }
type Page = { contents: WebContents; window: BrowserWindow; home: string; left: boolean; timer?: NodeJS.Timeout }
type Seen = { url: string; title: string; text: string; links: PageLink[]; password: boolean }

const SECOND = 1000, MINUTE = 60 * SECOND, WORLD = 1001
const BOX = ':is(aside, section, [role="dialog"], [role="complementary"], [role="region"], [role="list"], [role="grid"])'
const CHATS = [
  '[class*="msg-overlay"]', '[id*="msg-overlay"]', '[data-pagelet*="ChatTab"]', '[data-testid*="chat" i]', '[data-testid^="dm" i]', '[role="log"]',
  ...['*="messages"', '*="messaging"', '*="messenger"', '~="chat"', '*="chats"', '*="notifications"'].map(says => `${BOX}[aria-label${says} i]`),
  ...['messages', 'messaging', 'direct', 'notifications'].map(at => `a[href*="/${at}/"]`),
].join()
const SIGN_IN = /\/(log-?in|sign-?in|authwall|checkpoint)([/.]|$)/i, SIGN_OUT = /\/(log-?out|sign-?out)([/.]|$)/i
const MEMBERS: Record<string, { url: string; cookie: string }> = {
  'linkedin.com': { url: 'https://www.linkedin.com/feed/', cookie: 'li_at' },
  'instagram.com': { url: 'https://www.instagram.com/', cookie: 'sessionid' },
  'facebook.com': { url: 'https://www.facebook.com/', cookie: 'c_user' },
  'x.com': { url: 'https://x.com/home', cookie: 'auth_token' },
}
const membersOf = (home: string) => MEMBERS[new URL(home).hostname.replace(/^www\./, '')]
const pathOf = (address: string) => new URL(address).pathname
export const signsOut = (address: string) => SIGN_OUT.test(pathOf(address))
export const onSite = (address: string, account: string) => {
  const { protocol, hostname } = new URL(address), bare = new URL(account).hostname.replace(/^www\./, '')
  return protocol === 'https:' && (hostname === bare || hostname.endsWith(`.${bare}`))
}

const wait = (ms: number) => new Promise<void>(done => setTimeout(done, ms))
function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout
  return Promise.race([work, new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error('It took too long')), ms) })]).finally(() => clearTimeout(timer))
}

const run = <A extends unknown[], T>(contents: WebContents, what: (...args: A) => T, ...args: A): Promise<T> => contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: `(${what})(${args.map(a => JSON.stringify(a)).join()})` }])
const howMuch = () => document.body?.innerText.length ?? 0
function read(fromTheEnd: boolean, without?: string): Seen {
  if (without) for (const e of document.body?.querySelectorAll<HTMLElement>(without) ?? []) e.style.setProperty('display', 'none', 'important')
  const visible = (e: Element) => e.checkVisibility({ opacityProperty: true, visibilityProperty: true }), text = document.body?.innerText ?? '', links = new Map<string, PageLink>()
  for (const a of document.links) {
    const url = a.href.replace(/#(?![/!]).*/, ''), text = a.innerText.trim().replace(/\s+/g, ' ').slice(0, 200)
    if (text && /^https?:/.test(url) && !links.has(url) && visible(a)) links.set(url, { text, url })
  }
  return {
    url: location.href, title: document.title, text: fromTheEnd ? text.slice(-40_000) : text.slice(0, 40_000), links: fromTheEnd ? [...links.values()].slice(-150) : [...links.values()].slice(0, 150),
    password: [...document.querySelectorAll<HTMLInputElement>('input[type=password]')].some(e => e.offsetWidth > 1 && visible(e)),
  }
}
function toTheEnd() {
  const size = (e: Element) => e.clientWidth * e.clientHeight
  const parts = [...document.querySelectorAll('body *')].filter(e => e.scrollHeight - e.clientHeight > 50 && /auto|scroll/.test(getComputedStyle(e).overflowY)).sort((a, b) => size(b) - size(a))
  for (const e of [document.scrollingElement, document.body, parts[0]]) e?.scrollTo({ top: e.scrollHeight, behavior: 'instant' })
}
async function stand(contents: WebContents) {
  const until = Date.now() + 10 * SECOND
  for (let before = 0, same = 0; same < 4 && Date.now() < until; await wait(500)) {
    const now = await run(contents, howMuch).catch(() => 0)
    same = now && now === before ? same + 1 : 0
    before = now
  }
}
const wantsSignIn = (seen: Seen, home: string) => seen.password || !onSite(seen.url, home) || SIGN_IN.test(pathOf(seen.url))

async function load({ contents }: Page, url: string) {
  let came = false, failed = false
  const ready = () => { came = true }, lost = (_event: unknown, code: number, _text: string, _at: string, main: boolean) => { if (main && code !== -3) failed = true }
  contents.on('dom-ready', ready).on('did-navigate-in-page', ready).on('did-fail-load', lost)
  void contents.loadURL(url).catch(() => {})
  const until = Date.now() + 20 * SECOND
  do await wait(100); while (contents.isLoadingMainFrame() && Date.now() < until)
  contents.stop()
  contents.off('dom-ready', ready).off('did-navigate-in-page', ready).off('did-fail-load', lost)
  return came && !failed
}
async function look(page: Page, url: string | null): Promise<(Seen & { signIn: boolean }) | null> {
  const nothing = { url: page.home, title: '', text: '', links: [], password: false, signIn: true }
  page.left = false
  if (!url) await run(page.contents, toTheEnd)
  else if (!await load(page, url)) return page.left ? nothing : null
  await stand(page.contents)
  if (page.left) return nothing
  const seen = await run(page.contents, read, !url, CHATS)
  return { ...seen, signIn: wantsSignIn(seen, page.home) }
}

const pages = new Map<string, Page>()
const keyOf = (job: PageJob) => `${job.account.id} ${job.run}`
function shut(key: string) {
  const page = pages.get(key)
  pages.delete(key)
  clearTimeout(page?.timer)
  if (page && !page.window.isDestroyed()) page.window.destroy()
}
function open({ account }: PageJob): Page {
  const webPreferences = { ...sites.PREFS, disableDialogs: true, preload: path.join(import.meta.dirname, 'quiet.cjs'), nodeIntegrationInSubFrames: true, session: sites.sessionOf(account.id) }
  const window = new BrowserWindow({ show: false, focusable: false, width: 1280, height: 900, webPreferences }), contents = window.webContents
  const page: Page = { window, contents, home: account.url, left: false }
  const stay = (event: { url: string; isMainFrame: boolean; preventDefault(): void }) => {
    const leaves = event.isMainFrame && !onSite(event.url, account.url)
    if (leaves) page.left = true
    if (leaves || signsOut(event.url)) event.preventDefault()
  }
  sites.quiet.add(contents)
  contents.setAudioMuted(true)
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', stay).on('will-redirect', stay)
  return page
}
async function lacksCookie({ cookies }: Session, home: string) {
  const name = membersOf(home)?.cookie
  return !!name && !(await cookies.get({ name })).length
}
async function isOut(page: Page) {
  const members = membersOf(page.home)?.url, seen = await look(page, members ?? page.home)
  return !!seen && (seen.signIn || (!!members && pathOf(seen.url) !== pathOf(members)))
}
const LOST = { problem: 'That page did not load' }
async function visit(page: Page, url: string | null): Promise<PageAnswer> {
  if (url && await lacksCookie(page.contents.session, page.home) && await isOut(page)) return { url: page.home, title: '', text: '', links: [], signedOut: true }
  const seen = await look(page, url)
  if (!seen) return LOST
  const { signIn, password: _, ...rest } = seen
  if (signIn && !await isOut(page)) return { problem: 'That page cannot be read with this account' }
  return { ...rest, signedOut: signIn }
}
async function answer(job: PageJob): Promise<PageAnswer> {
  const key = keyOf(job), { account } = job
  if (!sites.isAccount(account.id) || (job.do === 'open' && (!onSite(job.url, account.url) || signsOut(job.url) || SIGN_IN.test(pathOf(job.url))))) return { problem: 'That page cannot be opened' }
  const known = pages.get(key), page = known && !known.window.isDestroyed() ? known : job.do === 'open' ? open(job) : null
  if (!page) return { problem: 'No page of this account is open' }
  pages.set(key, page)
  clearTimeout(page.timer)
  try {
    const said = await within(40 * SECOND, visit(page, job.do === 'open' ? job.url : null))
    if ('problem' in said || said.signedOut) shut(key); else page.timer = setTimeout(shut, 2 * MINUTE, key)
    return said
  } catch { shut(key); return LOST }
}

export async function signedIn(id: string): Promise<{ in: boolean; url: string }> {
  const { view: { webContents: contents }, home } = sites.of(id), seen = await within(10 * SECOND, run(contents, read, false)).catch(() => null), at = URL.parse(contents.getURL())
  await contents.session.cookies.flushStore()
  return { in: !!seen && !wantsSignIn(seen, home) && !await lacksCookie(contents.session, home), url: at?.protocol === 'https:' ? at.origin : new URL(home).origin }
}

let host: Work, others: string[] | null = null, eagerUntil = 0, last = 0, turn: Promise<unknown> = Promise.resolve()
const lines = new Map<string, { busy: boolean; askAgain: number }>(), emptied = new Set<string>()
export const startPages = (work: Work) => { host = work }
export const atWork = () => Date.now() - last < 5 * MINUTE
function inTurn(job: PageJob) {
  const mine = turn.then(() => answer(job))
  turn = mine.catch(() => {})
  return mine
}
async function empty(id: string) {
  if (emptied.has(id)) return
  emptied.add(id)
  for (const key of pages.keys()) if (key.startsWith(`${id} `)) shut(key)
  await sites.forget(id)
}
async function askFor(workspace: string) {
  const line = lines.get(workspace) ?? { busy: false, askAgain: 0 }, at = workspace && `?in=${workspace}`
  lines.set(workspace, line)
  if (line.busy || Date.now() < line.askAgain) return
  line.busy = true
  try {
    while (host.free() && (!workspace || others!.includes(workspace))) {
      const res = await fetch(`${host.crm}/leads/app/pages${at || (others ? '' : '?now')}`, { signal: AbortSignal.timeout(MINUTE) })
      if (!res.ok) return
      const { job, gone, some, others: more } = await res.json() as PageNews
      if (more) { others = more; askForWork() }
      for (const id of gone) await empty(id)
      if (!some) { line.askAgain = Date.now() < eagerUntil ? 0 : Date.now() + MINUTE; return }
      if (!job) continue
      last = Date.now()
      host.begins()
      const body = JSON.stringify(await inTurn(job))
      last = Date.now()
      await fetch(`${host.crm}/leads/app/pages/${job.id}${at}`, { method: 'POST', headers: { 'x-crm': '1', 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(MINUTE) })
    }
  } catch { return } finally { line.busy = false }
}
export function askForWork() { for (const id of ['', ...others ?? []]) void askFor(id) }
export function askSoon() {
  eagerUntil = Date.now() + MINUTE
  for (const line of lines.values()) line.askAgain = 0
  askForWork()
}
