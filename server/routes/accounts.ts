import { Hono } from 'hono'
import { body } from '../lib/http.ts'
import { accountInput, listAccounts, removeAccount, saveAccount, signedIn } from '../services/accounts.ts'
import { resumeResearch, waitingResearch } from '../workflows/waiting-research.ts'

export const accountsRoutes = new Hono()
const r = accountsRoutes

r.get('/', c => c.json(listAccounts()))
r.post('/', async c => c.json(saveAccount(await body(c, accountInput))))
r.get('/waiting', c => c.json(waitingResearch()))
r.post('/resume', c => c.json({ people: resumeResearch() }))
r.post('/:id/in', c => c.json(signedIn(c.req.param('id'))))
r.delete('/:id', c => c.json(removeAccount(c.req.param('id'))))
