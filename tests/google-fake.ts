import { createHash } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import type { SignInView } from '../shared/views.ts'

type Part = { mimeType: string; filename: string; headers: { name: string; value: string }[]; body: { size: number; data?: string; attachmentId?: string }; parts?: Part[] }
export type FakeMail = { id: string; threadId: string; labelIds: string[]; internalDate: string; historyId: string; payload: Part; raw: string }
type FakeEvent = Record<string, any> & { id: string; status: string; seq: number }
type App = { request: (url: string, init?: RequestInit, env?: { door: string }) => Response | Promise<Response> }
const HEADERS = { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }
type Reply = { status: number; body?: unknown; headers?: Record<string, string> }
/** 'drop' cuts the line before Google acts, 'act then drop' right after. */
type Trouble = { match: RegExp; times: number; reply: Reply | 'drop' | 'act then drop' }
/** The owner's Google app. Anyone may sign in with it, unless a Workspace says otherwise. */
export const APP = { id: '998877665544-crmapp0000.apps.googleusercontent.com', secret: 'GOCSPX-the-right-secret-1' }
/** One in Personal mode, which only lets in the account that made it. Older copies of the CRM had one of these for the main account. */
export const PERSONAL = { id: '112233445566-personal00.apps.googleusercontent.com', secret: 'GOCSPX-personal-secret-2' }
const SCOPE = 'https://www.googleapis.com/auth/'
/** A company at Google. `strict`: its administrator has to trust an app before anyone there can use it. */
type Workspace = { domain: string; strict: boolean; trusted: Set<string> }
/** Google shows a page of its own and never sends the browser back. */
export class GoogleSaysNo extends Error {}

export const googleError = (status: number, reason: string, message = reason): Reply => ({ status, body: { error: { code: status, message, errors: [{ reason, message }] } } })
const b64 = (s: string | Buffer) => Buffer.from(s).toString('base64url')

function parseMime(raw: string, files: Map<string, Buffer>): Part {
  const cut = raw.indexOf('\r\n\r\n')
  const headers = raw.slice(0, cut).replace(/\r\n[ \t]+/g, ' ').split('\r\n').map(line => ({ name: line.slice(0, line.indexOf(':')), value: line.slice(line.indexOf(':') + 1).trim() }))
  const get = (n: string) => headers.find(h => h.name.toLowerCase() === n)?.value ?? ''
  const body = raw.slice(cut + 4), type = get('content-type') || 'text/plain', mimeType = type.split(';')[0].trim()
  const boundary = /boundary="?([^";]+)/.exec(type)?.[1]
  if (boundary) return { mimeType, filename: '', headers, body: { size: 0 }, parts: body.split(`--${boundary}`).slice(1, -1).map(p => parseMime(p.replace(/^\r\n/, '').replace(/\r\n$/, ''), files)) }
  const encoding = get('content-transfer-encoding').toLowerCase()
  const data = encoding === 'base64' ? Buffer.from(body, 'base64')
    : encoding === 'quoted-printable' ? Buffer.from(body.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1') : Buffer.from(body, 'latin1')
  const filename = decodeURIComponent(/filename(?:\*0?\*?)?=(?:utf-8'')?"?([^";]+)/i.exec(get('content-disposition'))?.[1] ?? '')
  if (!filename) return { mimeType, filename, headers, body: { size: data.length, data: b64(data) } }
  const attachmentId = `att${files.size + 1}`
  files.set(attachmentId, data)
  return { mimeType, filename, headers, body: { size: data.length, attachmentId } }
}

