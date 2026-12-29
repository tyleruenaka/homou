import { beforeAll, expect, it, vi } from 'vitest'
import { FIRST_ID } from '../shared/team.ts'

vi.hoisted(() => Object.assign(process.env, { CRM_HOST: 'vercel', HOMOU_MEMORY: '2', HOMOU_REGION: 'fra1', HOMOU_ADDRESS: 'http://127.0.0.1:1', HOMOU_DOOR: 'x' }))
const { keeper } = await import('../server/lib/inside.ts'), { sqlite } = await import('../server/db/index.ts'), { ADA, ask, makeTeam } = await import('./team-world.ts')

beforeAll(() => { makeTeam(); keeper.ids = () => ['acme2345']; sqlite.prepare(`update members set role = 'owner' where id = ?`).run(ADA) })

it('tells only the first person how many workspaces there are, because another owner may not be in all of them', async () => {
  const seen = async (who: string) => { const { memory, workspaces } = await (await ask(who, 'GET', '/host')).json() as { memory: object; workspaces?: number }; return { memory, workspaces } }, memory = { gb: 2, region: 'fra1', next: null, problem: null }
  expect([await seen(FIRST_ID), await seen(ADA)]).toEqual([{ memory, workspaces: 2 }, { memory, workspaces: undefined }])
  const no = await ask(ADA, 'POST', '/host/memory', { gb: 4 })
  expect([no.status, await no.json()]).toMatchObject([403, { code: 'no_right' }])
})
