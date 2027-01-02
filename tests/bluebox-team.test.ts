import { afterAll, beforeAll, expect, it } from 'vitest'
import { app } from '../server/app.ts'
import { FIRST_ID } from '../shared/team.ts'
import { startFakeBluebox } from './fake-bluebox.ts'
import { ADA, ask, KIM, makeTeam, signIn } from './team-world.ts'

let bluebox: Awaited<ReturnType<typeof startFakeBluebox>>
beforeAll(async () => { makeTeam(); bluebox = await startFakeBluebox() })
afterAll(() => bluebox.stop())
const said = async (who: string, method: string, to: string, body?: unknown) => { const res = await ask(who, method, to, body); return { status: res.status, body: await res.json() as any } }
const here = async (method: string, to: string, body?: unknown) => (await app.request(`http://localhost:4747/api${to}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }, { door: 'home' })).json() as any

it('is only used at the computer it runs on, and not by whoever signs in from their own', async () => {
  signIn(FIRST_ID)
  expect((await said(FIRST_ID, 'POST', '/phone/bluebox/connect', { url: bluebox.url })).body).toMatchObject({ code: 'not_here' })
  for (const who of [KIM, ADA]) expect((await said(who, 'POST', '/phone/bluebox/connect', { url: bluebox.url })).status).toBe(403)
  expect(await here('POST', '/phone/bluebox/connect', { url: bluebox.url })).toMatchObject({ on: true, here: true })
  expect((await said(KIM, 'GET', '/phone/bluebox')).body).toMatchObject({ on: true, here: false })
  expect((await said(KIM, 'GET', '/connections')).body.phone).toMatchObject({ connected: false, bluebox: false })
  expect((await said(KIM, 'POST', '/phone/dial', { phone: '+14155550177' })).body).toMatchObject({ connected: false, provider: null })
  expect(bluebox.asked).toEqual([])
  expect(await here('POST', '/phone/dial', { phone: '+14155550177' })).toMatchObject({ connected: true, provider: 'bluebox' })
})
