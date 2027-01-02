import { Hono, type Context } from 'hono'
import { beforeAll, describe, expect, it } from 'vitest'
import { app } from '../server/app.ts'
import { sqlite } from '../server/db/index.ts'
import { can, may, ruleFor, ruleOf, RULES } from '../server/lib/rights.ts'
import { LOOKING_RIGHTS, MEMBER_RIGHTS, RIGHTS, type Right } from '../shared/team.ts'

type Person = Parameters<typeof may>[0]
const person = (role: Person['role'], rights: Person['rights'] = {}, more: Partial<Person> = {}): Person => ({ id: role === 'owner' ? 'owner' : `some-${role}`, role, status: 'active', rights, ...more })
const owner = person('owner'), admin = person('admin'), member = person('member'), all = Object.keys(RIGHTS) as Right[]

const routes = [...new Set(app.routes.filter(r => r.method !== 'ALL' && r.path.startsWith('/api/') && !r.path.startsWith('/api/inside/')).map(r => `${r.method} ${r.path.slice(4)}`))]

// ---- The same once more: slow, one piece of the address after the other ----

const pieces = (path: string) => path.split('/').slice(1)
const samePiece = (a: string, b: string) => (a.startsWith(':') ? b.startsWith(':') : a === b)
function lineFits(line: string, route: string) {
  const below = line.endsWith('/*'), andBelow = !below && line.endsWith('*'), a = pieces(below ? line.slice(0, -2) : andBelow ? line.slice(0, -1) : line), b = pieces(route)
  if (b.length < a.length || !a.every((p, i) => samePiece(p, b[i]))) return false
  return below ? b.length > a.length : andBelow || b.length === a.length
}
const slowRule = (route: string) => { const [method, path] = route.split(' '); for (const r of RULES) if ((r.method === '*' || r.method === method) && lineFits(r.path, path)) return r; return null }
/** The first route that was written down for this address, as Hono does it. */
function slowRoute(method: string, address: string): string | null {
  const got = pieces(decodeURI(address.split('?')[0].replace(/%25/g, '%2525'))), verb = method === 'HEAD' ? 'GET' : method
  return routes.find(r => { const [m, path] = r.split(' '), below = path.endsWith('/*'), want = pieces(below ? path.slice(0, -2) : path); return m === verb && (below ? want.length <= got.length : want.length === got.length) && want.every((p, i) => (p.startsWith(':') ? got[i] !== '' : p === got[i])) }) ?? null
}

/** The real routes, with somebody in front who only looks. */
let ask: (c: Context) => unknown = () => null
const probe = new Hono()
probe.use('/api/*', async c => { const said = ask(c); return c.body(null, 204, { 'x-said': encodeURIComponent(JSON.stringify(said ?? null)) }) })
probe.route('/', app)
const said = async (method: string, address: string) => JSON.parse(decodeURIComponent((await probe.request(`http://localhost:4747/api${address}`, { method })).headers.get('x-said')!))

const seeded = (seed: number) => { const next = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32 }; return (n: number) => Math.floor(next() * n) }

