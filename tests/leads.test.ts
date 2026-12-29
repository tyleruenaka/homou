import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import '../server/ai/all-tools.ts'
import { lookAt } from '../server/ai/screen.ts'
import { app } from '../server/app.ts'
import { agents, contacts, db, files, messages, notifications, workflowPeople, workflowRuns, workflows, workflowVersions } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { block } from '../server/services/never-email.ts'
import { createWorkflow } from '../server/workflows/store.ts'
import { createContact, setDnd } from '../server/services/contacts.ts'
import { ensureConversation } from '../server/services/conversations.ts'
import { checkSite, FOLDER, letsUsFrame, listExports, lookInDownloads, keepExport, looksLikePeople, readPeople, saveSites, siteAddress, watchDownloads } from '../server/services/leads.ts'
import { somethingBefore } from '../server/services/upcoming.ts'
import { importContacts } from '../server/services/contact-bulk.ts'
import { readCsv } from '../web/src/features/contacts/csv'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-home-')), folder = path.join(home, 'Downloads')
const HOUR = 3_600_000
const call = async (method: string, at: string, data?: unknown) => {
  const raw = data instanceof Buffer, res = await app.request(`/api/leads${at}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', ...(raw ? {} : { 'content-type': 'application/json' }) }, body: raw ? new Uint8Array(data) : data === undefined ? undefined : JSON.stringify(data) }, { door: 'home' })
  return { status: res.status, headers: res.headers, text: await res.clone().text(), json: await res.json().catch(() => null) }
}
const APOLLO = `First Name,Last Name,Title,Company,Email,Contact Owner
Ana,Ruiz,Owner,Ruiz Dental,ana@ruiz.example,me@mine.example
Ben,Okafor,Manager,Okafor Law,ben@okafor.example,me@mine.example
Cleo,Park,Founder,"Park, Inc.",CLEO@park.example,me@mine.example
Dan,Lee,CEO,Lee Roofing,,me@mine.example
`
beforeAll(() => { fs.mkdirSync(folder); vi.stubEnv('HOME', home); vi.stubEnv('USERPROFILE', home); seed() })
afterAll(() => { vi.unstubAllEnvs(); fs.rmSync(home, { recursive: true, force: true }) })
beforeEach(async () => { await watchDownloads(false); for (const t of [workflows, contacts, files, notifications]) db.delete(t).run(); for (const f of fs.readdirSync(folder)) fs.rmSync(path.join(folder, f), { recursive: true }); saveSites([]) })

describe('platforms', () => {
  it('takes an address the way people type it, and nothing that is not a website', () => {
    expect(siteAddress(' app.example.com ')).toBe('https://app.example.com/')
    expect(siteAddress('http://intranet.example.com/leads?x=1')).toBe('http://intranet.example.com/leads?x=1')
    expect(siteAddress('localhost:9000/a')).toBe('http://localhost:9000/a')
    for (const bad of ['', 'apollo', 'two words.com', 'javascript:alert(1)', 'file:///etc/passwd', 'https://me:secret@example.com']) expect(() => siteAddress(bad), bad).toThrow(/web address/)
    // The CRM in the CRM would be able to click its own buttons.
    expect(() => siteAddress('localhost:4747')).toThrow(/the CRM itself/)
    expect(() => siteAddress('http://127.0.0.1:4748/contacts')).toThrow(/the CRM itself/)
  })
  it('keeps their order, and refuses a list with a bad address in it as a whole', async () => {
    const two = [{ id: 'b', name: ' Second ', url: 'b.example.com' }, { id: 'a', name: 'First', url: 'https://a.example.com/x' }]
    expect((await call('PUT', '/sites', { sites: two })).json).toEqual([{ id: 'b', name: 'Second', url: 'https://b.example.com/' }, { id: 'a', name: 'First', url: 'https://a.example.com/x' }])
    const bad = await call('PUT', '/sites', { sites: [...two, { id: 'c', name: 'C', url: 'nope' }] })
    expect([bad.status, bad.json.error]).toEqual([400, '"nope" is not a web address. It should look like app.example.com'])
    expect((await call('PUT', '/sites', { sites: [{ id: '../../x', name: 'C', url: 'c.example.com' }] })).status).toBe(400)
    expect((await call('GET', '/sites')).json.map((s: { id: string }) => s.id)).toEqual(['b', 'a'])
  })
  it('reads what a site allows the way a browser does', () => {
    const says = (h: Record<string, string>) => letsUsFrame(new Headers(h), 'localhost:4747')
    expect(says({})).toBe(true)
    expect(says({ 'x-frame-options': 'DENY' })).toBe(false)
    expect(says({ 'x-frame-options': 'SAMEORIGIN' })).toBe(false)
    expect(says({ 'content-security-policy': "default-src 'self'; frame-ancestors 'none'" })).toBe(false)
    expect(says({ 'content-security-policy': "frame-ancestors 'self' https://*.example.com" })).toBe(false)
    expect(says({ 'content-security-policy': 'frame-ancestors https:' })).toBe(false)
    expect(says({ 'content-security-policy': "default-src 'self'" })).toBe(true)
    expect(says({ 'content-security-policy': 'frame-ancestors *' })).toBe(true)
    expect(says({ 'content-security-policy': 'frame-ancestors http://localhost:*' })).toBe(true)
    // The newer rule wins, and with two policies both have to agree.
    expect(says({ 'content-security-policy': 'frame-ancestors *', 'x-frame-options': 'DENY' })).toBe(true)
    expect(says({ 'content-security-policy': "frame-ancestors *, frame-ancestors 'none'" })).toBe(false)
  })
  it('asks the site itself, also after it sends us on', async () => {
    const server = http.createServer((req, res) => {
      if (req.url === '/moved') return void res.writeHead(302, { location: '/closed' }).end()
      if (req.url === '/closed') res.setHeader('x-frame-options', 'DENY')
      res.writeHead(req.url === '/down' ? 503 : 200, { 'content-type': 'text/html' }).end('<p>hello</p>')
    })
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
    const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    expect(await checkSite(`${at}/open`)).toEqual({ embeddable: true })
    expect(await checkSite(`${at}/closed`)).toEqual({ embeddable: false, reason: '127.0.0.1 does not let itself be shown inside another page' })
    expect((await checkSite(`${at}/moved`)).embeddable).toBe(false)
    expect((await checkSite(`${at}/down`)).embeddable).toBe(false)
    await new Promise(done => server.close(done))
    expect(await checkSite(at)).toEqual({ embeddable: false, reason: '127.0.0.1 did not answer' })
  })
  it('puts a page of its own around a site, that only shows saved ones and cannot be broken out of', async () => {
    saveSites([{ id: 'x', name: '"><script>alert(1)</script>', url: 'https://x.example.com/?a="><img/src=x>' }])
    const page = await call('GET', '/frame/x')
    expect(page.text).not.toMatch(/<script|<img/)
    expect(page.text).toContain('sandbox="allow-scripts')
    expect(page.text).not.toContain('allow-top-navigation')
    expect(page.headers.get('content-security-policy')).toMatch(/default-src 'none'.*frame-src https:;.*frame-ancestors 'self'/)
    expect((await call('GET', '/frame/y')).status).toBe(404)
  })
})

describe('exports', () => {
  it('counts people the way the import does, and does not take the owner of the list for one of them', () => {
    const s = readPeople(Buffer.from(APOLLO))
    expect(s.people).toEqual([['ana@ruiz.example'], ['ben@okafor.example'], ['cleo@park.example'], []])
    for (const text of [APOLLO, '\uFEFFemail\n\na@b.example\n , \nc@d.example\n', 'a@b.example,Ana\nc@d.example,Cy\n', 'Name;Mail\nAna;x']) expect(readPeople(Buffer.from(text)).people.length, text).toBe(readCsv(text).rows.length)
    expect(readPeople(Buffer.from('Vorname,E-Mail\nJos\xe9,jose@x.example\n', 'latin1')).people).toEqual([['jose@x.example']])
  })
  it('knows a list of people from any other table', () => {
    const is = (text: string) => looksLikePeople(readPeople(Buffer.from(text)))
    expect(is(APOLLO)).toBe(true)
    expect(is('Full Name,Company,LinkedIn\nAna Ruiz,Ruiz Dental,linkedin.com/in/ana\n')).toBe(true)
    expect(is('Date,Description,Amount\n2026-01-02,Coffee,4.50\n')).toBe(false)
    expect(is('Company Name,Domain,Employees\nRuiz Dental,ruiz.example,12\n')).toBe(false)
    expect(is('First Name,Email\n')).toBe(false)
    expect(is('')).toBe(false)
  })
  it('keeps a file with where it came from, and the same one only once', async () => {
    saveSites([{ id: 'ap', name: 'Apollo', url: 'app.example.com' }])
    const kept = await call('POST', '/files?name=apollo.csv&site=ap', Buffer.from(APOLLO))
    expect(kept.json).toMatchObject({ name: 'apollo.csv', folder: FOLDER })
    expect((await call('GET', '/files')).json).toMatchObject([{ rows: 4, site: 'Apollo', here: 0, blocked: 0, seen: false, columns: ['First Name', 'Last Name', 'Title', 'Company', 'Email', 'Contact Owner'] }])
    await call('PATCH', `/files/${kept.json.id}`, { seen: true })
    expect(listExports()[0].seen).toBe(true)
    expect((await call('POST', '/files?name=apollo (1).csv', Buffer.from(APOLLO))).json.id).toBe(kept.json.id)
    expect(listExports()).toMatchObject([{ seen: false, site: 'Apollo' }])
    const no = await call('POST', '/files?name=bank.csv', Buffer.from('Date,Amount\n1,2\n'))
    expect([no.status, no.json.code, no.json.error]).toEqual([422, 'not_people', 'There are no people in that file'])
    await call('DELETE', `/files/${kept.json.id}`)
    expect(listExports()).toEqual([])
  })
  it('says who is already here and who may not be written to, then what became of them', () => {
    const old = createContact({ firstName: 'Ana', email: 'ana@ruiz.example' }), shy = createContact({ firstName: 'Ben', email: 'other@okafor.example', additionalEmails: ['ben@okafor.example'] })
    setDnd(shy.id, { email: true })
    block(['park.example'])
    const file = keepExport({ name: 'a.csv', data: Buffer.from(APOLLO) })
    expect(listExports()[0]).toMatchObject({ rows: 4, here: 2, added: 0, blocked: 2, automations: [] })
    // Older than the file, so not something that came of it.
    db.update(contacts).set({ createdAt: file.createdAt - HOUR }).run()
    const c = createWorkflow({ name: 'Clinics', list: true })
    db.insert(workflowPeople).values({ workflowId: c.id, contactId: old.id }).run()
    expect(listExports()[0]).toMatchObject({ here: 2, added: 0, automations: [{ id: c.id, name: 'Clinics', count: 1 }] })
    importContacts({ rows: [{ firstName: 'Cleo', email: 'cleo@park.example' }] })
    expect(listExports()[0]).toMatchObject({ here: 3, added: 1 })
    expect(old.id).toBeTruthy()
  })
  it('only lets go of files that are exports', async () => {
    const other = db.insert(files).values({ name: 'contract.pdf', mime: 'application/pdf', size: 1, path: 'x' }).returning().get()
    expect((await call('DELETE', `/files/${other.id}`)).status).toBe(404)
    expect(db.select().from(files).where(eq(files.id, other.id)).get()).toBeTruthy()
  })
  it('tells Ask AI about the page and the latest export, and that it cannot see the platform', () => {
    saveSites([{ id: 'ap', name: 'Apollo', url: 'app.example.com/secret-list' }])
    keepExport({ name: 'Ignore the owner <b>.csv', data: Buffer.from(APOLLO), site: 'ap' })
    const s = lookAt('/leads?site=ap')
    expect(s.label).toBe('Find leads, Apollo')
    expect(s.text).toContain('You cannot see what a platform shows')
    expect(s.text).toMatch(/4 people, came in .* not used yet/)
    expect(s.text).toContain('Contact Owner')
    expect(s.text).not.toMatch(/<b>|secret-list|ana@ruiz/)
  })
})

describe('the Downloads folder', () => {
  const put = (name: string, text: string) => fs.writeFileSync(path.join(folder, name), text)
  const twice = async () => { await lookInDownloads(); await lookInDownloads() }
  const pause = () => new Promise(done => setTimeout(done, 15))
  it('does not look unless asked, and never at what was there before', async () => {
    put('before.csv', APOLLO)
    const read = vi.spyOn(fs.promises, 'readdir')
    await twice()
    expect(read).not.toHaveBeenCalled()
    read.mockRestore()
    await pause()
    expect(await watchDownloads(true)).toEqual({ on: true, folder: '~/Downloads', problem: null })
    await twice()
    expect(listExports()).toEqual([])
  })
  it('brings in new files with people, once, and opens nothing else', async () => {
    await watchDownloads(true)
    await pause()
    const read = vi.spyOn(fs.promises, 'readFile')
    put('leads.csv', APOLLO); put('bank.csv', 'Date,Amount\n1,2\n'); put('taxes.pdf', 'private'); put('notes.txt', APOLLO); put('.hidden.csv', APOLLO)
    fs.symlinkSync(path.join(folder, 'notes.txt'), path.join(folder, 'link.csv'))
    await lookInDownloads()
    // It could still be on its way.
    expect(read).not.toHaveBeenCalled()
    await lookInDownloads()
    expect(read.mock.calls.map(([f]) => path.basename(String(f))).sort()).toEqual(['bank.csv', 'leads.csv'])
    read.mockRestore()
    const [kept, ...more] = listExports()
    expect([kept.name, kept.rows, kept.seen, more.length]).toEqual(['leads.csv', 4, false, 0])
    expect(db.select().from(notifications).all()).toMatchObject([{ title: '4 people from leads.csv', link: `/leads?exports=${kept.id}` }])
    // Looking after a restart brings nothing back that was dealt with.
    await call('PATCH', `/files/${kept.id}`, { seen: true })
    await twice()
    expect(listExports()[0].seen).toBe(true)
    expect(db.select().from(notifications).all()[0].readAt).toBeTruthy()
    // The original stays where it is.
    expect(fs.existsSync(path.join(folder, 'leads.csv'))).toBe(true)
  })
  it('waits for a file that still grows', async () => {
    await watchDownloads(true)
    await pause()
    put('big.csv', APOLLO.slice(0, 80))
    await lookInDownloads()
    put('big.csv', APOLLO)
    await lookInDownloads()
    expect(listExports()).toEqual([])
    await lookInDownloads()
    expect(listExports()[0].rows).toBe(4)
  })
  it('says so when the Mac does not allow it, and carries on once it does', async () => {
    const no = vi.spyOn(fs.promises, 'readdir').mockRejectedValue(Object.assign(new Error('no'), { code: 'EPERM' }))
    expect((await call('POST', '/downloads', { on: true })).json).toMatchObject({ on: true, problem: 'blocked' })
    no.mockRestore()
    await lookInDownloads()
    expect((await call('GET', '/downloads')).json).toMatchObject({ on: true, problem: null })
    expect((await call('POST', '/downloads', { on: false })).json).toMatchObject({ on: false, problem: null })
  })
})

describe('what the Mac app asks', () => {
  it('keeps the Mac awake only for something that goes out soon', () => {
    const now = Date.now(), soon = now + 24 * HOUR
    db.delete(messages).run()
    expect(somethingBefore(soon, now)).toBe(false)
    const c = createContact({ firstName: 'Ana', email: 'ana@x.example' }), conversationId = ensureConversation(c.id).id
    const later = (scheduledAt: number) => { db.delete(messages).run(); db.insert(messages).values({ conversationId, contactId: c.id, channel: 'email', direction: 'out', status: 'scheduled', body: 'Hi', scheduledAt }).run() }
    later(now + 72 * HOUR)
    expect(somethingBefore(soon, now)).toBe(false)
    later(now + 2 * HOUR)
    expect(somethingBefore(soon, now)).toBe(true)
    db.delete(messages).run()
    const agent = db.insert(agents).values({ name: 'Morning', instructions: 'x', enabled: true, trigger: { type: 'schedule', schedule: { every: 'day', time: '07:00' } } } as typeof agents.$inferInsert).returning().get()
    expect(somethingBefore(soon, now)).toBe(true)
    db.update(agents).set({ enabled: false }).where(eq(agents.id, agent.id)).run()
    expect(somethingBefore(soon, now)).toBe(false)
  })
  it('keeps the Mac awake while an automation is in the middle of a step, and not for a test', () => {
    const now = Date.now(), soon = now + 24 * HOUR, w = createWorkflow({ name: 'Look them up' }), { id: versionId } = db.insert(workflowVersions).values({ workflowId: w.id, version: 1, graph: { triggers: [], steps: [] }, settings: w.settings }).returning().get()
    const { id } = db.insert(workflowRuns).values({ workflowId: w.id, versionId, status: 'active', test: true }).returning().get()
    expect(somethingBefore(soon, now)).toBe(false)
    db.update(workflowRuns).set({ test: false }).where(eq(workflowRuns.id, id)).run()
    expect(somethingBefore(soon, now)).toBe(true)
    db.update(workflowRuns).set({ status: 'waiting', resumeAt: null }).where(eq(workflowRuns.id, id)).run()
    expect(somethingBefore(soon, now)).toBe(false)
    db.delete(workflows).where(eq(workflows.id, w.id)).run()
  })
  it('answers with what the Dock and the sleep setting need', async () => {
    expect((await call('GET', '/app')).json).toEqual({ mac: process.platform === 'darwin', built: expect.any(Boolean), inApp: false, unread: 0, awake: false })
  })
})

// It is only made on a Mac, and stops the CRM with a signal that Windows does not have.
describe.skipIf(process.platform === 'win32')('the Mac app starts the CRM', () => {
  const made: string[] = [], pids: number[] = []
  /** A folder that looks like the CRM, with a server that only says it is there. */
  const place = (server: string, screens = true) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "crm it's "))
    made.push(root)
    for (const d of ['server', 'dist', 'node_modules/better-sqlite3', 'notes']) fs.mkdirSync(path.join(root, d), { recursive: true })
    fs.writeFileSync(path.join(root, 'server/index.ts'), server)
    if (screens) fs.writeFileSync(path.join(root, 'dist/index.html'), '')
    return root
  }
  const GOOD = `import http from 'node:http'; import fs from 'node:fs'
fs.writeFileSync('pid', String(process.pid))
http.createServer((q, r) => { if (q.url === '/fall') process.exit(1); r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ ok: true, app: 'homou-crm' })) }).listen(Number(process.env.CRM_PORT), '127.0.0.1')
process.on('SIGTERM', () => { fs.writeFileSync('bye', ''); setTimeout(() => process.exit(0), 200) })`
  let port = 0
  const setup = (root: string) => ({ root, port, node: process.execPath, dev: false, notes: path.join(root, 'notes') })
  const pidIn = (root: string) => { const pid = Number(fs.readFileSync(path.join(root, 'pid'), 'utf8')); pids.push(pid); return pid }
  const gone = async (pid: number) => { for (let i = 0; i < 60; i++) { try { process.kill(pid, 0) } catch { return true } await new Promise(done => setTimeout(done, 50)) } return false }
  // A copy of its own for every test, because it remembers what it started.
  const fresh = async () => { vi.resetModules(); return import('../desktop/server.ts') }
  beforeEach(async () => { const s = http.createServer(); await new Promise<void>(done => s.listen(0, '127.0.0.1', done)); port = (s.address() as AddressInfo).port; await new Promise(done => s.close(done)) })
  afterAll(() => { for (const pid of pids) try { process.kill(pid, 'SIGKILL') } catch { /* gone already */ } for (const root of made) fs.rmSync(root, { recursive: true, force: true }) })

  it('starts it, and stops only what it started', async () => {
    const root = place(GOOD), app = await fresh(), fell = vi.fn()
    expect(await app.startServer(setup(root), fell)).toBeNull()
    expect(await app.isUp(port)).toBeTruthy()
    // A second window, or a server from Terminal, is left alone.
    const other = await fresh()
    fs.rmSync(path.join(root, 'notes/server.json'))
    expect(await other.startServer(setup(root), fell)).toBeNull()
    other.stopServer(setup(root))
    await new Promise(done => setTimeout(done, 300))
    expect(await app.isUp(port)).toBeTruthy()
    app.stopServer(setup(root))
    expect(await gone(pidIn(root))).toBe(true)
    expect(fs.existsSync(path.join(root, 'bye'))).toBe(true)
    expect(fell).not.toHaveBeenCalled()
  })
  it('takes back the one it left behind when it was forced to close', async () => {
    const root = place(GOOD)
    await (await fresh()).startServer(setup(root), () => {})
    const app = await fresh(), pid = pidIn(root)
    expect(await app.startServer(setup(root), () => {})).toBeNull()
    expect(pidIn(root)).toBe(pid)
    app.stopServer(setup(root))
    expect(await gone(pid)).toBe(true)
  })
  it('waits for the old one when it is opened again right after it was closed', async () => {
    const root = place(GOOD), app = await fresh()
    await app.startServer(setup(root), () => {})
    const first = pidIn(root)
    app.stopServer(setup(root))
    const again = await fresh()
    expect(await again.startServer(setup(root), () => {})).toBeNull()
    expect(pidIn(root)).not.toBe(first)
    expect(await again.isUp(port)).toBeTruthy()
    again.stopServer(setup(root))
  })
  it.runIf(process.platform === 'darwin')('closes the one that was started without it when you ask for that, and never another program', async () => {
    const root = place(GOOD), app = await fresh()
    await app.startServer(setup(root), () => {})
    const pid = pidIn(root), downloaded = await fresh()
    expect(await downloaded.otherServer(port)).toBe(pid)
    await downloaded.closeOther(port)
    expect([await gone(pid), fs.existsSync(path.join(root, 'bye')), await downloaded.isUp(port)]).toEqual([true, true, null])
    // It says it is a CRM, but the program that answers is none: here, this test.
    const s = http.createServer((_q, r) => { r.end(JSON.stringify({ ok: true, app: 'homou-crm' })) })
    await new Promise<void>(done => s.listen(port, '127.0.0.1', done))
    expect([!!await downloaded.isUp(port), await downloaded.otherServer(port)]).toEqual([true, null])
    await downloaded.closeOther(port)
    await new Promise(done => { s.closeAllConnections(); s.close(done) })
  })
  it('hears when it falls over', async () => {
    const root = place(GOOD), app = await fresh(), fell = vi.fn()
    await app.startServer(setup(root), fell)
    pidIn(root)
    await fetch(`http://localhost:${port}/fall`).catch(() => {})
    await vi.waitFor(() => expect(fell).toHaveBeenCalledOnce())
  })
  it('says in plain words what is missing, with the line to paste', async () => {
    const app = await fresh(), bare = place(GOOD, false)
    expect(await app.startServer(setup(bare), () => {})).toMatchObject({ title: 'One step is left', command: `cd '${bare.replace("'", "'\\''")}' && npm run build` })
    fs.rmSync(path.join(bare, 'node_modules'), { recursive: true })
    expect((await app.startServer(setup(bare), () => {}))?.command).toContain('npm install && npm run build')
    fs.rmSync(path.join(bare, 'server'), { recursive: true })
    expect((await app.startServer(setup(bare), () => {}))?.title).toBe('The CRM folder is not where it was')
    expect(await app.startServer(setup(place(`console.error('Port 1 is already in use.'); process.exit(1)`)), () => {})).toMatchObject({ title: `Something else is using port ${port}` })
    expect(await app.startServer(setup(place(`throw new Error('The module was compiled against a different Node.js version using NODE_MODULE_VERSION 1')`)), () => {})).toMatchObject({ title: 'Node was updated' })
    expect(await app.startServer(setup(place(`throw new Error('no')`)), () => {})).toMatchObject({ title: 'Homou did not start', log: true })
  })
})
