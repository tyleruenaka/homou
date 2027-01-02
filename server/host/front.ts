import http, { type IncomingMessage, type RequestListener, type ServerResponse } from 'node:http'
import https from 'node:https'
import { pipeline } from 'node:stream'
import { addressedTo, baseOf } from '../../shared/workspaces.ts'
import { AppError } from '../lib/errors.ts'
import { nowhere, onItsWay, refusal, wantsData } from './page.ts'

const OF_ONE_LINE = /^(connection|keep-alive|proxy-connection|te|trailer|upgrade)$/i
export const passedOn = (raw: string[]) => raw.filter((_, i) => !OF_ONE_LINE.test(raw[i - (i % 2)]))

export async function send(res: ServerResponse, said: Response) {
  const answer = Buffer.from(await said.arrayBuffer())
  if (!res.headersSent) res.writeHead(said.status, Object.fromEntries(said.headers)).end(answer)
}
export const isData = (req: IncomingMessage) => wantsData(req.url!, req.headers.accept)
export const AWAY = 'workspace_away', starting = () => new AppError('It opens by itself in a moment.', { status: 503, code: AWAY })

export function pass(req: IncomingMessage, res: ServerResponse, to: http.RequestOptions, headers = passedOn(req.rawHeaders)) {
  const drain = () => { req.unpipe(inner); req.resume() }
  const inner = (to.protocol === 'https:' ? https : http).request({ ...to, method: req.method, headers: [...headers, 'connection', 'keep-alive'], agent: false }, said => {
    drain()
    res.writeHead(said.statusCode!, said.statusMessage, passedOn(said.rawHeaders))
    res.flushHeaders()
    pipeline(said, res, () => {})
  })
  inner.on('error', () => { drain(); if (res.headersSent) res.destroy(); else if (!res.destroyed) stay(req, res, starting()) })
  res.on('close', () => inner.destroy())
  req.pipe(inner)
}
const stay = (req: IncomingMessage, res: ServerResponse, err: AppError) => void send(res, refusal(isData(req), err.status, err.code === AWAY ? 'This workspace is starting' : 'This workspace could not be opened', err.message, err.code, { again: err.code === AWAY ? 3 : undefined }))

export type Moved = { to: string | null; id?: string }
export const front = (mine: RequestListener, find: (id: string, req: IncomingMessage) => Promise<number> | Moved | null): RequestListener => (req, res) => {
  const { id, path } = addressedTo(req.url!)
  if (!id) return mine(req, res)
  const at = find(id, req)
  if (!at) return void send(res, nowhere(isData(req)))
  if ('then' in at) return void at.then(port => { if (!res.destroyed) pass(req, res, { host: '127.0.0.1', port, path }) }).catch((err: Error) => stay(req, res, err instanceof AppError ? err : new AppError('This request cannot be passed on.', { status: 400, code: 'bad' })))
  if (at.to === null || isData(req)) return void send(res, onItsWay(isData(req)))
  res.writeHead(307, { location: `${at.to}${baseOf(at.id ?? id)}${path.replace(/^[/\\]+/, '/')}`, 'cache-control': 'no-store' }).end()
}