/** One Gmail account. IDs start over in each, so the same one means a different email in another account. */
export class FakeAccount {
  email: string
  aliases: string[] = []
  /** What is granted. Null is whatever was asked for. */
  grant: string[] | null = null
  revoked = false
  refreshes = 0
  mail = new Map<string, FakeMail>()
  oldestHistory = 0
  rewriteMessageIds = false
  /** Where an email to yourself ends up. A filter may keep it out of the inbox. */
  selfLabels = ['UNREAD', 'SENT', 'INBOX']
  /** Every sign-in gets one, and the older ones keep working. */
  refreshTokens: string[] = []
  /** The app each of them was made for. */
  madeFor = new Map<string, { clientId: string; scopes: string[] }>()
  /** Where Gmail files what arrives from the others. */
  lands = ['INBOX', 'UNREAD']
  /** Other accounts, so that what one sends to another arrives there. */
  neighbors: FakeAccount[] = []
  protected troubles: Trouble[] = []
  protected files = new Map<string, Buffer>()
  protected history: { id: number; record: any }[] = []
  /** What each access token may be used for. */
  protected live = new Map<string, string[]>()
  events = new Map<string, FakeEvent>()
  /** Calendars of this account besides its own, by their id. */
  calendars = new Map<string, { summary: string; accessRole: string; events: Map<string, FakeEvent> }>()
  oldestSync = 0
  /** The administrator switched Google Meet off. */
  noMeet = false
  /** Google needs a while for the link, and says it with a later change. */
  slowMeet = false
  /** Google takes the event and says in its answer that there will be no link. */
  failMeet = false
  protected seq = 1000
  /** What Google allows one mailbox in a minute, for an app made since May 2026: developers.google.com/workspace/gmail/api/reference/quota. Counted only where a test sets how long its minute is. */
  minuteMs = 0
  private spent: { at: number; units: number }[] = []
  /** What a request costs, by Google's own table. */
  private overAllowance(method: string, path: string, full: boolean) {
    if (!this.minuteMs) return false
    const units = path.endsWith('/send') ? 100 : path === '/upload/messages' ? 25 : path.endsWith('/trash') ? 20 : path.includes('/attachments/') ? 20 : path.includes('/threads/') ? (full ? 120 : 40) : path.endsWith('/batchModify') ? 50 : /\/messages\/[^/]+$/.test(path) && method === 'GET' ? (full ? 60 : 20) : path.endsWith('/messages') ? 5 : path.endsWith('/history') ? 2 : 1
    this.spent = this.spent.filter(x => Date.now() - x.at < this.minuteMs)
    if (this.spent.reduce((n, x) => n + x.units, units) > 6_000) return true
    this.spent.push({ at: Date.now(), units })
    return false
  }
  constructor(email: string) { this.email = email }

  trouble(match: RegExp, reply: Trouble['reply'], times = 1) { this.troubles.push({ match, times, reply }) }
  calm() { this.troubles = [] }
  troubleFor(key: string) { return this.troubles.find(t => t.match.test(key) && t.times > 0) }
  expireTokens() { this.live.clear() }
  knows(token: string) { return this.live.has(token) }
  may(token: string, scope: string) { return !!this.live.get(token)?.some(s => s === `${SCOPE}${scope}`) }
  newToken(scopes: string[], clientId?: string) {
    const token = `at-${crypto.randomUUID()}`
    this.live.set(token, scopes)
    if (clientId) { this.revoked = false; const refresh = `rt-${crypto.randomUUID()}`; this.refreshTokens.push(refresh); this.madeFor.set(refresh, { clientId, scopes }) }
    return token
  }
  signOut() { this.revoked = true; this.live.clear(); this.refreshTokens = [] }
  forgetHistory() { this.oldestHistory = this.seq }

  protected record(record: any) { this.history.push({ id: ++this.seq, record }) }
  deliver(raw: string, opts: { labels?: string[]; at?: number; threadId?: string } = {}): FakeMail {
    const id = `m${++this.seq}`
    const mail: FakeMail = { id, threadId: opts.threadId ?? `t${this.seq}`, labelIds: opts.labels ?? ['INBOX', 'UNREAD'], internalDate: String(opts.at ?? Date.now()), historyId: String(this.seq), payload: parseMime(raw.replace(/\r?\n/g, '\r\n'), this.files), raw }
    this.mail.set(id, mail)
    this.record({ messagesAdded: [{ message: { id, threadId: mail.threadId, labelIds: mail.labelIds } }] })
    return mail
  }
  write(from: string, body: string, opts: { to?: string; subject?: string; headers?: string; labels?: string[]; at?: number; threadId?: string } = {}) {
    return this.deliver(`From: ${from}\nTo: ${opts.to ?? this.email}\nSubject: ${opts.subject ?? 'Hello'}\nMessage-ID: <${crypto.randomUUID()}@mail.test>\n${opts.headers ? `${opts.headers}\n` : ''}Content-Type: text/plain; charset="UTF-8"\n\n${Buffer.from(body).toString('latin1')}`, opts)
  }
  relabel(id: string, add: string[], remove: string[]) {
    const m = this.mail.get(id)!
    m.labelIds = [...m.labelIds.filter(l => !remove.includes(l)), ...add]
    const message = { id, threadId: m.threadId, labelIds: m.labelIds }
    if (add.length) this.record({ labelsAdded: [{ message, labelIds: add }] })
    if (remove.length) this.record({ labelsRemoved: [{ message, labelIds: remove }] })
  }
  /** Deleted for good, which skips the bin or empties it. */
  destroy(id: string) { const m = this.mail.get(id)!; this.mail.delete(id); this.record({ messagesDeleted: [{ message: { id, threadId: m.threadId } }] }) }
  header(id: string, name: string) { return this.mail.get(id)!.payload.headers.find(h => h.name.toLowerCase() === name.toLowerCase())?.value }
  sent() { return [...this.mail.values()].filter(m => m.labelIds.includes('SENT')) }

