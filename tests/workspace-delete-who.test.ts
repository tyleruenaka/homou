import { describe, expect, it } from 'vitest'
import { B, join, olive, statusOf } from './three-workspaces.ts'

describe('who may delete a workspace', () => {
  it('is only the person who set Homou up, and no other owner', async () => {
    const { id, who } = await join(B, 'kim', { role: 'owner' })
    expect(statusOf(B, id)).toBe('active')
    expect(await who.get(B, '/workspaces/leaving')).toMatchObject({ status: 403, json: { code: 'no_right' } })
    expect(await who.post(B, '/workspaces/delete', { confirm: 'Bakery' })).toMatchObject({ status: 403, json: { code: 'no_right' } })
    expect(await olive.get(B, '/workspaces/leaving')).toMatchObject({ status: 200, json: { name: 'Bakery', only: false, stop: null } })
  }, 30_000)
})
