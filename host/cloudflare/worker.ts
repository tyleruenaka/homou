import { DurableObject } from 'cloudflare:workers'
import brought from 'crm:files'
import program from 'crm:program'
import { hasKey, WHICH } from '../../server/host/key.ts'
import { isKnown, known } from '../../server/host/known.ts'
import type { Online } from '../../server/host/online.ts'
import { nowhere, page, wantsData } from '../../server/host/page.ts'
import { addressedTo, isWorkspaceId } from '../../shared/workspaces.ts'
import { backAt, CAPPED, isCapped, isUsedUp, USED_UP } from './limits.ts'
import type { Place } from './place.ts'

type Stub = { fetch(request: Request): Promise<Response>; workspaces(): Promise<string[]> }
type Names<T> = { getByName(name: string): T }
type Env = Record<string, any> & { CRM: Names<Stub>; READER: Names<{ read(job: unknown): Promise<unknown> }> }

/** Cloudflare puts an object away when nothing asks for it, or whenever it likes. The alarm brings it back, so it is never away for longer than this. */
const WAKE = 30_000
/** In here a visitor cannot write anything himself, because it is always overwritten. */
const FROM = 'x-homou-from'
const FIRST = 'crm', objectOf = (env: Env, id: string) => env.CRM.getByName(id || FIRST)

export class Crm extends DurableObject<Env> {
  protected parts!: ReturnType<typeof program>
  private crm!: Online
  private here!: Place
  private alarmed = false
  private workspace!: string
  private next: { promise: Promise<void>; come: () => void } | null = null

  constructor(ctx: ConstructorParameters<typeof DurableObject>[0], env: Env) {
    super(ctx, env)
    // Before anything is written, or it does nothing any more. See update.ts.
    ctx.storage.sql.exec('pragma foreign_keys = OFF')
    this.workspace = this.whoAmI()
    void ctx.blockConcurrencyWhile(() => this.start())
  }
  private whoAmI(): string {
    const { id, storage: { sql } } = this.ctx, name = id?.name
    if (name === FIRST) return ''
    const kept = sql.exec(`select 1 from sqlite_master where name = 'host_me'`).toArray().length ? sql.exec('select id from host_me').toArray()[0]?.id as string : undefined
    if (!name || kept) return kept ?? ''
    sql.exec('create table host_me (id text not null)')
    sql.exec('insert into host_me values (?)', name)
    return name
  }
  /** What the program gets. The tests add to it. */
  protected place(): Place {
    const { ctx, env } = this
    return { storage: ctx.storage, env: { ...env, CRM_WORKSPACE: this.workspace }, brought, reach: (workspace, request) => { const headers = new Headers(request.headers); headers.set('host', new URL(request.url).host); return objectOf(env, workspace).fetch(new Request(request, { headers })) }, read: (job: unknown) => env.READER.getByName(this.workspace || 'reader').read(job), breathe: () => this.breathe(), restart: () => void this.restart() }
  }
  private async start() {
    this.parts = program(this.here = this.place())
    await this.parts.mark()
    this.parts.goBack()
    // The same answer comes again when the CRM opens its data, and then it says so on screen.
    try { this.parts.bringUpToDate() } catch (err) { console.error('[update]', err) }
    await this.checks(true)
    this.crm = await this.parts.online(() => void this.restart())
    await this.stayAwake()
  }
  /** Whether the database checks what belongs together. Only possible while nothing is waiting to be saved. */
  private async checks(on: boolean) {
    const { storage } = this.ctx, now = () => !!storage.sql.exec('pragma foreign_keys').toArray()[0].foreign_keys
    if (now() === on) return
    await storage.sync()
    storage.sql.exec(`pragma foreign_keys = ${on ? 'ON' : 'OFF'}`)
    if (now() !== on) throw new Error('The database keeps its checks as they are')
  }
  private async restart() {
    // An object that ended is only started again when something asks for it.
    await this.ctx.storage.setAlarm(Date.now() + 500)
    await this.ctx.storage.sync()
    this.ctx.abort('The CRM starts again')
  }
  private async stayAwake() {
    if (this.alarmed || !this.parts.running()) return
    this.alarmed = true
    await this.ctx.storage.setAlarm(Date.now() + WAKE)
  }
  private async breathe() {
    if (!this.next) {
      let come = () => {}
      this.next = { promise: new Promise<void>(resolve => { come = resolve }), come }
      await this.ctx.storage.setAlarm(Date.now())
    }
    return this.next!.promise
  }
  /** While the CRM runs, its own timers do the work. This only makes sure that it runs. */
  async alarm() {
    this.parts.again(1)
    this.alarmed = false
    const waiting = this.next
    this.next = null
    await this.stayAwake()
    waiting?.come()
  }
  async workspaces(): Promise<string[]> {
    await this.fetch(new Request('https://crm/api/health'))
    return this.crm.workspaces()
  }
  async fetch(request: Request): Promise<Response> {
    this.parts.again()
    const forHost = new URL(request.url).pathname.startsWith('/api/host/')
    if (!forHost && Date.now() - (this.here.usedUpAt ?? 0) < 60_000) throw new Error(USED_UP)
    // While a copy comes in, a row may arrive before the one it belongs to.
    if (request.method === 'POST' && forHost) await this.checks(!/\/api\/host\/(take|drop)$/.test(request.url))
    const answer = await this.crm.fetch(request, {})
    // It may have started just now, or stopped.
    await this.stayAwake()
    return answer
  }
}
/** Takes pages and PDFs apart. It has no data, and nothing it does can take the CRM with it. */
export class Reader extends DurableObject<Env> {
  async read(job: unknown) { return (await import('crm:reader')).read(job) }
}