describe('the list', () => {
  it('has a line for every route', () => {
    expect(routes.filter(r => !ruleOf(...(r.split(' ') as [string, string]))), 'Write down who may do this, in server/lib/rights.ts').toEqual([])
  })
  it('has none for the line between workspaces, which only the program itself can use', async () => {
    const inside = app.routes.filter(r => r.method === 'POST' && r.path.startsWith('/api/inside/'))
    expect(inside.length).toBeGreaterThan(8)
    for (const door of ['home', 'team']) for (const r of inside) for (const pass of [undefined, 'x'.repeat(43)]) {
      const res = await app.request(`http://localhost:${door === 'home' ? 4747 : 4749}${r.path}`, { method: 'POST', headers: { host: `localhost:${door === 'home' ? 4747 : 4749}`, 'x-crm': '1', ...(pass && { 'x-homou-inside': pass }) } }, { door })
      expect([res.status, await res.json()], r.path).toEqual([404, { error: 'Not found', code: 'not_found' }])
    }
  })
  it('has no line that fits nothing', () => {
    const used = new Set(routes.map(slowRule))
    expect(RULES.filter(r => !used.has(r)).map(r => `${r.method} ${r.path}`)).toEqual([])
  })
  it('only names rights and marks there are', () => {
    for (const r of RULES) {
      for (const right of r.rights) expect(['open', 'any', 'own', 'ours', 'home', 'owner', 'admin', ...all], `${r.method} ${r.path}`).toContain(right)
      expect([undefined, 'look', 'asks', 'raw', 'prove'], `${r.method} ${r.path}`).toContain(r.mark)
      // Only a POST can be mistaken for a change, or be one.
      if (r.mark && r.mark !== 'prove') expect(r.method, r.path).toBe('POST')
    }
  })
  it('opens four things without signing in', () => {
    expect(RULES.filter(r => r.rights.includes('open')).map(r => `${r.method} ${r.path} ${r.rights}`)).toEqual(['* /health open', '* /in/* open', 'GET /google/callback open', 'GET /google/go open'])
  })
  it('ends an address where a word ends', () => {
    expect(ruleOf('GET', '/me')!.path).toBe('/me*')
    expect(ruleOf('GET', '/me/devices')!.path).toBe('/me*')
    expect(ruleOf('POST', '/messages')!.path).toBe('/messages*')
    expect(ruleOf('POST', '/messages/fill')).toMatchObject({ path: '/messages/fill', mark: 'look' })
    expect(ruleOf('POST', '/teams')).toBeNull()
    expect(ruleOf('GET', '/account')!.rights).toEqual(['any'])
    expect(ruleOf('POST', '/account/sample')!.rights).toEqual(['owner'])
    // Only what is below, and there is no such address by itself.
    expect(ruleOf('DELETE', '/account')).toBeNull()
    expect(ruleOf('GET', '/reports')).toBeNull()
    for (const nothing of ['', '/', '/unknown', '/account-x', '/health/more']) expect(ruleOf('GET', nothing), nothing).toBeNull()
  })
})

