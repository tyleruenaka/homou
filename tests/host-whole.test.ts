import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { here } from '../host/cloudflare/tests/start.ts'
import type { HostKey } from '../shared/host.ts'
import { codeOf } from '../server/services/sign-in.ts'
import { NOTICE } from '../shared/calls.ts'
import { DEFAULT_BOOKING } from '../shared/booking.ts'
import { playCalls } from './fake-calls.ts'
import { digest, laterVersion, wholeWorld, type WholeWorld } from './whole-world.ts'

/**
 * The same way for both companies, with everything a small company has: a filled CRM goes online, works there, gets an update and comes home with all that happened.
 * The screens go along, so it needs `npm run build` first. Cloudflare needs its own runtime, see host-cloudflare-runtime.test.ts.
 */
const screens = path.resolve(import.meta.dirname, '../dist/index.html'), built = fs.existsSync(screens) && fs.readFileSync(screens, 'utf8').includes('/assets/')
const LINE = '+14155550199', DIM = '+14155550166'
/** A greeting the way the browser makes it: two seconds for a phone line. */
const WAV = Buffer.concat([Buffer.from('RIFF\0\0\0\0WAVEfmt ', 'latin1'), Buffer.from(new Uint32Array([16, 0x10001, 8_000, 16_000, 0x100002]).buffer), Buffer.from('data\0\0\0\0', 'latin1'), Buffer.alloc(32_000, 1)])
const CAN: Record<HostKey, boolean> = { cloudflare: built && here, vercel: built && process.platform !== 'win32' }, NAME = { cloudflare: 'workers.dev', vercel: 'vercel.app' }, DAY = 86_400_000

