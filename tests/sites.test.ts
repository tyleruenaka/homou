import { eq } from 'drizzle-orm'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { app } from '../server/app.ts'
import { db, files, siteVersions, sites as table } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { setAccount } from '../server/lib/settings.ts'
import { draftDoc, formDoc, listForms, makeForm } from '../server/services/forms.ts'
import { findIcons, fontFile, useFontsFrom } from '../server/services/site-assets.ts'
import { buildSite, bytesOf, compactHtml, tidyHtml, type SiteAsset } from '../server/services/site-build.ts'
import { flat, minify } from '../server/services/site-css.ts'
import { bodyOf, htmlOf, takeDocument } from '../server/services/site-html.ts'
import { checkSite } from '../server/services/site-ready.ts'
import * as sites from '../server/services/sites.ts'
import { wordsOf, siteCompiler } from '../shared/site-kit/css.ts'
import { SECTIONS } from '../shared/site-kit/sections/index.ts'
import { TEMPLATES } from '../shared/site-kit/templates.ts'
import { slug } from '../shared/slug.ts'
import type { SiteContent, SitePage, SiteView } from '../shared/sites.ts'

const FONT = Buffer.concat([Buffer.from('wOF2'), Buffer.alloc(60)]), PNG = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.from([0, 0, 0, 13]), Buffer.from('IHDR'), Buffer.from([0, 0, 2, 128, 0, 0, 1, 224]), Buffer.alloc(20)])
beforeAll(() => {
  seed()
  setAccount({ ownerName: 'Robin Reed', businessName: 'Acme', ownerEmail: 'name@example.com', ownerPhone: '+14155550123', address: '1 Example Street\nOakland' })
  vi.stubGlobal('fetch', async (url: string) => { if (!String(url).startsWith('https://cdn.jsdelivr.net/fontsource/')) throw new Error(`Nothing here may reach ${url}`); return new Response(FONT) })
  useFontsFrom()
})
const req = (method: string, path: string, body?: unknown, raw?: Buffer | Uint8Array) => app.request(`http://localhost:4747${path}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': raw ? 'application/octet-stream' : 'application/json' }, body: raw ? new Uint8Array(raw) : body ? JSON.stringify(body) : undefined }, { door: 'home' })
const api = async <T = SiteView>(method: string, path: string, body?: unknown, raw?: Buffer | Uint8Array): Promise<T> => { const res = await req(method, `/api/sites${path}`, body, raw); if (!res.ok) throw new Error(`${res.status} ${await res.text()}`); return res.json() as Promise<T> }
const at = (site: SiteView, path: string) => site.pages.find(p => p.path === path)!
const built = (content: SiteContent, more: Partial<Parameters<typeof buildSite>[1]> = {}) => buildSite(content, { origin: 'https://www.example.com', siteId: 'x', facts: sites.facts(), forms: () => null, page: null, ...more })
const words = (files: Map<string, SiteAsset>, path: string) => String(files.get(path)?.body ?? '')

describe('keeping a website', () => {
  it('starts from a template, with a privacy policy and terms that are not in the menu', async () => {
    const site = await api('POST', '', { name: 'Acme Homes' })
    expect(site).toMatchObject({ name: 'Acme Homes', live: null, url: null, changed: false, facts: { name: 'Acme', phone: '(415) 555-0123', address: '1 Example Street, Oakland' } })
    expect(site.pages.map(p => [p.path, p.settings.inMenu])).toEqual(expect.arrayContaining([['/', true], ['/privacy', false], ['/terms', false]]))
    expect(site.footer).toContain('href="/privacy"')
    expect(site.footer).toContain('href="/terms"')
    expect((await api('POST', '', {})).name).toBe('Acme')
    expect((await api<{ id: string }[]>('GET', '')).map(s => s.id)).toContain(site.id)
  })
  it('changes the settings a part at a time and says no in plain words', async () => {
    const { id } = await api('POST', '')
    await api('PATCH', `/${id}`, { settings: { title: 'Hello', googleAnalytics: "gtag('config', 'G-ABCD1234')", searchConsole: '<meta name="google-site-verification" content="abc_123" />' } })
    expect((await api('PATCH', `/${id}`, { settings: { hidden: true } })).settings).toMatchObject({ title: 'Hello', hidden: true, chat: true, googleAnalytics: 'G-ABCD1234', searchConsole: 'abc_123' })
    const no = await req('PATCH', `/api/sites/${id}`, { settings: { tagManager: 'hello' } })
    expect([no.status, await no.json()]).toEqual([400, expect.objectContaining({ error: 'A Google Tag Manager ID starts with GTM-' })])
  })
  it('puts a deleted one aside, brings it back and copies it', async () => {
    const { id } = await api('POST', '')
    await api('DELETE', `/${id}`)
    expect((await req('GET', `/api/sites/${id}`)).status).toBe(404)
    expect((await api('POST', `/${id}/back`)).id).toBe(id)
    await api('PUT', `/${id}/file`, { path: '/a.css', text: 'a{}' })
    const copy = await api('POST', `/${id}/copy`)
    expect(copy).toMatchObject({ name: 'Acme copy', live: null, files: [{ path: '/a.css', isText: true }] })
    expect(copy.pages.map(p => p.html)).toEqual((await api('GET', `/${id}`)).pages.map(p => p.html))
  })
  it('makes an address from the name, once per website, and keeps the home page', async () => {
    const site = await api('POST', ''), add = (body: object) => api<SitePage>('POST', `/${site.id}/pages`, body)
    expect((await add({ name: 'Über uns & more' })).path).toBe('/uber-uns-and-more')
    expect((await add({ name: 'Über uns & more' })).path).toBe('/uber-uns-and-more-2')
    expect((await add({ name: 'Roofing', path: 'Services/Roofing.html' })).path).toBe('/services/roofing')
    expect((await req('POST', `/api/sites/${site.id}/pages`, { name: 'Again', path: '/services/roofing' })).status).toBe(409)
    expect((await req('DELETE', `/api/sites/${site.id}/pages/${at(site, '/').id}`)).status).toBe(400)
    expect((await req('PATCH', `/api/sites/${site.id}/pages/${at(site, '/').id}`, { path: '/start' })).status).toBe(400)
    expect((await add({ name: 'Privacy', kind: 'privacy' })).id).toBe(at(site, '/privacy').id)
    expect((await add({ name: 'Straße & Söhne' })).path).toBe('/strasse-and-sohne')
    const names = [await add({ name: '私たち' }), await add({ name: '私たち', path: '私たち' }), await add({ name: 'Us', path: '私たち' })]
    expect(names.map(p => p.path)).toEqual(['/page', '/page-2', '/us'])
    expect((await api<SitePage>('PATCH', `/${site.id}/pages/${names[2].id}`, { path: '私たち' })).path).toBe('/us')
    expect((await req('POST', `/api/sites/${site.id}/pages`, { name: 'Start', path: '/' })).status).toBe(409)
    const ids = sites.pagesOf(site.id).map(p => p.id).reverse()
    await api('POST', `/${site.id}/pages/order`, { ids })
    expect(sites.pagesOf(site.id).map(p => p.id)).toEqual(ids)
  })
  it('takes the address from the typed name, and the one of the template only with its own name', async () => {
    const site = await api('POST', ''), add = async (body: object) => (await api<SitePage>('POST', `/${site.id}/pages`, body)).path, page = TEMPLATES.find(t => t.key === 'home-services')!.pages.find(p => p.path === '/services')!
    expect(await add({ name: 'Catering', kind: 'home-services/services' })).toBe('/catering')
    expect(await add({ name: page.name, kind: 'home-services/services' })).toBe('/services')
    expect(['О нас', 'Επικοινωνία', 'من نحن', 'צור קשר', 'Łódź', 'Smørrebrød', 'Đà Nẵng', '私たち'].map(name => slug(name))).toEqual(['o-nas', 'epikoinonia', 'mn-nhn', 'tsvr-kshr', 'lodz', 'smorrebrod', 'da-nang', ''])
  })
  it('writes an added page in the voice of the website', async () => {
    const { id } = sites.createSite({ template: 'restaurant' })
    const content = sites.contentOf(id)
    sites.putContent(id, { ...content, settings: { ...content.settings, trade: 'bakery', offers: ['Sourdough', 'Birthday cakes'] } })
    const own = await api<SitePage>('POST', `/${id}/pages`, { name: 'Catering', kind: 'services' }), root = bodyOf(own.html)
    expect([own.path, root.querySelector('h1')!.textContent, root.querySelectorAll('h1').length]).toEqual(['/catering', 'Catering', 1])
    expect(own.html).not.toMatch(/Repairs|Painting|Cleaning|Garden|squeaks/)
    expect([...root.querySelectorAll('a[href^="/"]')].map(a => a.getAttribute('href')!).filter(href => !sites.pagesOf(id).some(p => p.path === href))).toEqual([])
  })
  it('brings a deleted page back as it was, with its id', async () => {
    const site = await api('POST', ''), page = await api<SitePage>('POST', `/${site.id}/pages`, { name: 'Old', html: '<h1>Old</h1>' }), path = `/${site.id}/pages`
    await api('PATCH', `${path}/${page.id}`, { settings: { ownStyles: true, inMenu: false } })
    const was = at(await api('GET', `/${site.id}`), '/old')
    await api('DELETE', `${path}/${page.id}`)
    expect(await api('POST', `${path}/back`, { page: was })).toEqual({ ...was, updatedAt: expect.any(Number) })
    expect(was.settings).toMatchObject({ ownStyles: true, inMenu: false })
    expect((await api<SitePage>('POST', `${path}/back`, { page: was })).id).toBe(page.id)
    expect((await req('POST', `/api/sites/${(await api('POST', '')).id}/pages/back`, { page: was })).status).toBe(404)
  })
  it('rewrites the links when an address changes, and the old one leads to the new one', async () => {
    const site = await api('POST', ''), about = await api<SitePage>('POST', `/${site.id}/pages`, { name: 'About' })
    await api('POST', `/${site.id}/pages`, { name: 'About us', path: '/about-us' })
    const html = '<p>See /about here</p><a href="/about">a</a><a class="x" href=\'/about#team\'>b</a><a href="/about-us">c</a><a href="/about/more">d</a>'
    await api('PATCH', `/${site.id}/pages/${at(site, '/').id}`, { html })
    await api('PATCH', `/${site.id}`, { footer: '<footer><a href="/about?x=1">a</a></footer>', settings: { redirects: [{ from: '/old', to: '/about' }] } })
    await api('PATCH', `/${site.id}/pages/${about.id}`, { path: '/who-we-are' })
    const now = await api('GET', `/${site.id}`)
    expect(at(now, '/').html).toBe('<p>See /about here</p><a href="/who-we-are">a</a><a class="x" href=\'/who-we-are#team\'>b</a><a href="/about-us">c</a><a href="/about/more">d</a>')
    expect(now.footer).toContain('href="/who-we-are?x=1"')
    expect(now.settings.redirects).toEqual([{ from: '/old', to: '/who-we-are' }, { from: '/about', to: '/who-we-are' }])
    await api('PATCH', `/${site.id}/pages/${about.id}`, { path: '/about' })
    expect((await api('GET', `/${site.id}`)).settings.redirects).toEqual([{ from: '/old', to: '/about' }, { from: '/who-we-are', to: '/about' }])
  })
  it('does not overwrite what somebody else wrote meanwhile', async () => {
    const site = await api('POST', ''), home = at(site, '/'), path = `/${site.id}/pages/${home.id}`
    const first = await api<SitePage>('PATCH', path, { html: '<p>one</p>', openedAt: home.updatedAt })
    const no = await req('PATCH', `/api/sites${path}`, { html: '<p>two</p>', openedAt: home.updatedAt })
    expect([no.status, await no.json()]).toEqual([409, expect.objectContaining({ code: 'stale', data: { page: expect.objectContaining({ html: '<p>one</p>' }) } })])
    const named = await api<SitePage>('PATCH', path, { settings: { title: 'Hi' } })
    expect(named.updatedAt).toBe(first.updatedAt)
    expect((await api<SitePage>('PATCH', path, { html: '<p>two</p>', openedAt: named.updatedAt })).html).toBe('<p>two</p>')
  })
  it('keeps files, and never writes over another one', async () => {
    const { id } = await api('POST', '')
    const a = await api<{ path: string; size: number }>('POST', `/${id}/upload?name=My%20Photo.PNG`, undefined, PNG), b = await api<{ path: string }>('POST', `/${id}/upload?name=My%20Photo.PNG`, undefined, PNG)
    expect([a.path, b.path]).toEqual(['/media/my-photo.png', '/media/my-photo-2.png'])
    const got = await req('GET', `/api/sites/${id}/media/media/my-photo.png`)
    expect([got.headers.get('content-type'), Buffer.from(await got.arrayBuffer()).equals(PNG)]).toEqual(['image/png', true])
    await api('PUT', `/${id}/file`, { path: 'code/app.js', text: 'alert(1)' })
    const code = await req('GET', `/api/sites/${id}/media/code/app.js`)
    expect([code.headers.get('content-type'), code.headers.get('content-security-policy')]).toEqual(['text/plain; charset=utf-8', expect.stringContaining('sandbox')])
    for (const path of ['../../x.js', '/_homou/x.js', '/']) expect((await req('PUT', `/api/sites/${id}/file`, { path, text: '' })).status, path).toBe(400)
    const home = sites.pagesOf(id)[0]
    await api('PATCH', `/${id}/pages/${home.id}`, { html: '<img src="/media/my-photo.png" srcset="/media/my-photo.png 1x, /media/my-photo-2.png 2x">' })
    await api('POST', `/${id}/file/move`, { from: '/media/my-photo.png', to: '/media/team.png' })
    expect(sites.pagesOf(id)[0].html).toBe('<img src="/media/team.png" srcset="/media/team.png 1x, /media/my-photo-2.png 2x">')
    expect((await req('PUT', `/api/sites/${id}/file`, { path: '/x.css', text: 'a'.repeat(1_000_001) })).status).toBe(413)
    expect((await req('PATCH', `/api/sites/${id}/pages/${home.id}`, { html: 'a'.repeat(500_001) })).status).toBe(413)
  })
  it('goes back to a version, with its files, and keeps thirty of them', async () => {
    const site = await api('POST', ''), { id } = site, home = at(site, '/')
    const { path } = await api<{ path: string }>('POST', `/${id}/upload?name=a.png`, undefined, PNG), { id: versionId } = await api<{ id: string }>('POST', `/${id}/versions`, { name: 'Before' })
    await api('DELETE', `/${id}/file?path=${path}`)
    await api('PATCH', `/${id}/pages/${home.id}`, { html: '<p>new</p>' })
    await api('POST', `/${id}/pages`, { name: 'Extra' })
    const back = await api('POST', `/${id}/versions/${versionId}/restore`)
    expect(back.pages.map(p => [p.id, p.html])).toEqual(site.pages.map(p => [p.id, p.html]))
    expect((await req('GET', `/api/sites/${id}/media${path}`)).status).toBe(200)
    const list = sites.listVersions(id)
    expect(list.map(v => [v.why, v.name])).toEqual([['restored', ''], ['hand', 'Before'], ['hand', 'As it was made']])
    sites.setLive(id, { at: 1, versionId, worker: 'w', workerId: 'w', url: 'https://w.example.com', hash: sites.hashOf(sites.contentOf(id)), files: 1 })
    expect(sites.getSite(id)).toMatchObject({ url: 'https://w.example.com', changed: false })
    for (let i = 0; i < 35; i++) { sites.updatePage(id, home.id, { html: `<p>${i}</p>` }); sites.saveVersion(id, 'ai') }
    expect(sites.getSite(id).changed).toBe(true)
    const kept = sites.listVersions(id)
    expect([kept.length, kept.at(-1)!.id, kept.at(-1)!.live]).toEqual([30, versionId, true])
    expect(sites.saveVersion(id, 'ai')).toBe(kept[0].id)
  })
  it('goes back to the oldest version, and does not throw it away on the way there', async () => {
    const { id } = await api('POST', ''), home = sites.pagesOf(id)[0].id, { path } = await api<{ path: string }>('POST', `/${id}/upload?name=a.png`, undefined, PNG)
    db.delete(siteVersions).run()
    const oldest = sites.saveVersion(id, 'hand', 'Oldest')
    await api('DELETE', `/${id}/file?path=${path}`)
    for (let i = 0; i < 29; i++) { sites.updatePage(id, home, { html: `<p>${i}</p>` }); sites.saveVersion(id, 'ai') }
    sites.updatePage(id, home, { html: '<p>now</p>' })
    expect((await api('POST', `/${id}/versions/${oldest}/restore`)).files.map(f => f.path)).toEqual([path])
    expect((await req('GET', `/api/sites/${id}/media${path}`)).status).toBe(200)
    expect([sites.listVersions(id).length, sites.listVersions(id).at(-1)!.id]).toEqual([30, oldest])
  })
  it('keeps every address that was online when it goes back', async () => {
    const site = await api('POST', ''), { id } = site, live = (versionId: string) => sites.setLive(id, { at: 1, versionId, worker: 'w', workerId: 'w', url: 'https://w.example.com', hash: '', files: 1 })
    const page = await api<SitePage>('POST', `/${id}/pages`, { name: 'Services' }), before = sites.saveVersion(id, 'hand', 'Before')
    await api('PATCH', `/${id}/pages/${page.id}`, { path: '/middle' })
    await api('PATCH', `/${id}/pages/${page.id}`, { path: '/renamed' })
    await api('POST', `/${id}/pages`, { name: 'New' })
    live(sites.saveVersion(id, 'published'))
    expect((await api('POST', `/${id}/versions/${before}/restore`)).settings.redirects).toEqual([{ from: '/renamed', to: '/services' }, { from: '/middle', to: '/services' }])
    await api('POST', `/${id}/versions/${sites.listVersions(id).find(v => v.live)!.id}/restore`)
    expect(sites.siteOf(id).settings.redirects).toEqual([{ from: '/services', to: '/renamed' }, { from: '/middle', to: '/renamed' }])
  })
  it('keeps one version by itself at the first change of a day', async () => {
    const site = await api('POST', ''), { id } = site, home = at(site, '/').id, names = () => sites.listVersions(id).map(v => v.name), night = () => db.update(table).set({ updatedAt: Date.now() - 86_400_000 }).where(eq(table.id, id)).run()
    await api('PATCH', `/${id}/pages/${home}`, { html: '<p>one</p>' })
    expect(names()).toEqual(['As it was made'])
    night()
    await api('PATCH', `/${id}/pages/${home}`, { html: '<p>two</p>' })
    await api('PATCH', `/${id}/pages/${home}`, { html: '<p>three</p>' })
    expect(names()).toEqual(['Before the first change of the day', 'As it was made'])
    expect(sites.versionOf(id, sites.listVersions(id)[0].id).pages.find(p => p.id === home)!.html).toBe('<p>one</p>')
    sites.saveVersion(id, 'published')
    night()
    await api('PATCH', `/${id}`, { name: 'Other' })
    expect(names()).toEqual(['', 'Before the first change of the day', 'As it was made'])
  })
  it('keeps a file under Files as long as a website needs it, and says which one', async () => {
    const { id } = await api('POST', '', { name: 'Bakery' }), { path } = await api<{ path: string }>('POST', `/${id}/upload?name=bread.png`, undefined, PNG), file = db.select().from(files).all().at(-1)!, remove = async () => { const res = await req('DELETE', `/api/files/${file.id}`); return [res.status, (await res.json()).error] }
    expect(await remove()).toEqual([409, 'This file belongs to your website "Bakery". Delete it there, in the list of files under Code.'])
    sites.saveVersion(id, 'hand', 'With it')
    await api('DELETE', `/${id}/file?path=${path}`)
    expect(await remove()).toEqual([409, 'An earlier version of your website "Bakery" has this file in it. It goes away by itself, together with that version.'])
    db.delete(siteVersions).run()
    expect(await remove()).toEqual([200, undefined])
  })
  it('lets go of what nothing uses any more', async () => {
    const { id } = await api('POST', ''), count = () => db.select().from(files).all().length, before = count(), { path } = await api<{ path: string }>('POST', `/${id}/upload?name=b.png`, undefined, PNG)
    sites.saveVersion(id, 'hand', 'With it')
    await api('DELETE', `/${id}/file?path=${path}`)
    expect(count()).toBe(before + 1)
    db.delete(siteVersions).run()
    const again = await api<{ path: string }>('POST', `/${id}/upload?name=c.png`, undefined, PNG)
    await api('DELETE', `/${id}/file?path=${again.path}`)
    expect(count()).toBe(before + 1)
  })
})

describe('the HTML of a page', () => {
  const code = `<!-- <svg data-icon="phone"></svg> --><script>const a = '<svg data-icon="x"></svg>' && 1 < 2 // "\n</script>\n<style>a>b{content:"&amp;<"}</style><p onclick="go('a &amp;&amp; b')" class='[&>svg]:size-4' data-x='{"a":1}'>a &nbsp; b<br/>`
  it('keeps everything as it is and only draws the icons', () => {
    expect(tidyHtml(code)).toBe(code)
    const drawn = tidyHtml(`${code}<svg data-icon="phone" class="size-5 [&>path]:opacity-50"></svg><svg data-icon="social:instagram"/>`)
    expect(drawn.startsWith(code)).toBe(true)
    expect(drawn).toMatch(/<svg data-icon="phone" class="size-5 \[&>path\]:opacity-50" viewBox="0 0 24 24" fill="none"[^>]*><path/)
    expect(drawn).toMatch(/<svg data-icon="social:instagram" viewBox[^>]*><path fill="currentColor"/)
    expect(tidyHtml(drawn)).toBe(drawn)
    expect(compactHtml(drawn)).toBe(`${code}<svg data-icon="phone" class="size-5 [&>path]:opacity-50"></svg><svg data-icon="social:instagram"></svg>`)
    expect(tidyHtml('<svg data-icon="no-such-thing"></svg>')).toMatch(/data-icon="[\w-]+".*<(path|circle)/)
  })
  it('writes signs in attributes so that a browser reads the same words', () => {
    const html = '<p title="&amp;lt;b&amp;gt; &quot;R&amp;D&quot;" class="[&amp;>svg]:size-4"><a href="/a?b=1&amp;copy=2">A &amp;amp; B</a></p>', root = bodyOf(html), out = htmlOf(root)
    expect(out).toBe('<p title="&amp;lt;b&amp;gt; &quot;R&amp;D&quot;" class="[&>svg]:size-4"><a href="/a?b=1&copy=2">A &amp;amp; B</a></p>')
    expect([htmlOf(root), root.querySelector('p')!.title]).toEqual([out, '&lt;b&gt; "R&D"'])
  })
  it('finds icons by what people call them', () => {
    expect(findIcons('phone', 3)[0].name).toBe('phone')
    for (const [q, name] of [['plumber', 'wrench'], ['home', 'house'], ['facebook', 'social:facebook'], ['dentist', 'smile']]) expect(findIcons(q, 8).map(i => i.name), q).toContain(name)
  })
  it('takes a whole document apart', async () => {
    const source = '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>A &amp; B</title><meta name="description" content="What we do"><script>var s = "</head><body>"</script><link rel="stylesheet" href="/a.css"></head><body class="dark"><main>Hi</main><script>go()</script></body></html>'
    expect(takeDocument(source)).toEqual({ title: 'A & B', description: 'What we do', head: '<script>var s = "</head><body>"</script>\n<link rel="stylesheet" href="/a.css">', html: '<div class="dark">\n<main>Hi</main><script>go()</script>\n</div>' })
    expect(takeDocument('<!-- mine --><!doctype html><html lang="en" class="tall"><body>Hi</body></html>').html).toBe('<!-- mine -->\n<div class="tall">\nHi\n</div>')
    expect(takeDocument('<!doctype html><title>Short</title><p>Hi')).toEqual({ title: 'Short', html: '<p>Hi' })
    const site = await api('POST', '')
    expect(await api<SitePage>('PATCH', `/${site.id}/pages/${at(site, '/').id}`, { html: source })).toMatchObject({ html: expect.stringContaining('<main>Hi</main>'), settings: { title: 'A & B', description: 'What we do', head: expect.stringContaining('/a.css'), inMenu: true } })
  })
})