describe('requests', () => {
  it('finds the line of the route that will answer, for random addresses', async () => {
    ask = c => { const r = ruleFor(c); return r && RULES.indexOf(r) }
    const dice = seeded(3), words = [...new Set(routes.flatMap(r => pieces(r.split(' ')[1])).filter(p => !p.startsWith(':')))]
    const id = () => [() => 'b1946ac9-2492-4d23-ab8f-0123456789ab', () => words[dice(words.length)], () => 'a%2Fb', () => 'main%2Fen.usa%23holiday%40group.v.calendar.google.com', () => '%2E%2E', () => 'x%2561'][dice(6)]()
    const odd = [(a: string) => a, (a: string) => `${a}/`, (a: string) => `/${a}`, (a: string) => a.replace(/\/(?=[^/]*$)/, '//'), (a: string) => a.toUpperCase(), (a: string) => `${a}?x=/contacts`, (a: string) => a.replace(/[a-z]/, ch => `%${ch.charCodeAt(0).toString(16)}`)]
    const wrong: string[] = []
    let found = 0
    for (const route of routes) for (let n = 0; n < 8; n++) {
      const [method, path] = route.split(' '), plain = path.replace(/:\w+/g, id), address = odd[n ? dice(odd.length) : 0](plain), verb = method === 'GET' && dice(2) ? 'HEAD' : dice(12) ? method : ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'][dice(5)]
      const real = slowRoute(verb, new URL(`http://localhost/api${address}`).pathname.slice(4)), want = real ? slowRule(real) : null, got = await said(verb, address)
      if (got !== null) found++
      if (got !== (want ? RULES.indexOf(want) : null)) wrong.push(`${verb} ${address}: ${got === null ? 'none' : RULES[got].path} instead of ${want?.path}`)
    }
    expect(wrong).toEqual([])
    expect(found).toBeGreaterThan(routes.length * 3)
  }, 60_000)

  it('lets a person do what their role and rights say, and nothing else', async () => {
    const dice = seeded(8), wrong: string[] = [], pick = <T>(list: readonly T[]) => list[dice(list.length)]
    const people = [owner, admin, member, ...Array.from({ length: 40 }, () => person(pick(['owner', 'admin', 'member', 'member', 'member'] as const), Object.fromEntries([...all, 'owner', 'admin', 'open', 'own', 'home'].filter(() => dice(2)).map(r => [r, !dice(2)])), { status: pick(['active', 'active', 'active', 'invited', 'paused', 'leaving', 'left'] as const) }))]
    /** Everything somebody has, written out. */
    const has = (p: Person, way: 'home' | 'team') => new Set<string>(p.status !== 'active' ? [] : ['any', 'open', ...(way === 'home' ? ['home'] : []), ...(p.role === 'member' ? all.filter(r => { const on = (x: Right) => (x in p.rights ? p.rights[x] : MEMBER_RIGHTS.includes(x)); return on(r) && (on('write') || LOOKING_RIGHTS.includes(r)) }) : ['admin', 'ours', ...all]), ...(p.role === 'owner' ? ['owner'] : [])])
    for (const route of routes) {
      const [method, path] = route.split(' '), rule = slowRule(route)!
      for (const way of ['home', 'team'] as const) {
        ask = c => people.map(p => may(p, ruleFor(c)!, way, c))
        const got = (await said(method, path.replace(/:\w+/g, 'nobody-has-this'))) as boolean[]
        people.forEach((p, i) => { const mine = has(p, way); if (got[i] !== rule.rights.some(r => mine.has(r))) wrong.push(`${route} for ${p.role} ${p.status} ${JSON.stringify(p.rights)} ${way}: ${got[i]}`) })
      }
    }
    expect(wrong).toEqual([])
  }, 60_000)

  it.each([
    ['POST /workspaces', 'owner'], ['POST /workspaces/delete', 'owner'], ['GET /workspaces/leaving', 'owner'], ['GET /workspaces', 'member'], ['POST /supabase/connect', 'owner'], ['POST /backups', 'owner'], ['POST /backups/x/restore', 'owner'], ['POST /phone/buy', 'owner'], ['POST /phone/lines/x/give-back', 'owner'], ['POST /phone/registration/send', 'owner'], ['POST /ai/connect', 'owner'], ['POST /account/practice', 'owner'], ['POST /google/app', 'owner'], ['POST /cloud/connect', 'owner'], ['POST /knowledge/github/connect', 'owner'], ['GET /supabase/sql', 'owner'],
    ['PATCH /account', 'admin'], ['PATCH /phone/lines/x', 'admin'], ['PATCH /mailboxes', 'admin'], ['DELETE /mailboxes/x', 'admin'],
    ['POST /contacts/delete', 'admin'], ['DELETE /companies/x', 'admin'], ['POST /conversations/x/not-a-contact', 'admin'], ['POST /contacts/import', 'admin'], ['POST /contacts/message', 'admin'], ['POST /workflows', 'admin'], ['POST /ai/agents/x/run', 'admin'], ['PATCH /pipelines/x', 'admin'], ['PATCH /calendars/rules', 'admin'], ['GET /leads/files', 'admin'],
    ['GET /contacts', 'member'], ['PATCH /contacts/x', 'member'], ['POST /messages', 'member'], ['PATCH /conversations/x', 'member'], ['DELETE /conversations/x/not-a-contact', 'member'], ['POST /phone/dial', 'member'], ['POST /ai/chat', 'member'], ['GET /reports/overview', 'member'], ['GET /pipelines', 'member'], ['POST /tags', 'member'],
  ])('%s: from %s on', async (request, from) => {
    ask = c => [owner, admin, member].map(p => may(p, ruleFor(c)!, 'team', c))
    const [method, address] = request.split(' ')
    expect(await said(method, address)).toEqual([true, from !== 'owner', from === 'member'])
  })
  it('keeps what is on the computer at the computer', async () => {
    for (const [method, address] of [['GET', '/leads/app'], ['GET', '/leads/app/sites'], ['POST', '/leads/app/open'], ['GET', '/leads/downloads']]) {
      ask = c => (['home', 'team'] as const).map(way => may(owner, ruleFor(c)!, way, c))
      expect(await said(method, address), address).toEqual([true, false])
    }
  })
})

