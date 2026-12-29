import crypto from 'node:crypto'
import fs from 'node:fs'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { PersonWorkspace } from '../shared/workspaces.ts'
import { add, ALL, also, asked, B, BETTER, browser, C, codeNow, down, GOOD, join, keep, olive, one, passwordOf, run, sessionsOf, signIn, statusOf, THIRD, tokenIn, type Any, type Browser, type Place } from './three-workspaces.ts'

const { keeper } = await import('../server/lib/inside.ts'), { removeSetting, setSetting } = await import('../server/lib/settings.ts'), { keepInStep } = await import('../server/services/logins.ts'), { FIRST_ID } = await import('../shared/team.ts')

describe('one sign-in for all workspaces', () => {
  let kim = '', kims: Browser
  it('opens another workspace once somebody is picked there, without a link', async () => {
    ({ id: kim, who: kims } = await join('', 'kim'))
    expect(await kims.get(B, '/me')).toMatchObject({ status: 401, json: { code: 'signed_out', data: { at: '/' } } })
    await also('', B, kim, { role: 'admin' })
    expect((await kims.get(B, '/me')).status).toBe(200)
    run(B, 'delete from sessions where member_id = ?', kim)
    run('', 'update members set phone = ?, timezone = ? where id = ?', '+14155550123', 'Europe/Berlin', kim)
    expect(one(B, 'select name, email, status, role from members where id = ?', kim)).toEqual({ name: 'Kim', email: 'kim@example.com', status: 'active', role: 'admin' })
    expect(passwordOf(B, kim)).toBe(passwordOf('', kim))
    const { who } = await signIn('', 'kim')
    expect((await who.get(B, '/me')).json).toMatchObject({ id: kim, role: 'admin', hasPassword: true })
    expect((await who.get('', '/me')).json).toMatchObject({ id: kim, role: 'member' })
    expect(sessionsOf(B, kim)).toHaveLength(1)
    kims = who
  })
  it('keeps the email of the first person the same everywhere, also when it is changed where they are still alone', async () => {
    const inAll = () => ALL.map(p => JSON.parse(one(p, "select value from settings where key = 'account'").value).ownerEmail)
    expect(await olive.patch(C, '/account', { ownerEmail: 'Kim@example.com' })).toMatchObject({ status: 409, json: { code: 'duplicate' } })
    expect((await olive.patch(C, '/account', { ownerEmail: 'olive.new@example.com' })).status).toBe(200)
    expect(inAll()).toEqual(ALL.map(() => 'olive.new@example.com'))
    await olive.patch(C, '/account', { ownerEmail: 'olive@example.com' })
    expect(inAll()).toEqual(ALL.map(() => 'olive@example.com'))
  })
  it('asks nobody about a sign-in it knows, and once about one that nobody knows', async () => {
    asked.length = 0
    await kims.get('', '/me'); await kims.get(B, '/me')
    expect(asked).toEqual([])
    const stranger = browser('team', '192.0.2.200')
    stranger.jar.crm = crypto.randomBytes(32).toString('base64url')
    const got = await Promise.all(Array.from({ length: 12 }, () => stranger.get('', '/me')))
    expect(got.every(r => r.status === 401 && !r.json.data)).toBe(true)
    expect(asked).toEqual([`${B} people/session`, `${C} people/session`])
    await browser().get('', '/me')
    expect(asked).toHaveLength(2)
    for (let i = 0; i < 300; i++) { stranger.jar.crm = crypto.randomBytes(32).toString('base64url'); await stranger.get('', '/me') }
    expect(asked.length).toBeLessThanOrEqual(110)
    expect((await (await signIn(B, 'kim')).who.get('', '/me')).status).toBe(200)
  })
  it('asks nobody anything with one workspace', async () => {
    keeper.ids = () => []
    asked.length = 0
    try {
      const stranger = browser(); stranger.jar.crm = 'x'.repeat(43)
      expect((await stranger.get('', '/me')).json).toEqual({ error: 'Sign in to go on', code: 'signed_out' })
      const { who, said } = await signIn('', 'kim')
      expect(said).toEqual({ ok: true })
      await who.post('', '/me/prove', { password: GOOD }); await who.get('', '/me/devices'); await who.post('', '/in/out')
      expect((await olive.get('', `/team/${kim}/workspaces`)).json).toEqual([{ id: '', name: 'Acme', here: true, role: 'member', status: 'active', mayAdd: false }])
      expect(asked).toEqual([])
    } finally { keeper.ids = () => [B, C] }
  })
  it('works on the page of any workspace, and says where to go', async () => {
    const { id: cleo } = await join(C, 'cleo')
    expect((await signIn('', 'cleo')).said).toEqual({ ok: true, at: `/w/${C}/` })
    expect((await signIn(B, 'cleo')).said).toEqual({ ok: true, at: `/w/${C}/` })
    expect((await signIn(C, 'cleo')).said).toEqual({ ok: true })
    const { who, said } = await signIn(C, 'kim')
    expect(said).toEqual({ ok: true, at: '/' })
    expect([(await who.get('', '/me')).json.id, (await who.get(C, '/me')).status]).toEqual([kim, 401])
    expect((await signIn(B, 'kim')).said).toEqual({ ok: true })
    expect(one('', 'select count(*) n from members where id = ?', cleo).n).toBe(0)
  })
  it('answers a wrong password and an email nobody has with the same words, and counts every try in one place', async () => {
    const said = new Set<string>()
    for (const p of ALL) for (const name of ['kim', 'cleo', 'nobody', 'olive']) { const { status, json } = await browser('team', `198.51.100.${name.length}`).post(p, '/in/password', { email: `${name}@example.com`, password: 'wrong' }); said.add(JSON.stringify([status, json])) }
    expect([...said]).toEqual([JSON.stringify([401, { error: 'That email and password do not go together', code: 'wrong' }])])
    const work = vi.spyOn(crypto, 'scrypt'), done = async (name: string) => { asked.length = 0; work.mockClear(); await browser('team', '198.51.100.50').post('', '/in/password', { email: `${name}@example.com`, password: 'wrong' }); return [asked.filter(a => !a.endsWith('wrong-password')).sort(), work.mock.calls.length] }
    expect(new Set([JSON.stringify(await done('kim')), JSON.stringify(await done('cleo')), JSON.stringify(await done('nobody'))])).toEqual(new Set([JSON.stringify([[`${B} people/who`, `${C} people/who`], 1])]))
    work.mockRestore()
    await vi.waitFor(() => expect(one(C, "select count(*) n from audit where what = 'wrong_password' and member_id is not null").n).toBe(4))
    for (const name of ['kim', 'cleo', 'nobody']) {
      run('', 'delete from sign_in_tries')
      const got: number[] = []
      for (let i = 0; i < 6; i++) got.push((await browser('team', `192.0.2.${i}`).post(ALL[i % 3], '/in/password', { email: `${name}@example.com`, password: 'wrong' })).status)
      expect(got, name).toEqual([401, 401, 401, 401, 401, 429])
    }
    run('', 'delete from sign_in_tries')
    for (let i = 0; i < 20; i++) await browser('team', '192.0.2.99').post('', '/in/password', { email: `person${i}@example.com`, password: 'wrong' })
    for (const name of ['kim', 'cleo', 'nobody']) expect((await browser('team', '192.0.2.99').post(B, '/in/password', { email: `${name}@example.com`, password: 'wrong' })).status, name).toBe(429)
  }, 120_000)
  it('takes the six digits in every workspace once they are on in one, and each code once', async () => {
    const { who } = await signIn(B, 'kim'), { secret } = (await who.post(B, '/me/code')).json
    expect((await who.post(B, '/me/code', { code: codeNow(secret) })).status).toBe(200)
    for (const p of ['', B] as const) expect(one(p, 'select totp from member_logins where member_id = ?', kim).totp).toBe(secret)
    run('', 'update member_logins set totp_last = 1 where member_id = ?', kim); run(B, 'update member_logins set totp_last = 1 where member_id = ?', kim)
    const three = await Promise.all(ALL.map(async p => { const b = browser(); expect((await b.post(p, '/in/password', { email: 'kim@example.com', password: GOOD })).json).toEqual({ code: true }); return { b, p } })), code = codeNow(secret)
    const got = await Promise.all(three.map(({ b, p }) => b.post(p, '/in/code', { code })))
    expect(got.map(r => r.status).sort()).toEqual([200, 401, 401])
    for (const p of ['', B] as const) expect(one(p, 'select totp_last from member_logins where member_id = ?', kim).totp_last).toBeGreaterThan(1)
    expect((await who.del('', '/me/code')).status).toBe(200)
    expect(one(B, 'select totp from member_logins where member_id = ?', kim).totp).toBeNull()
  })
  it('ends everywhere when somebody signs out, ends a device or chooses a new password', async () => {
    const [here, there, third] = await Promise.all([signIn('', 'kim'), signIn(B, 'kim'), signIn(B, 'kim')]).then(all => all.map(a => a.who))
    expect((await here.get('', '/me/devices')).json.filter((d: Any) => d.here)).toHaveLength(1)
    await here.get(B, '/me'); await here.post(B, '/in/out')
    here.jar.crm = 'gone'
    const token = there.jar.crm
    await there.post('', '/in/out')
    there.jar.crm = token
    expect([(await there.get(B, '/me')).status, (await there.get('', '/me')).status]).toEqual([401, 401])
    const fourth = (await signIn('', 'kim')).who, devices = (await fourth.get('', '/me/devices')).json as { id: string; here: boolean }[], last = crypto.createHash('sha256').update(third.jar.crm).digest('hex')
    expect(devices.map(d => d.id)).toContain(last)
    await fourth.del('', `/me/devices/${last}`)
    expect((await third.get(B, '/me')).status).toBe(401)
    const fifth = (await signIn(B, 'kim')).who
    await fifth.get('', '/me')
    expect((await fourth.post('', '/me/password', { password: BETTER })).status).toBe(200)
    expect([(await fifth.get(B, '/me')).status, (await fifth.get('', '/me')).status, (await fourth.get(B, '/me')).status, (await fourth.get('', '/me')).status]).toEqual([401, 401, 200, 200])
    expect((await browser().post(B, '/in/password', { email: 'kim@example.com', password: GOOD })).status).toBe(401)
    kims = (await signIn(B, 'kim', BETTER)).who
  })
  it('keeps a new email the same everywhere, and takes none that somebody else has in another workspace', async () => {
    expect(await kims.patch(B, '/me', { email: 'cleo@example.com' })).toMatchObject({ status: 409, json: { code: 'duplicate' } })
    expect((await kims.patch(B, '/me', { email: 'kim.lee@example.com' })).status).toBe(200)
    expect(one('', 'select email from members where id = ?', kim).email).toBe('kim.lee@example.com')
    expect((await browser().post('', '/in/password', { email: 'kim@example.com', password: BETTER })).status).toBe(401)
    await kims.patch('', '/me', { email: 'kim@example.com' })
    expect(one(B, 'select email from members where id = ?', kim).email).toBe('kim@example.com')
    expect((await olive.patch(B, '/me', { email: 'olive.new@example.com' })).status).toBe(200)
    expect(JSON.parse(one(C, "select value from settings where key = 'account'").value).ownerEmail).toBe('olive.new@example.com')
    await olive.patch('', '/me', { email: 'olive@example.com' })
  })
  it('tells a workspace later what it could not hear, and trusts nothing it says until then', async () => {
    const old = (await signIn(B, 'kim', BETTER)).who
    down.add(B)
    expect((await kims.get('', '/me')).status).toBe(200)
    expect((await kims.post('', '/me/password', { password: THIRD })).status).toBe(200)
    down.clear()
    expect((await old.get('', '/me')).status).toBe(401)
    expect(passwordOf(B, kim)).not.toBe(passwordOf('', kim))
    await keepInStep()
    expect(passwordOf(B, kim)).toBe(passwordOf('', kim))
    expect((await old.get(B, '/me')).status).toBe(401)
    expect(one('', "select value from settings where key = 'held_logins'").value).toBe('[]')
    down.add(B)
    await kims.post('', '/me/password', { password: BETTER })
    down.clear()
    const bs = passwordOf(B, kim)
    await kims.post(B, '/me/prove', { password: THIRD })
    const { secret } = (await kims.post(B, '/me/code')).json
    expect((await kims.post(B, '/me/code', { code: codeNow(secret) })).status).toBe(200)
    expect([passwordOf(B, kim), passwordOf('', kim) === bs, one('', 'select totp from member_logins where member_id = ?', kim).totp]).toEqual([bs, false, secret])
    await keepInStep()
    expect(passwordOf(B, kim)).toBe(passwordOf('', kim))
    expect((await kims.del(B, '/me/code')).status).toBe(200)
    down.add('')
    await kims.post(B, '/me/prove', { password: BETTER })
    expect((await kims.post(B, '/me/password', { password: GOOD })).status).toBe(200)
    down.clear()
    await keep(B)
    expect(passwordOf('', kim)).toBe(passwordOf(B, kim))
  })
  it('is over in a third workspace as well, when the second has not heard yet that it ended', async () => {
    const { id } = await join('', 'mona'), { who: gone } = await signIn('', 'mona'), { who: still } = await signIn('', 'mona')
    await also('', B, id); await also('', C, id)
    await gone.get(B, '/me')
    down.add(B)
    await still.del('', '/me/devices/others')
    down.clear()
    expect(sessionsOf(B, id)).toHaveLength(1)
    expect([(await gone.get('', '/me')).status, (await gone.get(C, '/me')).status, (await still.get(C, '/me')).status]).toEqual([401, 401, 200])
    await keepInStep()
  })
  it('takes logins from the others after going back to a backup, and tells them the newer ones', async () => {
    const now = passwordOf(B, kim)
    run('', "update member_logins set password = 'old', password_at = 5 where member_id = ?", kim)
    await keepInStep()
    expect(passwordOf('', kim)).toBe('old')
    setSetting('went_back', { at: Date.now(), to: 1, undo: '', on: false })
    await keepInStep()
    expect(passwordOf('', kim)).toBe(now)
    run('', "update member_logins set password = 'newer', password_at = password_at + 1000 where member_id = ?", kim)
    setSetting('went_back', { at: Date.now() + 1, to: 1, undo: '', on: false })
    await keepInStep()
    expect(passwordOf(B, kim)).toBe('newer')
    removeSetting('went_back')
    for (const p of ['', B] as const) run(p, 'update member_logins set password = ? where member_id = ?', now, kim)
  })
  it('looks at it as somebody else in one workspace only', async () => {
    await kims.post(B, '/in/out')
    const { id } = await join(B, 'lena'), boss = (await signIn(B, 'kim')).who
    expect((await boss.post(B, `/team/${id}/look`)).status).toBe(200)
    expect(boss.jar).toMatchObject({ [`crm-as-${B}`]: id })
    expect(boss.jar['crm-as']).toBeUndefined()
    expect([(await boss.get(B, '/me')).json.lookingAs?.id, (await boss.get('', '/me')).json.lookingAs]).toEqual([id, null])
    expect((await boss.get(B, '/me/workspaces')).json).toHaveLength(1)
  })
})

