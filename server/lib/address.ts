import type { Context } from 'hono'
import { BASE, DOORS, PORT, TEAM_PORT, WORKSPACE } from './paths.ts'
import { getSetting } from './settings.ts'

/** The outside address of the CRM, such as "https://crm.example.com". Null: only this computer can open it. The one place that knows it: links, cookies and Google's way back ask here. */
export const teamAddress = () => getSetting<string>('team_address')?.replace(/\/+$/, '') || null
const teamHost = () => teamAddress()?.replace(/^https?:\/\//, '').split('/')[0]
/** Its name, when it is one of the owner's own and not one that Cloudflare or Vercel gave the online copy. */
export const ownDomain = () => { const name = teamHost(); return name && !/(\.workers\.dev|\.vercel\.app|^localhost(:\d+)?)$/.test(name) ? name : null }
/** The address of a page for somebody who signs in. */
export const pageFor = (path: string) => `${teamAddress() ?? `http://localhost:${DOORS.includes('home') ? TEAM_PORT : PORT}${BASE}`}${path}`
export const forHere = (token: string) => (WORKSPACE ? `${WORKSPACE}.${token}` : token)

const DEV_PORT = Number(process.env.CRM_WEB_PORT ?? 4748)
const local = (...ports: number[]) => ports.flatMap(p => [`localhost:${p}`, `127.0.0.1:${p}`])
const HOME = new Set(local(PORT, DEV_PORT)), TEAM = new Set(local(DOORS.includes('home') ? TEAM_PORT : PORT))
/** The names this door is called by. Anything else is a trick, or somebody who passes requests on without being asked to. */
export const isHost = (door: 'home' | 'team', host: string | undefined) => !!host && ((door === 'home' ? HOME : TEAM).has(host) || (door === 'team' && host === teamHost()))

/** Whether the browser got here over https. Then its cookies are for this address only. */
export const isSecure = (c: Context) => !/^(localhost|127\.0\.0\.1)(:|$)/.test(c.req.header('host') ?? '')
/** Where somebody is. A server on the internet only sees the one that passed the request on, so that one says it, in the header the host names. Never taken from anywhere else: anybody can write a header. */
export function clientIp(c: Context): string | null {
  const header = process.env.CRM_CLIENT_IP
  if (header) return c.req.header(header)?.split(',')[0].trim() || null
  return (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress ?? null
}