describe('the finished website', () => {
  const OURS = /^(group|peer|key|homou-[\w-]+|hf[\w-]*)(\/[\w-]+)?$/
  async function leftovers(html: string) {
    const css = (await siteCompiler())(wordsOf(html)), plain = css.replace(/\\(.)/g, '$1'), body = html.slice(html.indexOf('<body')).replace(/<(script|style)\b[\s\S]*?<\/\1>/g, '')
    return {
      empty: [...body.matchAll(/<(\w+)[^>]*\sdata-homou="[^"]*"[^>]*><\/\1>/g)].map(m => m[0]), undrawn: [...body.matchAll(/<svg[^>]*\sdata-icon="[^"]*"[^>]*><\/svg>/g)].map(m => m[0]),
      unknown: [...new Set([...body.matchAll(/\sclass="([^"]*)"/g)].flatMap(m => m[1].replaceAll('&amp;', '&').replaceAll('&gt;', '>').split(/\s+/)))].filter(c => c && !OURS.test(c) && !plain.includes(`.${c}`)),
    }
  }
  it.each(TEMPLATES.map(t => t.key))('has nothing left over from the template "%s"', async key => {
    const { id } = sites.createSite({ template: key }), files = await built(sites.contentOf(id), { forms: draftDoc, page: 'https://page.example.com' }), pages = [...files].filter(([path]) => path.endsWith('.html'))
    expect(pages.length).toBeGreaterThan(3)
    expect(checkSite(id).filter(c => c.level === 'stop' && !c.key.startsWith('booking')), 'nothing stops it').toEqual([])
    expect(checkSite(id).filter(c => c.key.startsWith('link')), 'every link leads somewhere').toEqual([])
    for (const [path, { body }] of pages) expect(await leftovers(String(body)), path).toEqual({ empty: [], undrawn: [], unknown: [] })
    for (const [, src] of pages.flatMap(([, { body }]) => [...String(body).matchAll(/\s(?:src|href)="(\/_homou\/(?!b\/)[^"?]+)/g)])) expect(files.has(src), src).toBe(true)
  })
  it('comes with one contact form that works, and a calendar', () => {
    const all = TEMPLATES.map(t => sites.contentOf(sites.createSite({ template: t.key }).id).pages.map(p => p.html).join('')).join(''), ids = new Set([...all.matchAll(/data-homou="form" data-id="([^"]*)"/g)].map(m => m[1]))
    expect([...ids]).toEqual([listForms().find(f => f.name === 'Contact')!.id])
    expect(all).not.toMatch(/data-homou="booking" data-id=""/)
  })
  it('knows every class and icon of every section', async () => {
    const wrong = await leftovers(`<body>${SECTIONS.map(s => tidyHtml(s.html)).join('')}`)
    expect({ undrawn: wrong.undrawn, unknown: wrong.unknown }).toEqual({ undrawn: [], unknown: [] })
  })
  it('puts facts, code and pictures where they belong, each once', async () => {
    const { id, pages } = sites.createSite({ name: 'Acme' }), home = pages.find(p => p.path === '/')!
    sites.uploadTo(id, { data: PNG, path: '/media/a.png' })
    sites.updateSite(id, { settings: { head: '<script>head()</script>', bodyEnd: '<script>end()</script>', searchConsole: 'abc_123', shareImage: '/media/a.png', language: 'es' } })
    sites.updatePage(id, home.id, { html: '<section data-look="plain"><img src="/media/a.png"><img data-stand-in src="/_homou/pic/house.svg"><p>Call <a data-fact="phone" href="tel:1">us at (212) 555-0100</a></p><ul><li><svg data-icon="mail"></svg><a data-fact="email" href="#">x@example.com</a></li></ul><script>if (1 < 2 && "</p>") own()</script></section>', settings: { head: '<script>head()</script><style>.x{color:red}</style>', bodyEnd: '<script>end()</script>' } })
    const files = await built(sites.contentOf(id), { facts: { ...sites.facts(), email: '' } }), html = words(files, '/index.html'), [head, body] = html.split('</head>')
    for (const once of ['own()', '.x{color:red}', '<title>', 'rel="canonical"', 'end()']) expect(html.split(once).length, once).toBe(2)
    expect(head).toContain('<html lang="es">')
    expect(head).toContain('<link rel="canonical" href="https://www.example.com/">')
    expect(head).toContain('content="abc_123"')
    expect(head).toContain('<meta property="og:image" content="https://www.example.com/media/a.png">')
    expect(JSON.parse(/ld\+json">(.*?)<\/script>/.exec(head)![1])).toMatchObject({ '@type': 'LocalBusiness', name: 'Acme', telephone: '+14155550123' })
    expect(body).toContain('if (1 < 2 && "</p>") own()')
    expect([...bodyOf(body).querySelectorAll('main img')].map(i => Object.fromEntries([...i.attributes].map(a => [a.name, a.value])))).toEqual([
      { src: '/media/a.png', alt: '', width: '640', height: '480', fetchpriority: 'high', decoding: 'async' }, { src: '/_homou/pic/house.svg', alt: '', width: '1200', height: '900', loading: 'lazy', decoding: 'async' },
    ])
    expect(body).toContain('<a data-fact="phone" href="tel:+14155550123">us at (415) 555-0123</a>')
    expect(body).not.toContain('data-icon="mail"')
    expect(body.trimEnd().endsWith('<script>end()</script>\n</body>\n</html>')).toBe(true)
    expect([...files.keys()]).toEqual(expect.arrayContaining(['/privacy.html', '/terms.html', '/404.html', '/sitemap.xml', '/robots.txt', '/media/a.png', '/_homou/site.css', '/_homou/site.js', '/_homou/icon.svg', '/_homou/fonts/inter.woff2', '/_homou/pic/house.svg']))
    expect(words(files, '/sitemap.xml')).toContain('<loc>https://www.example.com/privacy</loc>')
    expect(words(files, '/privacy.html')).toContain('Reply <strong>STOP</strong>')
    expect(words(files, '/privacy.html').split('aria-current="page"')).toHaveLength(1)
    expect(html).toContain('aria-current="page"')
  })
  it('leaves the frame away, hides what is hidden and lets own files win', async () => {
    const { id, pages } = sites.createSite(), home = pages.find(p => p.path === '/')!
    sites.updatePage(id, home.id, { settings: { frame: false } })
    sites.updateSite(id, { settings: { hidden: true, stats: false } })
    sites.writeText(id, '/robots.txt', 'mine')
    const files = await built(sites.contentOf(id)), html = words(files, '/index.html')
    expect(html).not.toMatch(/<header|<footer|rel="canonical"|site\.js/)
    expect(html).toContain('content="noindex"')
    expect([files.has('/sitemap.xml'), files.has('/_homou/site.js'), words(files, '/robots.txt')]).toEqual([false, false, 'mine'])
  })
  it('fills in forms, also the ones a button opens', async () => {
    const form = makeForm({ kind: 'form' }), other = makeForm({ kind: 'quiz' }), { id, pages } = sites.createSite(), home = pages.find(p => p.path === '/')!
    sites.updatePage(id, home.id, { html: `<section><div data-homou="form" data-id="${form.id}"></div><a href="#form-${other.id}">Quiz</a></section>` })
    const files = await built(sites.contentOf(id), { forms: f => formDoc(f) ?? draftDoc(f) }), html = words(files, '/index.html')
    expect(html).toContain(`action="/_homou/f/${form.id}"`)
    expect(html).toMatch(new RegExp(`<template data-form="${other.id}">(<h2[^>]*>New quiz</h2>)?<form`))
    expect(words(files, '/_homou/site.css')).toContain('.hf{')
    expect(words(await built(sites.contentOf(id)), '/index.html')).not.toContain('data-homou="form"')
  })
  it('numbers a form that stands on a page twice, so each label belongs to its own box', async () => {
    const form = makeForm({ kind: 'form' }), { id, pages } = sites.createSite(), one = `<div data-homou="form" data-id="${form.id}"></div>`
    sites.updatePage(id, pages.find(p => p.path === '/')!.id, { html: `<section>${one}${one}<a href="#form-${form.id}">Open</a></section>` })
    const html = words(await built(sites.contentOf(id), { forms: draftDoc }), '/index.html'), ids = [...html.matchAll(/\sid="(hf-[^"]*)"/g)].map(m => m[1])
    expect(ids.length).toBeGreaterThan(5)
    expect(new Set(ids).size).toBe(ids.length)
  })
  it('leaves out what is not filled in yet, and says so', async () => {
    const { id, pages } = sites.createSite({ name: 'Prices' }), home = pages.find(p => p.path === '/')!, item = (title: string, price: string) => `<li data-slot="item"><h3 data-slot="title">${title}</h3><p data-slot="price">${price}</p></li>`
    sites.updatePage(id, home.id, { html: `<section data-section="pricing-list" data-look="plain"><h1>Our bread</h1><ul data-slot="items">${item('Rye', '$6')}${item('Fresh bread', '$00')}</ul></section><section data-section="proof-cards" data-look="plain"><h2>What people say</h2><ul data-slot="items"><li data-slot="item"><p data-slot="text">Add a real review from a customer. Short ones work well.</p><p data-slot="name">Customer name</p></li></ul></section>` })
    const html = words(await built(sites.contentOf(id)), '/index.html')
    expect(html).toContain('Fresh bread')
    expect(html).toContain('$6')
    expect(html).not.toMatch(/\$00|Add a real review|Customer name|What people say/)
    expect(checkSite(id).filter(c => c.pageId === home.id)).toEqual([expect.objectContaining({ level: 'info', title: 'Not shown yet on "Home": prices and reviews' })])
  })
  it('runs from right to left in a language that does', async () => {
    const { id } = sites.createSite(), first = async (language: string) => { sites.updateSite(id, { settings: { language } }); return /<html[^>]*>/.exec(words(await built(sites.contentOf(id)), '/index.html'))![0] }
    sites.updateSite(id, { footer: '<footer><a data-fact="phone" href="">(212) 555-0100</a></footer>', settings: { language: 'ar' } })
    expect(words(await built(sites.contentOf(id)), '/index.html')).toContain('<a dir="auto" data-fact="phone" href="tel:+14155550123">(415) 555-0123</a>')
    expect([await first('ar'), await first('he-IL'), await first('es')]).toEqual(['<html lang="ar" dir="rtl">', '<html lang="he-IL" dir="rtl">', '<html lang="es">'])
  })
  it('names an uploaded file instead of holding its bytes', async () => {
    const { id } = sites.createSite(), { path } = sites.uploadTo(id, { data: PNG, path: '/media/a.png' }), asset = (await built(sites.contentOf(id))).get(path)!
    expect(asset).toEqual({ type: 'image/png', fileId: expect.any(String), hash: expect.stringMatching(/^[0-9a-f]{32}$/), size: PNG.length })
    expect(bytesOf(asset).equals(PNG)).toBe(true)
  })
  it('makes the CSS small without breaking it', () => {
    expect(minify('/* x */\n.a::before {\n  content: "a  b; /* c */";\n  width: calc(1px + 2px);\n}\n.b :hover, .c { color: red; }')).toBe('.a::before{content:"a  b; /* c */";width:calc(1px + 2px)}.b :hover,.c{color:red}')
  })
  it('writes the CSS out for browsers that do not know nesting', () => {
    expect(flat('@layer a, b;@layer b{.md\\:x{@media (width >= 48rem){color:red;&:hover{color:blue}}top:1px}.a,.b{:where(& > p){margin:0}i{x:url(data:a;b,{c})}}}@keyframes k{0%{top:0}to{top:1px}}'))
      .toBe('@layer a,b;@layer b{@media (width >= 48rem){.md\\:x{color:red}.md\\:x:hover{color:blue}}.md\\:x{top:1px}:where(:is(.a,.b) > p){margin:0}:is(.a,.b) i{x:url(data:a;b,{c})}}@keyframes k{0%{top:0}to{top:1px}}')
  })
  it('goes on without a font that cannot be loaded', async () => {
    useFontsFrom('https://nowhere.example.com')
    expect(await fontFile('inter')).toBeNull()
    const without = await built(sites.contentOf(sites.createSite().id))
    expect([without.has('/_homou/fonts/inter.woff2'), without.missing]).toEqual([false, ['Inter']])
    useFontsFrom()
    expect((await built(sites.contentOf(sites.createSite().id))).missing).toEqual([])
  })
})

describe('what goes into an empty place', () => {
  const empty = SECTIONS.find(s => s.key === 'form-side')!.html, idOf = (html: string) => /data-homou="form" data-id="([^"]*)"/.exec(html)?.[1], fillers = (id: string) => api<ReturnType<typeof sites.fillersOf>>('GET', `/${id}/fillers`)
  it('is the form this website uses already, else the one for contact, and the first calendar', async () => {
    const site = await api('POST', '', { name: 'Fillers' }), contact = listForms().find(f => f.name === 'Contact')
    expect(await fillers(site.id)).toEqual({ form: { id: contact!.id, name: 'Contact' }, calendar: { slug: expect.any(String), name: expect.any(String) } })
    const own = makeForm({ kind: 'form', template: 'quote', name: 'Prices' })
    await api('PATCH', `/${site.id}/pages/${at(site, '/').id}`, { html: `<h1>A</h1><div data-homou="form" data-id="${own.id}"></div>` })
    expect((await fillers(site.id)).form).toEqual({ id: own.id, name: 'Prices' })
    expect(idOf((await api<SitePage>('POST', `/${site.id}/pages`, { name: 'Ask', html: empty })).html)).toBe(own.id)
    expect(idOf((await api<SitePage>('POST', `/${site.id}/pages`, { name: 'From a template', kind: 'home-services/contact' })).html)).toBe(own.id)
  })
  it('never replaces what somebody picked, or left open on purpose', async () => {
    const site = await api('POST', '', { name: 'Kept' }), save = async (html: string) => idOf((await api<SitePage>('PATCH', `/${site.id}/pages/${at(site, '/').id}`, { html })).html)
    expect(await save('<h1>A</h1><div data-homou="form" data-id="mine"></div>')).toBe('mine')
    expect(await save('<h1>A</h1><div data-homou="form" data-id=""></div>')).toBe('')
  })
})

describe('looking at it first', () => {
  it('shows the finished website behind a rule of its own', async () => {
    const site = await api('POST', ''), { url } = await api<{ url: string }>('POST', `/${site.id}/preview`), res = await req('GET', url), html = await res.text()
    expect(res.headers.get('content-security-policy')).toBe("sandbox allow-scripts allow-forms allow-popups allow-modals; frame-ancestors 'self'")
    expect([res.headers.get('cross-origin-resource-policy'), res.headers.get('access-control-allow-origin'), res.headers.get('x-content-type-options')]).toEqual(['cross-origin', '*', 'nosniff'])
    expect([...html.matchAll(/\s(?:href|src)="(\/[^"]*)"/g)].every(m => m[1].startsWith(url))).toBe(true)
    expect(html).not.toMatch(/<(?:link|script|img)\b[^>]*\s(?:href|src)="\//)
    const carried = Buffer.from(/<link rel="stylesheet" href="data:text\/css;charset=utf-8;base64,([^"]+)"/.exec(html)![1], 'base64').toString()
    expect([carried.includes('.section-space'), /url\(data:font\/woff2;base64,/.test(carried), carried.includes('url(/')]).toEqual([true, true, false])
    const css = await req('GET', `${url}_homou/site.css`)
    expect([css.status, css.headers.get('content-type'), (await css.text()).includes(`url(${url}_homou/fonts/inter.woff2)`)]).toEqual([200, 'text/css; charset=utf-8', true])
    expect((await req('GET', `${url}privacy`)).status).toBe(200)
    expect((await req('GET', `${url}nothing`)).status).toBe(404)
    await api('PATCH', `/${site.id}/pages/${at(site, '/').id}`, { html: '<h1>Changed</h1>' })
    expect(await (await req('GET', url)).text()).toContain('<h1>Changed</h1>')
    expect((await req('GET', url.replace(/.{4}\/$/, 'aaaa/'))).status).toBe(410)
  })
  it('carries uploaded pictures and scripts too, and only what is there', async () => {
    const site = await api('POST', '', { name: 'Carry' })
    await api('POST', `/${site.id}/upload?path=/media/a.png`, undefined, PNG)
    await api('PUT', `/${site.id}/file`, { path: '/js/x.js', text: 'window.x = 1' })
    await api('PATCH', `/${site.id}/pages/${at(site, '/').id}`, { html: '<h1>Hi</h1><img src="/media/a.png" alt=""><img src="/media/gone.png" alt=""><script src="/js/x.js"></script><a href="/media/a.png">Big</a>' })
    const { url } = await api<{ url: string }>('POST', `/${site.id}/preview`), html = await (await req('GET', url)).text()
    expect(html).toContain(`src="data:image/png;base64,${PNG.toString('base64')}"`)
    expect(html).toContain(`src="data:text/javascript;charset=utf-8;base64,${Buffer.from('window.x = 1').toString('base64')}"`)
    expect(html).toContain(`src="${url}media/gone.png"`)
    expect(html).toContain(`<a href="${url}media/a.png">`)
    const small = await api<{ url: string }>('POST', `/${site.id}/preview`, { small: true }), plain = await (await req('GET', small.url)).text()
    expect(plain).toContain(`src="data:image/png;base64,${PNG.toString('base64')}"`)
    expect(plain).not.toMatch(/<script[^>]+src=/)
  })
  it('shows an older version, sealed into the address', async () => {
    const site = await api('POST', '', { name: 'Older' }), page = at(site, '/').id
    await api('PATCH', `/${site.id}/pages/${page}`, { html: '<h1>Before</h1>' })
    const { id: versionId } = await api<{ id: string }>('POST', `/${site.id}/versions`, { name: 'First' })
    await api('PATCH', `/${site.id}/pages/${page}`, { html: '<h1>Now</h1>' })
    const old = await api<{ url: string; versionId?: string }>('POST', `/${site.id}/preview`, { versionId }), now = await api<{ url: string; versionId?: string }>('POST', `/${site.id}/preview`, {}), h1 = async (url: string) => /<h1>(.*?)<\/h1>/.exec(await (await req('GET', url)).text())![1]
    expect([old.versionId, now.versionId]).toEqual([versionId, undefined])
    expect([await h1(old.url), await h1(now.url), await h1(old.url)]).toEqual(['Before', 'Now', 'Before'])
    expect((await req('POST', `/api/sites/${site.id}/preview`, { versionId: 'nothing' })).status).toBe(404)
    expect((await req('POST', `/api/sites/${(await api('POST', '')).id}/preview`, { versionId })).status).toBe(404)
    await api('DELETE', `/${site.id}`)
    expect((await req('GET', old.url)).status).toBe(410)
  })
  it('finds what still has to be filled in, also with the own name in it', async () => {
    const site = await api('POST', '', { name: 'Fill' }), home = at(site, '/'), found = (html: string) => { sites.updatePage(site.id, home.id, { html }); return Object.fromEntries(checkSite(site.id).map(c => [c.key.replace(home.id, 'home'), c])) }
    const left = found('<h1>A</h1><span>from $00</span><p>Add a real review from a customer. Short ones work well.</p><b>Customer name</b><i>Your hours</i><p>Say in one line what makes it special.</p>')
    expect([left['unfilled:home'].title, left['unfilled:home'].level]).toEqual(['Not shown yet on "Home": prices, reviews, and opening hours', 'info'])
    expect([left['fill:home'].title, left['fill:home'].text]).toEqual(['Something is still missing on "Home"', 'Fill in or take out: texts that say what belongs there.'])
    expect(found('<h1>Prices from $90</h1><p>Your name is safe with us. We never say $000.</p><a href="https://www.facebook.com/acme">Facebook</a>')).not.toHaveProperty('fill:home')
    expect(found('<h1>A</h1><a href="https://www.facebook.com/" aria-label="Facebook"></a><a href="https://instagram.com">Instagram</a>').networks.title).toBe('The links to Facebook and Instagram do not lead to you yet')
    expect(found(SECTIONS.find(s => s.key === 'hero-split')!.html.replaceAll('Northside Home Care', 'Acme'))).toHaveProperty('examples')
    expect(Object.keys(found('<section id="team"><h1>A</h1><a href="#team">Team</a><a href="#nobody">Gone</a></section>')).filter(k => k.startsWith('link'))).toEqual(['link:#nobody:home'])
  })
  it('says what would go wrong', async () => {
    const site = await api('POST', '', { name: 'Checks' }), home = at(site, '/'), keys = () => checkSite(site.id).map(c => `${c.level} ${c.key.replace(home.id, 'home')}`), write = (html: string) => sites.updatePage(site.id, home.id, { html })
    write('<h1>We fix roofs</h1><img data-stand-in src="/_homou/pic/house.svg" alt=""><a href="/nowhere">Go</a><p>Call (415) 555-0199</p><div data-homou="form" data-id="gone"></div><div data-homou="booking" data-id=""></div>')
    expect(keys()).toEqual(expect.arrayContaining(['stop form:gone', 'stop booking:home:', 'warn link:/nowhere', 'warn pictures', 'warn sample:home', 'warn description']))
    write('')
    expect(keys()).toContain('stop empty')
    setAccount({ businessName: '', ownerName: '' })
    expect(keys()).toContain('stop name')
    setAccount({ businessName: 'Acme', ownerName: 'Robin Reed' })
    write('<h1>We fix roofs</h1><a data-fact="phone" href="tel:1">1</a><img src="/media/gone%20one.jpg"><video poster="/x.jpg" src="https://example.com/x.mp4"></video>')
    expect(keys().filter(k => k.includes('gone'))).toEqual(['warn gone:/media/gone%20one.jpg', 'warn gone:/x.jpg'])
    write('<h1>We fix roofs</h1><a data-fact="phone" href="tel:1">1</a>')
    sites.updateSite(site.id, { header: '', footer: '', settings: { description: 'Roofs in Oakland' } })
    expect(keys()).toEqual([])
  })
})

describe('in and out as a ZIP', () => {
  it('turns documents into pages and keeps the rest where it was', async () => {
    const { id } = await api('POST', ''), page = (title: string, body: string) => strToU8(`<!doctype html><html><head><title>${title} | Old site</title><link rel="stylesheet" href="css/my%20style.css"></head><body>${body}</body></html>`)
    const zip = zipSync({ 'old/index.html': page('Welcome', '<header>x</header><a href="about.html#team">About</a><img src="img/a.png">'), 'old/about.html': page('About', '<a href="./">Home</a><img src="./img/a.png" srcset="img/a.png 2x"><a href="https://example.com/x">y</a>'), 'old/css/my style.css': strToU8('a{background:url(../img/a.png)}'), 'old/img/a.png': new Uint8Array(PNG), 'old/part.html': strToU8('<p>part</p>'), '__MACOSX/old/x': strToU8('x') })
    const site = await api('POST', `/${id}/import`, undefined, zip)
    expect(at(site, '/')).toMatchObject({ html: '<header>x</header><a href="/about#team">About</a><img src="/img/a.png">', settings: { title: 'Welcome | Old site', frame: false, ownStyles: true, head: '<link rel="stylesheet" href="/css/my-style.css">' } })
    expect(at(site, '/about')).toMatchObject({ name: 'About', html: '<a href="/">Home</a><img src="/img/a.png" srcset="/img/a.png 2x"><a href="https://example.com/x">y</a>' })
    expect(site.files.map(f => f.path)).toEqual(['/css/my-style.css', '/img/a.png', '/part.html'])
    expect(sites.readText(id, '/css/my-style.css')).toBe('a{background:url(/img/a.png)}')
    expect(sites.listVersions(id)[0].name).toBe('Before the import')
    const html = words(await built(sites.contentOf(id)), '/about.html')
    expect(html).toContain('/css/my-style.css')
    expect(html).not.toContain('/_homou/site.css')
    expect((await req('POST', `/api/sites/${id}/import`, undefined, Buffer.from('hello'))).status).toBe(400)
    const out = await req('GET', `/api/sites/${id}/export`), files = unzipSync(new Uint8Array(await out.arrayBuffer()))
    expect(out.headers.get('content-disposition')).toBe('attachment; filename="acme.zip"')
    expect(Object.keys(files)).toEqual(expect.arrayContaining(['index.html', 'about.html', 'css/my-style.css', 'img/a.png', '404.html']))
    const again = await api('POST', `/${(await api('POST', '')).id}/import`, undefined, zipSync(files))
    expect(again.files.map(f => f.path)).toEqual(['/css/my-style.css', '/img/a.png', '/part.html'])
    expect(again.pages.map(p => p.path).sort()).toEqual(['/', '/about', '/privacy', '/terms'])
    expect(at(again, '/').settings.head).not.toMatch(/_homou|ld\+json/)
  })
})

it('erases a website thirty days after it was deleted', async () => {
  const { id } = await api('POST', '')
  await api('DELETE', `/${id}`)
  db.update(table).set({ deletedAt: Date.now() - 31 * 86_400_000 }).run()
  const other = sites.createSite()
  sites.deleteSite(other.id)
  expect(db.select().from(table).all().map(s => s.id)).toEqual([other.id])
})