describe('the workspaces of somebody', () => {
  it('are shown as far as whoever asks is in them, and adding from either side does the same', async () => {
    const { id: ray } = await join('', 'ray'), { id: ada, who: adas } = await join('', 'ada', { role: 'admin' }), of = async (who: Browser, p: Place, id: string) => ((await who.get(p, `/team/${id}/workspaces`)).json as PersonWorkspace[])
    expect(await of(adas, '', ray)).toEqual([{ id: '', name: 'Acme', here: true, role: 'member', status: 'active', mayAdd: false }])
    await also('', B, ada)
    expect(await of(adas, '', ray)).toMatchObject([{ id: '' }, { id: B, name: 'Bakery', here: false, role: null, status: null, mayAdd: false }])
    expect(await adas.post('', `/team/${ray}/workspaces`, { workspace: B })).toMatchObject({ status: 404, json: { error: 'Workspace not found' } })
    const unknown = await adas.post('', `/team/${ray}/workspaces`, { workspace: C }), none = await adas.post('', `/team/${ray}/workspaces`, { workspace: 'zzzzzzzz' })
    expect(unknown).toEqual(none)
    expect(JSON.stringify([unknown, await of(adas, '', ray)])).not.toContain('Circus')
    await olive.patch(B, `/team/${ada}`, { role: 'admin' })
    expect((await of(adas, '', ray))[1].mayAdd).toBe(true)
    expect((await adas.post('', `/team/${ray}/workspaces`, { workspace: B, role: 'admin' })).status).toBe(403)
    expect((await adas.post('', `/team/${ray}/workspaces`, { workspace: B, role: 'member', sees: 'own', rights: { calls: false } })).json).toEqual({ link: null, workspaces: [{ id: '', name: 'Acme', here: true, role: 'member', status: 'active', mayAdd: false }, { id: B, name: 'Bakery', here: false, role: 'member', status: 'active', mayAdd: false }] })
    expect(one(B, 'select sees, rights, status from members where id = ?', ray)).toEqual({ sees: 'own', rights: '{"calls":false}', status: 'active' })
    expect((await adas.post('', `/team/${ray}/workspaces`, { workspace: B })).json.code).toBe('duplicate')
    expect((await signIn(B, 'ray')).who.jar.crm).toBeTruthy()
    const rays = (await signIn('', 'ray')).who
    expect((await rays.get('', '/me/workspaces')).json.map((w: PersonWorkspace) => w.id)).toEqual(['', B])
    expect((await rays.get('', `/team/${ada}/workspaces`)).status).toBe(403)
    expect((await olive.get('', `/team/${ray}/workspaces`)).json.map((w: PersonWorkspace) => [w.id, w.mayAdd])).toEqual([['', false], [B, false], [C, true]])
    expect((await olive.post(B, '/team', { people: [{ email: 'ray@example.com' }, { email: 'olive@example.com' }] })).json).toEqual({ added: [], known: ['ray@example.com', 'olive@example.com'] })
  })
  it('join all of them with one link, when they were invited to several', async () => {
    const { id } = await add('', 'max')
    expect((await add(B, 'max')).id).toBe(id)
    const { link } = (await olive.post(B, `/team/${id}/link`)).json, max = browser()
    expect((await max.post(B, '/in/accept', { token: tokenIn(link), password: GOOD })).status).toBe(200)
    expect([statusOf('', id), statusOf(B, id)]).toEqual(['active', 'active'])
    expect([(await max.get('', '/me')).json.id, (await max.get(B, '/me')).json.id]).toEqual([id, id])
  })
  it('go on when somebody leaves one of them, and they are back there without a link', async () => {
    const { id, who } = await join('', 'noa')
    await also('', B, id)
    await who.get(B, '/me')
    run(B, "insert into contacts (id, first_name, assigned_id, created_at, updated_at) values ('c1', 'Maya', ?, 1, 1)", id); run(B, "insert into companies (id, name, assigned_id, created_at, updated_at) values ('f1', 'Works', ?, 1, 1)", id); run(B, "insert into tasks (id, title, assigned_id, created_at, updated_at) values ('t1', 'Call', ?, 1, 1)", id)
    run('', "insert into tasks (id, title, assigned_id, created_at, updated_at) values ('t1', 'Call', ?, 1, 1)", id)
    expect((await olive.post(B, `/team/${id}/leave`, {})).status).toBe(200)
    expect(['contacts', 'companies', 'tasks'].map(t => one(B, `select assigned_id a from ${t}`).a)).toEqual([null, null, null])
    expect(one('', "select assigned_id a from tasks where id = 't1'").a).toBe(id)
    expect(await who.get(B, '/me')).toMatchObject({ status: 401, json: { data: { at: '/' } } })
    expect((await who.get('', '/me')).json.id).toBe(id)
    run(B, 'delete from member_logins where member_id = ?', id)
    expect(passwordOf(B, id)).toBeUndefined()
    expect((await olive.get('', `/team/${id}/workspaces`)).json[1]).toMatchObject({ id: B, status: null, mayAdd: true })
    expect((await olive.post(B, `/team/${id}/back`)).json).toMatchObject({ link: false })
    expect([statusOf(B, id), passwordOf(B, id)]).toEqual(['active', passwordOf('', id)])
    expect(one(B, "select assigned_id a from contacts where id = 'c1'").a).toBe(id)
    await olive.post(B, `/team/${id}/leave`, {})
    await who.post('', '/me/password', { password: BETTER })
    expect((await olive.post('', `/team/${id}/workspaces`, { workspace: B, role: 'admin' })).json.workspaces[1]).toMatchObject({ role: 'admin', status: 'active' })
  })
  it('stay open in the others when somebody leaves the only one they opened so far, or is paused there', async () => {
    const { id } = await join(B, 'rosa')
    await also(B, '', id); await also(B, C, id)
    const { who } = await signIn(C, 'rosa')
    expect(ALL.map(p => sessionsOf(p, id).length)).toEqual([0, 1, 1])
    expect((await olive.post(C, `/team/${id}/leave`)).status).toBe(200)
    expect(await who.get(C, '/me')).toMatchObject({ status: 401, json: { data: { at: '/' } } })
    expect((await who.get('', '/me')).status).toBe(200)
    const { who: other } = await signIn(B, 'rosa')
    expect((await olive.post(B, `/team/${id}/pause`)).status).toBe(200)
    expect([(await other.get(B, '/me')).status, (await other.get('', '/me')).status]).toEqual([401, 200])
  })
  it('leave the others open when somebody is paused in one of them', async () => {
    const { id, who } = await join(B, 'pia')
    await also(B, '', id)
    expect((await who.get('', '/me')).status).toBe(200)
    await olive.post('', `/team/${id}/pause`)
    expect([(await who.get('', '/me')).status, (await who.get(B, '/me')).status]).toEqual([401, 200])
    expect((await signIn('', 'pia')).said).toEqual({ ok: true, at: `/w/${B}/` })
    await olive.post(B, `/team/${id}/pause`)
    expect((await browser().post('', '/in/password', { email: 'pia@example.com', password: GOOD })).json.code).toBe('paused')
  })
})