  protected search(q: string, spamToo = false) {
    const get = (m: FakeMail, n: string) => this.header(m.id, n)?.toLowerCase() ?? ''
    const any = [...(/\{(.*)\}/.exec(q)?.[1] ?? '').matchAll(/(from|to|cc):(\S+)/g)]
    const id = /rfc822msgid:(\S+)/.exec(q)?.[1], after = Number(/after:(\d+)/.exec(q)?.[1] ?? 0) * 1000, before = Number(/before:(\d+)/.exec(q)?.[1] ?? 1e12) * 1000, only = /(?:^| )to:(\S+)/.exec(q.replace(/\{.*\}/, ''))?.[1]
    return [...this.mail.values()].filter(m => (spamToo || !m.labelIds.some(l => l === 'SPAM' || l === 'TRASH')) && Number(m.internalDate) >= after && Number(m.internalDate) < before
      && (!id || this.header(m.id, 'Message-ID') === `<${id}>`) && (!/(^| )in:sent/.test(q) || m.labelIds.includes('SENT')) && (!/(^| )in:inbox/.test(q) || m.labelIds.includes('INBOX')) && (!only || get(m, 'to').includes(only)) && (!any.length || any.some(([, field, a]) => get(m, field).includes(a))))
      .sort((a, b) => Number(b.internalDate) - Number(a.internalDate))
  }
  protected send(raw: string, meta: { threadId?: string }, storeOnly = false): Reply {
    const probe = parseMime(raw, new Map()), get = (n: string) => probe.headers.find(h => h.name.toLowerCase() === n)?.value ?? ''
    if (!/@/.test(get('to'))) return googleError(400, 'invalidArgument', 'Invalid To header')
    const thread = meta.threadId ? [...this.mail.values()].filter(m => m.threadId === meta.threadId) : []
    if (meta.threadId && !thread.length) return googleError(404, 'notFound', 'Requested entity was not found.')
    const refs = `${get('references')} ${get('in-reply-to')}`
    const plain = (s = '') => s.replace(/^(\s*re\s*:)+/i, '').trim().toLowerCase()
    const joins = thread.some(m => refs.includes(this.header(m.id, 'Message-ID') ?? '-') && plain(this.header(m.id, 'Subject')) === plain(get('subject')))
    if (storeOnly) {
      const { id, threadId, labelIds } = this.deliver(raw, { labels: get('from').toLowerCase().includes(this.email) ? ['SENT'] : [], threadId: joins ? meta.threadId : undefined })
      return { status: 200, body: { id, threadId, labelIds } }
    }
    const text = this.rewriteMessageIds ? raw.replace(/^Message-ID: .*$/im, `Message-ID: <CA${crypto.randomUUID()}@mail.gmail.com>`) : raw
    const to = `${get('to')} ${get('cc')} ${get('bcc')}`.toLowerCase()
    // What you send to yourself is one email with both labels, and not two.
    const m = this.deliver(text, { labels: to.includes(this.email) ? this.selfLabels : ['SENT'], threadId: joins ? meta.threadId : undefined })
    for (const other of this.neighbors) if (to.includes(other.email)) other.deliver(text.replace(/^Bcc: .*\r?\n/im, ''), { labels: other.lands })
    return { status: 200, body: { id: m.id, threadId: m.threadId, labelIds: m.labelIds } }
  }

