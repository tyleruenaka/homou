import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm'
import { formIdsIn } from '../../shared/site-kit/markup.ts'
import { DEFAULT_PAGE_SETTINGS, DEFAULT_SITE_SETTINGS, type SiteContent, type SiteLive, type SiteView } from '../../shared/sites.ts'
import { db, sites, siteVersions } from '../db/index.ts'
import { onTopics } from '../lib/bus.ts'
import { duty, onDuty } from '../lib/duty.ts'
import { AppError, needs } from '../lib/errors.ts'
import { every } from '../lib/ticker.ts'
import { publicPage } from '../providers/cloud.ts'
import { CloudflareError, timing } from '../providers/cloud-setup.ts'
import { makeHome, putSite, removeSite, waitFor, workerFor, type Home, type Hosted, type Page } from '../providers/site-hosting.ts'
import { notify } from './activity.ts'
import { connectDomains, hostsOf, lookSoon, looseDomains, oneAtATime, rest, resting, startDomains } from './domains.ts'
import { draftDoc, formDoc, publishForm } from './forms.ts'
import { buildSite } from './site-build.ts'
import { checkSite } from './site-ready.ts'
import { contentOf, deleteSite, facts, getSite, hashOf, saveVersion, setLive, siteOf, versionOf } from './sites.ts'
import { legalDoc, widgetSettings } from './widget.ts'

type Online = { id: string; name: string; live: SiteLive }
const online = (): Online[] => db.select({ id: sites.id, name: sites.name, live: sites.live }).from(sites).where(and(isNotNull(sites.live), isNull(sites.deletedAt))).all() as Online[]
const pageNow = (): Page => publicPage() ?? (() => { throw needs('websites') })()

