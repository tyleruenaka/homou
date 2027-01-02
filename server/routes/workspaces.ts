import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { FIRST_ID } from '../../shared/team.ts'
import { visitorOf } from '../lib/door.ts'
import { AppError } from '../lib/errors.ts'
import { body } from '../lib/http.ts'
import { deleteThis, leaving } from '../services/delete-workspace.ts'
import { addWorkspace, workspacesOf } from '../services/workspaces.ts'

export const workspacesRoutes = new Hono()
workspacesRoutes.get('/', async c => c.json(await workspacesOf(visitorOf(c))))
workspacesRoutes.post('/', async c => {
  const { name } = await body(c, z.object({ name: z.string().trim().min(1, 'Give it a name').max(100, 'Use at most 100 characters') }))
  if (visitorOf(c).person.id !== FIRST_ID) throw new AppError('Only the person who set Homou up can add a workspace.', { status: 403, code: 'no_right' })
  return c.json(await addWorkspace(name))
})
const onlyFirst = (c: Context) => { if (visitorOf(c).person.id !== FIRST_ID) throw new AppError('Only the person who set Homou up can delete a workspace.', { status: 403, code: 'no_right' }) }
workspacesRoutes.get('/leaving', async c => { onlyFirst(c); return c.json(await leaving()) })
workspacesRoutes.post('/delete', async c => { onlyFirst(c); return c.json(await deleteThis(await body(c, z.object({ confirm: z.string(), anyway: z.boolean().default(false) })))) })