  /** The Gmail requests, for this account. */
  gmail(method: string, url: URL, body: any, type: string): Reply {
    const path = url.pathname, q = url.searchParams
    if (this.overAllowance(method, path, q.get('format') === 'full')) return googleError(403, 'rateLimitExceeded', "Quota exceeded for quota metric 'Total quota units' and limit 'Units per minute per user'")
    if (path === '/gmail/profile') return { status: 200, body: { emailAddress: this.email, historyId: String(this.seq) } }
    if (path === '/gmail/settings/sendAs') return { status: 200, body: { sendAs: [this.email, ...this.aliases].map(sendAsEmail => ({ sendAsEmail })) } }
    if (path === '/gmail/history') {
      const start = Number(q.get('startHistoryId'))
      if (start < this.oldestHistory) return googleError(404, 'notFound', 'Requested entity was not found.')
      const from = Number(q.get('pageToken') ?? 0), rows = this.history.filter(h => h.id > start)
      return { status: 200, body: { history: rows.slice(from, from + 3).map(h => ({ id: String(h.id), ...h.record })), historyId: String(this.seq), ...(rows.length > from + 3 && { nextPageToken: String(from + 3) }) } }
    }
    if (path === '/gmail/messages') {
      const found = this.search(q.get('q') ?? '', q.get('includeSpamTrash') === 'true'), from = Number(q.get('pageToken') ?? 0), size = Math.min(Number(q.get('maxResults') ?? 100), 4)
      return { status: 200, body: { messages: found.slice(from, from + size).map(({ id, threadId }) => ({ id, threadId })), ...(found.length > from + size && { nextPageToken: String(from + size) }) } }
    }
    const thread = /^\/gmail\/threads\/([^/]+)$/.exec(path)
    if (thread) { const all = [...this.mail.values()].filter(m => m.threadId === thread[1]); return all.length ? { status: 200, body: { id: thread[1], messages: all.map(({ id, threadId, labelIds }) => ({ id, threadId, labelIds })) } } : googleError(404, 'notFound', 'Requested entity was not found.') }
    if (path === '/gmail/messages/batchModify') { for (const id of body.ids) if (this.mail.has(id)) this.relabel(id, body.addLabelIds ?? [], body.removeLabelIds ?? []); return { status: 204 } }
    const trash = method === 'POST' && /^\/gmail\/messages\/([^/]+)\/trash$/.exec(path)
    if (trash) { const m = this.mail.get(trash[1]); if (!m) return googleError(404, 'notFound'); this.relabel(m.id, ['TRASH'], ['INBOX']); return { status: 200, body: { id: m.id, threadId: m.threadId, labelIds: m.labelIds } } }
    const attachment = /^\/gmail\/messages\/[^/]+\/attachments\/(.+)$/.exec(path)
    if (attachment) { const data = this.files.get(attachment[1]); return data ? { status: 200, body: { size: data.length, data: b64(data) } } : googleError(404, 'notFound') }
    const one = /^\/gmail\/messages\/([^/]+)$/.exec(path)
    if (one) {
      const m = this.mail.get(one[1])
      if (!m) return googleError(404, 'notFound')
      const { raw: _, ...view } = m
      if (q.get('format') !== 'metadata') return { status: 200, body: view }
      const wanted = q.getAll('metadataHeaders').map(h => h.toLowerCase())
      return { status: 200, body: { ...view, payload: { mimeType: m.payload.mimeType, headers: m.payload.headers.filter(h => wanted.includes(h.name.toLowerCase())) } } }
    }
    if (/^\/upload\/messages(\/send)?$/.test(path) && q.get('uploadType') === 'multipart' && type.startsWith('multipart/related')) {
      const edge = /boundary="([^"]+)"/.exec(type)![1], [, meta, mime] = (body as Buffer).toString('latin1').split(`--${edge}`)
      if (!/Content-Type: message\/rfc822/.test(mime)) return googleError(400, 'badRequest')
      return this.send(mime.slice(mime.indexOf('\r\n\r\n') + 4).replace(/\r\n$/, ''), JSON.parse(meta.slice(meta.indexOf('\r\n\r\n') + 4)), path === '/upload/messages')
    }
    return googleError(404, 'notFound', `Fake Gmail has no ${method} ${path}`)
  }

  /** Someone changing the calendar in Google itself. */
  putEvent(e: Record<string, any> & { id: string }, events = this.events) {
    const event = { status: 'confirmed', ...events.get(e.id), ...e, seq: ++this.seq } as FakeEvent
    events.set(e.id, event)
    return event
  }
  addCalendar(id: string, summary: string, accessRole = 'owner') { this.calendars.set(id, { summary, accessRole, events: new Map() }); return this.calendars.get(id)! }
  forgetSync() { this.oldestSync = this.seq }

  /** The Calendar requests, for this account. */
  calendar(method: string, url: URL, body: any, token: string): Reply {
    const path = url.pathname, q = url.searchParams
    if (path === '/calendarList') return this.may(token, 'calendar.calendarlist.readonly') ? { status: 200, body: { items: [{ id: this.email, summary: this.email, primary: true, accessRole: 'owner', backgroundColor: '#9fe1e7' }, ...[...this.calendars].map(([id, c]) => ({ id, summary: c.summary, accessRole: c.accessRole, backgroundColor: '#16a765' }))] } } : googleError(403, 'insufficientPermissions')
    if (!this.may(token, 'calendar.events')) return googleError(403, 'insufficientPermissions')
    const busy = (e: FakeEvent) => e.status !== 'cancelled' && e.transparency !== 'transparent'
    if (path === '/freeBusy') return { status: 200, body: { calendars: Object.fromEntries((body.items as { id: string }[]).map(({ id }) => { const c = id === 'primary' ? this : this.calendars.get(id); return [id, c ? { busy: [...c.events.values()].filter(busy).map(e => ({ start: new Date(e.start.dateTime ?? e.start.date).toISOString(), end: new Date(e.end.dateTime ?? e.end.date).toISOString() })) } : { errors: [{ reason: 'notFound' }] }] })) } }
    const of = /^\/calendars\/([^/]+)(\/events(?:\/[^/]+)?)$/.exec(path), calendarId = of && decodeURIComponent(of[1])
    const events = !calendarId || calendarId === 'primary' || calendarId === this.email ? this.events : this.calendars.get(calendarId)?.events
    if (!events) return googleError(404, 'notFound')
    const event = /^\/(?:calendar|events)(?:\/([^/]+))?$/.exec(of ? of[2] : path)
    if (!event) return googleError(404, 'notFound', `Fake Google has no ${method} ${path}`)
    const existing = event[1] ? events.get(event[1]) : undefined
    const view = ({ seq: _, ...e }: FakeEvent) => e, asking = (statusCode: string) => ({ conferenceData: { createRequest: { status: { statusCode } } } })
    const check = (e: any) => ['start', 'end'].every(k => (e[k]?.dateTime ? !e[k].date : e[k]?.date)) ? null : googleError(400, 'invalid', 'Start and end times must either both be date or both be dateTime.')
    if (method === 'GET' && !event[1]) {
      const token = q.get('syncToken')
      if (token && (q.get('timeMin') || q.get('timeMax') || q.get('orderBy'))) return googleError(400, 'invalid', 'syncToken cannot be combined')
      if (token && Number(token) < this.oldestSync) return googleError(410, 'fullSyncRequired')
      const rows = [...events.values()].filter(e => (token ? e.seq > Number(token) : e.status !== 'cancelled' && !q.get('maxResults')?.match(/^1$/)
        && Date.parse(e.end.dateTime ?? e.end.date) > Date.parse(q.get('timeMin')!) && Date.parse(e.start.dateTime ?? e.start.date) < Date.parse(q.get('timeMax')!)))
      const from = Number(q.get('pageToken') ?? 0)
      return { status: 200, body: { accessRole: events === this.events ? 'owner' : this.calendars.get(calendarId!)!.accessRole, items: rows.slice(from, from + 2).map(e => (e.status === 'cancelled' ? { id: e.id, status: 'cancelled' } : view(e))), ...(rows.length > from + 2 ? { nextPageToken: String(from + 2) } : { nextSyncToken: String(this.seq) }) } }
    }
    if (method === 'POST') {
      if (!/^[a-v0-9]{5,1024}$/.test(body.id)) return googleError(400, 'invalid', 'Invalid resource id value.')
      if (events.has(body.id)) return googleError(409, 'duplicate', 'The requested identifier already exists.')
      const { conferenceData, ...values } = body
      if (conferenceData && this.noMeet) return googleError(400, 'invalid', 'Invalid conference type value.')
      const meet = !conferenceData || q.get('conferenceDataVersion') !== '1' ? {} : this.failMeet ? asking('failure') : this.slowMeet ? asking('pending') : { hangoutLink: 'https://meet.google.com/abc-defg-hij' }
      return check(values) ?? { status: 200, body: view(this.putEvent({ ...values, ...meet, htmlLink: `https://calendar.google.com/${body.id}` }, events)) }
    }
    if (!existing) return googleError(404, 'notFound')
    if (method === 'GET') return { status: 200, body: view(existing) }
    if (method === 'DELETE') { if (existing.status === 'cancelled') return googleError(410, 'deleted', 'Resource has been deleted'); this.putEvent({ id: existing.id, status: 'cancelled' }, events); return { status: 204 } }
    const { conferenceData, ...values } = body, asked = q.get('conferenceDataVersion') === '1'
    if (conferenceData && asked && this.noMeet) return googleError(400, 'invalid', 'Invalid conference type value.')
    // Null takes the meeting off. Without the version Google says yes and changes nothing about it.
    const meet = !asked || conferenceData === undefined ? {} : conferenceData && this.failMeet ? asking('failure') : conferenceData && this.slowMeet ? asking('pending') : { conferenceData: undefined, hangoutLink: conferenceData ? 'https://meet.google.com/new-made-one' : undefined }
    const merged = { ...existing, ...values, ...meet, start: { ...existing.start, ...body.start }, end: { ...existing.end, ...body.end } }
    for (const k of ['start', 'end']) for (const f in merged[k]) if (merged[k][f] === null) delete merged[k][f]
    return check(merged) ?? { status: 200, body: view(this.putEvent(merged, events)) }
  }
}