function formsIn(content: SiteContent): string[] {
  const all = [content.header, content.footer, ...content.pages.map(p => p.html), ...content.files.map(f => (f.mime === 'text/html' ? f.text ?? '' : ''))]
  return [...new Set([...all.flatMap(formIdsIn), ...Array.from(all.join('\n').matchAll(/#form-([\w-]+)/g), m => m[1])])]
}
function legalLinks(content: SiteContent, origin: string) {
  const at = (kind: string) => (content.pages.find(p => p.html.includes(`data-homou="${kind}"`)) ?? content.pages.find(p => p.path === `/${kind}`))?.path, privacy = at('privacy'), terms = at('terms')
  return privacy && terms ? { privacy: origin + privacy, terms: origin + terms } : undefined
}

export const isTakenOff = (formId: string) => !formDoc(formId) && !!db.select({ id: siteVersions.id }).from(siteVersions).where(and(eq(siteVersions.why, 'published'), sql`instr(${siteVersions.content}, ${formId})`)).get()

function homeOf(id: string, live: SiteLive | null, page: Page): Home | null {
  const at = live ?? resting()[id]
  return at && (at.account ?? page.accountId) === page.accountId ? { account: page.accountId, worker: at.worker, workerId: at.workerId, url: at.url } : null
}
async function put(site: { id: string; name: string; live: SiteLive | null }, content: SiteContent, page: Page, wish?: string, isAgain = false): Promise<{ hosted: Hosted; files: number; problem?: string } | null> {
  const { id, live } = site, before = homeOf(id, live, page)
  for (let known = wish && before?.worker !== workerFor(wish) ? null : before; ; known = null) {
    const home = known ?? await makeHome(page, id, site.name, wish), [host] = hostsOf(id), origin = host ? `https://${host}` : home.url, links = legalLinks(content, origin)
    const assets = await buildSite(content, { origin, siteId: id, facts: facts(), forms: form => formDoc(form, links), page: page.url })
    if (isAgain && assets.missing.length && !live?.problem) return null
    try { return { hosted: await putSite(page, home, { siteId: id, assets, redirects: content.settings.redirects, hasDomain: !!host, before: live?.mark }), files: assets.size, ...(assets.missing.length && { problem: `The website is online, but ${new Intl.ListFormat('en').format(assets.missing)} could not be fetched, so it shows another font for now. It is sent again by itself.` }) } } catch (err) { if (!known || !(err instanceof CloudflareError) || err.kind !== 'gone') throw err }
  }
}

export async function publishSite(id: string, { name }: { name?: string } = {}): Promise<SiteView> {
  const page = pageNow()
  return oneAtATime(id, async () => {
    const site = siteOf(id), before = homeOf(id, site.live, page), stop = checkSite(id).find(c => c.level === 'stop')
    if (stop) throw new AppError(`${stop.title}. ${stop.text}`, { status: 409, code: 'not_ready', data: stop })
    const content = contentOf(id)
    for (const form of formsIn(content)) if (!formDoc(form) && draftDoc(form) && !isTakenOff(form)) try { publishForm(form) } catch (err) { throw err instanceof AppError && err.code === 'not_ready' ? new AppError(`The form "${draftDoc(form)!.name}" is not ready. ${err.message}`, { status: 409, code: 'not_ready', data: err.data }) : err }
    const hash = hashOf(content), isSame = site.live?.hash === hash, versionId = isSame ? site.live!.versionId : saveVersion(id, 'published')
    try {
      const { hosted, ...built } = (await put(site, content, page, name))!, isNew = site.live?.workerId !== hosted.workerId
      await waitFor(hosted, isNew)
      setLive(id, { at: Date.now(), versionId, hash, ...built, ...hosted })
      if (built.problem) waiting.add(id)
      rest(id, null)
      await connectDomains(id, isNew)
      if (before && before.worker !== hosted.worker) await removeSite(page, before)
    } catch (err) {
      if (!isSame && siteOf(id).live?.versionId !== versionId) db.delete(siteVersions).where(eq(siteVersions.id, versionId)).run()
      throw err instanceof AppError ? new AppError(`${err.message} ${site.live ? 'What was online before is still online.' : 'Your website is not online yet.'}`, { status: err.status, code: err.code, data: err.data }) : err
    }
    return getSite(id)
  })
}

function soonPage(id: string, origin: string, page: Page) {
  const { theme, settings: { title, language, chat } } = contentOf(id), about = facts(), link = (fact: 'phone' | 'email') => (about[fact] ? `<p class="mt-3 text-lg font-medium"><a data-fact="${fact}" href="" class="underline-offset-4 hover:underline"></a></p>` : '')
  const html = `<main data-look="plain" class="grid min-h-dvh place-items-center px-6 text-center"><div><p data-fact="name" class="font-medium text-muted-foreground"></p><h1 class="mt-3 text-4xl font-semibold tracking-tight sm:text-5xl">We will be back soon</h1><p class="mt-5 mb-8 text-lg text-muted-foreground">Our website is offline at the moment.${about.phone || about.email ? ' You can still reach us.' : ''}</p>${link('phone')}${link('email')}</div></main>`
  return buildSite({ theme, header: '', footer: '', files: [], settings: { ...DEFAULT_SITE_SETTINGS, title, language, chat, hidden: true, stats: false }, pages: [{ id: 'soon', path: '/404', name: 'We will be back soon', position: 0, html, settings: { ...DEFAULT_PAGE_SETTINGS, frame: false } }] }, { origin, siteId: id, facts: about, forms: () => null, page: page.url })
}
async function leave(id: string, page: Page, live: SiteLive | null, soon: boolean) {
  const home = homeOf(id, live, page), [host] = soon ? hostsOf(id) : []
  const stays = !!home && !!host && await soonPage(id, `https://${host}`, page).then(assets => putSite(page, home, { siteId: id, assets, redirects: [], hasDomain: true, away: true })).then(() => true, err => { if (err instanceof CloudflareError && err.kind === 'gone') return false; throw err })
  if (home && !stays) { await looseDomains(id, page); await removeSite(page, home) }
  rest(id, stays ? home : null)
  if (live) setLive(id, null)
  if (stays) await connectDomains(id, true); else lookSoon()
}
export async function takeOffline(id: string): Promise<SiteView> {
  if (!siteOf(id).live) return getSite(id)
  const page = pageNow()
  return oneAtATime(id, async () => {
    const { live } = siteOf(id)
    if (live) await leave(id, page, live, true)
    return getSite(id)
  })
}
export const dropSite = (id: string) => oneAtATime(id, async () => {
  const { live } = siteOf(id), page = live ? pageNow() : publicPage()
  if (page) await leave(id, page, live, false)
  deleteSite(id)
})

const waiting = new Set<string>(), sent = new Map<string, string>(), formsOf = new Map<string, string[]>()
async function sendAgain(id: string, page: Page): Promise<boolean> {
  const site = online().find(s => s.id === id)
  if (!site) return true
  const { live } = site
  if (!formsOf.has(live.versionId)) formsOf.set(live.versionId, formsIn(versionOf(id, live.versionId)))
  const now = hashOf([page.accountId, page.workerId, page.workerName, live.versionId, facts(), legalDoc(true), widgetSettings().on, hostsOf(id), formsOf.get(live.versionId)!.map(form => { const doc = formDoc(form); return doc && { ...doc, taken: 0 } })])
  if (sent.get(id) === now) return true
  const again = await put(site, versionOf(id, live.versionId), page, undefined, true)
  if (!again) return false
  const { hosted, ...built } = again, { problem, ...before } = live, isNew = hosted.workerId !== live.workerId
  if (siteOf(id).live?.versionId !== live.versionId) return true
  if (!built.problem) sent.set(id, now)
  if (problem !== built.problem || hosted.mark !== live.mark || isNew) setLive(id, { ...before, ...hosted, ...built })
  if (isNew) await connectDomains(id, true)
  if (live.account && live.account !== hosted.account) notify(`${site.name} is in your new Cloudflare account now`, { body: `Its address there is ${hosted.url}. The old copy is still online in the account from before. Delete the Worker "${live.worker}" there.`, link: `/sites/${id}` })
  return !built.problem
}
async function sendWaiting() {
  const page = publicPage()
  if (!page || !duty.here()) return
  for (const id of [...waiting]) await oneAtATime(id, () => sendAgain(id, page)).then(done => { if (done) waiting.delete(id) }, err => {
    if (!(err instanceof AppError)) { waiting.delete(id); throw err }
    const live = online().find(s => s.id === id)?.live, problem = `The website is online, but the latest details could not be sent there. ${err.message}`
    if (live && live.problem !== problem && !(err instanceof CloudflareError && ['offline', 'busy'].includes(err.kind))) setLive(id, { ...live, problem })
  })
}
let soon: NodeJS.Timeout | undefined
export function refreshLive(siteId?: string) {
  for (const { id } of online()) if (!siteId || id === siteId) waiting.add(id)
  if (waiting.size) soon ??= setTimeout(() => { soon = undefined; sendWaiting().catch(err => console.error('[websites]', err)) }, timing.refresh).unref()
}
const CHANGES = ['settings', 'forms', 'phone', 'domains', 'cloud']
export function startSites() {
  onTopics(topics => { if (topics.some(t => CHANGES.includes(t))) refreshLive() })
  void every(5 * 60_000, 'websites', sendWaiting)
  onDuty(() => refreshLive())
  void startDomains()
}