describe('an admin of one workspace who wants into another', () => {
  let bobs: Browser, vic = '', vics: Browser
  const same = async (what: () => Promise<{ status: number }>, status: number, id = vic) => { const before = [passwordOf('', id), statusOf('', id), one('', 'select email from members where id = ?', id)?.email, sessionsOf('', id).length]; expect((await what()).status).toBe(status); expect([passwordOf('', id), statusOf('', id), one('', 'select email from members where id = ?', id)?.email, sessionsOf('', id).length]).toEqual(before) }
  beforeAll(async () => {
    bobs = (await join(B, 'bob', { role: 'admin' })).who;
    ({ id: vic, who: vics } = await join('', 'vic', { role: 'admin' }))
    await join('', 'ulf'); await add('', 'vera')
  }, 60_000)
  it('lets nobody in by adding them by email, and hears nothing of their login', async () => {
    run('', "update members set phone = '+14155550123' where id = ?", vic)
    expect(await add(B, 'vic', {}, bobs)).toEqual({ id: vic, link: null })
    expect(one(B, 'select name, phone, status from members where id = ?', vic)).toEqual({ name: 'Vic', phone: null, status: 'invited' })
    expect((await vics.get(B, '/me')).status).toBe(401)
    expect((await vics.get('', '/me')).json.role).toBe('admin')
    run(B, "insert into settings (key, value, secret, updated_at) values ('team_address', ?, 0, 1)", JSON.stringify(`https://crm.example.com/w/${B}`)); run(B, "update member_logins set totp = 'set'")
    try {
      const { json } = await bobs.post(B, '/team', { people: [{ email: 'vera@example.com' }, { email: 'wim@example.com' }] })
      expect(json.added).toMatchObject(['vera', 'wim'].map(() => ({ link: expect.stringMatching(/^https:\/\/crm\.example\.com\/w\/bbbbbbbb\/join#/) })))
    } finally { run(B, "delete from settings where key = 'team_address'"); run(B, 'update member_logins set totp = null') }
  })
  it('makes no new password for them, says why and names nothing', async () => {
    await olive.del(B, `/team/${vic}/link`)
    await also('', B, vic)
    await same(() => bobs.post(B, `/team/${vic}/link`), 403)
    expect((await bobs.post(B, `/team/${vic}/link`)).json.error).toBe('Vic is in another workspace too, and changes this under My profile. Otherwise only somebody who is an admin in all of them can.')
    expect((await olive.post(B, `/team/${vic}/link`)).status).toBe(200)
  })
  it('throws nobody out with "that was not them"', async () => {
    await same(() => bobs.post(B, `/team/${vic}/not-them`), 403)
    expect(statusOf(B, vic)).toBe('active')
  })
  it('changes no email', async () => {
    await same(() => bobs.patch(B, `/team/${vic}`, { email: 'bob2@example.com' }), 403)
    expect((await bobs.patch(B, `/team/${vic}`, { title: 'Sales', email: 'vic@example.com' })).status).toBe(200)
    const { id } = await add(B, 'decoy', {}, bobs)
    expect((await bobs.patch(B, `/team/${id}`, { email: 'ulf@example.com' })).json).toMatchObject({ code: 'duplicate' })
  })
  it('gets no link by taking them out and bringing them back', async () => {
    expect((await bobs.post(B, `/team/${vic}/leave`, {})).status).toBe(200)
    await same(() => bobs.post(B, `/team/${vic}/back`), 200)
    expect([statusOf(B, vic), passwordOf(B, vic)]).toEqual(['active', passwordOf('', vic)])
    await same(() => bobs.post(B, `/team/${vic}/link`), 403)
  })
  it('gets nowhere with an invitation from before they were added elsewhere, used or not', async () => {
    const { id } = await add(B, 'sue', {}, bobs), { link } = (await bobs.post(B, `/team/${id}/link`)).json
    expect((await add('', 'sue', { role: 'admin' })).id).toBe(id)
    const thief = browser()
    expect((await thief.post(B, '/in/accept', { token: tokenIn(link), password: GOOD })).status).toBe(200)
    expect([statusOf(B, id), statusOf('', id), passwordOf('', id)]).toEqual(['active', 'invited', undefined])
    expect((await thief.get('', '/me')).status).toBe(401)
    expect((await thief.post('', '/in/password', { email: 'sue@example.com', password: GOOD })).json).toEqual({ ok: true, at: `/w/${B}/` })
    const { json: { link: right } } = await olive.post(B, `/team/${id}/not-them`)
    expect((await thief.get(B, '/me')).status).toBe(401)
    expect((await browser().post(B, '/in/accept', { token: tokenIn(right), password: BETTER })).status).toBe(200)
    expect([statusOf('', id), statusOf(B, id)]).toEqual(['active', 'active'])
  })
  it('gets nowhere with an invitation once they have a login elsewhere, nor with a link for a new password', async () => {
    const { id } = await join('', 'tom')
    await olive.post('', `/team/${id}/leave`, {})
    expect((await add(B, 'tom', {}, bobs)).id).toBe(id)
    const { link } = (await bobs.post(B, `/team/${id}/link`)).json
    expect((await browser().post(B, '/in/link', { token: tokenIn(link) })).status).toBe(200)
    expect((await olive.post('', `/team/${id}/back`)).json.link).toBe(false)
    await same(() => browser().post(B, '/in/accept', { token: tokenIn(link), password: GOOD }), 409, id)
    expect((await browser().post(B, '/in/link', { token: tokenIn(link) })).json).toMatchObject({ has: true, signedIn: false })
    const { id: una } = await join(B, 'una'), reset = (await bobs.post(B, `/team/${una}/link`)).json.link
    await also(B, '', una, { role: 'admin' })
    await same(() => browser().post(B, '/in/accept', { token: tokenIn(reset), password: THIRD }), 410, una)
  })
  it('does not take over an email with a link for somebody who has none yet', async () => {
    const { json } = await bobs.post(B, '/team', { people: [{ name: 'Nobody Yet' }] }), { link } = (await bobs.post(B, `/team/${json.added[0].id}/link`)).json
    expect((await browser().post(B, '/in/accept', { token: tokenIn(link), password: GOOD, email: 'ulf@example.com' })).json.code).toBe('duplicate')
  })
  it('gets no way in as the first person, not even as an owner there', async () => {
    const { who } = await join(B, 'otto', { role: 'owner' })
    expect([(await who.post(B, `/team/${FIRST_ID}/link`)).status, (await who.post(B, `/team/${FIRST_ID}/not-them`)).status, (await who.patch(B, `/team/${FIRST_ID}`, { email: 'otto2@example.com' })).status, (await who.post(B, '/in/lost')).status]).toEqual([403, 403, 403, 404])
    const { file } = (await browser('home').post(B, '/in/lost')).json, page = fs.readFileSync(file, 'utf8')
    expect(page).toContain(`url=http://localhost:4747/w/${B}/join#`)
    expect((await browser('home').post(B, '/in/accept', { token: /join#([\w-]{43})/.exec(page)![1], password: GOOD })).status).toBe(200)
    for (const p of ALL) expect(passwordOf(p, FIRST_ID)).toBe(passwordOf(B, FIRST_ID))
    expect((await signIn('', 'olive')).said).toEqual({ ok: true })
  })
  it('is asked nothing over the private line without its pass', async () => {
    for (const p of ALL) for (const what of ['who', 'session', 'hear', 'add', 'let-in']) expect((await vics.post(p, `/inside/people/${what}`, { ids: [vic] })).status).toBe(404)
  })
  it('changes nothing for somebody while one of their workspaces cannot be asked', async () => {
    down.add('')
    expect((await bobs.post(B, `/team/${vic}/not-them`)).status).toBe(503)
    down.clear()
    expect(statusOf(B, vic)).toBe('active')
  })
})

it('emails a link to another workspace from this one, once that one knows it', async () => {
  const { id } = await add('', 'lena'), { json: { link } } = await olive.post('', `/team/${id}/workspaces`, { workspace: B }), { link: there } = link ? { link } : (await olive.post(B, `/team/${id}/link`)).json
  expect(there).toContain(`/w/${B}/join#`)
  asked.length = 0
  expect((await olive.post('', `/team/${id}/link/email`, { link: there })).json.code).toBe('not_connected')
  expect(asked).toEqual([`${B} people/mail-of-link`])
  expect((await olive.post('', `/team/${id}/link/email`, { link: `${there}x` })).json.code).toBe('used')
  expect((await olive.post('', `/team/${id}/link/email`, { link: there.replace(B, 'dddddddd') })).status).toBe(404)
  const { who } = await join('', 'nils', { role: 'admin' })
  expect((await who.post('', `/team/${id}/link/email`, { link: there })).status).toBe(404)
})

it('gives everything in one file, with the logins in it, to nobody but the first person', async () => {
  const { who } = await join(B, 'opal', { role: 'owner' })
  await who.post(B, '/me/prove', { password: GOOD })
  expect(await who.get(B, '/host/copy')).toMatchObject({ status: 403, json: { code: 'no_right' } })
})

it('lets only the first person change the Supabase that all workspaces share', async () => {
  const { who } = await join('', 'mara', { role: 'owner' }), tries = async () => Promise.all(['connect', 'disconnect', 'token', 'choose'].map(async what => (await who.post('', `/supabase/${what}`, {})).json.code))
  await who.post('', '/me/prove', { password: GOOD })
  expect(await tries()).toEqual(Array(4).fill('no_right'))
  keeper.ids = () => []
  try { expect(await tries()).not.toContain('no_right') } finally { keeper.ids = () => [B, C] }
})