/** A stand-in for the parts of Google the CRM uses. Strict about the things the real one is strict about. It is also the first account itself. */
export class FakeGoogle extends FakeAccount {
  accounts: FakeAccount[] = [this]
  secrets = new Map([[APP.id, APP.secret], [PERSONAL.id, PERSONAL.secret]])
  workspaces: Workspace[] = []
  /** Until the owner publishes the app, Google ends every sign-in after 7 days. */
  published = true
  /** Who is picked on the sign-in page. */
  picked: FakeAccount = this
  aliases = ['robin@acme.test']
  grant: string[] = 'gmail.modify calendar.events'.split(' ').map(s => `https://www.googleapis.com/auth/${s}`)
  /** Where the sign-in page sends the browser instead of the registered address, for trying the screens on another port. */
  browserPort: number | null = null
  /** What the owner entered under Authorized redirect URIs. */
  addresses = new Set(['http://localhost:4747/api/google/callback'])
  /** Runs when a request arrives, for changes that happen at an awkward moment. */
  onCall: ((key: string) => void) | null = null
  calls: { method: string; path: string; query: URLSearchParams; body: any; email?: string }[] = []
  private codes = new Map<string, { challenge: string; redirectUri: string; account: FakeAccount; clientId: string; scopes: string[] }>()
  private server = http.createServer((req, res) => void this.answer(req, res))
  url = ''
  constructor(email = 'robin@gmail.com') { super(email) }

