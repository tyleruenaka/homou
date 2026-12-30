import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hostAsk, moveIn } from '../host/cloudflare/tests/move-in.ts'
import { here, start, tools, type Running } from '../host/cloudflare/tests/start.ts'
import { world } from '../host/cloudflare/tests/world.ts'
import { FILES_DIR } from '../server/lib/paths.ts'
import { FREE } from '../shared/host.ts'

/**
 * The whole CRM in Cloudflare's own runtime on this computer, with a made-up company that moves in like a real one. The runtime is not a part of this project, so without
 * it these are left out: `npm install miniflare` anywhere, then CRM_MINIFLARE=/that/folder/node_modules/miniflare npx vitest run tests/host-cloudflare-runtime.test.ts
 */
const WORKER = path.resolve(import.meta.dirname, '../host/cloudflare/tests/worker.ts'), PORT = 5125
const JOURNAL = 'server/db/migrations/meta/_journal.json', TABLES = ['contacts', 'conversations', 'messages', 'activities', 'opportunities', 'appointments', 'tasks', 'notes', 'files']
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

describe.skipIf(!here)('the CRM as one object at Cloudflare', () => {
  let w: Awaited<ReturnType<typeof world>>, crm: Running, data: string, me: Awaited<ReturnType<typeof w.signIn>>
  const go = async (o: { built?: unknown; bindings?: Record<string, string> } = {}) => { await crm?.stop(); crm = await start({ port: PORT, data, outside: w.outside, ...o }); return (await hostAsk(crm)('GET', 'state')).json }
  const count = async () => (await crm.sql(`select ${TABLES.map(t => `(select count(*) from ${t}) ${t}`)}, (select count(*) from host_file_parts where path glob '/app/data/files/*') pieces`))[0]
  const secrets = async () => (await crm.sql('select count(*) n from settings where secret = 1'))[0].n
  /** The program of a later version, with one more change of the data. */
  const later = async (name: string, statements: string[], after: number, plugins: unknown[] = []) => {
    const journal = JSON.parse(fs.readFileSync(JOURNAL, 'utf8')), last = journal.entries.at(-1)
    journal.entries.push({ ...last, idx: journal.entries.length, when: last.when + after, tag: name })
    return (await tools()).make({ worker: WORKER, minify: false, plugins, files: { [`/app/${JOURNAL}`]: JSON.stringify(journal), [`/app/server/db/migrations/${name}.sql`]: statements.join('--> statement-breakpoint\n') } })
  }

  beforeAll(async () => {
    w = await world({ people: 200 })
    data = path.join(w.folder, 'object')
    fs.writeFileSync(path.join(FILES_DIR, 'pic'), Buffer.from(Array.from({ length: 2_500_000 }, (_, i) => i % 251)))
    w.sqlite.prepare("insert into files (id, name, mime, size, path, created_at) values ('pic', 'pic.png', 'image/png', 2500000, 'pic', 1)").run()
    crm = await start({ port: PORT, data, outside: w.outside })
  }, 120_000)
  afterAll(async () => { await crm?.stop(); await w?.stop() })

  it('is locked and does nothing by itself until everything has moved in', async () => {
    for (const p of ['/', '/api/contacts', '/api/me']) expect((await crm.call('GET', p)).status).toBe(503)
    expect((await crm.call('GET', '/api/host/state', undefined, { authorization: 'Bearer nobody' })).status).toBe(401)
    expect((await hostAsk(crm)('GET', 'state')).json.phase).toBe('empty')
    await moveIn(crm, w.sqlite, FILES_DIR)
    expect((await hostAsk(crm)('GET', 'state')).json).toMatchObject({ phase: 'working', host: 'cloudflare', note: null })
    expect(await count()).toMatchObject({ contacts: 200, messages: 800, files: 1, pieces: 3 })
    // Whoever signed in at the computer did so there. Here it takes a password and a code.
    expect((await crm.call('GET', '/api/contacts')).status).toBe(401)
    me = await w.signIn(crm)
    expect((await me('GET', '/contacts?limit=2')).json.total).toBe(200)
  }, 120_000)

  it('knows how much of the free day is gone, by what the runtime counts', async () => {
    const { usage } = (await me('GET', '/host')).json, { read, written } = await crm.count(), share = Math.max(read / FREE.read, written / FREE.written)
    expect(share).toBeGreaterThan(0.01)
    expect(Math.abs(usage.share - share)).toBeLessThan(0.02)
  })

  it('finds people the way the CRM on a computer does, with accents, numbers and long words', async () => {
    await me('POST', '/contacts', { firstName: 'Zoë', lastName: 'Åkesson', email: 'zoe@client.test' })
    for (const name of ['Studio 10', 'Studio 9', 'Étude']) await me('POST', '/companies', { name })
    expect((await me('GET', '/search?q=akesson')).json[0].title).toBe('Zoë Åkesson')
    expect((await me('GET', `/search?q=${'a very long search that is over fifty characters '.repeat(2)}`)).status).toBe(200)
    const names = (await me('GET', '/companies?limit=500')).json, list = (names.rows ?? names).map((c: { name: string }) => c.name)
    expect(list.indexOf('Studio 9')).toBeLessThan(list.indexOf('Studio 10'))
    expect(list.indexOf('Company 9')).toBeLessThan(list.indexOf('Company 10'))
    expect(list.indexOf('Étude')).toBeLessThan(list.indexOf('Studio 9'))
  })

  it('goes by the clock of the business, not the one of the host', async () => {
    const t = (await me('POST', '/tasks', { title: 'Water the plants', repeat: { every: 'day', n: 1 } })).json
    expect(new Date(t.dueAt).toLocaleTimeString('en-US', { timeZone: 'America/Los_Angeles' })).toBe('11:59:00 PM')
  })

  it('sends a text and an email once, and what comes in arrives', async () => {
    const [a, b] = w.who
    for (const [who, channel] of [[a, 'sms'], [b, 'email']] as const) expect((await me('POST', '/messages', { contactId: who.id, channel, subject: 'Hello', body: 'Hello from there' })).json.status).toMatch(/sent|sending|delivered/)
    expect(w.twilio.messages.filter(m => m.body === 'Hello from there')).toHaveLength(1)
    w.boxes[0].write(`Person <${b.email}>`, 'An answer', { subject: 'Re: Hello' })
    w.twilio.text(a.phone, '+14155550199', 'A text back')
    await me('POST', '/google/sync')
    await expect.poll(async () => (await crm.sql("select body from messages where direction = 'in' and body in ('An answer', 'A text back') order by body")).length, { timeout: 60_000, interval: 1_000 }).toBe(2)
  }, 90_000)

  it('answers over https only, once it has a domain of its own', async () => {
    const ask = (url: string, init: object = {}) => crm.flare.dispatchFetch(url, { redirect: 'manual', ...init })
    const plain = await ask('http://crm.example.com/contacts?x=1')
    expect([plain.status, plain.headers.get('location')]).toEqual([308, 'https://crm.example.com/contacts?x=1'])
    expect((await ask('http://crm.example.com/api/in/password', { method: 'POST', headers: { 'x-crm': '1', 'content-type': 'application/json' }, body: '{"email":"robin@example.com","password":"x"}' })).status).toBe(403)
    expect((await ask('https://crm.example.com/')).headers.get('strict-transport-security')).toMatch(/max-age=\d{8}/)
  })

  it('reads a page of the web for what the AI knows, in an object of its own', async () => {
    w.pages['https://help.example.com/refunds'] = '<!doctype html><html><head><title>Refunds</title></head><body><nav><a href="/a">Menu</a></nav><main><h1>Refunds</h1><p>We pay back within 14 days. Write to us and we answer the same day.</p></main><script>document.title = "no"</script></body></html>'
    w.pages['https://help.example.com/robots.txt'] = 'User-agent: *'
    const { json } = await me('POST', '/knowledge', { kind: 'link', config: { url: 'https://help.example.com/refunds' } })
    await expect.poll(async () => (await crm.sql(`select status from knowledge where id = '${json.id}'`))[0]?.status, { timeout: 30_000, interval: 300 }).toBe('ready')
    expect((await crm.sql(`select text from knowledge_chunks where source_id = '${json.id}'`))[0].text).toMatch(/pay back within 14 days/)
  }, 40_000)

  it('makes a website with a form, and shows it finished', async () => {
    const site = (await me('POST', '/sites', { name: 'Example Studio', template: 'home-services' })).json, { url } = (await me('POST', `/sites/${site.id}/preview`, {})).json, shown = await crm.call('GET', url)
    expect([shown.status, shown.text]).toEqual([200, expect.stringMatching(/<form\b/)])
    expect((await me('GET', '/forms')).json).toMatchObject([{ name: 'Contact', sites: [{ id: site.id }] }])
    expect((await me('GET', `/sites/${site.id}/export`)).status).toBe(200)
  }, 60_000)

  it('keeps every row and every file through an update that makes a table anew', async () => {
    const before = await count(), [{ sql }] = await crm.sql("select sql from sqlite_master where type = 'table' and name = 'contacts'")
    const broken = await go({ built: await later('0099_fails', ['ALTER TABLE contacts ADD later_one text;', "UPDATE contacts SET last_name = 'BROKEN';", 'INSERT INTO nowhere VALUES (1);'], 1_000) })
    expect(broken).toMatchObject({ phase: 'stuck' })
    expect(broken.note).toMatch(/changed nothing/)
    expect((await crm.call('GET', '/')).status).toBe(503)
    expect(await count()).toEqual(before)
    expect(await go()).toMatchObject({ phase: 'working' })
    const newer = await later('0100_anew', ['PRAGMA foreign_keys=OFF;', `${sql.replace(/CREATE TABLE [`"]?contacts[`"]?/i, 'CREATE TABLE `__new_contacts`')};`, 'INSERT INTO `__new_contacts` SELECT * FROM `contacts`;', 'DROP TABLE `contacts`;', 'ALTER TABLE `__new_contacts` RENAME TO `contacts`;', 'PRAGMA foreign_keys=ON;'], 2_000)
    expect(await go({ built: newer })).toMatchObject({ phase: 'working' })
    expect(await count()).toEqual(before)
    expect(await crm.sql('pragma foreign_key_check')).toEqual([])
    expect((await crm.sql('pragma foreign_keys'))[0].foreign_keys).toBe(1)
    // The program from before leaves it alone.
    expect(await go()).toMatchObject({ phase: 'stuck' })
    expect(await count()).toEqual(before)
    expect((await go({ built: newer })).phase).toBe('working')

    const had = await secrets()
    for (const [bindings, note] of [[{ CRM_MASTER_KEY: '' }, /missing/], [{ CRM_MASTER_KEY: Buffer.alloc(32, 9).toString('base64') }, /another one/]] as const) {
      expect((await go({ built: newer, bindings })).note).toMatch(note)
      expect(await secrets()).toBe(had)
    }
    await go({ built: newer, bindings: { CRM_HOST_KEY: '' } })
    expect((await crm.call('GET', '/api/contacts')).status).toBe(503)
    expect((await go({ built: newer })).phase).toBe('working')
    expect(await secrets()).toBe(had)
  }, 180_000)

  it('makes backups and goes back to one, and automations wait until the owner says so', async () => {
    const { name } = (await me('POST', '/backups')).json, was = await count()
    expect((await me('GET', '/backups')).json.map((b: { name: string }) => b.name)).toContain(name)
    await crm.sql("delete from messages where id in (select id from messages limit 100)")
    await me('POST', '/contacts', { firstName: 'Later', email: 'later@client.test' })
    // Kim is on her way out, with a mailbox still to be handed over.
    await crm.sql(`update members set status = 'leaving', left_at = ${Date.now()}, leaving = '{"meetings":[],"boxes":["gone"],"mailbox":"keep","boxTo":null,"log":null,"by":"owner"}' where name = 'Kim'`)
    expect((await me('POST', `/backups/${name}/restore`)).json).toEqual({ startsAgain: true })
    await expect.poll(async () => (await count().catch(() => null))?.messages, { timeout: 30_000, interval: 300 }).toBe(was.messages)
    expect(await count()).toMatchObject({ contacts: was.contacts, activities: was.activities, tasks: was.tasks })
    // Who works here is what it was a moment ago, and nothing of an old copy is handed over any more.
    expect(await crm.sql("select name, status, leaving from members where name in ('Kim', 'Sam') order by name")).toEqual([{ name: 'Kim', status: 'left', leaving: null }, { name: 'Sam', status: 'active', leaving: null }])
    // Still signed in, because who gets in is not a part of it.
    expect((await me('GET', '/hold')).json.waiting).toBeTruthy()
    // The one of the day, this one, and how it was before going back.
    expect((await me('GET', '/backups')).json).toHaveLength(3)
    expect((await me('GET', '/notifications')).text).not.toMatch(/did not work/)
  }, 90_000)

  it('gives everything back, with the files as they were', async () => {
    const ask = hostAsk(crm)
    expect((await ask('GET', 'pack')).status).toBe(409)
    await ask('POST', 'pause', {})
    await expect.poll(async () => (await ask('GET', 'state')).json.phase, { timeout: 90_000, interval: 300 }).toBe('paused')
    // While it stands still nothing wakes it, so it costs nothing.
    await expect.poll(async () => (await crm.call('GET', '/__alarm')).json, { timeout: 40_000, interval: 1_000 }).toBe(null)
    const { read } = await import('../server/host/shelf.ts')
    const about = (await ask('GET', 'pack')).json
    expect(about).toMatchObject({ files: 1, bytes: 2_500_000, loose: 0 })
    expect(Object.keys(about.tables).filter(t => /^(host_|message_facts)/.test(t))).toEqual([])
    const res = await fetch(`${crm.base}/api/host/pack?at=${encodeURIComponent(JSON.stringify({ f: 'pic', at: 0 }))}`, { headers: { authorization: `Bearer ${'k'.repeat(43)}` } }), body = Buffer.from(await res.arrayBuffer()), long = body.readUInt32BE(1)
    expect(body.subarray(5 + long).equals(read('pic', 0, body.length - 5 - long))).toBe(true)
  }, 120_000)

  it('is brought back by its alarm after it ended, with nobody asking', async () => {
    await hostAsk(crm)('POST', 'open', {})
    expect((await crm.call('GET', '/__alarm')).json).toBeGreaterThan(Date.now() - 1_000)
    await sleep(300)
    const [person] = w.who, before = w.twilio.messages.length
    me = await w.signIn(crm)
    await me('DELETE', '/hold')
    await me('POST', '/messages', { contactId: person.id, channel: 'sms', body: 'Planned for a moment nobody is there', scheduledAt: Date.now() + 3_000 })
    await crm.call('POST', '/__end').catch(() => {})
    await expect.poll(() => w.twilio.messages.length, { timeout: 80_000, interval: 1_000 }).toBe(before + 1)
  }, 100_000)

  it('is brought back by the schedule when even its alarm is gone', async () => {
    await crm.call('POST', '/__lost').catch(() => {})
    await sleep(1_500)
    const worker = await crm.flare.getWorker()
    await worker.scheduled({ cron: '*/15 * * * *' })
    const woken = Date.now()
    await sleep(1_500)
    // Looking wakes it, too. So it has to have been there before.
    expect((await crm.count()).since).toBeLessThanOrEqual(woken)
    expect((await crm.call('GET', '/__alarm')).json).toBeGreaterThan(woken)
  }, 30_000)

  it('goes on by itself when nobody comes back with the new version, also after it was put away', async () => {
    // Ten minutes are three seconds here.
    const shorter = { name: 'shorter', setup(b: any) { b.onLoad({ filter: /server\/host\/online\.ts$/ }, (a: { path: string }) => ({ loader: 'ts', contents: fs.readFileSync(a.path, 'utf8').replace('ms: 10 * 60_000', 'ms: 3_000').replaceAll('import.meta.dirname', '"/app/server/host"').replaceAll('import.meta.url', '"file:///app/server/host/online.ts"') })) } }
    // The data in there has the change from above already.
    expect((await go({ built: await later('0100_anew', ['select 1;'], 2_000, [shorter]) })).phase).toBe('working')
    await hostAsk(crm)('POST', 'update', {})
    await expect.poll(async () => (await crm.sql("select json_extract(value, '$.phase') phase from host_state where key = 'note'"))[0].phase, { timeout: 60_000, interval: 200 }).toBe('paused')
    // Cloudflare takes it out of memory when nobody asks. From then on only the schedule comes by.
    await crm.call('POST', '/__end').catch(() => {})
    await sleep(3_500)
    await (await crm.flare.getWorker()).scheduled({ cron: '*/15 * * * *' })
    await sleep(500)
    expect((await crm.sql("select json_extract(value, '$.phase') phase from host_state where key = 'note'"))[0].phase).toBe('working')
    expect((await crm.call('GET', '/__alarm')).json).toBeGreaterThan(Date.now())
  }, 100_000)
})
