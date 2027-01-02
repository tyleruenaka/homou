import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import Database from 'better-sqlite3'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { DATA } from '../server/db/update.ts'
import { aboutOf, differs, emptyOut, markOf, readPart, setKeys, START, sumOf, tablesOf, writePart, type Cursor } from '../server/host/pack.ts'
import { emptyAt, tryOut } from '../server/host/update.ts'
import { FakeSupabase } from './supabase-fake.ts'
import { makeWorld, programAt, type World } from './host-world.ts'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-host-'))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))
const plain = (file: string) => new Database(file, { readonly: true })
/** Every row of every table, with its number. */
const dump = (db: Database.Database, but: string[] = []) => Object.fromEntries(tablesOf(db).filter(t => !but.includes(t)).map(t => [t, db.prepare(`select rowid as "~", * from "${t}" order by rowid`).all()]))

describe('a copy', () => {
  const file = path.join(dir, 'from.db'), shelf = path.join(dir, 'from-files')
  function filled() {
    fs.mkdirSync(shelf, { recursive: true })
    const db = emptyAt(file, DATA), long = 'ä🙂"\n\\ '.repeat(60_000)
    db.exec(`insert into contacts (id, first_name, last_name, created_at, updated_at) values ('c0', 'Ava', '', 1, 1)`)
    db.transaction(() => { for (let i = 1; i < 6_000; i++) db.prepare(`insert into contacts (id, first_name, last_name, created_at, updated_at) values (?, ?, '', ?, ?)`).run(`c${i}`, `Person ${i} ${i % 3 ? 'x' : 'é'}`, i, i) })()
    // Gaps in the numbers, a counted key whose last rows are gone, a table with a key that is a number, rows larger than a part, and one that belongs to nobody.
    db.exec(`delete from contacts where cast(substr(id, 2) as integer) % 7 = 3; insert into sync_log (tbl, pk, at) values ('contacts', 'a', 1), ('contacts', 'b', 2), ('contacts', 'c', 3); delete from sync_log where seq > 1`)
    db.pragma('foreign_keys = OFF')
    db.prepare(`insert into knowledge (id, kind, title, updated_at) values ('k', 'note', 'Prices', 1)`).run()
    db.prepare(`insert into knowledge_chunks (source_id, title, path, text) values ('k', 'Prices', '', 'a haircut costs forty')`).run()
    db.prepare(`insert into conversations (id, contact_id, created_at) values ('v', 'c1', 1), ('lost', 'nobody', 1)`).run()
    for (let i = 0; i < 4; i++) db.prepare(`insert into messages (id, conversation_id, contact_id, channel, direction, status, body, html, source, created_at) values (?, 'v', 'c1', 'email', 'in', 'received', ?, ?, 'contact', 1)`).run(`m${i}`, long, i ? null : long.repeat(6))
    const name = (i: number) => `file-${i}`
    for (const [i, size] of [0, 5, 999_999, 1_000_000, 1_000_001, 3_333_333].entries()) { fs.writeFileSync(path.join(shelf, name(i)), randomBytes(size)); db.prepare(`insert into files (id, name, mime, size, path, created_at) values (?, 'x', 'y', ?, ?, 1), (?, 'the same bytes on a message', 'y', ?, ?, 1)`).run(name(i), size, name(i), `${name(i)}b`, size, name(i)) }
    db.prepare(`insert into files (id, name, mime, size, path, created_at) values ('gone', 'x', 'y', 5, 'aaa-gone', 1)`).run()
    return db
  }
  it('has every row with its number, every counted key and every file, however large, and says so on both sides', () => {
    const from = filled(), to = emptyAt(path.join(dir, 'to.db'), DATA), there = path.join(dir, 'to-files'), sums = {}, sizes: number[] = []
    fs.mkdirSync(there)
    for (let at: Cursor | null = START; at;) { const part = readPart(from, at, shelf); sizes.push(part.body.length); writePart(to, part.body, sums, () => {}, there); at = JSON.parse(JSON.stringify(part.next)) as Cursor | null }
    const about = aboutOf(from, shelf)
    setKeys(to, about.keys)
    expect(differs(about, aboutOf(to, there))).toBeNull()
    expect(about).toMatchObject({ files: 6, bytes: 0 + 5 + 999_999 + 1_000_000 + 1_000_001 + 3_333_333, loose: 1 })
    expect(dump(to)).toEqual(dump(from))
    expect(aboutOf(to, there).keys).toEqual(about.keys)
    for (const f of fs.readdirSync(shelf)) expect(sumOf(fs.readFileSync(path.join(there, f)))).toBe(sumOf(fs.readFileSync(path.join(shelf, f))))
    // Hosts take a few megabytes at once at the most.
    expect(Math.max(...sizes)).toBeLessThan(2_000_000)
    // The word index filled itself.
    expect(to.prepare(`select count(*) n from knowledge_fts where knowledge_fts match 'haircut'`).get()).toEqual({ n: 1 })
    from.close(); to.close()
  })
  it('is not taken when a file or a row is missing or was changed on the way', () => {
    const from = plain(file), to = emptyAt(path.join(dir, 'bad.db'), DATA), there = path.join(dir, 'bad-files')
    fs.mkdirSync(there)
    let part = readPart(from, { f: 'file-2', at: 0 }, shelf)
    const broken = Buffer.from(part.body); broken[500_000] ^= 1
    expect(() => writePart(to, broken, {}, () => {}, there)).toThrow(/did not arrive as it was/)
    part = readPart(from, START, shelf)
    writePart(to, part.body, {}, () => {}, there)
    expect(differs(aboutOf(from, shelf), aboutOf(to, there))).toMatch(/: \d+ and \d+/)
    // A part whose note cannot be written is not in either.
    const before = aboutOf(to, there)
    expect(() => writePart(to, readPart(from, part.next!, shelf).body, {}, () => { throw new Error('no room') }, there)).toThrow('no room')
    expect(aboutOf(to, there)).toEqual(before)
    from.close(); to.close()
  })
  it('leaves nothing behind when it is emptied, also without writing it down for Supabase', () => {
    const to = emptyAt(path.join(dir, 'over.db'), DATA), there = path.join(dir, 'over-files'), from = plain(file)
    fs.mkdirSync(there)
    for (let at: Cursor | null = START; at;) { const part = readPart(from, at, shelf); writePart(to, part.body, {}, () => {}, there); at = 'f' in (part.next ?? { f: '' }) ? null : part.next }
    to.exec(`create trigger sync_contacts_removed after delete on contacts begin insert into sync_log (tbl, pk, at) values ('contacts', old.id, 1); end`)
    emptyOut(to, there)
    expect(Object.values(aboutOf(to, there).tables).reduce((a, b) => a + b, 0)).toBe(0)
    expect(to.prepare(`select count(*) n from knowledge_fts where knowledge_fts match 'haircut'`).get()).toEqual({ n: 0 })
    from.close(); to.close()
  })
  it('tells two master keys apart without giving them away', () => {
    const key = randomBytes(32)
    expect(markOf(key)).not.toBe(markOf(randomBytes(32)))
    expect(markOf(key)).not.toContain(key.toString('hex'))
  })
})