  /** Another account that can sign in. */
  add(email: string) {
    const account = new FakeAccount(email)
    this.accounts.push(account)
    for (const a of this.accounts) a.neighbors = this.accounts.filter(b => b !== a)
    return account
  }
  async start() {
    await new Promise<void>(r => this.server.listen(0, '127.0.0.1', r))
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
    return this
  }
  stop() { this.server.closeAllConnections(); this.server.close() }
  count(match: RegExp) { return this.calls.filter(c => match.test(`${c.method} ${c.path}`)).length }
  /** A Workspace where nothing works until its administrator trusts the app. */
  strict(domain: string) { const w: Workspace = { domain, strict: true, trusted: new Set() }; this.workspaces.push(w); return w }

  /** What the browser does: follows the sign-in link and comes back with a code. Throws what Google would show instead. */
  approve(link: string, chosen?: FakeAccount) {
    const p = new URL(link).searchParams, clientId = p.get('client_id')!, account = chosen ?? this.accounts.find(a => a.email === p.get('login_hint')) ?? this.picked
    if (p.get('response_type') !== 'code' || p.get('access_type') !== 'offline' || p.get('code_challenge_method') !== 'S256' || !p.get('state')) throw new Error('Google would refuse this link')
    if (!this.secrets.has(clientId)) throw new GoogleSaysNo('Error 401: invalid_client')
    if (!this.addresses.has(p.get('redirect_uri')!) && !this.browserPort) throw new GoogleSaysNo('Error 400: redirect_uri_mismatch')
    if (clientId === PERSONAL.id && account !== this) throw new GoogleSaysNo('Error 403: client_user_mismatch')
    const space = this.workspaces.find(w => account.email.endsWith(`@${w.domain}`))
    if (space?.strict && !space.trusted.has(clientId)) throw new GoogleSaysNo('Error 400: admin_policy_enforced')
    const code = crypto.randomUUID()
    this.codes.set(code, { challenge: p.get('code_challenge')!, redirectUri: p.get('redirect_uri')!, account, clientId, scopes: p.get('scope')!.split(' ') })
    return { code, state: p.get('state')! }
  }
  /** Saves the Google app, the way the setup screen does. */
  setUp(app: App, { id, secret } = APP) { return app.request('http://localhost:4747/api/google/app', { method: 'POST', headers: HEADERS, body: JSON.stringify({ clientId: id, clientSecret: secret }) }, { door: 'home' }) }
  /** Signs an account in the way the screens do, and says how it went. `answer` is what Google sends the browser back with. */
  async signIn(app: App, query: { account?: string; email?: string; calendar?: boolean } = {}, who?: FakeAccount, answer = (link: string): Record<string, string> => this.approve(link, who)): Promise<SignInView & { says?: string }> {
    const tag = crypto.randomUUID(), view = async () => (await (await app.request(`http://localhost:4747/api/google/open/${tag}`, { headers: HEADERS }, { door: 'home' })).json()) as SignInView
    const page = await app.request(`http://localhost:4747/api/google/open?${new URLSearchParams({ tag, ...query, calendar: String(!!query.calendar) })}`, { headers: HEADERS }, { door: 'home' }), link = page.headers.get('location')
    if (!link) return { ...await view(), says: /<p>(.*?)<\/p>/.exec(await page.text())?.[1] }
    let back: Record<string, string>
    try { back = answer(link) } catch (err) { if (err instanceof GoogleSaysNo) return { ...await view(), says: err.message }; throw err }
    const end = await app.request(`http://localhost:4747/api/google/callback?${new URLSearchParams(back)}`, { headers: { host: 'localhost:4747', 'sec-fetch-site': 'cross-site' } }, { door: 'home' })
    return { ...await view(), says: /<h1>(.*?)<\/h1>/.exec(await end.text())?.[1] }
  }
  /** The main account: email and calendar. */
  async connect(app: App) { await this.setUp(app); return this.signIn(app, { calendar: true }, this) }