const usedUp = (until: number) => page('Your CRM is back <span id="at">at midnight UTC</span>', 'It has used up what Cloudflare gives away for free in a day. Nothing in it is lost, and this page opens it again by itself.', {
  small: 'On Cloudflare\'s plan for $5 a month this does not happen.', headers: { 'retry-after': String(Math.max(60, Math.ceil((until - Date.now()) / 1000))) },
  script: `const at=document.getElementById('at'),day=new Date(${until}),go=Math.max(${until},Date.now())+5e3+Math.random()*6e4
function look(){at.textContent=(day.toDateString()===new Date().toDateString()?'':'tomorrow ')+'at '+day.toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'});document.title='Your CRM is back '+at.textContent;if(Date.now()>go&&navigator.onLine)location.reload()}
look();setInterval(look,15e3)`,
})

export default {
  /** Every 15 minutes, in case the alarm is gone: Cloudflare tries one that fails six times and then gives up, and after a used-up day all of them have failed. */
  async scheduled(_event: unknown, env: Env) {
    const visit = (id: string) => objectOf(env, id).workspaces().catch((err): string[] => { console.error(err); return id ? [] : [...known] })
    await Promise.all((await visit('')).map(visit))
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    const headers = new Headers(request.headers), url = new URL(request.url), api = wantsData(url.pathname, null)
    // Under a domain of one's own Cloudflare lets both through. A password must never travel where others can read it. Only this computer, in the tests, has no https.
    if (url.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(url.hostname)) {
      if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Forbidden', { status: 403 })
      url.protocol = 'https:'
      return new Response(null, { status: 308, headers: { location: url.href } })
    }
    headers.set(FROM, request.headers.get('cf-connecting-ip') ?? '')
    try {
      const said = url.pathname.startsWith('/api/host/') && hasKey(request.headers.get('authorization'), env.CRM_HOST_KEY ?? '') ? request.headers.get(WHICH) : null, { id, path } = said === null ? addressedTo(url.pathname + url.search) : { id: said, path: url.pathname + url.search }
      if (id && !(said === null ? await isKnown(id, () => objectOf(env, '').workspaces()) : isWorkspaceId(id))) return nowhere(wantsData(url.pathname, headers.get('accept')))
      const sent = new Request(request, { headers }), answer = await objectOf(env, id).fetch(id ? new Request(new URL(path, url), sent) : sent), out = new Response(answer.body, answer)
      out.headers.set('strict-transport-security', 'max-age=31536000')
      return out
    } catch (err) {
      console.error(err)
      if (isUsedUp(err)) return api ? Response.json({ error: USED_UP, code: 'used_up', data: { until: backAt() } }, { status: 503 }) : usedUp(backAt())
      if (api) return Response.json({ error: isCapped(err) ? CAPPED : 'Your CRM is starting. Try again in a moment.', code: 'host_away' }, { status: 503 })
      return isCapped(err) ? page('Your CRM has stopped', CAPPED) : page('Your CRM is starting', 'This page opens it by itself in a moment.', { again: 5 })
    }
  },
}