/** Every message arrived at most once, and the ones that did not say so. */
async function counted(w: World, db: Database.Database) {
  // One may be on its way this very moment.
  for (let i = 0; i < 200 && db.prepare(`select 1 from messages where status = 'sending'`).get(); i++) await sleep(50)
  const times = new Map<string, number>()
  for (const a of w.arrived) times.set(a.id, (times.get(a.id) ?? 0) + 1)
  const rows = db.prepare(`select id, status, error, scheduled_at at from messages where body like 'Planned %'`).all() as { id: string; status: string; error: string | null; at: number }[]
  return {
    all: rows.length, twice: [...times.values()].filter(n => n > 1).length,
    // Gone out, and nobody knows of it. Or the other way round: said to be sent, and never arrived.
    lost: rows.filter(r => (['sent', 'delivered'].includes(r.status) ? !times.has(r.id) : r.status === 'scheduled' ? times.has(r.id) || r.at < Date.now() - 60_000 : r.status !== 'failed')).map(r => ({ ...r, arrived: times.get(r.id) ?? 0 })),
    failed: rows.filter(r => r.status === 'failed').length, arrived: times.size,
  }
}
/** Who sent, one after the other: "home online home". Two at once would go back and forth. */
const turns = (w: World) => w.arrived.map(a => a.from).filter((f, i, all) => f !== all[i - 1]).join(' ')