  private async answer(req: http.IncomingMessage, res: http.ServerResponse) {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const raw = Buffer.concat(chunks), url = new URL(req.url!, this.url), key = `${req.method} ${url.pathname}`
    const type = req.headers['content-type'] ?? ''
    const body = type.includes('json') ? JSON.parse(raw.toString()) : type.includes('urlencoded') ? Object.fromEntries(new URLSearchParams(raw.toString())) : raw
    const token = req.headers.authorization?.replace('Bearer ', '') ?? '', account = this.accounts.find(a => a.knows(token))
    this.calls.push({ method: req.method!, path: url.pathname, query: url.searchParams, body, email: account?.email })
    this.onCall?.(key)
    const trouble = (account !== this && account?.troubleFor(key)) || this.troubleFor(key)
    if (trouble) trouble.times--
    if (trouble?.reply === 'drop') return void req.socket.destroy()
    let reply: Reply
    if (trouble && trouble.reply !== 'act then drop') reply = trouble.reply
    else {
      try { reply = this.handle(req.method!, url, body, account, type, token) } catch (err) { reply = { status: 500, body: { error: { message: String(err) } } }; console.error('[fake google]', key, err) }
      if (trouble) return void req.socket.destroy()
    }
    const page = typeof reply.body === 'string'
    res.writeHead(reply.status, { ...(reply.body !== undefined && { 'content-type': page ? 'text/html' : 'application/json' }), ...reply.headers })
    res.end(page ? reply.body : reply.body === undefined ? undefined : JSON.stringify(reply.body))
  }

