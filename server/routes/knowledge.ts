import { Hono } from 'hono'
import { z } from 'zod'
import { body } from '../lib/http.ts'
import { note } from '../services/audit.ts'
import { connectGithub, disconnectGithub, githubStatus, listFolders, listRepos } from '../providers/github.ts'
import { connectSearch, disconnectSearch } from '../providers/perplexity.ts'
import { connectionCards } from '../services/connection-tests.ts'
import { addKnowledge, getPage, knowledgeInput, listKnowledge, listPages, removeKnowledge, saveKnowledge, searchKnowledge, syncKnowledge } from '../services/knowledge.ts'

/** See docs/api.md for what belongs here. */
export const knowledgeRoutes = new Hono()

knowledgeRoutes.get('/', c => c.json(listKnowledge(c.req.query('agentId'))))
knowledgeRoutes.post('/', async c => c.json(addKnowledge(await body(c, knowledgeInput)), 201))
/** Which pieces a question finds, for "Ask what it knows". AI looks in the pages and in the code apart from each other, so neither pushes the other out. */
knowledgeRoutes.get('/search', c => {
  const { q = '', agentId, company } = c.req.query(), find = (only: 'text' | 'code', limit: number) => searchKnowledge(q.slice(0, 1000), { agentId, companyOnly: company === '1', only, limit })
  return c.json([...find('text', 4), ...find('code', 2)])
})

knowledgeRoutes.get('/github', c => c.json(githubStatus()))
knowledgeRoutes.post('/github/connect', async c => { const now = await connectGithub(await body(c, z.discriminatedUnion('mode', [z.object({ mode: z.literal('mac') }), z.object({ mode: z.literal('token'), token: z.string().trim().min(1).max(500) })]))); note('connected', { detail: { name: 'GitHub' } }); return c.json(now) })
knowledgeRoutes.post('/github/disconnect', c => { note('disconnected', { detail: { name: 'GitHub' } }); return c.json(disconnectGithub()) })
knowledgeRoutes.get('/github/repos', async c => c.json(await listRepos(c.req.query('search'))))
knowledgeRoutes.get('/github/folders', async c => c.json(await listFolders(c.req.query('repo') ?? '')))

knowledgeRoutes.post('/search/connect', async c => { await connectSearch((await body(c, z.object({ key: z.string().trim().min(1).max(500) }))).key); note('connected', { detail: { name: 'Perplexity search' } }); return c.json(connectionCards()) })
knowledgeRoutes.post('/search/disconnect', c => { disconnectSearch(); note('disconnected', { detail: { name: 'Perplexity search' } }); return c.json(connectionCards()) })

knowledgeRoutes.patch('/:id', async c => c.json(saveKnowledge(c.req.param('id'), await body(c, knowledgeInput))))
knowledgeRoutes.delete('/:id', c => c.json(removeKnowledge(c.req.param('id'))))
knowledgeRoutes.post('/:id/sync', c => c.json(syncKnowledge(c.req.param('id'))))
knowledgeRoutes.get('/:id/pages', c => c.json(listPages(c.req.param('id'), c.req.query('search'))))
knowledgeRoutes.get('/:id/page', c => c.json(getPage(c.req.param('id'), c.req.query('path') ?? '')))
