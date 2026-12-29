import { afterEach, beforeAll, beforeEach, expect, it } from 'vitest'
import type { Account, PageAnswer, PageNews } from '../shared/accounts.ts'
import { FIRST_ID } from '../shared/team.ts'
import { app } from '../server/app.ts'
import { duty } from '../server/lib/duty.ts'
import { removeSetting } from '../server/lib/settings.ts'
import { listAccounts, saveAccount } from '../server/services/accounts.ts'
import { askPage } from '../server/services/pages.ts'
import { patience, standStill } from '../server/start.ts'
import { ADA, ask, changeKim, KIM, makeTeam } from './team-world.ts'

const LINKED = { id: 'account-linkedin', name: 'LinkedIn', url: 'https://www.linkedin.com/' }
const ANSWER: PageAnswer = { url: 'https://www.linkedin.com/in/ava', title: 'Ava', text: 'Owner', links: [{ text: 'Her website', url: 'https://ava.example.com/' }], signedOut: false }
const said = async <T>(res: Response | Promise<Response>) => { const got = await res; return { status: got.status, body: await got.json() as T } }
const atHome = <T>(method: string, to: string, body?: unknown, signal?: AbortSignal) => said<T>(app.request(`http://localhost:4747/api${to}`, { method, signal, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }, { door: 'home' }))
const profile = () => askPage({ run: 'one', account: LINKED, do: 'open', url: ANSWER.url }, new AbortController().signal)

beforeAll(() => makeTeam())
beforeEach(() => { saveAccount(LINKED) })
afterEach(() => { removeSetting('accounts'); removeSetting('accounts_gone'); duty.asleep = () => false; duty.closing = false })

it('lets an owner add, sign in again and remove an account, and a teammate only choose one', async () => {
  const other = { id: 'account-instagram', name: 'Instagram', url: 'www.instagram.com' }
  expect(await said<Account[]>(ask(FIRST_ID, 'POST', '/accounts', other))).toMatchObject({ status: 200, body: [LINKED, { id: other.id, url: 'https://www.instagram.com/' }] })
  for (const bad of [{ ...other, id: 'lead-site' }, { ...other, name: ' ' }, { ...other, url: 'http://example.com' }]) expect((await ask(FIRST_ID, 'POST', '/accounts', bad)).status).toBe(400)
  expect(await said(ask(KIM, 'GET', '/accounts'))).toMatchObject({ status: 200, body: [LINKED, { id: other.id }] })
  for (const who of [ADA, KIM]) for (const [method, to, body] of [['POST', '/accounts', other], ['POST', `/accounts/${other.id}/in`, {}], ['DELETE', `/accounts/${other.id}`], ['GET', '/accounts/waiting'], ['POST', '/accounts/resume', {}]] as const) expect((await ask(who, method, to, body)).status, `${method} ${to}`).toBe(403)
  expect(await said(ask(FIRST_ID, 'POST', `/accounts/${other.id}/in`, {}))).toMatchObject({ status: 200, body: [LINKED, { signedOut: false }] })
  expect(await said(ask(FIRST_ID, 'DELETE', `/accounts/${other.id}`))).toMatchObject({ status: 200, body: [LINKED] })
  expect((await ask(FIRST_ID, 'DELETE', `/accounts/${other.id}`)).status).toBe(404)
  changeKim({ rights: { leads: true } })
  expect((await ask(KIM, 'GET', '/accounts')).status).toBe(403)
})
it('hands pages to the app at this computer and takes its answers, from nobody else', async () => {
  const poll = atHome<PageNews>('GET', '/leads/app/pages')
  await new Promise(done => setTimeout(done, 50))
  const asked = profile(), { status, body: { job, ...news } } = await poll
  expect([status, news, job]).toEqual([200, { gone: [], some: true, others: [] }, { id: expect.any(String), run: 'one', account: LINKED, do: 'open', url: ANSWER.url }])
  changeKim({ rights: { leads: true } })
  for (const who of [FIRST_ID, ADA, KIM]) for (const [method, to, body] of [['GET', '/leads/app/pages'], ['POST', `/leads/app/pages/${job!.id}`, ANSWER]] as const) expect((await ask(who, method, to, body)).status).toBe(403)
  expect((await atHome('POST', `/leads/app/pages/${job!.id}`, { text: 'half' })).status).toBe(400)
  expect(await atHome('POST', `/leads/app/pages/${job!.id}`, ANSWER)).toEqual({ status: 200, body: { ok: true } })
  expect(await asked).toEqual(ANSWER)
})
it('tells the app to come back later while the CRM moves, and concludes nothing', async () => {
  duty.closing = true
  expect(await atHome('GET', '/leads/app/pages')).toMatchObject({ status: 503, body: { code: 'away' } })
  duty.closing = false
  duty.asleep = () => true
  expect(await atHome('GET', '/leads/app/pages')).toMatchObject({ status: 503, body: { code: 'away' } })
})
it('does not hold up the CRM when it has to stop', async () => {
  const app = new AbortController(), poll = atHome('GET', '/leads/app/pages', undefined, app.signal), at = Date.now()
  await new Promise(done => setTimeout(done, 50))
  Object.assign(patience, { message: 5_000, agent: 5_000 })
  await standStill()
  expect(Date.now() - at).toBeLessThan(3_000)
  app.abort()
  expect((await poll).status).toBe(200)
  expect(listAccounts()).toHaveLength(1)
})
