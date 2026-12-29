import { serve } from '@hono/node-server'
import { online } from '../server/host/online.ts'
import { PORT } from '../server/lib/paths.ts'

const crm = await online({ restart: () => process.exit(0), reach: (id, request) => fetch(new Request(`${process.env.BESIDE}/${id || 'first'}${new URL(request.url).pathname}`, request)) })
const server = serve({ fetch: (request, env) => (new URL(request.url).pathname === '/__workspaces' ? Response.json(crm.workspaces()) : crm.fetch(request, env)), port: PORT, hostname: '127.0.0.1' })
process.on('unhandledRejection', err => console.error('[unhandled]', err))
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => { server.close(); void crm.stop().finally(() => process.exit(0)) })
