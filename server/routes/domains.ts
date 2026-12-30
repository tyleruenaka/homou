import { Hono } from 'hono'
import { z } from 'zod'
import { body } from '../lib/http.ts'
import { addDomain, buyDomain, changeDomain, checkDomains, domainPerson, domainsView, forgetDomain, lookAtDomain, searchDomains } from '../services/domains.ts'

export const domainsRoutes = new Hono()
const text = z.string().trim().max(300), cents = z.number().int().min(0)
const person = z.object({ name: text, organization: text, email: text, phone: text, street: text, city: text, state: text, postal: text, country: text.transform(v => v.toUpperCase()) })
const order = z.object({ name: text, years: z.number().int().min(1).max(10).default(1), autoRenew: z.boolean().default(true), person, firstCents: cents, renewCents: cents.nullable(), currency: z.string().length(3), siteId: z.string().max(64).nullable().default(null) })
const use = z.discriminatedUnion('kind', [z.object({ kind: z.literal('site'), siteId: z.string().max(64) }), z.object({ kind: z.literal('forward'), to: z.string().trim().min(1, 'Where should it lead? Type a web address.').max(1_000), keepPath: z.boolean().default(true) }), z.object({ kind: z.literal('none') })])

domainsRoutes.get('/', async c => c.json(await domainsView()))
domainsRoutes.get('/search', async c => c.json(await searchDomains(c.req.query('q') ?? '')))
domainsRoutes.post('/check', async c => c.json(await checkDomains((await body(c, z.object({ names: z.array(text).min(1).max(20) }))).names)))
domainsRoutes.get('/person', c => c.json(domainPerson()))
domainsRoutes.post('/buy', async c => c.json(await buyDomain(await body(c, order)), 201))
domainsRoutes.post('/', async c => c.json(await addDomain((await body(c, z.object({ host: z.string().trim().min(1, 'Which domain? It looks like example.com.').max(300) }))).host), 201))
domainsRoutes.patch('/:id', async c => c.json(await changeDomain(c.req.param('id'), await body(c, z.object({ use: use.optional(), www: z.boolean().optional(), autoRenew: z.boolean().optional(), replace: z.boolean().optional() })))))
domainsRoutes.post('/:id/look', async c => c.json(await lookAtDomain(c.req.param('id'))))
domainsRoutes.delete('/:id', async c => { await forgetDomain(c.req.param('id')); return c.json({ ok: true }) })
