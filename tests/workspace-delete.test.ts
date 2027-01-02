import { execFile, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import Database from 'better-sqlite3'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { LeavingView, WorkspaceView } from '../shared/workspaces.ts'
import { freePort } from './host-world.ts'

const ROOT = path.resolve(import.meta.dirname, '..'), dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crm-delete-'))), data = path.join(dir, 'data'), home = path.join(dir, 'home')
let port = 0, server: ChildProcess, said = ''
const at = (id: string) => `http://localhost:${port}${id && `/w/${id}`}`, folder = (id: string) => path.join(data, id && `workspaces/${id}`), others = () => fs.readdirSync(path.join(data, 'workspaces')).sort()
async function start() {
  said = ''
  const mine = server = spawn(process.execPath, ['server/index.ts'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HOME: home, USERPROFILE: home, VITEST: '', CRM_APP: '1', CRM_DB_MEMORY: '', CRM_DATA_DIR: data, CRM_PORT: String(port), CRM_TEAM_PORT: String(port + 2) } })
  await new Promise<void>((done, fail) => { mine.stdout!.on('data', d => { said += d; if (/is running/.test(said)) done() }); mine.stderr!.on('data', d => { said += d }); mine.once('exit', () => fail(new Error(said))) })
}
const ended = () => new Promise(done => { if (server.exitCode !== null || server.signalCode !== null) done(server.exitCode); else server.once('exit', done) })
const stop = async () => { server.kill('SIGTERM'); return ended() }
const ask = async (id: string, method: string, address: string, body?: unknown) => { const res = await fetch(`${at(id)}/api${address}`, { method, headers: { 'x-crm': '1', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: res.status, body: await res.json() as any } }
const list = async (id = '') => ((await ask(id, 'GET', '/workspaces')).body as WorkspaceView[]).map(w => w.name), names = async (id: string) => ((await ask(id, 'POST', '/contacts/query', {})).body.rows as { firstName: string }[]).map(c => c.firstName).sort()
const leaving = async (id: string) => (await ask(id, 'GET', '/workspaces/leaving')).body as LeavingView, remove = (id: string, confirm: string, more = {}) => ask(id, 'POST', '/workspaces/delete', { confirm, ...more })
const setting = (id: string, key: string) => { const db = new Database(path.join(folder(id), 'crm.db')); try { return JSON.parse(db.prepare('select value from settings where key = ?').pluck().get(key) as string ?? 'null') } finally { db.close() } }
const make = async (name: string, person: string) => { const { body } = await ask('', 'POST', '/workspaces', { name }); expect((await ask(body.id, 'POST', '/contacts', { firstName: person })).status).toBe(200); return body.id as string }

const copyOf = async (at: string, id: string, file: string) => {
  const program = `const { copyStream } = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'server/host/copy.ts')).href)}); (await import('node:fs')).writeFileSync(${JSON.stringify(file)}, Buffer.from(await new Response(copyStream().body).arrayBuffer())); process.exit(0)`
  await promisify(execFile)(process.execPath, ['--input-type=module', '-e', program], { cwd: ROOT, env: { ...process.env, VITEST: '', CRM_DB_MEMORY: '', CRM_WORKSPACE: id, CRM_DATA_DIR: path.join(at, id && `workspaces/${id}`), CRM_MASTER_KEY: fs.readFileSync(path.join(at, '.key')).toString('base64') } })
}
const useCopy = async (file: string) => { const res = await fetch(`${at('')}/api/host/use-copy`, { method: 'POST', headers: { 'x-crm': '1' }, body: fs.readFileSync(file) }); return { status: res.status, body: await res.json() as any } }
beforeAll(async () => { fs.mkdirSync(home); port = await freePort(); await start() }, 60_000)
afterAll(async () => { if (server.exitCode === null && server.signalCode === null) await stop(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) })

describe('deleting a workspace', { timeout: 90_000 }, () => {
  let cafe = '', third = '', last = ''
  it('is refused for the only one', async () => {
    await ask('', 'PATCH', '/account', { businessName: 'Northwind', ownerName: 'Robin Park' })
    await ask('', 'POST', '/contacts', { firstName: 'Ava' })
    expect(await leaving('')).toMatchObject({ name: 'Northwind', only: true, stop: null, takesOver: null })
    expect(await remove('', 'Northwind')).toMatchObject({ status: 409, body: { code: 'only_one' } })
    expect(await names('')).toEqual(['Ava'])
  })
  it('wants its name, and changes nothing without it', async () => {
    cafe = await make('Harbor Cafe', 'Ben')
    await new Promise(done => setTimeout(done, 5))
    third = await make('Third', 'Cleo')
    for (const wrong of ['', 'Harbor', 'Northwind']) expect((await remove(cafe, wrong)).status).toBe(400)
    expect(await list()).toEqual(['Northwind', 'Harbor Cafe', 'Third'])
    expect(await leaving(cafe)).toMatchObject({ name: 'Harbor Cafe', only: false, stop: null, takesOver: null })
  })
  it('takes all of it away, and nothing of the others', async () => {
    await ask(cafe, 'POST', '/backups', {})
    await ask(cafe, 'POST', '/accounts', { id: `account-${cafe}-one`, name: 'LinkedIn', url: 'https://www.linkedin.com' })
    expect(await remove(cafe, ' harbor cafe ')).toEqual({ status: 200, body: { startsAgain: null, heir: null } })
    expect(await list()).toEqual(['Northwind', 'Third'])
    expect((await ask(cafe, 'GET', '/me')).status).toBe(404)
    await expect.poll(others, { timeout: 30_000 }).toEqual([third])
    expect([await names(''), await names(third), await list(third)]).toEqual([['Ava'], ['Cleo'], ['Northwind', 'Third']])
    expect(setting('', 'accounts_gone')).toEqual([`account-${cafe}-one`])
  })
  it('remembers that after going back to a backup from before, and forgets what an old backup says is deleted', async () => {
    const was = (await ask('', 'GET', '/backups')).body[0].name
    expect((await ask('', 'POST', `/backups/${was}/restore`)).status).toBe(200)
    await ended()
    await start()
    expect(setting('', `workspace_gone:${cafe}`)).toEqual(expect.any(Number))
    await expect.poll(async () => (await list()).length, { timeout: 30_000 }).toBe(2)
    expect(await list()).toContain('Third')
    const put = (sql: string) => { const db = new Database(path.join(folder(''), 'crm.db')); try { db.exec(sql) } finally { db.close() } }
    put(`insert into settings (key, value, secret, updated_at) values ('workspace_gone:${third}', '1', 0, 1)`)
    const { name } = (await ask('', 'POST', '/backups', {})).body
    put(`delete from settings where key = 'workspace_gone:${third}'`)
    expect((await ask('', 'POST', `/backups/${name}/restore`)).status).toBe(200)
    await ended()
    await start()
    expect([setting('', `workspace_gone:${third}`), await names(third)]).toEqual([null, ['Cleo']])
  })
  it('of the first one gives its place to another, and nothing of the first stays', async () => {
    await ask('', 'PATCH', '/account', { businessName: 'Northwind' })
    last = await make('Last', 'Dora')
    fs.writeFileSync(path.join(data, 'mine.txt'), 'not of the CRM')
    await fetch(`${at('')}/api/files?name=first.txt`, { method: 'POST', headers: { 'x-crm': '1' }, body: 'of the first' })
    const film = (await (await fetch(`${at(third)}/api/files?name=third.txt`, { method: 'POST', headers: { 'x-crm': '1' }, body: 'of the third' })).json() as { id: string }).id
    const key = fs.readFileSync(path.join(data, '.key'), 'base64')
    await copyOf(data, '', path.join(dir, 'first.homou'))
    await copyOf(data, third, path.join(dir, 'third.homou'))
    expect(await leaving('')).toMatchObject({ only: false, stop: null, takesOver: 'Third' })
    expect((await remove('', (await leaving('')).name)).body).toEqual({ startsAgain: true, heir: third })
    expect(await ended()).toBe(0)
    await start()
    await expect.poll(() => list(), { timeout: 30_000 }).toEqual(['Third', 'Last'])
    expect([await names(''), others()]).toEqual([['Cleo'], [last]])
    expect(await (await fetch(`${at('')}/api/files/${film}/content`)).text()).toBe('of the third')
    expect(fs.readdirSync(path.join(data, 'files'))).toHaveLength(1)
    expect([fs.readFileSync(path.join(data, '.key'), 'base64') === key, fs.readFileSync(path.join(data, 'mine.txt'), 'utf8')]).toEqual([true, 'not of the CRM'])
    expect([setting('', 'workspace_was'), setting('', `workspace_gone:${cafe}`)]).toEqual([third, expect.any(Number)])
    expect(setting('', `workspace_gone:${third}`)).toBe('moved')
    expect(await ask(third, 'GET', '/me')).toMatchObject({ status: 503, body: { code: 'away' } })
    expect((await fetch(at('') + `/api/google/callback?state=${third}.x`, { redirect: 'manual' })).status).toBe(404)
    for (const [from, to] of [['/contacts?x=1', '/contacts?x=1'], ['//evil.example/x', '/evil.example/x']]) { const old = await fetch(`${at(third)}${from}`, { redirect: 'manual', headers: { accept: 'text/html' } }); expect([old.status, old.headers.get('location')]).toEqual([307, to]) }
    expect(await names(last)).toEqual(['Dora'])
  })
  it('goes on working for the one that took its place', async () => {
    const next = await make('Next', 'Eve')
    expect(await list()).toEqual(expect.arrayContaining(['Third', 'Last', 'Next']))
    for (const [id, name] of [[next, 'Next'], [last, 'Last']]) expect((await remove(id, name)).status).toBe(200)
    await expect.poll(others, { timeout: 30_000 }).toEqual([])
    expect(await remove('', 'Third')).toMatchObject({ status: 409, body: { code: 'only_one' } })
    expect(await names('')).toEqual(['Cleo'])
  })
  it('lets a downloaded copy only take the place of the workspace it is from, and a new computer takes any', async () => {
    expect(await useCopy(path.join(dir, 'first.homou'))).toMatchObject({ status: 409, body: { code: 'other_workspace' } })
    expect(await names('')).toEqual(['Cleo'])
    await ask('', 'POST', '/contacts', { firstName: 'Later' })
    expect((await useCopy(path.join(dir, 'third.homou'))).status).toBe(200)
    await ended()
    await start()
    expect([await names(''), setting('', 'workspace_was'), others()]).toEqual([['Cleo'], third, []])
    await copyOf(data, '', path.join(dir, 'now.homou'))
    await stop()
    fs.renameSync(data, `${data}-old`)
    await start()
    expect((await useCopy(path.join(dir, 'now.homou'))).status).toBe(200)
    await ended()
    await start()
    expect([await names(''), setting('', 'workspace_was')]).toEqual([['Cleo'], third])
    await stop()
    fs.rmSync(data, { recursive: true })
    fs.renameSync(`${data}-old`, data)
    await start()
  })
  it('of the first one takes nothing down when no other one can take its place', async () => {
    const broken = await make('Broken', 'Gil')
    await stop()
    fs.writeFileSync(path.join(folder(broken), 'crm.db'), 'this is not a database, whatever its name says. '.repeat(100))
    await start()
    await expect.poll(async () => (await leaving('')).stop?.text, { timeout: 30_000 }).toContain('None of your other workspaces answers')
    expect(await remove('', 'Third')).toMatchObject({ status: 503, body: { code: 'workspace_away' } })
    await stop()
    fs.rmSync(folder(broken), { recursive: true })
    await start()
  })
  it('of the first one waits while hosting still belongs to it', async () => {
    await make('Other', 'Finn')
    await stop()
    const file = path.join(data, 'online.json')
    fs.writeFileSync(file, JSON.stringify({ phase: 'here', host: 'cloudflare', secret: 'sealed', others: {} }))
    await start()
    expect((await leaving('')).stop).toMatchObject({ text: expect.stringContaining('Cloudflare'), link: '/settings/connections#online' })
    expect(await remove('', 'Third')).toMatchObject({ status: 409, body: { code: 'in_use' } })
    expect(await names('')).toEqual(['Cleo'])
  })
})

describe('the move into the place of the first one', () => {
  it('ends the same wherever it is cut off', { timeout: 60_000 }, async () => {
    const at = path.join(dir, 'cut'), program = `
      import fs from 'node:fs'
      import path from 'node:path'
      const at = process.env.CRM_DATA_DIR, X = 'abcd1234', url = ${JSON.stringify(pathToFileURL(path.join(ROOT, 'server/host/work.ts')).href)}
      const write = (name, text) => { const to = path.join(at, name); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, text) }
      const all = () => fs.readdirSync(at, { recursive: true }).map(String).filter(f => fs.statSync(path.join(at, f)).isFile()).sort().map(f => f.replaceAll(path.sep, '/') + '=' + (f === 'online.json' ? '' : fs.readFileSync(path.join(at, f), 'utf8')))
      const real = { rmSync: fs.rmSync, renameSync: fs.renameSync }, results = []
      for (let cut = 1; cut < 100; cut++) {
        real.rmSync(at, { recursive: true, force: true })
        for (const name of ['crm.db', 'crm.db-wal', 'crm-next.db', 'files/a', 'files/same', 'files-removed/a', 'backups/a', 'backups/updates/a', 'supabase-update.db.after', 'ai-models.json']) write(name, 'first')
        for (const name of ['crm.db', 'files/b', 'files/same', 'backups/b', 'sign-in-again.html']) write('workspaces/' + X + '/' + name, 'heir')
        write('workspaces/zzzz9999/crm.db', 'other'); write('.key', 'key'); write('mine.txt', 'mine'); write('online.json', JSON.stringify({ phase: 'here', heir: { id: X, moves: false } }))
        let left = cut, whole = true
        for (const name of ['rmSync', 'renameSync']) fs[name] = (...args) => { if (!--left) throw new Error('cut'); return real[name](...args) }
        try { (await import(url + '?a' + cut)).land() } catch (err) { if (err.message !== 'cut') throw err; whole = false }
        Object.assign(fs, real)
        ;(await import(url + '?b' + cut)).land()
        results.push(JSON.stringify(all()))
        if (whole) break
      }
      console.log(JSON.stringify({ cuts: results.length, ends: [...new Set(results)].map(r => JSON.parse(r)) }))`
    fs.mkdirSync(at)
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', program.replace('import fs from', 'import { createRequire } from "node:module"; const fs = createRequire(import.meta.url)("node:fs"); //')], { cwd: ROOT, env: { ...process.env, CRM_DATA_DIR: at } }), { cuts, ends } = JSON.parse(stdout.trim().split('\n').at(-1)!)
    expect(cuts).toBeGreaterThan(15)
    expect(ends).toEqual([['.key=key', 'backups/b=heir', 'crm.db=heir', 'files/b=heir', 'files/same=heir', 'mine.txt=mine', 'online.json=', 'sign-in-again.html=heir', 'workspaces/zzzz9999/crm.db=other']])
  })
  it('deletes nothing when the one that should move in is not there', async () => {
    const at = path.join(dir, 'missing')
    fs.mkdirSync(at)
    fs.writeFileSync(path.join(at, 'crm.db'), 'first')
    fs.writeFileSync(path.join(at, 'online.json'), JSON.stringify({ phase: 'here', heir: { id: 'abcd1234', moves: false } }))
    await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `(await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'server/host/work.ts')).href)})).land()`], { cwd: ROOT, env: { ...process.env, CRM_DATA_DIR: at } })
    expect([fs.readFileSync(path.join(at, 'crm.db'), 'utf8'), JSON.parse(fs.readFileSync(path.join(at, 'online.json'), 'utf8')).heir]).toEqual(['first', undefined])
  })
})