describe('the move, with real programs', () => {
  let w: World
  afterEach(async () => { await w?.end() }, 60_000)

  it('goes there and back with everything, asks strangers who they are, and nobody sends twice', async () => {
    w = await makeWorld(path.join(dir, 'one'), { people: 200, texts: 24, from: 1_000, every: 1_000, big: 3_500_000 })
    await w.start()
    // Nobody ends up in front of a door without a key.
    expect(await w.begin()).toMatchObject({ status: 409, body: { code: 'sign_in' } })
    await w.lock()
    const { total } = (await w.ask('GET', '/contacts?limit=1')).body, before = plain(path.join(w.data, 'crm.db')), people = before.prepare('select id, first_name, email from contacts order by id').all()
    before.close()
    expect((await w.begin()).body).toMatchObject({ phase: 'making', busy: true })
    await w.until('away')
    // This computer does nothing any more, and says where it went.
    expect((await w.ask('GET', '/contacts'))).toMatchObject({ status: 503, body: { code: 'away' } })
    const page = await fetch(`http://localhost:${w.port}/`)
    // Without screens, such as before the first build, there is no page to mark.
    if (page.ok) expect(await page.text()).toContain('data-away')
    expect((await w.ask('GET', '/host')).body).toMatchObject({ phase: 'away', address: w.address, busy: false, problem: null })
    // Neither the token nor a key is said anywhere.
    const said = JSON.stringify((await w.ask('GET', '/host')).body) + fs.readFileSync(path.join(w.data, 'online.json'), 'utf8') + fs.readFileSync(w.log, 'utf8') + fs.readFileSync(path.join(w.dir, 'company/online.log'), 'utf8')
    expect(said).not.toContain('good-token')
    expect(said).not.toContain(fs.readFileSync(path.join(w.data, '.key')).toString('base64'))

    const stranger = await w.visitor()
    for (const to of ['/api/contacts', '/api/me', '/api/host', '/api/files', '/api/backups', '/api/events']) expect((await stranger('GET', to)).status, to).toBe(401)
    for (const [m, to] of [['GET', 'state'], ['GET', 'pack'], ['POST', 'take'], ['POST', 'open'], ['POST', 'pause'], ['POST', 'way-in']]) {
      expect((await stranger(m, `/api/host/${to}`, m === 'POST' ? {} : undefined)).status, to).toBeGreaterThanOrEqual(401)
      expect((await fetch(`${w.address}/api/host/${to}`, { method: m, headers: { authorization: `Bearer ${'x'.repeat(43)}` } })).status, to).toBe(401)
    }
    const owner = await w.visitor(true)
    expect((await owner('GET', '/api/contacts?limit=1')).body.total).toBe(total)
    expect((await owner('GET', '/api/me')).body).toMatchObject({ online: true, door: 'team', role: 'owner' })
    expect((await owner('GET', '/api/host')).body).toMatchObject({ online: true, address: w.address })
    // What an owner may do online is not to move it away under the feet of the computer that has the key.
    expect((await owner('POST', '/api/host/back', {})).status).toBe(403)
    const moves = (log: { what: string; detail?: { to?: string | null } }[]) => log.filter(l => l.what === 'moved').map(l => l.detail!.to)
    expect(moves((await owner('GET', '/api/team/log')).body)).toEqual(['Cloudflare'])
    // The files are there, the large one too, and so are the saved sign-ins.
    const large = (await owner('GET', '/api/files')).body.find((f: { name: string }) => f.name === 'large.bin')
    expect((await fetch(`${w.address}/api/files/${large.id}/content`)).status).toBe(401)
    expect(sumOf((await owner('GET', `/api/files/${large.id}/content`)).bytes)).toBe(sumOf(fs.readFileSync(path.join(w.data, 'files', large.path))))
    expect((await owner('POST', '/api/contacts', { firstName: 'Nora', lastName: 'Online', email: 'nora@example.com' })).status).toBe(200)
    const kept = plain(path.join(w.dir, 'company/app-1/crm.db'))
    expect(kept.prepare(`select count(*) n from settings where secret = 1 and key = 'github_token'`).get()).toEqual({ n: 1 })
    expect(kept.prepare(`select count(*) n from settings where key glob 'bluebox*'`).get()).toEqual({ n: 0 })
    kept.close()
    // An owner who lost the password gets a new way in from this computer.
    const { link } = (await w.ask('POST', '/host/way-in', {})).body
    expect(link).toMatch(new RegExp(`^${w.address}/join#`))
    expect((await stranger('POST', '/api/in/link', { token: link.split('#')[1] })).body).toMatchObject({ kind: 'reset', name: 'Olive Owner' })

    // What was planned goes out from there.
    await sleep(6_000)
    expect((await w.ask('POST', '/host/back', {})).body.phase).toBe('fetching')
    await w.until('here')
    expect((await w.ask('GET', '/contacts?search=Nora')).body.rows).toMatchObject([{ firstName: 'Nora' }])
    expect(moves((await w.ask('GET', '/team/log')).body)).toEqual([null, 'Cloudflare'])
    // At this computer nobody signs in again, like before.
    expect((await w.ask('GET', '/me')).body).toMatchObject({ door: 'home', online: false })
    expect(fs.existsSync(path.join(w.data, 'files-online'))).toBe(false)
    // The old one is closed for everybody, and stays closed when it is started anew.
    await w.company('kill')
    await sleep(3_000)
    expect((await stranger('GET', '/')).body).toContain('not here any more')
    expect((await w.ask('GET', '/host')).body).toMatchObject({ phase: 'here', leftover: true })
    await sleep(8_000)
    const after = plain(path.join(w.data, 'crm.db'))
    expect(after.prepare(`select id, first_name, email from contacts where first_name <> 'Nora' order by id`).all()).toEqual(people)
    expect(after.prepare(`select value ->> '$.url' url from settings where key = 'bluebox'`).get()).toEqual({ url: 'http://127.0.0.1:1' })
    expect(after.pragma('quick_check', { simple: true })).toBe('ok')
    if (process.env.LOOK) console.log(await counted(w, after), w.arrived.map(a => [a.from, Math.round((a.at - w.arrived[0].at) / 100) / 10].join(' ')).join(', '))
    expect(await counted(w, after)).toMatchObject({ all: 24, twice: 0, lost: [], failed: 0 })
    expect(turns(w)).toMatch(/^(home )?online home$/)
    after.close()
    // There once more, over what is still there from the last time.
    expect((await w.begin()).status).toBe(200)
    await w.until('away')
    expect((await w.company('state')).made).toBe(1)
    const again = await w.visitor(true)
    expect((await again('GET', '/api/contacts?search=Nora')).body.rows).toHaveLength(1)
    await w.ask('POST', '/host/back', {}); await w.until('here')
    expect((await w.ask('GET', '/contacts?search=Nora')).body.rows).toHaveLength(1)
    expect((await w.ask('GET', '/backups')).body.length).toBeGreaterThan(1)
    expect((await w.ask('POST', '/host/remove', {})).body).toMatchObject({ leftover: false, address: null })
    expect((await w.company('state')).app).toBeNull()
  }, 180_000)

  it('is killed at every step, on both sides, and still ends in one place with nothing lost and nothing sent twice', async () => {
    w = await makeWorld(path.join(dir, 'two'), { people: 200, texts: 45, from: 1_000, every: 3_000, big: 4_500_000 })
    // Long enough on the way that some are always cut off in the middle.
    w.hold = 250
    await w.start()
    await w.lock()
    type Note = ReturnType<World['note']>
    /** Pulls the plug the moment it gets there, and starts the computer again. */
    async function killedAt(what: string, there: (n: Note) => boolean) {
      for (const from = Date.now(); Date.now() - from < 60_000; await sleep(1)) if (there(w.note())) { await w.kill(); await w.start(); killed.push(what); return }
      throw new Error(`Never came to "${what}": ${JSON.stringify(w.note())}`)
    }
    const killed: string[] = [], sent = (parts: number) => (n: Note) => n.phase === 'copying' && (n.pack?.parts ?? 0) >= parts, got = (parts: number) => (n: Note) => n.phase === 'fetching' && (n.pack?.parts ?? 0) >= parts
    await w.company('wrong', { slow: 400 })
    await w.begin()
    await killedAt('making', n => n.phase === 'making')
    // The program is up, and the answer that says so never came.
    await w.company('wrong', { wrong: { put: 1 } })
    for (let i = 0; i < 400 && !w.note().problem; i++) await sleep(50)
    // What a program says to programmers is in the log and not on the page.
    expect(w.note()).toMatchObject({ phase: 'making', problem: expect.stringMatching(/^Something in this app did not work.*Nothing is lost\. Try again/) })
    expect(fs.readFileSync(w.log, 'utf8')).toContain('The upload was cut off')
    // Everything went on here meanwhile, and one click goes on.
    expect((await w.ask('GET', '/contacts?limit=1')).status).toBe(200)
    await w.ask('POST', '/host/again', {})
    await killedAt('copying', sent(0))
    await killedAt('the first part', sent(1))
    await w.company('wrong', { wrong: { answer: 1 } })
    await w.company('kill')
    await killedAt('the third part', sent(3))
    await killedAt('all parts', n => n.phase === 'copying' && n.pack?.next === null || n.phase === 'opening')
    await killedAt('opening', n => n.phase === 'opening' || n.phase === 'away')
    if (w.note().problem) await w.ask('POST', '/host/again', {})
    await w.until('away')
    expect((await w.company('state')).made).toBe(1)
    await w.company('kill')
    await sleep(9_000)
    await w.company('wrong', { wrong: { answer: 1 } })
    await w.ask('POST', '/host/back', {})
    await killedAt('fetching', n => n.phase === 'fetching')
    await killedAt('the first part back', got(1))
    await w.company('kill')
    await killedAt('the third part back', got(3))
    await w.company('wrong', { wrong: { down: 3, answer: 1 } })
    await killedAt('all of it back', n => n.phase === 'landing' || !!n.pack?.whole || n.phase === 'here')
    await w.until('here')
    await w.kill(); await w.start()
    await sleep(15_000)
    const after = plain(path.join(w.data, 'crm.db')), result = await counted(w, after)
    if (process.env.LOOK) console.log(killed, result, turns(w))
    expect(result).toMatchObject({ all: 45, twice: 0, lost: [] })
    expect(turns(w)).toMatch(/^(home )?online home$/)
    expect(after.pragma('quick_check', { simple: true })).toBe('ok')
    expect(after.pragma('foreign_key_check')).toEqual([])
    after.close()
  }, 300_000)

  it('brings a new version up with every row, tries it on a copy first, and goes on with the old one when it would do harm', async () => {
    // A change that makes the table of contacts anew. Done carelessly, everything that belongs to a contact goes with it.
    const columns = (() => { const db = emptyAt(path.join(dir, 'look.db'), DATA), sql = (db.prepare(`select sql from sqlite_master where name = 'contacts'`).get() as { sql: string }).sql, names = (db.pragma('table_info(contacts)') as { name: string }[]).map(c => `"${c.name}"`).join(', '); db.close(); return { sql, names } })()
    const anew = [columns.sql.replace(/^create table [`"]?contacts[`"]? \(/i, 'CREATE TABLE `__new_contacts` (`nickname` text,'), `INSERT INTO __new_contacts (${columns.names}) SELECT ${columns.names} FROM contacts;`, 'DROP TABLE contacts;', 'ALTER TABLE __new_contacts RENAME TO contacts;'].join('\n--> statement-breakpoint\n')
    const old = programAt(path.join(dir, 'old'), '0.9.0'), next = programAt(path.join(dir, 'next'), '2.0.0', { '9998_anew': anew }), harm = programAt(path.join(dir, 'harm'), '3.0.0', { '9998_anew': anew, '9999_harm': `DELETE FROM contacts WHERE first_name = 'Nora';` })
    w = await makeWorld(path.join(dir, 'three'), { people: 120, texts: 30, from: 20_000, every: 1_000, big: 1_500_000 }, { program: old })
    const there = () => plain(path.join(w.dir, 'company/app-1/crm.db')), rows = () => { const db = there(), a = aboutOf(db).tables; db.close(); return Object.fromEntries(['contacts', 'conversations', 'messages', 'opportunities', 'files', 'notes'].map(t => [t, a[t]])) }
    await w.start(); await w.lock(); await w.begin(); await w.until('away')
    // Only there, so nothing on this computer warns of what a careless update would do to her.
    const owner = await w.visitor(true)
    expect((await owner('POST', '/api/contacts', { firstName: 'Nora' })).status).toBe(200)
    const before = rows(), version = async () => (await w.ask('GET', '/host')).body.onlineVersion
    expect(await version()).toBe('0.9.0')
    // The app was updated. It brings the online copy along by itself, also when it is killed in the middle and the upload breaks off once.
    await w.kill(); w.program = next; await w.start()
    for (let i = 0; i < 400 && w.note().phase !== 'updating'; i++) await sleep(5)
    await w.kill(); await w.start()
    await w.until('away')
    await sleep(500)
    expect(await version()).toBe('2.0.0')
    expect(rows()).toEqual(before)
    const db = there()
    expect((db.pragma('table_info(contacts)') as { name: string }[]).map(c => c.name)).toContain('nickname')
    expect(db.pragma('foreign_key_check')).toEqual([])
    db.close()
    // One that would lose messages is refused on the copy. Online nothing was touched.
    await w.kill(); w.program = harm; await w.start()
    for (let i = 0; i < 1_200 && !(w.note().phase === 'away' && w.note().problem); i++) await sleep(50)
    expect(w.note()).toMatchObject({ phase: 'away', problem: expect.stringMatching(/goes on with the version it has.*(would be lost|would lose)/) })
    expect(await version()).toBe('2.0.0')
    expect(rows()).toEqual(before)
    // Nobody had to sign in again for any of this.
    expect((await owner('GET', '/api/contacts?limit=1')).status).toBe(200)
    // An older app does not take newer data home, and stops nothing online for it.
    await w.kill(); fs.rmSync(path.join(w.data, 'crm.db')); w.program = old; await w.start()
    await w.ask('POST', '/host/back', {})
    for (let i = 0; i < 400 && !w.note().problem; i++) await sleep(50)
    expect(w.note()).toMatchObject({ phase: 'away', problem: expect.stringContaining('Update this app first') })
    expect((await owner('GET', '/api/contacts?limit=1')).status).toBe(200)
    await w.kill(); w.program = next; await w.start()
    await w.until('away')
    await w.ask('POST', '/host/back', {})
    await w.until('here')
    await sleep(6_000)
    const after = plain(path.join(w.data, 'crm.db'))
    expect(await counted(w, after)).toMatchObject({ all: 30, twice: 0, lost: [] })
    after.close()
  }, 300_000)

  it('takes a connected Supabase along, and only the one that is the CRM talks to it', async () => {
    const fake = await new FakeSupabase().start(), project = await fake.addProject('Example')
    try {
      w = await makeWorld(path.join(dir, 'four'), { people: 40, texts: 0 }, { env: { SUPABASE: fake.url } })
      await w.start(); await w.lock()
      expect((await w.ask('POST', '/supabase/connect', { token: fake.addToken(), ref: project.ref })).status).toBe(200)
      const status = async () => (await w.ask('GET', '/supabase/status')).body, inThere = async (name: string) => (await fake.byHand(project, `select count(*)::int n from crm.contacts where first_name = '${name}'`))[0].n
      const eventually = async (fn: () => Promise<boolean>) => { for (let i = 0; i < 300; i++) { if (await fn()) return; await sleep(100) } throw new Error('It never came') }
      await eventually(async () => (await status()).phase === 'live')
      expect((await w.ask('GET', '/host/before?host=cloudflare')).body.notes).toEqual([expect.objectContaining({ key: 'supabase' })])
      await w.begin(); await w.until('away')
      const owner = await w.visitor(true)
      expect((await owner('POST', '/api/contacts', { firstName: 'Olga' })).status).toBe(200)
      await eventually(async () => await inThere('Olga') === 1)
      expect((await owner('GET', '/api/supabase/status')).body).toMatchObject({ phase: 'live', problem: null, work: { state: 'here' }, thisComputer: 'Cloudflare' })
      // With the online copy off for a moment, nobody at all speaks to Supabase, also not this computer.
      // Windows cannot hold a program.
      if (process.platform !== 'win32') {
        const { pid } = await w.company('state')
        process.kill(pid, 'SIGSTOP')
        await sleep(1_500)
        const calls = fake.calls.length
        await w.kill(); await w.start(); await sleep(6_000)
        expect(fake.calls.length).toBe(calls)
        process.kill(pid, 'SIGCONT')
      }
      await w.ask('POST', '/host/back', {}); await w.until('here')
      expect((await w.ask('GET', '/contacts?search=Olga')).body.rows).toHaveLength(1)
      await w.ask('POST', '/contacts', { firstName: 'Hanna' })
      await eventually(async () => await inThere('Hanna') === 1)
      expect(await status()).toMatchObject({ phase: 'live', problem: null, conflicts: [], work: { state: 'here' } })
      const computers = await fake.byHand(project, `select count(*)::int n from crm.devices`).catch(() => null)
      if (computers) expect(computers[0].n).toBe(1)
    } finally { await fake.stop() }
  }, 240_000)

  it('can be called off, stays locked without its keys, and an owner can let it go on there when the computer is gone', async () => {
    w = await makeWorld(path.join(dir, 'five'), { people: 60, texts: 0, big: 3_000_000 }, { env: { QUIET: '1500' } })
    await w.start(); await w.lock()
    // Called off while it copies: everything works here again at once, and there is nothing in the locked copy.
    await w.begin()
    for (let i = 0; i < 4_000 && !(w.note().phase === 'copying' && w.note().pack!.parts > 0); i++) await sleep(2)
    await w.company('wrong', { wrong: { down: 6 } })
    expect((await w.ask('POST', '/host/cancel', {})).body).toMatchObject({ phase: 'here', leftover: true, problem: null })
    expect((await w.ask('POST', '/contacts', { firstName: 'Still', lastName: 'Here' })).status).toBe(200)
    const stranger = await w.visitor()
    await w.company('wrong', { wrong: { down: 0 } })
    expect(await stranger('GET', '/')).toMatchObject({ status: 503, body: expect.stringContaining('locked') })
    // Again, with the same place there.
    expect((await w.begin()).status).toBe(200)
    await w.until('away')
    expect((await w.company('state')).made).toBe(1)

    // Its keys: gone, or others. Locked, nothing readable, and nothing lost once they are right again.
    const { app } = JSON.parse(JSON.stringify({ app: await w.company('state') })), file = path.join(w.dir, 'company/app-1/crm.db'), company = JSON.parse(fs.readFileSync(path.join(w.dir, 'company/company.json'), 'utf8'))
    const secrets = () => { const db = plain(file); try { return db.prepare('select key, value from settings where secret = 1 order by key').all() } finally { db.close() } }, saved = secrets()
    for (const env of [{ CRM_HOST_KEY: '' }, { CRM_HOST_KEY: 'short' }, { CRM_MASTER_KEY: '' }, { CRM_MASTER_KEY: randomBytes(32).toString('base64') }]) {
      await w.company('put', { token: 'good-token', id: company.id, name: company.name, program: company.program, env: { ...company.env, ...env } })
      let res = await stranger('GET', '/api/contacts')
      for (let i = 0; i < 100 && res.status === 502; i++) { await sleep(100); res = await stranger('GET', '/api/contacts') }
      expect(res, JSON.stringify(Object.keys(env))).toMatchObject({ status: 503, body: { code: 'away' } })
      for (const to of ['/', '/api/me', '/api/backups', '/api/in/password']) expect((await stranger('GET', to)).status).toBe(503)
      if (!('CRM_HOST_KEY' in env)) expect((await (await fetch(`${w.address}/api/host/state`, { headers: { authorization: `Bearer ${company.env.CRM_HOST_KEY}` } })).json())).toMatchObject({ phase: 'stuck', note: expect.stringContaining('master key') })
      expect(secrets()).toEqual(saved)
    }
    expect(app).toBeTruthy()
    await w.company('put', { token: 'good-token', id: company.id, name: company.name, program: company.program, env: company.env })
    await sleep(3_000)
    for (let i = 0; i < 200 && (await stranger('GET', '/api/contacts')).status === 502; i++) await sleep(100)
    const owner = await w.visitor(true)
    expect((await owner('GET', '/api/contacts?search=Still')).body.rows).toHaveLength(1)

    // It is being brought back, and the computer dies for good in the middle. Nobody gets in at first, then an owner does and lets it go on.
    await w.ask('POST', '/host/back', {})
    for (let i = 0; i < 4_000 && !(w.note().phase === 'fetching' && w.note().pack!.parts > 0); i++) await sleep(2)
    await w.kill()
    expect((await owner('GET', '/api/contacts')).status).toBe(503)
    await sleep(2_500)
    expect((await stranger('GET', '/api/contacts')).status).toBe(503)
    expect((await owner('GET', '/api/me')).status).toBe(200)
    expect((await stranger('POST', '/api/host/go-on', {})).status).toBe(401)
    expect((await owner('POST', '/api/host/go-on', {})).status).toBe(200)
    expect((await owner('POST', '/api/contacts', { firstName: 'Later' })).status).toBe(200)
    // The computer is there again after all. It leaves the CRM where it is, and when it is asked again it does not go on with the half of an old copy.
    await w.start()
    await w.until('away')
    // First where it is, then why.
    for (let i = 0; i < 50 && !w.note().problem; i++) await sleep(20)
    expect(w.note().problem).toContain('stays there')
    expect((await owner('GET', '/api/contacts?limit=1')).status).toBe(200)
    await w.ask('POST', '/host/back', {})
    await w.until('here')
    expect((await w.ask('GET', '/contacts?search=Later')).body.rows).toHaveLength(1)

    // The last way out: the company is gone, and the owner says so.
    expect((await w.ask('POST', '/host/remove', {})).body.leftover).toBe(false)
    expect((await w.begin()).status).toBe(200)
    await w.until('away')
    expect((await w.ask('POST', '/host/give-up', { confirm: 'no' })).status).toBe(400)
    expect((await w.ask('POST', '/host/give-up', { confirm: 'start here' })).body).toMatchObject({ phase: 'here', leftover: false })
    expect((await w.ask('GET', '/contacts?limit=1')).status).toBe(200)
    expect((await w.company('state')).app).toBeNull()
  }, 300_000)

  it('moves to a domain of its own while people have it open, leads the old address and booking links there, and hands out everything in one file', async () => {
    w = await makeWorld(path.join(dir, 'six'), { people: 60, texts: 6, from: 60_000, big: 2_200_000 })
    await w.start(); await w.lock(); await w.begin(); await w.until('away')
    const owner = await w.visitor(true), own = 'crm.example.com'
    /** Somebody who comes in under that name. The records of the stand-in lead every name to this computer. */
    const under = (name: string, method: string, to: string, cookie = '') => new Promise<{ status: number; location: string | undefined; body: string }>((done, fail) => {
      const req = http.request({ host: '127.0.0.1', port: new URL(w.address).port, path: to, method, headers: { host: name, cookie, 'x-crm': '1' } }, res => { let body = ''; res.on('data', d => { body += d }).on('end', () => done({ status: res.statusCode!, location: res.headers.location, body })) })
      req.on('error', fail).end()
    })
    expect((await under(own, 'GET', '/api/me')).status).toBe(403)
    for (const name of ['nonsense', 'http://', 'a b.com', '-x.com']) expect((await w.ask('POST', '/host/domain', { name })).status, name).toBe(400)
    // A tab is open. It hears of the change by itself.
    const news: string[] = [], tab = await fetch(`${w.address}/api/events`, { headers: { cookie: owner.cookie() } }), reader = tab.body!.pipeThrough(new TextDecoderStream()).getReader()
    void (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) return; news.push(value) } } catch { /* it was closed */ } })()
    const first = await w.ask('POST', '/host/domain', { name: `https://${own.toUpperCase()}/` })
    expect(first.body).toMatchObject({ address: w.address, domain: { name: own, works: false, records: [{ type: 'CNAME', name: 'crm' }] } })
    // Nothing leads there before it works.
    expect((await owner('GET', '/api/host')).body).toMatchObject({ address: w.address, domain: null })
    for (let i = 0; i < 100 && !(await w.ask('GET', '/host')).body.domain.works; i++) await sleep(300)
    expect((await w.ask('GET', '/host')).body).toMatchObject({ address: `https://${own}`, domain: { works: true, problem: null } })
    for (let i = 0; i < 50 && !news.join('').includes('moved'); i++) await sleep(100)
    for (const topic of ['host', 'team', 'calendars', 'moved']) expect(news.join(''), topic).toContain(`"${topic}"`)
    await reader.cancel()
    // Under the new name it is the CRM, and the old one leads there with whatever was asked for.
    expect((await under(own, 'GET', '/api/me')).status).toBe(401)
    const before = new URL(w.address).host
    expect(await under(before, 'GET', '/contacts?x=1')).toMatchObject({ status: 307, location: `https://${own}/contacts?x=1` })
    // Booking links have the same address and end at the page for customers.
    expect(await under(own, 'GET', '/b/intro-call?c=1')).toMatchObject({ status: 307, location: 'https://go.example.workers.dev/b/intro-call?c=1' })
    // This computer never depends on the domain.
    expect((await w.ask('POST', '/host/way-in', {})).body.link).toMatch(`https://${own}/join#`)
    expect((await w.ask('POST', '/host/domain', { name: null })).body).toMatchObject({ address: w.address, domain: null })
    expect(await under(own, 'GET', '/contacts')).toMatchObject({ status: 307, location: `${w.address}/contacts` })
    expect((await owner('GET', '/api/me')).status).toBe(200)

    // Going back to a backup there changes the records and nothing about where it runs.
    const { name } = (await owner('POST', '/api/backups', {})).body
    expect((await owner('POST', '/api/contacts', { firstName: 'Later' })).status).toBe(200)
    expect((await owner('POST', `/api/backups/${name}/restore`, {})).status).toBe(200)
    await sleep(1_500)
    for (let i = 0; i < 100 && (await owner('GET', '/api/contacts?search=Later')).body?.rows?.length !== 0; i++) await sleep(100)
    expect((await owner('GET', '/api/contacts?search=Later')).body.rows, fs.readFileSync(path.join(w.dir, 'company/online.log'), 'utf8').slice(-3000)).toHaveLength(0)
    expect((await w.ask('GET', '/host')).body).toMatchObject({ phase: 'away', problem: null })
    await owner('DELETE', '/api/hold')

    // Everything in one file.
    const got = await owner('GET', '/api/host/copy'), file = path.join(dir, 'copy.homou')
    expect(got.status).toBe(200)
    expect((await (await w.visitor())('GET', '/api/host/copy')).status).toBe(401)
    fs.writeFileSync(file, got.bytes)
    expect((await owner('GET', '/api/host')).body.stored).toMatchObject({ bytes: expect.any(Number), copiedAt: expect.any(Number) })
    expect((await owner('POST', '/api/contacts', { firstName: 'After' })).status).toBe(200)
    const use = (bytes: Buffer, confirm = '') => fetch(`http://localhost:${w.port}/api/host/use-copy?confirm=${confirm}`, { method: 'POST', headers: { 'x-crm': '1' }, body: new Uint8Array(bytes) })
    expect((await use(got.bytes)).status).toBe(400)
    // The company is gone. The owner goes on with the file, and nothing automatic runs before the owner says so.
    expect((await use(got.bytes, 'start%20here')).status).toBe(200)
    await sleep(1_500); await w.until('here')
    expect((await w.ask('GET', '/contacts?search=After')).body.rows).toHaveLength(0)
    expect((await w.ask('GET', '/hold')).body).toMatchObject({ waiting: { messages: 6 } })
    expect((await w.ask('GET', '/team/log')).body.filter((l: { what: string }) => l.what === 'moved')).toMatchObject([{ detail: { to: null, copy: true } }, { detail: { to: 'Cloudflare' } }])
    const large = (await w.ask('GET', '/files')).body.find((f: { name: string }) => f.name === 'large.bin')
    expect(fs.statSync(path.join(w.data, 'files', large.path)).size).toBe(2_200_000)
    // Half a file, one that was changed, and something else altogether change nothing.
    const broken = Buffer.from(got.bytes); broken[broken.length - 1_000_000] ^= 1
    for (const bad of [got.bytes.subarray(0, 60_000), got.bytes.subarray(0, got.bytes.length - 30), broken, Buffer.from('PK something else')]) expect((await use(bad)).status).toBe(400)
    await sleep(500)
    expect((await w.ask('GET', '/contacts?limit=1')).status).toBe(200)
    expect(fs.existsSync(path.join(w.data, 'crm-online.db'))).toBe(false)
  }, 240_000)

  it('moves two workspaces as one, is killed at every step of either, and nothing is lost or sent twice in any', async () => {
    w = await makeWorld(path.join(dir, 'several'), { people: 60, texts: 40, from: 1_000, every: 2_000, big: 3_500_000 }, { env: { PACE: JSON.stringify({ patience: 4_000, first: 200, up: 20_000, again: 4_000 }) } })
    w.hold = 250
    await w.start()
    await w.lock()
    const id = await w.another('Harbor', { people: 40, texts: 40, from: 1_000, every: 2_000, big: 3_500_000 }), files = ['', `workspaces/${id}`].map(at => path.join(w.data, at, 'crm.db'))
    const planned = files.map(file => { const db = plain(file); try { return db.prepare(`select id from messages where body like 'Planned %'`).pluck().all() as string[] } finally { db.close() } })
    const sent = (from: string, all: string[]) => w.arrived.filter(a => a.from === from && all.includes(a.id)).length
    type Note = ReturnType<World['note']>
    const killed: string[] = []
    async function killedAt(what: string, there: (n: Note) => boolean) {
      for (const from = Date.now(); Date.now() - from < 60_000; await sleep(1)) if (there(w.note())) { await w.kill(); await w.start(); killed.push(what); return }
      throw new Error(`Never came to "${what}": ${JSON.stringify(w.note())}\n${fs.readFileSync(w.log, 'utf8').slice(-3_000)}`)
    }
    const eventually = async (what: string, fn: () => unknown) => { for (const from = Date.now(); Date.now() - from < 40_000; await sleep(50)) if (await Promise.resolve(fn()).catch(() => false)) return; throw new Error(`Never: ${what}. ${JSON.stringify(w.note())}\n${fs.readFileSync(w.log, 'utf8').slice(-3_000)}`) }
    const parts = (phase: string, at: 'first' | 'second', n: number) => (note: Note) => note.phase === phase && ((at === 'first' ? note.pack : note.others![id]?.pack)?.parts ?? 0) >= n
    const there = async (workspace: string) => (await (await fetch(`${w.address}/api/host/state`, { headers: { authorization: `Bearer ${JSON.parse(fs.readFileSync(path.join(w.dir, 'company/company.json'), 'utf8')).env.CRM_HOST_KEY}`, 'x-homou-beside': '1', ...(workspace && { 'x-homou-workspace': workspace }) } })).json() as { phase: string }).phase
    const again = async () => { if ((await w.ask('GET', '/host')).body.busy === false) await w.ask('POST', '/host/again', {}) }

    expect(await w.ask('POST', '/host/begin', { host: 'cloudflare' }, id)).toMatchObject({ status: 409, body: { code: 'first_workspace' } })
    expect(await w.ask('POST', '/host/begin', { host: 'vercel' })).toMatchObject({ status: 409 })
    expect((await w.begin()).status).toBe(200)
    await killedAt('making', n => n.phase === 'making')
    await killedAt('copying', n => n.phase === 'copying')
    expect((await w.ask('GET', '/contacts', undefined, id))).toMatchObject({ status: 503, body: { code: 'away' } })
    await killedAt('the first part of the first', parts('copying', 'first', 1))
    await w.company('kill')
    await killedAt('the first part of the second', parts('copying', 'second', 1))
    await w.company('wrong', { wrong: { answer: 1 }, deaf: 'open true' })
    await killedAt('the third part of the second', parts('copying', 'second', 3))
    await eventually('the first is open, and the second does not hear it', async () => await there('') === 'working')
    expect([w.note().phase, await there(id)]).toEqual(['opening', 'ready'])
    await killedAt('between the two', n => n.phase === 'opening')
    expect(await w.ask('POST', '/host/cancel', {})).toMatchObject({ status: 409, body: { code: 'open' } })
    expect([w.note().phase, await there(''), await there(id)]).toEqual(['opening', 'working', 'ready'])
    await w.company('wrong', { deaf: '-' })
    await again()
    await w.until('away')
    expect((await w.company('state')).made).toBe(1)
    const page = await fetch(`http://localhost:${w.port}/w/${id}/contacts?x=1`, { redirect: 'manual' })
    expect([page.status, page.headers.get('location')]).toEqual([307, `${w.address}/w/${id}/contacts?x=1`])

    const olive = await w.visitor(true)
    expect((await olive('GET', '/api/workspaces')).body.map((x: { name: string }) => x.name)).toEqual(['Example Studio', 'Harbor'])
    expect((await olive('GET', `/w/${id}/api/contacts?limit=1`)).body.total).toBe(40)
    expect((await olive('GET', '/w/zzzzzzzz/api/contacts')).status).toBe(404)
    expect((await olive('POST', `/w/${id}/api/contacts`, { firstName: 'Nora' })).status).toBe(200)
    const added = await olive('POST', '/api/workspaces', { name: 'Born online' }), born = added.body.id as string
    expect(added.status, JSON.stringify(added.body)).toBe(200)
    expect((await olive('POST', `/w/${born}/api/contacts`, { firstName: 'Cleo' })).status).toBe(200)
    await w.company('kill')
    await eventually('both send from there', () => planned.every(all => sent('online', all) > 1))

    await w.ask('POST', '/host/back', {})
    await killedAt('fetching', n => n.phase === 'fetching')
    await killedAt('the first part back of the first', parts('fetching', 'first', 1))
    await w.company('wrong', { deaf: 'pause true' })
    await killedAt('the first part back of the second', parts('fetching', 'second', 1))
    await w.company('kill')
    await killedAt('the third part back of the second', parts('fetching', 'second', 3))
    await eventually('the first has given everything, and the second does not hear it', async () => await there('') === 'given' && !(await w.ask('GET', '/host')).body.busy)
    expect([w.note().phase, await there(id), await there(born)]).toEqual(['fetching', 'paused', 'paused'])
    expect((await w.ask('POST', '/host/stay', {})).status).toBe(502)
    expect([await there(''), await there(id)]).toEqual(['given', 'paused'])
    await w.kill(); await w.start()
    await w.company('wrong', { deaf: '-' })
    await again().catch(() => {})
    await killedAt('all of it back', n => n.phase === 'landing' || n.phase === 'here')
    await w.until('here')
    await w.kill(); await w.start()
    await sleep(10_000)
    await eventually('nothing waits', () => files.every(file => { const db = plain(file); try { return !db.prepare(`select 1 from messages where status = 'scheduled'`).get() } finally { db.close() } }))
    for (const file of files) {
      const after = plain(file), result = await counted(w, after)
      expect(result).toMatchObject({ all: 40, twice: 0, lost: [] })
      expect(after.pragma('quick_check', { simple: true })).toBe('ok')
      expect(after.pragma('foreign_key_check')).toEqual([])
      after.close()
    }
    expect(turns(w)).toMatch(/^(home )?online home$/)
    expect((await w.ask('GET', '/contacts?search=Nora', undefined, id)).body.rows).toHaveLength(1)
    expect((await w.ask('GET', '/contacts?search=Cleo', undefined, born)).body.rows).toHaveLength(1)
    const large = (await w.ask('GET', '/files', undefined, id)).body[0]
    expect(fs.statSync(path.join(path.dirname(files[1]), 'files', large.path)).size).toBe(3_500_000)
    for (const at of [id, born]) expect(fs.readdirSync(path.join(w.data, 'workspaces', at)).filter(f => /online|half/.test(f))).toEqual([])
    expect(await there(id)).toBe('given')
    expect((await w.ask('POST', '/host/remove', {})).body).toMatchObject({ leftover: false })
  }, 300_000)

  it('brings a new version up for all of them, or for none when it would do harm in one', async () => {
    const more = 'ALTER TABLE `contacts` ADD `nickname` text;', old = programAt(path.join(dir, 'all-old'), '0.9.0'), next = programAt(path.join(dir, 'all-next'), '2.0.0', { '9998_more': more }), harm = programAt(path.join(dir, 'all-harm'), '3.0.0', { '9998_more': more, '9999_harm': `DELETE FROM contacts WHERE first_name = 'Nora';` })
    w = await makeWorld(path.join(dir, 'all'), { people: 20, texts: 4, from: 60_000, big: 1_200_000 }, { program: old })
    await w.start(); await w.lock()
    const id = await w.another('Harbor', { people: 10, texts: 4, from: 60_000, big: 1_300_000 }), { total } = (await w.ask('GET', '/contacts?limit=1')).body
    await w.begin(); await w.until('away')
    const olive = await w.visitor(true), at = (x: string) => `/w/${x}/api`, version = async () => (await w.ask('GET', '/host')).body.onlineVersion, totals = async (...ids: string[]) => Promise.all(['/api', ...ids.map(at)].map(async to => (await olive('GET', `${to}/contacts?limit=1`)).body.total))
    expect((await olive('POST', `${at(id)}/contacts`, { firstName: 'Nora' })).status).toBe(200)
    const born = (await olive('POST', '/api/workspaces', { name: 'Born online' })).body.id as string
    await olive('POST', `${at(born)}/contacts`, { firstName: 'Cleo' })
    const columns = (x: string) => { const db = plain(path.join(w.dir, 'company/app-1', x && `workspaces/${x}`, 'crm.db')); try { return (db.pragma('table_info(contacts)') as { name: string }[]).map(c => c.name) } finally { db.close() } }
    await w.kill(); w.program = next; await w.start()
    for (let i = 0; i < 400 && w.note().phase !== 'updating'; i++) await sleep(5)
    await w.kill(); await w.start()
    await w.until('away')
    expect([await version(), await totals(id, born)]).toEqual(['2.0.0', [total, 11, 1]])
    for (const x of ['', id, born]) expect(columns(x)).toContain('nickname')
    expect(fs.readdirSync(path.join(w.data, 'workspaces'))).toEqual([id])

    await w.kill(); w.program = harm; await w.start()
    for (let i = 0; i < 1_200 && !(w.note().phase === 'away' && w.note().problem); i++) await sleep(50)
    expect(w.note()).toMatchObject({ phase: 'away', problem: expect.stringMatching(/goes on with the version it has.*(would be lost|would lose)/) })
    expect([await version(), await totals(id, born)]).toEqual(['2.0.0', [total, 11, 1]])

  }, 300_000)

  it('leaves the others at work when one does not answer, and has that one back as soon as it does', async () => {
    const old = programAt(path.join(dir, 'sick-old'), '0.9.0'), next = programAt(path.join(dir, 'sick-next'), '2.0.0')
    w = await makeWorld(path.join(dir, 'sick'), { people: 20 }, { program: old, env: { QUIET: '20000', PACE: JSON.stringify({ patience: 3_000, first: 200, up: 20_000, again: 3_000, beat: 500 }) } })
    await w.start(); await w.lock()
    const sick = await w.another('Harbor', { people: 5 }), well = await w.another('Third', { people: 3 })
    await w.begin(); await w.until('away')
    const olive = await w.visitor(true), key = JSON.parse(fs.readFileSync(path.join(w.dir, 'company/company.json'), 'utf8')).env.CRM_HOST_KEY
    const state = async (x: string) => (await (await fetch(`${w.address}/api/host/state`, { headers: { authorization: `Bearer ${key}`, 'x-homou-beside': '1', ...(x && { 'x-homou-workspace': x }) } })).json()) as { phase: string; since: number; version: string }
    const eventually = async (what: string, fn: () => unknown) => { for (const from = Date.now(); Date.now() - from < 40_000; await sleep(50)) if (await Promise.resolve(fn()).catch(() => false)) return; throw new Error(`Never: ${what}. ${JSON.stringify(w.note())}\n${fs.readFileSync(w.log, 'utf8').slice(-3_000)}`) }
    const wellSince = () => Promise.all(['', well].map(async x => { const { phase, since } = await state(x); return [phase, since] })), before = await wellSince()

    await w.company('wrong', { dead: sick })
    await w.kill(); w.program = next; await w.start()
    await eventually('it says why there is no update', () => /goes on with the version it has\. One of your workspaces at Cloudflare does not answer/.test(w.note().problem ?? ''))
    expect([w.note().phase, (await state('')).version, await wellSince()]).toEqual(['away', '0.9.0', before])

    await w.ask('POST', '/host/back', {})
    await eventually('it says why it does not come home', () => /stays online for now.*One of your workspaces at Cloudflare does not answer/.test(w.note().problem ?? ''))
    expect([w.note().phase, await wellSince()]).toEqual(['away', before])

    await w.company('wrong', { dead: '', deaf: 'pause false' })
    await w.ask('POST', '/host/back', {})
    await eventually('the first has stopped, and the next one does not hear it', async () => w.note().phase === 'fetching' && w.note().problem && !(await w.ask('GET', '/host')).body.busy)
    await w.company('wrong', { dead: sick, deaf: '-' })
    expect(await w.ask('POST', '/host/stay', {})).toMatchObject({ status: 200, body: { phase: 'away' } })
    expect((await Promise.all(['', well].map(state))).map(s => s.phase)).toEqual(['working', 'working'])

    await w.company('wrong', { dead: '', dies: sick })
    await w.ask('POST', '/host/again', {})
    await w.until('away')
    await eventually('the others have the new version', async () => (await Promise.all(['', well].map(state))).every(s => s.version === '2.0.0' && s.phase === 'working'))
    expect((await olive('GET', `/w/${well}/api/contacts?limit=1`)).body.total).toBe(3)
    await w.kill()
    await w.company('wrong', { dead: '' })
    await eventually('it goes on by itself', async () => (await state(sick)).phase === 'working')
    expect([(await state(sick)).version, (await olive('GET', `/w/${sick}/api/contacts?limit=1`)).body.total]).toEqual(['2.0.0', 5])
  }, 300_000)

  it('goes on with one downloaded copy, and the others with the day of the move', async () => {
    w = await makeWorld(path.join(dir, 'day'), { people: 20, texts: 4, from: 60_000, big: 1_200_000 })
    await w.start(); await w.lock()
    const id = await w.another('Harbor', { people: 10, texts: 4, from: 60_000, big: 1_300_000 }), { total } = (await w.ask('GET', '/contacts?limit=1')).body
    await w.begin(); await w.until('away')
    const olive = await w.visitor(true), at = (x: string) => `/w/${x}/api`, count = async (x: string) => (await olive('GET', `${x && `/w/${x}`}/api/contacts?limit=1`)).body.total
    expect((await olive('POST', `${at(id)}/contacts`, { firstName: 'Nora' })).status).toBe(200)
    await olive('POST', '/api/workspaces', { name: 'Born online' })
    const got = await olive('GET', `${at(id)}/host/copy`), use = (bytes: Buffer) => fetch(`http://localhost:${w.port}/api/host/use-copy?confirm=start%20here`, { method: 'POST', headers: { 'x-crm': '1' }, body: new Uint8Array(bytes) })
    await olive('POST', '/api/contacts', { firstName: 'After' })
    const bad = await use(got.bytes.subarray(0, got.bytes.length - 100_000))
    expect([bad.status, w.note().phase, await count(''), await count(id)]).toEqual([400, 'away', total + 1, 11])
    expect((await use(got.bytes)).status).toBe(200)
    await sleep(1_500); await w.until('here')
    for (let i = 0; i < 200 && (await w.ask('GET', '/health', undefined, id)).status !== 200; i++) await sleep(50)
    expect([(await w.ask('GET', '/contacts?limit=1')).body.total, (await w.ask('GET', '/contacts?limit=1', undefined, id)).body.total]).toEqual([total, 11])
    expect((await w.ask('GET', '/workspaces')).body.map((x: { name: string }) => x.name)).toEqual(['Example Studio', 'Harbor'])
    expect(fs.readdirSync(path.join(w.data, 'workspaces'))).toEqual([id])
    for (const x of ['', id]) expect((await w.ask('GET', '/hold', undefined, x)).body, x).toMatchObject({ waiting: { messages: 4 } })
    expect((await w.company('state')).app).toBeNull()
    expect((await w.ask('GET', '/backups', undefined, id)).body.length).toBeGreaterThan(0)

    const inside = (x: string, bytes: Buffer) => fetch(`http://localhost:${w.port}/w/${x}/api/host/use-copy`, { method: 'POST', headers: { 'x-crm': '1' }, body: new Uint8Array(bytes) }), was = (await w.ask('GET', '/health', undefined, id)).body.since
    const wrong = Buffer.from(got.bytes); wrong.write('zzzzzzzz', wrong.indexOf(id))
    expect(await (await inside(id, wrong)).json()).toMatchObject({ code: 'other_workspace' })
    await w.ask('POST', '/contacts', { firstName: 'Later' }, id)
    expect((await inside(id, got.bytes)).status).toBe(200)
    for (let i = 0; i < 400 && [was, undefined].includes((await w.ask('GET', '/health', undefined, id)).body.since); i++) await sleep(50)
    expect([(await w.ask('GET', '/contacts?limit=1')).body.total, (await w.ask('GET', '/contacts?limit=1', undefined, id)).body.total]).toEqual([total, 11])
    expect((await w.ask('GET', '/host', undefined, id)).body).toMatchObject({ phase: 'here', problem: null })
  }, 300_000)

  it('leaves Bluebox at home with the workspace it belongs to, and gives it to no other one', async () => {
    w = await makeWorld(path.join(dir, 'bluebox'), { people: 20 })
    await w.start(); await w.lock()
    const harbor = await w.another('Harbor', { people: 1 }), quiet = await w.another('Quiet', { people: 1 }), url = 'http://127.0.0.1:1', file = (id: string) => path.join(w.data, id && `workspaces/${id}`, 'crm.db')
    const waits = (sid: string, phone: string, text: string) => ({ [sid]: { phone, contactId: null, practice: false, by: null, at: Date.now(), turns: [{ speaker: 'TurnAgent', text, timestamp: '2026-06-10T17:00:00Z' }] } })
    const own: Record<string, Record<string, unknown>> = {
      '': { bluebox: { url, mode: 'MacContinuity', voice: 'first-voice' }, bluebox_calls: waits('call-first', '+14155550123', 'Words of the first one') },
      [harbor]: { bluebox: { url, mode: 'Rehearsal', voice: 'harbor-voice' }, bluebox_calls: waits('call-harbor', '+14155550124', 'Words of Harbor') },
      [quiet]: {},
    }
    const has = (id: string) => { const db = plain(file(id)); try { return Object.fromEntries((db.prepare(`select key, value from settings where key glob 'bluebox*'`).all() as { key: string; value: string }[]).map(r => [r.key, JSON.parse(r.value)])) } finally { db.close() } }
    for (const [id, rows] of Object.entries(own)) { const db = new Database(file(id)); for (const [key, value] of Object.entries(rows)) db.prepare('insert or replace into settings (key, value, secret, updated_at) values (?, ?, 0, 1)').run(key, JSON.stringify(value)); db.close() }
    await w.begin(); await w.until('away')
    const born = (await (await w.visitor(true))('POST', '/api/workspaces', { name: 'Born online' })).body.id as string
    await w.ask('POST', '/host/back', {}); await w.until('here')
    for (const [id, rows] of Object.entries({ ...own, [born]: {} })) expect(has(id), id).toEqual(rows)
  }, 180_000)

  it('is called off for all of them, and given up for all of them when only the key still works', async () => {
    w = await makeWorld(path.join(dir, 'off'), { people: 20, texts: 3, from: 90_000, big: 1_000_000 })
    await w.start(); await w.lock()
    const id = await w.another('Harbor', { people: 6, texts: 3, from: 90_000, big: 6_000_000 }), opens = async () => { for (let i = 0; i < 400 && (await w.ask('GET', '/health', undefined, id)).status !== 200; i++) await sleep(50) }
    const there = async (workspace: string) => (await (await fetch(`${w.address}/api/host/state`, { headers: { authorization: `Bearer ${JSON.parse(fs.readFileSync(path.join(w.dir, 'company/company.json'), 'utf8')).env.CRM_HOST_KEY}`, ...(workspace && { 'x-homou-workspace': workspace }) } })).json() as { phase: string }).phase
    await w.begin()
    for (let n = w.note(); !n.others?.[id]?.pack?.parts; n = w.note()) await sleep(2)
    expect((await w.ask('POST', '/host/cancel', {})).body).toMatchObject({ phase: 'here', leftover: true, problem: null })
    await opens()
    expect((await w.ask('POST', '/contacts', { firstName: 'Still here' }, id)).status).toBe(200)
    expect([await there(''), await there(id)]).toEqual(['empty', 'empty'])

    expect((await w.begin()).status).toBe(200)
    await w.until('away')
    const olive = await w.visitor(true)
    await olive('POST', `/w/${id}/api/contacts`, { firstName: 'Only online' })
    const born = (await olive('POST', '/api/workspaces', { name: 'Born online' })).body.id as string
    await w.company('token', { token: 'new-token' })
    expect((await w.ask('POST', '/host/give-up', { confirm: 'start here' })).body).toMatchObject({ phase: 'here', leftover: true })
    await opens()
    expect([await there(''), await there(id), await there(born)]).toEqual(['given', 'given', 'given'])
    expect((await w.ask('GET', '/contacts?limit=1', undefined, id)).body.total).toBe(7)
    for (const x of ['', id]) expect((await w.ask('GET', '/hold', undefined, x)).body, x).toMatchObject({ waiting: { messages: 3 } })
    expect((await w.ask('GET', '/workspaces')).body.map((x: { name: string }) => x.name)).toEqual(['Example Studio', 'Harbor'])
  }, 200_000)

  it('asks for Supabase before Vercel, keeps that token at home, and says where the data is', async () => {
    const fake = await new FakeSupabase().start(), project = await fake.addProject('Example')
    try {
      w = await makeWorld(path.join(dir, 'seven'), { people: 20, texts: 0 }, { env: { SUPABASE: fake.url } })
      await w.start(); await w.lock()
      const card = async () => (await w.ask('GET', '/connections/cards')).body.find((c: { key: string }) => c.key === 'vercel')
      expect((await w.ask('POST', '/host/vercel', { token: 'good-token' }))).toMatchObject({ status: 409, body: { error: expect.stringContaining('Supabase') } })
      expect((await w.ask('POST', '/host/begin', { host: 'vercel' })).body.code).toBe('not_connected')
      expect((await w.ask('POST', '/supabase/connect', { token: fake.addToken(), ref: project.ref })).status).toBe(200)
      expect((await w.ask('POST', '/host/vercel', { token: 'wrong' })).status).toBe(400)
      expect((await w.ask('POST', '/host/vercel', { token: 'good-token' })).body.connected.vercel).toEqual({ account: 'Example Studio' })
      expect(await card()).toMatchObject({ state: 'on', problem: null, detail: expect.stringContaining('still runs on this computer') })
      for (let i = 0; i < 300 && (await w.ask('GET', '/supabase/status')).body.phase !== 'live'; i++) await sleep(100)
      expect((await w.ask('POST', '/host/begin', { host: 'vercel' })).status).toBe(200)
      await w.until('away')
      const owner = await w.visitor(true)
      expect((await owner('GET', '/api/host')).body).toMatchObject({ host: { key: 'vercel' }, connected: {} })
      // Its database is that project, so it cannot be let go of.
      expect((await owner('POST', '/api/supabase/disconnect', {}))).toMatchObject({ status: 409, body: { code: 'in_use' } })
      expect((await owner('GET', '/api/connections/cards')).body.find((c: { key: string }) => c.key === 'vercel')).toMatchObject({ state: 'on', detail: expect.stringContaining('Your CRM runs here') })
      const there = fs.readdirSync(path.join(w.dir, 'company/app-1')).filter(f => f.startsWith('crm.db')).map(f => fs.readFileSync(path.join(w.dir, 'company/app-1', f), 'latin1')).join('')
      expect(there).not.toContain('good-token')
      expect(there).not.toContain('"vercel":{')
      await w.ask('POST', '/host/back', {}); await w.until('here')
      expect(await card()).toMatchObject({ state: 'on' })
      expect((await w.ask('DELETE', '/host/vercel')).body.connected).not.toHaveProperty('vercel')
    } finally { await fake.stop() }
  }, 240_000)
})