describe.each(['cloudflare', 'vercel'] as const)('the whole way with %s', host => {
  describe.skipIf(!CAN[host])('there, at work, and back', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `crm-whole-${host}-`)), film = Buffer.from(Array.from({ length: 6_500_000 }, (_, i) => (i * 13) % 251))
    let w: WholeWorld, olive: ReturnType<WholeWorld['browser']>, kim: ReturnType<WholeWorld['browser']>, address = '', page = '', anna: { id: string; phone: string; email: string }, slug = '', filmId = ''
    const planned = (body: string, at: number) => w.ask('POST', '/messages', { contactId: anna.id, channel: 'sms', body, scheduledAt: at })
    const total = async (who: typeof olive) => (await who('GET', '/contacts?limit=1')).total as number
    let people = 0, goes = 0

    beforeAll(async () => {
      w = await wholeWorld(dir, host)
      await w.start()
      await w.connect()
      await w.lock()
    }, 240_000)
    afterAll(async () => { await w?.end(); fs.rmSync(dir, { recursive: true, force: true }) })

    it('goes online with one click, and says where the data is', async () => {
      anna = await w.ask('POST', '/contacts', { firstName: 'Anna', lastName: 'Lee', email: 'anna@client.test', phone: '+14155550142' })
      const days = Object.fromEntries(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map(d => [d, [{ start: '09:00', end: '17:00' }]]))
      slug = (await w.ask('POST', '/calendars', { name: 'Intro call', durationMin: 30, intervalMin: 30, minNoticeMin: 0, availability: days, booking: { ...DEFAULT_BOOKING, on: true } })).slug
      page = (await w.ask('GET', '/cloud/status')).url
      // One goes out from here, one while nobody knows where the CRM is, and one long after.
      goes = Date.now()
      await planned('Before the move', goes + 1_000)
      await planned('Around the move', goes + 25_000)
      await planned('After the move', goes + 150_000)
      await w.wait(() => w.sent('Before the move') === 1, 'the first text')
      people = (await w.ask('GET', '/contacts?limit=1')).total
      await w.ask('POST', '/host/begin', { host })
      await w.until('away')
      const v = await w.view()
      address = v.address!
      expect(address).toMatch(new RegExp(`^https://[\\w-]+(\\.[\\w-]+)?\\.${NAME[host].replace('.', '\\.')}$`))
      // Nobody gets in without signing in, and the page itself is there.
      const stranger = w.browser(address)
      expect((await stranger.go('GET', '/api/contacts')).status).toBe(401)
      expect((await stranger.go('GET', '/api/host/state', undefined, { authorization: 'Bearer nobody' })).status).toBe(401)
      const front = (await stranger.go('GET', '/')).body as string, script = /src="(\/assets\/[^"]+\.js)"/.exec(front)![1]
      expect(front).toContain('data-door="team"')
      expect((await stranger.go('GET', script)).bytes.equals(fs.readFileSync(path.join(path.dirname(screens), script)))).toBe(true)
      olive = w.browser(address)
      await olive.signIn()
      expect(await total(olive)).toBe(people)
      expect(await olive('GET', '/host')).toMatchObject({ online: true, address, host: { key: host } })
    }, 300_000)

    it('sends texts and emails from there once, and what comes in arrives', async () => {
      await olive('POST', '/messages', { contactId: anna.id, channel: 'sms', body: 'A text from online' })
      await olive('POST', '/messages', { contactId: anna.id, channel: 'email', subject: 'From online', body: 'An email from online' })
      await w.wait(() => w.sent('A text from online') === 1 && w.mailed('From online') === 1, 'both are out')
      w.twilio.text(anna.phone, '+14155550199', 'A text back')
      w.google.write(`Anna Lee <${anna.email}>`, 'An email back', { subject: 'Re: From online' })
      await w.wait(async () => { const all = JSON.stringify(await olive('GET', `/messages?contactId=${anna.id}`)); return all.includes('A text back') && all.includes('An email back') }, 'both answers', 150_000)
      await w.wait(() => w.sent('Around the move') === 1, 'the text that was planned for the time of the move')
      expect([w.sent('Before the move'), w.sent('A text from online'), w.mailed('From online')]).toEqual([1, 1, 1])
    }, 240_000)

    it('takes a booking from the page for customers', async () => {
      const guest = w.browser(page), html = (await guest.go('GET', `/b/${slug}`)).body as string, { ticket, times } = w.pageData(html), startAt = (times.slots as number[]).find(t => t > Date.now() + DAY)!
      // The page counts how long somebody was there.
      await sleep(4_000)
      const res = await guest.go('POST', `/b/${slug}`, { id: crypto.randomUUID(), startAt, timezone: 'Europe/Berlin', name: 'Bea Guest', email: 'bea@client.test', answers: {}, ticket })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      // It looks every few minutes by itself. This is the button for it.
      expect(await olive('POST', '/cloud/sync')).toMatchObject({ connected: true, problem: null })
      await w.wait(async () => JSON.stringify(await olive('GET', `/appointments?from=${startAt - 1}&to=${startAt + DAY}`)).includes('Bea Guest'), 'the booking is in the CRM')
      // It stands in the calendar at Google too, once.
      await w.wait(() => [...w.google.events.values()].filter(e => JSON.stringify(e).includes('Bea')).length === 1, 'the booking is at Google')
      people++
      // The address of the CRM leads to that page as well.
      const lead = await guest.go('GET', `${address}/b/${slug}`)
      expect([lead.status, lead.headers.get('location')]).toEqual([307, `${page}/b/${slug}`])
    }, 120_000)

    it('keeps a large file, and answers of AI come word by word', async () => {
      filmId = (await olive('POST', '/files?name=film.mp4', film)).id
      expect(digest((await olive.go('GET', `/api/files/${filmId}/content`)).bytes)).toBe(digest(film))
      const chat = await olive.go('POST', '/api/ai/chat', { message: 'Hello' }), when: number[] = [], read = new TextDecoder()
      expect(chat.status, JSON.stringify(chat.body)).toBe(200)
      let all = ''
      for await (const chunk of chat.stream!) { const t = read.decode(chunk, { stream: true }); all += t; if (t.includes('delta')) when.push(Date.now()) }
      expect(all.replace(/\s/g, '')).toMatch(/One.*word.*after.*the.*other/)
      expect(when.at(-1)! - when[0]).toBeGreaterThan(1_000)
    }, 120_000)

    it('lets a teammate in with a link, who sees what others do right away', async () => {
      const { added } = await olive('POST', '/team', { people: [{ name: 'Kim', email: 'kim@example.com' }], mainMailbox: 'team' })
      expect(added[0].link).toMatch(new RegExp(`^${address}/join#`))
      const token = (added[0].link as string).split('#')[1]
      kim = w.browser(address)
      expect(await kim('POST', '/in/link', { token })).toMatchObject({ business: 'Example Studio' })
      await kim('POST', '/in/accept', { token, password: 'quiet lemon bridge 42' })
      expect(await kim('GET', '/me')).toMatchObject({ name: 'Kim', twoStep: false })
      // Nothing to see before the six digits are set up, also for somebody who only works here.
      expect((await kim.go('GET', '/api/contacts')).status).toBe(403)
      const { secret } = await kim('POST', '/me/code', {})
      await kim('POST', '/me/code', { code: codeOf(secret, Math.floor(Date.now() / 30_000)) })
      w.secrets.set('kim@example.com', secret)
      expect(await total(kim)).toBe(people)
      // The link is used up, and what is the owner's alone stays with the owner.
      expect((await w.browser(address).go('POST', '/api/in/link', { token })).status).toBe(410)
      expect((await kim.go('POST', '/api/team', { people: [{ name: 'X' }] })).status).toBe(403)
      const live = await kim.go('GET', '/api/events'), heard = (async () => { let all = ''; for await (const chunk of live.stream!) { all += new TextDecoder().decode(chunk); if (/data: \[[^\n]*"contacts"/.test(all)) return true } return false })()
      await sleep(500)
      await olive('POST', '/contacts', { firstName: 'Cleo', email: 'cleo@client.test' })
      people++
      expect(await Promise.race([heard, sleep(10_000, false)])).toBe(true)
      expect(await total(kim)).toBe(people)
    }, 120_000)

    it('signs a teammate in with password and code, who sees and does only what is theirs', async () => {
      const { added } = await olive('POST', '/team', { people: [{ name: 'Sam Novak', email: 'sam@example.com' }], sees: 'own', mainMailbox: 'team' }), id = added[0].id as string, joining = w.browser(address), password = 'nine wet umbrellas 8'
      await joining('POST', '/in/accept', { token: (added[0].link as string).split('#')[1], password })
      const { secret } = await joining('POST', '/me/code', {})
      expect((await joining('POST', '/me/code', { code: codeOf(secret, Math.floor(Date.now() / 30_000) - 1) })).codes).toHaveLength(8)
      w.secrets.set('sam@example.com', secret)
      const sam = w.browser(address)
      expect((await sam.go('POST', '/api/in/password', { email: 'sam@example.com', password })).body).toEqual({ code: true })
      expect((await sam.go('GET', '/api/contacts')).status).toBe(401)
      await sam.signIn('sam@example.com', password)
      expect(await sam('GET', '/me')).toMatchObject({ id, role: 'member', sees: 'own', twoStep: true })
      const bea = (await olive('GET', '/contacts?search=bea@client.test')).rows[0]
      // Nothing is theirs yet.
      expect([await total(sam), (await sam('GET', '/search?q=Anna')).length, (await sam('GET', '/conversations')).length, (await sam('GET', '/files')).some((f: { contactId: string | null }) => f.contactId)]).toEqual([0, 0, 0, false])
      await olive('POST', '/assign', { what: 'contacts', ids: [anna.id], to: { kind: 'member', id } })
      expect((await sam('GET', '/contacts')).rows.map((c: { firstName: string }) => c.firstName)).toEqual(['Anna'])
      expect((await sam('GET', '/conversations')).map((c: { contactId: string }) => c.contactId)).toEqual([anna.id])
      for (const to of [`/contacts/${bea.id}`, `/messages?contactId=${bea.id}`, `/activities?contactId=${bea.id}`]) expect((await sam.go('GET', `/api${to}`)).status, to).toBe(404)
      expect(JSON.stringify([await sam('GET', '/search?q=Bea'), await sam('GET', '/appointments?from=0&to=9999999999999'), await sam('GET', '/activities'), await sam('GET', '/tasks')])).not.toContain('Bea')
      for (const [method, to] of [['GET', '/host'], ['POST', '/host/begin'], ['POST', '/host/go-on'], ['GET', '/host/copy'], ['GET', '/backups'], ['GET', '/team/log'], ['GET', '/supabase/status'], ['POST', '/cloud/disconnect']]) expect((await sam.go(method, `/api${to}`, method === 'POST' ? {} : undefined)).status, to).toBe(403)
      const theirs = await sam('POST', '/messages', { contactId: anna.id, channel: 'sms', body: 'A text from Sam' })
      expect(theirs.memberId).toBe(id)
      await w.wait(() => w.sent('A text from Sam') === 1, 'the text of the teammate is out')
      expect((await olive('GET', '/team/log')).filter((l: { what: string; about: string; who: { id: string } }) => [l.about, l.who?.id].includes(id)).map((l: { what: string }) => l.what)).toEqual(expect.arrayContaining(['added', 'joined', 'code_on', 'signed_in', 'given']))
    }, 180_000)

    it('answers calls in its own voice, records them, writes them down and hands them over', async () => {
      const net = playCalls(w.twilio), [me, kims] = [await olive('GET', '/me'), await kim('GET', '/me')], line = (q: string) => olive('GET', `/phone/calls?limit=10${q}`)
      const { id: fileId } = await olive('POST', '/files?name=greeting.wav', WAV)
      expect((await olive('PUT', '/phone/greetings/all', { fileId })).spoken.all).toMatchObject({ fileId, seconds: 2 })
      expect((await olive('PATCH', `/phone/lines/${encodeURIComponent(LINE)}`, { record: true, transcripts: true, ring: [[me.id]] })).lines[0]).toMatchObject({ record: true, transcripts: true })
      expect((await kim.go('PUT', '/api/phone/greetings/all', { fileId })).status).toBe(403)

      // A browser says which call it picked up, the way the phone window does.
      const picks = async (who: typeof olive) => { const [ringing] = net.ringing(), leg = net.pickUp(ringing), { callSid: sid, from: phone, line } = leg.params; await who('POST', '/phone/calls', { phone, direction: 'in', sid, line, answered: true }); return leg }
      const customer = net.callIn(anna.phone, LINE)
      expect([net.ringing().length, customer.heard]).toEqual([1, [NOTICE]])
      await picks(olive); net.pass(30)
      expect(await olive('GET', '/phone/handover/who')).toContainEqual(expect.objectContaining({ id: kims.id }))
      expect(await olive('POST', '/phone/handover', { sid: customer.row.sid, to: { memberId: kims.id }, ask: false })).toMatchObject({ state: 'ringing', to: { memberId: kims.id } })
      const theirs = await picks(kim)
      expect(net.talksTo(theirs)).toBe(anna.phone)
      expect(await olive('GET', `/phone/handover?sid=${customer.row.sid}`)).toMatchObject({ state: 'taken', by: kims.id })
      net.pass(60); net.hangUp(theirs)
      const [second, first] = w.twilio.recordings
      w.twilio.writer.said = { [first.sid]: [[2, 1, 'This is Olive. I give you to Kim.'], [1, 4, 'Thanks']], [second.sid]: [[2, 0, 'Kim here, about the marigold roof.']] }
      await w.wait(async () => (await line('&search=marigold')).length === 1, 'the call is written down', 60_000)
      const [call] = await line('&search=marigold'), said = await kim('GET', `/phone/calls/${call.id}`)
      expect(call).toMatchObject({ contactId: anna.id, status: 'completed', durationSec: 90, memberId: kims.id, line: LINE })
      expect(said.transcript.split('\n')).toEqual(['[0:01] Us: This is Olive. I give you to Kim.', '[0:04] Them: Thanks', '[0:30] Us: Kim here, about the marigold roof.'])
      expect((await kim.go('GET', `/api/files/${call.recordingFileId}/content`)).bytes.toString()).toBe(`audio ${first.sid}audio ${second.sid}`)

      // Nobody picks up. They hear the greeting and leave a message.
      net.pass(200)
      const caller = net.callIn(DIM, LINE)
      net.timeOut(caller)
      expect([caller.heard.at(-2), caller.heard.at(-1)]).toEqual([expect.stringMatching(/^https:.*\.wav$/), 'beep'])
      net.leaveMessage(caller, 5)
      await w.wait(async () => (await line('&missed=1'))[0]?.recordingFileId, 'the message is there', 60_000)
      expect((await line('&missed=1'))[0]).toMatchObject({ status: 'voicemail', phone: DIM })
      expect((await olive('GET', '/conversations?view=unread')).map((c: { contactId: string }) => c.contactId)).toContain((await line('&missed=1'))[0].contactId)
      people++
    }, 240_000)

    it('moves to a domain of its own, and the old address leads there', async () => {
      await w.ask('POST', '/host/domain', { name: 'crm.example.com' })
      if (host === 'vercel') { expect((await w.view()).domain).toMatchObject({ works: false, records: [{ type: 'CNAME', name: 'crm' }] }); w.vercel.dns.add('crm.example.com') }
      await w.wait(async () => (await w.view()).domain?.works, 'the domain works')
      const old = await w.browser(address).go('GET', '/contacts')
      expect([old.status, old.headers.get('location')]).toEqual([307, 'https://crm.example.com/contacts'])
      olive = w.browser('https://crm.example.com')
      await olive.signIn()
      kim = w.browser('https://crm.example.com')
      await kim.signIn('kim@example.com', 'quiet lemon bridge 42')
      expect((await olive('GET', '/host')).address).toBe('https://crm.example.com')
      expect(await total(kim)).toBe(people)
    }, 120_000)

    it('lets the owner back in who lost the password and the phone, from the computer it was put online from', async () => {
      const locked = w.browser('https://crm.example.com'), password = 'orange kettle parade 3'
      expect((await locked.go('POST', '/api/in/password', { email: 'olive@example.com', password: 'what was it again' })).status).toBe(401)
      expect((await locked.go('POST', '/api/in/lost', {})).status).toBe(404)
      const { link } = await w.ask('POST', '/host/way-in', {}), token = (link as string).split('#')[1]
      expect(link).toMatch(/^https:\/\/crm\.example\.com\/join#/)
      expect((await locked.go('GET', '/join')).body).toContain('data-door="team"')
      expect(await locked('POST', '/in/link', { token })).toMatchObject({ kind: 'reset', email: 'olive@example.com' })
      await locked('POST', '/in/accept', { token, password })
      // In, and asked for new digits before anything else (web/src/features/team/door.tsx). Whoever was signed in with the old password is out.
      expect(await locked('GET', '/me')).toMatchObject({ role: 'owner', online: true, twoStep: false })
      expect((await olive.go('GET', '/api/me')).status).toBe(401)
      expect((await w.browser('https://crm.example.com').go('POST', '/api/in/link', { token })).status).toBe(410)
      const { secret } = await locked('POST', '/me/code', {})
      await locked('POST', '/me/code', { code: codeOf(secret, Math.floor(Date.now() / 30_000) - 1) })
      w.secrets.set('olive@example.com', secret)
      olive = w.browser('https://crm.example.com')
      expect((await olive.go('POST', '/api/in/password', { email: 'olive@example.com', password: w.PASSWORD })).status).toBe(401)
      await olive.signIn('olive@example.com', password)
      expect(await total(olive)).toBe(people)
    }, 120_000)

    it('gets the next version by itself, with everybody still signed in and nothing lost', async () => {
      const files = (await olive('GET', '/files')).length
      await w.kill('SIGTERM')
      await w.start(await laterVersion(path.join(dir, 'later'), '99.0.0'))
      await w.wait(async () => { const v = await w.view(); if (v.problem && !v.busy) throw new Error(v.problem); return v.phase === 'away' && !v.busy && v.onlineVersion === '99.0.0' }, 'the new version online', 240_000)
      await w.wait(async () => (await total(kim)) === people, 'the teammate is still in')
      expect((await olive('GET', '/files')).length).toBe(files)
      expect(await olive('GET', `/contacts/${anna.id}`)).toMatchObject({ firstName: 'Anna', jobTitle: 'Changed by the update' })
      // The Supabase of the owner gets it too, without anybody doing anything.
      await w.wait(async () => { const s = await olive('GET', '/supabase/status'); if (s.problem) throw new Error(s.problem.message); return s.phase === 'live' && !s.update && !s.waiting }, 'Supabase is in step again')
      expect(await w.supabase.byHand(w.project, `select job_title from crm.contacts where email = 'anna@client.test'`)).toEqual([{ job_title: 'Changed by the update' }])
      await olive('POST', '/messages', { contactId: anna.id, channel: 'sms', body: 'After the update' })
      await w.wait(() => w.sent('After the update') === 1, 'it sends')
      await w.wait(() => w.sent('After the move') === 1, 'the text that was planned long before', 200_000)
    }, 500_000)

    it('comes home with everything that happened, and nothing is left there', async () => {
      const files = (await olive('GET', '/files')).map((f: { name: string }) => f.name).sort(), said = (await olive('GET', `/messages?contactId=${anna.id}`))
      await olive('POST', '/messages', { contactId: anna.id, channel: 'sms', body: 'Back at home', scheduledAt: Date.now() + 45_000 })
      await w.ask('POST', '/host/back', {})
      await w.until('here')
      expect((await w.ask('GET', '/contacts?limit=1')).total).toBe(people)
      expect((await w.ask('GET', '/files')).map((f: { name: string }) => f.name).sort()).toEqual(files)
      const back = await fetch(`http://localhost:${w.port}/api/files/${filmId}/content`, { headers: { 'x-crm': '1' } })
      expect(digest(new Uint8Array(await back.arrayBuffer()))).toBe(digest(film))
      expect(JSON.stringify(await w.ask('GET', `/messages?contactId=${anna.id}`))).toContain('An email back')
      expect(JSON.stringify(said)).toContain('A text back')
      expect(JSON.stringify(await w.ask('GET', '/team'))).toContain('kim@example.com')
      const [call] = await w.ask('GET', '/phone/calls?search=marigold')
      expect((await w.ask('GET', `/phone/calls/${call.id}`)).transcript).toContain('Kim here')
      expect((await w.ask('GET', '/phone/status'))).toMatchObject({ spoken: { all: { seconds: 2 } }, lines: [{ number: LINE, record: true, transcripts: true }] })
      await w.wait(() => w.sent('Back at home') === 1, 'the text goes out from home')
      await sleep(3_000)
      // Every text and every email exactly once, wherever the CRM was.
      const bodies = w.twilio.messages.filter(m => m.direction !== 'inbound').map(m => m.body as string)
      expect(bodies.toSorted()).toEqual([...new Set(bodies)].toSorted())
      expect(w.mailed('From online')).toBe(1)
      expect(await w.ask('POST', '/host/remove', {})).toMatchObject({ leftover: false })
      if (host === 'cloudflare') expect([w.hosting.scripts.size, w.hosting.domains.length]).toEqual([0, 0])
      else expect([w.vercel.projects.size, w.vercel.boxes.size, [...w.supabase.others.values()].reduce((n, m) => n + m.size, 0)]).toEqual([0, 0, 0])
      // The page for customers is somebody else's work and stays.
      expect((await w.browser(page).go('GET', `/b/${slug}`)).status).toBe(200)
      expect(w.unknown).toEqual([])
    }, 400_000)
  })
})