describe('rights of a person', () => {
  it('starts a member with five, and leaves the last word to the switch', () => {
    expect(all.filter(r => can(member, r))).toEqual(['write', 'calls', 'ai', 'reports', 'give'])
    for (const r of all) { expect(can({ role: 'member', rights: { [r]: true } }, r)).toBe(true); expect(can({ role: 'member', rights: { [r]: false } }, r)).toBe(false); for (const role of ['owner', 'admin'] as const) expect(can({ role, rights: { [r]: false } }, r)).toBe(true) }
  })
  it('takes everything that changes something away with the right to write', () => {
    const looks = { role: 'member' as const, rights: { ...Object.fromEntries(all.map(r => [r, true])), write: false } }
    expect(all.filter(r => can(looks, r))).toEqual(['ai', 'reports', 'export'])
    expect(all.filter(r => can({ ...looks, role: 'admin' }, r))).toEqual(all)
  })
})

describe('what is theirs', () => {
  const kim = person('member', {}, { id: 'kim' }), sam = person('member', { setup: true }, { id: 'sam' })
  beforeAll(() => {
    const box = sqlite.prepare('insert into mailboxes (id, email, member_id, created_at) values (?, ?, ?, 1)'), google = sqlite.prepare("insert into google_calendars (id, account_id, calendar_id, name) values (?, ?, 'x', 'x')")
    for (const [id, whose] of [['box-kim', 'kim'], ['box-sam', 'sam'], ['box-team', null]]) { box.run(id, `${id}@example.com`, whose); google.run(`${id}/en.usa#holiday@group.v.calendar.google.com`, id) }
    const calendar = sqlite.prepare("insert into calendars (id, name, slug, availability, team, created_at) values (?, 'x', ?, '{}', ?, 1)"), team = (...ids: string[]) => JSON.stringify({ mode: 'one', people: ids.map(id => ({ id, share: 1 })) })
    for (const [id, t] of [['cal-kim', team('kim')], ['cal-both', team('kim', 'sam')], ['cal-none', team()], ['cal-old', null]]) calendar.run(id, id, t)
  })
  const allowed = async (method: string, address: string) => { ask = c => Object.fromEntries([['kim', kim], ['sam', sam], ['member', member], ['admin', admin], ['owner', owner]].map(([n, p]) => [n, may(p as Person, ruleFor(c)!, 'team', c)])); const who = (await said(method, address)) as Record<string, boolean>; return Object.keys(who).filter(n => who[n]) }
  const google = (box: string) => `/calendars/google/${encodeURIComponent(`${box}/en.usa#holiday@group.v.calendar.google.com`)}`
  it.each([
    ['PATCH', '/mailboxes/box-kim', ['kim']], ['POST', '/mailboxes/box-kim/check', ['kim']], ['DELETE', '/mailboxes/box-sam', ['sam']], ['PATCH', '/mailboxes/box-team', ['admin', 'owner']], ['PATCH', '/mailboxes/gone', ['admin', 'owner']],
    ['PATCH', '/mailboxes/%62ox-kim', ['kim']], ['PATCH', '/mailboxes/box-kim%25', ['admin', 'owner']], ['PATCH', '/mailboxes/%E0%A4%A', ['admin', 'owner']],
    ['PATCH', '/calendars/cal-kim', ['kim', 'sam', 'admin', 'owner']], ['PATCH', '/calendars/cal-both', ['sam', 'admin', 'owner']], ['PATCH', '/calendars/cal-none', ['sam', 'admin', 'owner']], ['PATCH', '/calendars/cal-old', ['sam', 'admin', 'owner']],
    ['DELETE', '/calendars/cal-kim', ['kim', 'sam', 'admin', 'owner']], ['DELETE', '/calendars/cal-both', ['sam', 'admin', 'owner']], ['PATCH', '/calendars/cal-kim/reminders', ['kim', 'sam', 'admin', 'owner']], ['PATCH', '/calendars/cal-old/reminders', ['sam', 'admin', 'owner']],
    ['PATCH', google('box-kim'), ['kim']], ['PATCH', google('box-team'), ['admin', 'owner']],
  ])('%s %s', async (method, address, who) => { expect(await allowed(method, address)).toEqual(who) })
})