  /** What someone sees on Google's side: whom to sign in as, or why not. Only for trying the screens. */
  private page(url: URL): Reply {
    const p = url.searchParams, chosen = this.accounts.find(a => a.email === p.get('as')), escape = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;')
    const show = (title: string, body: string): Reply => ({ status: 200, body: `<!doctype html><title>${title}</title><body style="font:16px sans-serif;padding:40px"><h1>${title}</h1>${body}` })
    const go = (answer: Record<string, string>): Reply => ({ status: 302, headers: { location: `http://localhost:${this.browserPort}/api/google/callback?${new URLSearchParams(answer)}` } })
    if (p.get('as') === 'nobody') return go({ error: 'access_denied', state: p.get('state')! })
    if (chosen) try { return go(this.approve(url.href, chosen)) } catch (err) { if (err instanceof GoogleSaysNo) return show('Access blocked', `<p>${escape(err.message)}</p>`); throw err }
    const as = (email: string) => { const u = new URL(url); u.searchParams.set('as', email); return escape(`${u.pathname}${u.search}`) }
    const hinted = this.accounts.filter(a => a.email === p.get('login_hint'))
    return show('Choose an account', `<ul>${(hinted.length ? hinted : this.accounts).map(a => `<li><a href="${as(a.email)}">${a.email}</a></li>`).join('')}</ul><a href="${as('nobody')}">Cancel</a>`)
  }

  private handle(method: string, url: URL, body: any, account: FakeAccount | undefined, type: string, token: string): Reply {
    const path = url.pathname
    if (path === '/auth') return this.page(url)
    if (path === '/token') {
      if (!this.secrets.has(body.client_id)) return { status: 401, body: { error: 'invalid_client', error_description: 'The OAuth client was not found.' } }
      if (this.secrets.get(body.client_id) !== body.client_secret) return { status: 401, body: { error: 'invalid_client', error_description: 'Unauthorized' } }
      const short = body.client_id === APP.id && !this.published ? { refresh_token_expires_in: 604_799 } : {}
      if (body.grant_type === 'refresh_token') {
        const who = this.accounts.find(a => a.refreshTokens.includes(body.refresh_token)), made = who?.madeFor.get(body.refresh_token)
        if (who) who.refreshes++; else this.refreshes++
        if (!who || who.revoked) return { status: 400, body: { error: 'invalid_grant' } }
        if (made?.clientId !== body.client_id) return { status: 401, body: { error: 'unauthorized_client' } }
        return { status: 200, body: { access_token: who.newToken(made!.scopes), expires_in: 3600, ...short } }
      }
      const code = this.codes.get(body.code)
      this.codes.delete(body.code)
      if (!code || code.clientId !== body.client_id || code.redirectUri !== body.redirect_uri || createHash('sha256').update(body.code_verifier ?? '').digest('base64url') !== code.challenge) return { status: 400, body: { error: 'invalid_grant' } }
      const { grant } = code.account, scopes = grant ? code.scopes.filter(s => grant.includes(s)) : code.scopes, access_token = code.account.newToken(scopes, code.clientId)
      return { status: 200, body: { access_token, expires_in: 3600, refresh_token: code.account.refreshTokens.at(-1), scope: scopes.join(' '), ...short } }
    }
    if (path === '/revoke') { const who = this.accounts.find(a => a.refreshTokens.includes(body.token)); if (!who) return { status: 400, body: { error: 'invalid_token' } }; who.signOut(); return { status: 200, body: {} } }

    if (!account) return googleError(401, 'authError', 'Invalid Credentials')
    if (/^\/(gmail|upload)\//.test(path)) return account.gmail(method, url, body, type)

    return account.calendar(method, url, body, token)
  }
}
