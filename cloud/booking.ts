import { CALL, guestText, MEET, phoneQuestion, type BookingDoc, type BookingEvent, type KnownGuest, type LiveGoogle, type PublicAppointment, type PublicCalendar, type PublicHost } from '../shared/booking.ts'
import { eventIdFor, eventIsBusy, eventTimes, notWorking, openSlots, openWith, whoseTurn, type Busy, type EventTimes } from '../shared/slots.ts'
import type { ConsentTexts } from '../shared/widget.ts'
import { bookingHtml, embedScript, peopleToChoose, type BookedView, type PageData } from './booking-page.ts'
import { room } from './share.ts'
import { escape, event, getDoc, networkOf, page, readJson, same, tooMany, type Ctx, type Env as BaseEnv, type Theme } from './store.ts'
import type { Links } from './widget-page.ts'

type Env = BaseEnv & { /** LiveGoogle as JSON, once the owner allowed it. */ GOOGLE_CALENDAR?: string }
const MINUTE = 60_000, DAY = 86_400_000
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** Bookings made or changed here. Who it was is not kept, only a fingerprint of the email. That part goes to the CRM and then off the page. */
export const TABLES = [
  "create table if not exists bookings (id text primary key, token text not null unique, calendar_id text not null, start_at integer not null, end_at integer not null, status text not null, rev integer not null, person text not null default '', place text not null default '')",
  'create index if not exists bookings_end on bookings (end_at)',
  // The code of the teammate a booking is with. On its own, because a table that is there already cannot get another column here.
  'create table if not exists booking_hosts (id text primary key, host text not null)',
  'create table if not exists booking_claims (n integer primary key)',
  'create table if not exists booking_tries (network text primary key, hour integer not null, tries integer not null)',
]
type Row = { id: string; token: string; calendar_id: string; start_at: number; end_at: number; status: 'confirmed' | 'unconfirmed' | 'cancelled'; rev: number; person: string; place: string; host?: string | null }
const ROWS = 'select b.*, h.host from bookings b left join booking_hosts h on h.id = b.id'

const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' } })
const problem = (error: string, status = 400, more: object = {}) => json({ error, ...more }, status)
const closed = (embed?: Theme) => page('This booking page is not open', embed ? '<p>Contact us to find a time.</p>' : '<p>Check the link, or ask the person who sent it for a new one.</p>', 404, embed)
const themeOf = (given: string | null): Theme => (given === 'dark' || given === 'auto' ? given : 'light')

// ---- Codes ----

const utf8 = (s: string) => new TextEncoder().encode(s)
const base64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const fromBase64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
export async function fingerprint(env: BaseEnv, text: string) {
  const key = await crypto.subtle.importKey('raw', utf8(env.SIGN_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return base64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, utf8(text))).slice(0, 15))
}
/** Says when a page was opened. Nobody fills in a form in two seconds, and nobody needs one from yesterday. */
export async function newTicket(env: BaseEnv, slug: string, at = Date.now()) { return `${at.toString(36)}.${await fingerprint(env, `ticket ${slug} ${at}`)}` }
export async function ticketAge(env: BaseEnv, slug: string, ticket: unknown) {
  const at = typeof ticket === 'string' ? parseInt(ticket.split('.')[0], 36) : NaN
  return at && await same(String(ticket), await newTicket(env, slug, at)) ? Date.now() - at : null
}
/** Nobody can send us words we never showed. An open page keeps the ones it has, also after the owner changed them. */
export const sealOf = (env: BaseEnv, texts: ConsentTexts, links: Links) => fingerprint(env, `said ${JSON.stringify(texts.aiCalls ? [texts.info, texts.marketing, texts.aiCalls, links.privacy, links.terms] : [texts.info, texts.marketing, links.privacy, links.terms])}`)
export async function wordsIn(env: BaseEnv, given: Record<string, unknown>): Promise<{ texts: ConsentTexts; links: Links } | null> {
  try {
    const [texts, links] = JSON.parse(String(given.said)) as [ConsentTexts, Links]
    return await same(String(given.seal), await sealOf(env, texts, links)) ? { texts: { info: texts.info, marketing: texts.marketing, ...(texts.aiCalls && { aiCalls: texts.aiCalls }) }, links: { privacy: links.privacy, terms: links.terms } } : null
  } catch { return null }
}
/** Who a personal link was made for. Null when it was changed or is not complete. */
async function guestIn(doc: BookingDoc, part: unknown): Promise<KnownGuest | null> {
  if (typeof part !== 'string' || !/^[\w-]{24,600}$/.test(part)) return null
  try {
    const raw = fromBase64(part), iv = new Uint8Array(12)
    iv.set(raw.subarray(0, 8))
    const key = await crypto.subtle.importKey('raw', fromBase64(doc.key), 'AES-GCM', false, ['decrypt'])
    const [name, email, id, host] = new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, tagLength: 64 }, key, raw.subarray(8))).split('\n')
    return { name, email, ...(id && { id }), ...(host && { host }) }
  } catch { return null }
}

// ---- What is taken ----

/** `claim` counts every booking and change. One that was made meanwhile makes ours fail, so it looks again. */
type State = { doc: BookingDoc; rows: Row[]; claim: number }
async function load(env: Env, request?: Request): Promise<State | null> {
  const [doc, { results }] = await Promise.all([
    getDoc<BookingDoc>(env, 'booking'),
    env.DB.prepare('select (select coalesce(max(n), 0) from booking_claims) as claim, b.*, h.host from (select 1) left join bookings b on b.end_at > ? left join booking_hosts h on h.id = b.id order by b.rowid').bind(Date.now() - 2 * DAY).all<Row & { claim: number }>(),
  ])
  const rows = results.filter(r => r.id)
  if (request) await room(env, request, 'looks', Math.ceil(rows.length / 10)).catch(err => console.error(String(err)))
  return doc && { doc, claim: results[0].claim, rows }
}
const calendarOf = (doc: BookingDoc, id: string) => doc.calendars.find(c => c.rules.id === id)
/** Whether the CRM has not heard of the last change to a booking yet. Until then, what is known here counts. */
const isNews = (doc: BookingDoc, r: Row) => r.rev > (doc.seen[r.id] ?? 0)
const asAppointment = (doc: BookingDoc, r: Row): PublicAppointment => {
  const cal = calendarOf(doc, r.calendar_id), rules = cal?.rules, t = cal?.team
  // One from before there was a team, or for all of them, takes the time of everybody in the type.
  return { ...(t && { who: r.host && t.mode !== 'together' ? [r.host] : t.people.map(p => p.id) }), id: r.id, token: r.token, calendarId: r.calendar_id, startAt: r.start_at, endAt: r.end_at, person: true, beforeMin: rules?.bufferBeforeMin ?? 0, afterMin: rules?.bufferAfterMin ?? 0, status: r.status === 'unconfirmed' ? 'unconfirmed' : 'confirmed', place: r.place }
}
function appointmentsNow({ doc, rows }: State): PublicAppointment[] {
  const news = rows.filter(r => isNews(doc, r)), ids = new Set(news.map(r => r.id))
  return [...doc.appointments.filter(a => !ids.has(a.id)), ...news.filter(r => r.status !== 'cancelled').map(r => asAppointment(doc, r))]
}
const lastTold = (doc: BookingDoc, cal: PublicCalendar): Busy[] => cal.conflicts.flatMap(id => (doc.busy[id] ?? []).map(([startAt, endAt]) => ({ startAt, endAt })))
/** Open times and who of the team has time at each. While one person works alone nobody is named. `busy`: one list for each of them, as `busyOf` gives it. */
function openTimes(s: State, cal: PublicCalendar, busy: Busy[][], from: number, to: number, ignoreId?: string): Map<number, string[]> {
  const booked = appointmentsNow(s).filter(a => !ignoreId || a.id !== ignoreId), { rules, team } = cal
  if (!team) return new Map(openSlots(rules, { booked, busy: busy[0] }, from, to, Date.now()).map(t => [t, []]))
  const seats = team.people.map((p, i) => ({ id: p.id, busy: [...busy[i], ...notWorking(p, from - 2 * DAY, to + 2 * DAY, rules)], own: p }))
  return openWith(rules, seats, team.mode === 'together', booked.map(b => ({ ...b, who: b.who ?? team.people.map(p => p.id) })), from, to, Date.now())
}
/** The same type, but only with one of them. */
const onlyWith = (cal: PublicCalendar, code: string | undefined): PublicCalendar => { const people = cal.team?.people.filter(p => p.id === code) ?? []; return people.length ? { ...cal, team: { ...cal.team!, people } } : cal }
/** The type as it is with one of them: where it happens, and which calendar it goes into. */
const asWith = (cal: PublicCalendar, host: PublicHost | undefined): PublicCalendar => (host ? { ...cal, home: host.home, ...(host.place && { place: 'custom', placeText: host.place }) } : cal)
/** Who of those who have time gets it: whoever has this guest already, or whose turn it is. Whatever was booked here since the CRM last looked was a turn too. */
function hostFor(s: State, cal: PublicCalendar, free: string[], known?: string | null): PublicHost | undefined {
  const t = cal.team
  if (!t || t.mode !== 'shared') return t?.people[0]
  const since = s.rows.filter(r => r.calendar_id === cal.rules.id && r.host && s.doc.seen[r.id] === undefined)
  const turn = known && free.includes(known) ? known : whoseTurn(t.people.filter(p => free.includes(p.id)).map(p => { const last = since.findLastIndex(r => r.host === p.id); return { ...p, given: p.given + since.filter(r => r.host === p.id).length, at: last < 0 ? p.at : 8e15 + last } }), t.shareBy)
  return t.people.find(p => p.id === (turn ?? free[0]))
}

// ---- Google, when the owner allowed the page to ask it ----

const access = new Map<string, { token: string; until: number }>()
async function google(env: Env): Promise<((path: string, init?: { method?: string; body?: unknown }) => Promise<any>) | null> {
  if (!env.GOOGLE_CALENDAR) return null
  const live = JSON.parse(env.GOOGLE_CALENDAR) as LiveGoogle
  let current = access.get(live.refreshToken)
  if (!current || current.until < Date.now()) {
    const res = await fetch(live.tokenUrl, { method: 'POST', signal: AbortSignal.timeout(4_000), body: new URLSearchParams({ grant_type: 'refresh_token', client_id: live.clientId, client_secret: live.clientSecret, refresh_token: live.refreshToken }) })
    const answer = await res.json() as { access_token: string; expires_in: number; error?: string }
    if (!res.ok) {
      // The owner took the permission back. The CRM hears it once.
      if (answer.error === 'invalid_grant' || answer.error === 'invalid_client') await env.DB.prepare("insert into events (kind, token, at, data) select 'calendar_lost', '', ?, '{}' where not exists (select 1 from events where kind = 'calendar_lost')").bind(Date.now()).run()
      throw new Error(`Google sign-in: ${answer.error ?? res.status}`)
    }
    access.set(live.refreshToken, current = { token: answer.access_token, until: Date.now() + (answer.expires_in - 120) * 1000 })
  }
  const bearer = current.token
  return async (path, { method = 'GET', body } = {}) => {
    const res = await fetch(`${path === '/freeBusy' ? live.calendarsUrl.replace(/\/calendars$/, '') : live.calendarsUrl}${path}`, { method, signal: AbortSignal.timeout(6_000), headers: { authorization: `Bearer ${bearer}`, ...(body !== undefined && { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
    if (res.status === 401) access.delete(live.refreshToken)
    if (!res.ok) throw Object.assign(new Error(`Google answered ${res.status}`), { status: res.status })
    return res.status === 204 ? null : res.json()
  }
}
const recent = new Map<string, { at: number; busy: Busy[] }>()
/** Taken times as Google has them this moment. What it cannot tell, or while it does not answer, is what the CRM last said. */
async function busyNow(env: Env, s: State, cal: PublicCalendar, from: number, to: number, fresh = false): Promise<Busy[]> {
  const { doc } = s
  if (!cal.conflicts.some(id => doc.google[id])) return lastTold(doc, cal)
  const now = Date.now(), key = JSON.stringify([cal.conflicts, from, to])
  let events = recent.get(key)
  if (fresh || !events || events.at < now - 20_000) try {
    const ask = await google(env)
    if (!ask) return lastTold(doc, cal)
    const range = { timeMin: new Date(from - 2 * DAY).toISOString(), timeMax: new Date(to + 2 * DAY).toISOString() }
    const known = new Map([...s.rows.filter(r => r.status === 'cancelled').map(r => [eventIdFor(r.id), null] as const), ...appointmentsNow(s).filter(a => a.id).map(a => [eventIdFor(a.id), a] as const)])
    const busy = (await Promise.all(cal.conflicts.map(async (id): Promise<Busy[]> => {
      const calendarId = doc.google[id], told = () => (doc.busy[id] ?? []).map(([startAt, endAt]) => ({ startAt, endAt }))
      if (!calendarId) return told()
      const found: Busy[] = []
      try {
        for (let pageToken: string | undefined = ''; pageToken !== undefined;) {
          const answer: { items?: EventTimes[]; nextPageToken?: string } = await ask(`/${encodeURIComponent(calendarId)}/events?${new URLSearchParams({ ...range, singleEvents: 'true', maxResults: '2500', maxAttendees: '1', fields: 'nextPageToken,items(id,status,transparency,eventType,start,end,attendees(self,responseStatus))', ...(pageToken && { pageToken }) })}`)
          for (const e of answer.items ?? []) if (eventIsBusy(e)) {
            const times = eventTimes(e, doc.timezone), own = known.get(e.id.slice(0, 35))
            // Our own appointments are counted already, except for one that was moved in Google since.
            if (own === null || (own && own.startAt === times.startAt && own.endAt === times.endAt)) continue
            found.push(times)
          }
          pageToken = answer.nextPageToken
        }
        return found
      } catch (err) {
        if (![403, 404].includes((err as { status?: number }).status ?? 0)) throw err
        // Shared with the owner as "busy or not" only.
        const answer = await ask('/freeBusy', { method: 'POST', body: { ...range, items: [{ id: calendarId }] } }).catch(() => null) as { calendars?: Record<string, { errors?: unknown; busy?: { start: string; end: string }[] }> } | null
        const only = answer?.calendars?.[calendarId]
        return only?.busy && !only.errors ? only.busy.map(b => ({ startAt: Date.parse(b.start), endAt: Date.parse(b.end) })) : told()
      }
    }))).flat()
    if (recent.size > 50) recent.clear()
    recent.set(key, events = { at: now, busy })
  } catch (err) {
    console.error(String(err))
    return lastTold(doc, cal)
  }
  return events.busy
}
/** What is taken for each teammate of a type, in their order. */
const busyOf = (env: Env, s: State, cal: PublicCalendar, from: number, to: number, fresh = false) => Promise.all((cal.team?.people ?? [cal]).map(p => busyNow(env, s, { ...cal, conflicts: p.conflicts }, from, to, fresh)))
/** Google's calendar that new events of this type go to, when the page may write there. */
const homeOf = (doc: BookingDoc, cal: PublicCalendar) => (cal.home && doc.google[cal.home] ? encodeURIComponent(doc.google[cal.home]) : null)
/** Puts a booking in the owner's calendar, so Google invites the guest now and not when the Mac wakes up. The CRM does the same later under the same id, so there is never a second one. */
async function writeEvent(env: Env, doc: BookingDoc, cal: PublicCalendar, b: { id: string; startAt: number; endAt: number; title: string; name: string; email: string; manageUrl: string }): Promise<string | null> {
  const home = homeOf(doc, cal), ask = home && await google(env)
  if (!ask) return null
  const when = (ms: number) => ({ dateTime: new Date(ms).toISOString(), timeZone: doc.timezone })
  const made = await ask(`/${home}/events?conferenceDataVersion=1&sendUpdates=all`, { method: 'POST', body: {
    id: eventIdFor(b.id), summary: b.title, location: cal.place === 'google_meet' ? '' : placeOf(cal), start: when(b.startAt), end: when(b.endAt), description: guestText(b.manageUrl, cal), attendees: [{ email: b.email, displayName: b.name }],
    // Tells the CRM that the owner's notes are not in the description.
    extendedProperties: { private: { crmNotes: 'left out' } },
    ...(cal.place === 'google_meet' && { conferenceData: { createRequest: { requestId: crypto.randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } } } }),
  } }) as { hangoutLink?: string }
  return made.hangoutLink ?? null
}
/** Moves or removes the event of a booking. When that fails, the CRM does it later. */
async function changeEvent(env: Env, doc: BookingDoc, cal: PublicCalendar, id: string, to: { startAt: number; endAt: number } | null) {
  const home = homeOf(doc, cal), ask = home && await google(env)
  if (!ask) return
  const when = (ms: number) => ({ dateTime: new Date(ms).toISOString(), timeZone: doc.timezone })
  await ask(`/${home}/events/${eventIdFor(id)}?sendUpdates=all`, to ? { method: 'PATCH', body: { start: when(to.startAt), end: when(to.endAt) } } : { method: 'DELETE' })
}
const quietly = <T>(job: Promise<T>) => job.catch(err => { console.error(String(err)); return null })

const placeOf = (cal: PublicCalendar) => ({ google_meet: MEET, phone: CALL, custom: cal.placeText })[cal.place]

// ---- Booking and changing ----

/** Everything or nothing, and only when nobody was faster. False: look again. The last numbers stay, or whoever looked two changes ago would find theirs free again. */
async function claim(env: Env, s: State, ...statements: ReturnType<BaseEnv['DB']['prepare']>[]) {
  try {
    await env.DB.batch([env.DB.prepare('insert into booking_claims (n) values (?)').bind(s.claim + 1), env.DB.prepare('delete from booking_claims where n < ?').bind(s.claim - 500), ...statements])
    return true
  } catch (err) {
    if (/UNIQUE|constraint/i.test(String(err)) && /booking_claims/.test(String(err))) return false
    throw err
  }
}
/** How often one connection may book or change something in an hour. Where it came from is only kept as a fingerprint. */
const PER_HOUR = 12, PER_PERSON = 5
/** `what` counts something else than bookings by itself. */
export async function tooManyTries(request: Request, env: BaseEnv, what = 'network', max = PER_HOUR, by = 1) {
  const hour = Math.floor(Date.now() / 3_600_000)
  // One household or office has a whole block of the longer addresses.
  const network = await fingerprint(env, `${what} ${networkOf(request)}`)
  const row = await env.DB.prepare('insert into booking_tries (network, hour, tries) values (?1, ?2, ?3) on conflict (network) do update set tries = case when hour = ?2 then tries + ?3 else ?3 end, hour = ?2 where hour != ?2 or tries + ?3 <= ?4 returning tries').bind(network, hour, by, max).first<{ tries: number }>()
  if (Math.random() < 0.05) await env.DB.batch([env.DB.prepare('delete from booking_tries where hour < ?').bind(hour), env.DB.prepare('delete from bookings where end_at < ?').bind(Date.now() - 60 * DAY), env.DB.prepare('delete from booking_hosts where id not in (select id from bookings)')])
  return !row || row.tries > max
}
const BUSY_NETWORK = () => problem('Too many tries from your connection. Wait an hour, or contact us another way.', 429)

/** One line of text without anything that could hide or break something. */
export const clean = (v: unknown, max: number, lines = false) => (typeof v === 'string' ? v.slice(0, 10_000).replace(/[\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').replace(lines ? /[\u0000-\u0009\u000b-\u001f\u007f]/g : /[\u0000-\u001f\u007f]+/g, ' ').replace(/ {2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max) : '')
/** A number we can write to: with its country code, or a North American one. */
export const isPhone = (v: string) => /^[+(\d][\d\s().x/-]*$/i.test(v) && (v.startsWith('+') ? /^\d{8,15}$/ : /^1?[2-9]\d{9}$/).test(v.replace(/\D/g, ''))
export const EMAIL = /^[^\s@<>"',;:\\()[\]]+@[^\s@<>"',;:\\()[\]]+\.[^\s@<>"',;:\\()[\].]{2,}$/
function readAnswers(cal: PublicCalendar, given: Record<string, unknown>) {
  const answers: { id: string; label: string; value: string }[] = [], errors: Record<string, string> = {}
  for (const f of cal.fields) {
    const raw = Object.hasOwn(given, f.id) ? given[f.id] : undefined
    const value = f.type === 'checkbox' ? (raw === true ? 'Yes' : '') : clean(raw, f.type === 'longtext' ? 2_000 : 300, f.type === 'longtext')
    if (!value) { if (f.required) errors[f.id] = f.type === 'checkbox' ? 'Tick this to go on' : f.type === 'select' ? 'Pick one' : 'Fill this in'; continue }
    if (f.type === 'select' && !f.options?.includes(value)) errors[f.id] = 'Pick one'
    if (f.type === 'phone' && (!/^[+(\d][\d\s().x/-]*$/i.test(value) || value.replace(/\D/g, '').length < 7)) errors[f.id] = 'This does not look like a phone number'
    answers.push({ id: f.id, label: f.label, value })
  }
  return { answers, errors }
}
const zone = (v: unknown, fallback: string) => { try { return new Intl.DateTimeFormat('en-US', { timeZone: String(v) }).resolvedOptions().timeZone } catch { return fallback } }
/** The tags about the person in the title of the appointment. */
const fillTitle = (title: string, p: { name: string; email: string; phone: string }) => {
  const [first = '', ...rest] = p.name.split(' '), values: Record<string, string> = { name: p.name, first_name: first, last_name: rest.join(' '), email: p.email, phone: p.phone }
  return title.replace(/\{\{\s*contact\.(\w+)\s*(?:\|\s*([^}]*?)\s*)?\}\}/g, (_, key: string, fallback?: string) => values[key] || (fallback ?? '').replace(/^["']|["']$/g, '')).trim()
}

const TAKEN = 'That time was just taken. Pick another one.'
async function book(request: Request, env: Env, slug: string, origin: string) {
  if (tooMany(request, 'book', 20) || !(await room(env, request, 'looks', 0))) return BUSY_NETWORK()
  const given = await readJson<Record<string, unknown>>(request, 20_000)
  if (!given || typeof given !== 'object' || Array.isArray(given)) return problem('Something in the form did not look right. Reload the page and try again.')
  let s = await load(env, request)
  const cal = s?.doc.calendars.find(c => c.slug === slug && c.on)
  if (!s || !cal) return problem('This booking page is not open any more.', 404)
  const { doc } = s
  if (given.extra) return problem('Something in the form did not look right. Reload the page and try again.')
  const age = await ticketAge(env, slug, given.ticket)
  if (age === null || age > DAY / 2) return problem('This page was open for a long time. Try again.', 409, { code: 'stale', ticket: await newTicket(env, slug) })
  if (age < 2_000) return problem('That was very fast. Try again.', 409, { code: 'stale', ticket: given.ticket })

  const name = clean(given.name, 120), email = clean(given.email, 254).toLowerCase(), startAt = Number(given.startAt), id = String(given.id)
  const { answers, errors } = readAnswers(cal, given.answers && typeof given.answers === 'object' ? given.answers as Record<string, unknown> : {})
  if (!name) errors.name = 'Fill in your name'
  // Google puts the name in the invitation, so a link here would be a way to send one to strangers.
  else if (/:\/\/|www\.|\.[a-z]{2,}\//i.test(name)) errors.name = 'Only your name, without links'
  if (!EMAIL.test(email)) errors.email = email ? 'This does not look like an email address' : 'Fill in your email'
  const asked = phoneQuestion(cal.fields), phone = (asked && answers.find(a => a.id === asked.id)?.value) ?? '', info = !!asked && given.info === true, marketing = !!asked && given.marketing === true, yes = info || marketing
  if (asked && yes && !isPhone(phone)) errors[asked.id] = phone ? 'Add the area code, or start with + and the country code' : 'Add your phone number to get texts'
  if (Object.keys(errors).length) return problem('Check the fields that are marked.', 422, { errors })
  const words = phone ? await wordsIn(env, given) : null
  if ((yes && !words) || !UUID.test(id) || !Number.isSafeInteger(startAt) || startAt < 0 || startAt > 8e15) return problem('Something in the form did not look right. Reload the page and try again.')

  const person = await fingerprint(env, `person ${email}`), manageUrl = (token: string) => `${origin}/m/${token}`
  // The answer to the first try got lost on the way.
  const before = await env.DB.prepare(`${ROWS} where b.id = ?`).bind(id).first<Row>()
  if (before) return before.person === person && before.start_at === startAt ? json({ booking: view(doc, cal, asAppointment(doc, before), 'on', origin) }) : problem('Something in the form did not look right. Reload the page and try again.')
  if (!(await room(env, request, 'booking', 15)) || await tooManyTries(request, env)) return BUSY_NETWORK()
  const mine = await env.DB.prepare("select count(*) as n from bookings where person = ? and end_at > ? and status != 'cancelled'").bind(person, Date.now()).first<{ n: number }>()
  if (mine!.n >= PER_PERSON) return problem(`There are already ${mine!.n} bookings with this email address. Move or cancel one of them first.`, 429)

  const timezone = zone(given.timezone, doc.timezone), endAt = startAt + cal.rules.durationMin * MINUTE, token = base64url(crypto.getRandomValues(new Uint8Array(16)))
  const known = await guestIn(doc, given.c), title = fillTitle(cal.title, { name, email, phone: answers.find(a => cal.fields.find(f => f.id === a.id)?.type === 'phone')?.value ?? '' })
  const agreed = words && { phone, page: `${origin}/b/${slug}`, info, marketing, ...words, ...(yes && { ip: request.headers.get('cf-connecting-ip') ?? '', browser: clean(request.headers.get('user-agent'), 200) }) }
  // Only one of them, when the guest may choose and did.
  const chosen = cal.team?.guestPicks ? cal.team.people.find(p => p.id === given.with) : undefined, pool = onlyWith(cal, chosen?.id)
  const busy = await busyOf(env, s, pool, startAt, endAt, true)
  for (let tries = 0; ; tries++) {
    const free = openTimes(s, pool, busy, startAt, startAt).get(startAt)
    if (!free) return problem(TAKEN, 409, { code: 'taken', ...(await times(env, s, pool, Date.now(), Date.now() + LOOK, undefined, true)) })
    const host = hostFor(s, pool, free, known?.host), own = asWith(cal, host)
    const row: Row = { id, token, calendar_id: cal.rules.id, start_at: startAt, end_at: endAt, status: cal.autoConfirm ? 'confirmed' : 'unconfirmed', rev: 1, person, place: placeOf(own), host: host?.id }
    const news: BookingEvent = { action: 'booked', id, rev: 1, calendarId: cal.rules.id, token, startAt, endAt, timezone, name, email, answers, title, ...(known && { known }), ...(agreed && { agreed }), ...(host && { host: host.id }), ...(chosen && { chosen: true }) }
    if (await claim(env, s, ...save(env, row), event(env, 'booking', news))) {
      // A request only goes in the calendar once the owner says yes, and the CRM does that.
      const link = cal.autoConfirm && homeOf(doc, own) ? await quietly(writeEvent(env, doc, own, { id, startAt, endAt, title, name, email, manageUrl: manageUrl(token) })) : null
      if (link) await env.DB.prepare('update bookings set place = ? where id = ?').bind(row.place = link, id).run()
      return json({ booking: view(doc, cal, asAppointment(doc, row), 'on', origin) })
    }
    if (tries >= 8) return problem('Many people are booking right now. Try again.', 503)
    s = (await load(env))!
  }
}
const save = (env: Env, r: Row) => [env.DB.prepare('insert into bookings (id, token, calendar_id, start_at, end_at, status, rev, person, place) values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) on conflict (id) do update set start_at = ?4, end_at = ?5, status = ?6, rev = ?7, place = ?9')
  .bind(r.id, r.token, r.calendar_id, r.start_at, r.end_at, r.status, r.rev, r.person, r.place), ...(r.host ? [env.DB.prepare('insert into booking_hosts (id, host) values (?1, ?2) on conflict (id) do update set host = ?2').bind(r.id, r.host)] : [])]

type Found = { row: Row; cal: PublicCalendar; now: PublicAppointment; state: BookedView['state'] }
/** The appointment behind a link, as it stands now. */
async function findBooking(env: Env, s: State, token: string): Promise<Found | null> {
  const { doc } = s, told = doc.appointments.find(a => a.token === token)
  const row = await env.DB.prepare(`${ROWS} where b.token = ?`).bind(token).first<Row>()
  if (!row && !told) return null
  const news = row && isNews(doc, row), now = told && !news ? told : asAppointment(doc, row!), type = calendarOf(doc, now.calendarId)
  if (!type) return null
  // The owner may have made this one longer or shorter than its type, and it stays that long when it moves.
  const long = { ...type, rules: { ...type.rules, durationMin: Math.round((now.endAt - now.startAt) / MINUTE) } }, t = type.team, host = now.who?.[0]
  // It stays with the same teammate, so only their times count. Also with one who only got it later and is not in the type.
  const cal = !t || !host || t.mode === 'together' || (t.mode === 'shared' && !t.keepPerson && t.people.some(p => p.id === host)) ? long : onlyWith({ ...long, team: { ...t, people: [...t.people, ...t.others ?? []] } }, host)
  const state = (news ? row.status === 'cancelled' : !told && now.endAt > Date.now()) ? 'cancelled' : now.startAt <= Date.now() ? 'over' : 'on'
  return { cal, now, state, row: { id: now.id, token, calendar_id: now.calendarId, start_at: now.startAt, end_at: now.endAt, status: now.status, rev: Math.max(row?.rev ?? 0, doc.seen[now.id] ?? 0), person: row?.person ?? '', place: now.place, host } }
}
async function change(request: Request, env: Env, token: string, origin: string) {
  if (tooMany(request, 'change', 20) || !(await room(env, request, 'looks', 0))) return BUSY_NETWORK()
  const given = await readJson<{ action?: string; startAt?: number; timezone?: string; reason?: string }>(request, 5_000)
  let s = await load(env, request)
  if (!given || !s) return problem('Something did not look right. Reload the page and try again.')
  if (!(await room(env, request, 'booking', 15)) || await tooManyTries(request, env)) return BUSY_NETWORK()
  let busy: Busy[][] | undefined
  for (let tries = 0; tries < 8; tries++) {
    const { doc }: State = s, found = await findBooking(env, s, token)
    if (!found) return problem('This link does not work any more.', 404)
    const { cal, now, row } = found, own = asWith(cal, cal.team?.people.find(p => p.id === row.host))
    if (given.action === 'cancel') {
      if (found.state === 'cancelled') return json({ booking: view(doc, cal, now, 'cancelled', origin) })
      if (found.state !== 'on' || !cal.allowCancel) return problem('This can not be cancelled here any more.', 409)
      const news: BookingEvent = { action: 'cancelled', id: row.id, rev: row.rev + 1, calendarId: row.calendar_id, reason: clean(given.reason, 500, true) }
      if (await claim(env, s, ...save(env, { ...row, status: 'cancelled', rev: row.rev + 1 }), event(env, 'booking', news))) {
        await quietly(changeEvent(env, doc, own, row.id, null))
        return json({ booking: view(doc, cal, now, 'cancelled', origin) })
      }
    } else if (given.action === 'move') {
      if (found.state !== 'on' || !cal.allowReschedule) return problem('This can not be moved here any more.', 409)
      const startAt = Number(given.startAt), endAt = startAt + (row.end_at - row.start_at)
      if (!Number.isSafeInteger(startAt) || startAt < 0 || startAt > 8e15) return problem('Pick a time first.')
      busy ??= await busyOf(env, s, cal, startAt, endAt, true)
      if (startAt === row.start_at) return json({ booking: view(doc, cal, now, 'on', origin) })
      const free = openTimes(s, cal, busy, startAt, startAt, row.id).get(startAt)
      if (!free) return problem(TAKEN, 409, { code: 'taken', ...(await times(env, s, cal, Date.now(), Date.now() + LOOK, row.id, true)) })
      // With the same one if they have time then.
      const host = hostFor(s, cal, free, row.host), other = !!host && host.id !== row.host
      const after = { ...row, start_at: startAt, end_at: endAt, rev: row.rev + 1, ...(other && { host: host.id, place: placeOf(asWith(cal, host)) }) }
      const news: BookingEvent = { action: 'moved', id: row.id, rev: after.rev, calendarId: row.calendar_id, startAt, endAt, timezone: zone(given.timezone, doc.timezone), ...(other && { host: host.id }) }
      if (await claim(env, s, ...save(env, after), event(env, 'booking', news))) {
        // Out of one calendar and into another one is for the CRM to do.
        if (!other) await quietly(changeEvent(env, doc, own, row.id, { startAt, endAt }))
        return json({ booking: view(doc, cal, asAppointment(doc, after), 'on', origin) })
      }
    } else return problem('Something did not look right. Reload the page and try again.')
    s = (await load(env))!
  }
  return problem('Many people are booking right now. Try again.', 503)
}

// ---- Pages ----

/** How far the first look goes, and the most that is looked up at once. */
const LOOK = 45 * DAY
/** `fresh`: asks Google again, also when it was asked a moment ago. */
async function times(env: Env, s: State, cal: PublicCalendar, from: number, to: number, ignoreId?: string, fresh = false) {
  const last = Date.now() + cal.rules.maxDaysAhead * DAY, whole = (ms: number, round: (n: number) => number) => round(ms / DAY) * DAY
  let slots: number[] = [], until = Math.min(to, from + 70 * DAY, last)
  for (let start = from; start < until; start = until, until = Math.min(until + 70 * DAY, last)) {
    slots = [...openTimes(s, cal, await busyOf(env, s, cal, whole(start, Math.floor), whole(until, Math.ceil), fresh), start, until, ignoreId).keys()]
    // Fully booked for weeks, or only open far ahead: go on to the first time there is.
    if (slots.length) break
  }
  return { slots, from, until: until >= last ? Number.MAX_SAFE_INTEGER : until }
}
function view(doc: BookingDoc, cal: PublicCalendar, a: PublicAppointment, state: BookedView['state'], origin: string): BookedView {
  const name = cal.team?.people.find(p => p.id === a.who?.[0])?.name
  return { token: a.token, startAt: a.startAt, endAt: a.endAt, waiting: a.status === 'unconfirmed', state, place: a.place, canMove: state === 'on' && cal.allowReschedule, canCancel: state === 'on' && cal.allowCancel, url: `${origin}/m/${a.token}`, again: cal.on ? `/b/${cal.slug}` : null, ...(name && { with: name }) }
}
const pageData = (doc: BookingDoc, cal: PublicCalendar): Omit<PageData, 'mode' | 'api' | 'times'> => ({
  business: doc.business, name: cal.name, description: cal.description, minutes: cal.rules.durationMin, place: cal.place, placeText: cal.placeText,
  fields: cal.fields.map(({ id, label, type, required, options }) => ({ id, label, type, required, options })), thanks: cal.thanks, redirectUrl: cal.redirectUrl, autoConfirm: cal.autoConfirm, confirms: cal.confirms === undefined ? doc.confirms : cal.confirms, timezone: doc.timezone, people: peopleToChoose(cal),
})
/** The boxes for texts, where the page asks for the number of the person. */
async function consentOn(env: Env, { consent }: BookingDoc, cal: PublicCalendar, origin: string): Promise<PageData['consent']> {
  const asked = phoneQuestion(cal.fields)
  if (!consent || !asked) return
  const links = { privacy: consent.privacyUrl || `${origin}/privacy`, terms: consent.termsUrl || `${origin}/terms` }
  return { phone: asked.id, legal: consent.legal, texts: consent.texts, links, seal: await sealOf(env, consent.texts, links) }
}
function html(request: Request, data: PageData) {
  const nonce = base64url(crypto.getRandomValues(new Uint8Array(16)))
  return new Response(request.method === 'HEAD' ? null : bookingHtml(data, nonce), { headers: {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex', 'cross-origin-opener-policy': 'same-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=()',
    'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src data:; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors ${data.embed ? '*' : "'none'"}`,
  } })
}

const icsText = (s: string) => s.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/[,;]/g, m => `\\${m}`)
/** Lines in a calendar file may be 75 bytes long. A longer one goes on after a space. */
const fold = (line: string) => { const out: string[] = []; let now = ''; for (const c of line) { if (utf8(now + c).length > 73) { out.push(now); now = '' } now += c } return [...out, now].join('\r\n ') }
function calendarFile(doc: BookingDoc, cal: PublicCalendar, a: PublicAppointment, url: string) {
  const at = (ms: number) => new Date(ms).toISOString().replace(/[-:]|\.\d+/g, ''), note = guestText(url, cal)
  const text = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Homou//Booking//EN', 'METHOD:PUBLISH', 'BEGIN:VEVENT', `UID:${a.id}@booking`, `DTSTAMP:${at(Date.now())}`, `DTSTART:${at(a.startAt)}`, `DTEND:${at(a.endAt)}`,
    `SUMMARY:${icsText(doc.business ? `${cal.name} with ${doc.business}` : cal.name)}`, ...(a.place ? [`LOCATION:${icsText(a.place)}`] : []), ...(note ? [`DESCRIPTION:${icsText(note)}`] : []), 'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Reminder', 'TRIGGER:-PT30M', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR', '']
  return new Response(text.map(fold).join('\r\n'), { headers: { 'content-type': 'text/calendar; charset=utf-8', 'content-disposition': 'attachment; filename="appointment.ics"', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex' } })
}

/** Every type somebody can book, when the owner wants one link for all of them. */
function listPage(doc: BookingDoc | null): Response | null {
  const open = doc?.list ? doc.calendars.filter(c => c.on) : []
  if (!open.length) return null
  const row = (c: PublicCalendar) => `<a href="/b/${encodeURIComponent(c.slug)}"><b>${escape(c.name)}</b><span>${c.rules.durationMin} min${c.description ? `. ${escape(c.description)}` : ''}</span></a>`
  return page(doc!.business || 'Pick what suits you', `<style>nav{display:grid;gap:8px;margin-top:24px;text-align:left}nav a{display:block;padding:12px 16px;border:1px solid light-dark(#e4e4e7,#3f3f46);border-radius:10px;color:inherit;text-decoration:none}nav a:hover{background:light-dark(#fafafa,#1c1c1f)}nav a:focus-visible{outline:3px solid #3b82f6;outline-offset:2px}nav b,nav span{display:block}nav b{font-weight:500}nav span{font-size:14px;color:light-dark(#62626b,#a1a1aa)}</style><p>What would you like to book?</p><nav>${open.map(row).join('')}</nav>`)
}
/** Everything under /b and /m. Null is "page not found". */
export async function booking(request: Request, env: Env, _ctx: Ctx): Promise<Response | null> {
  const url = new URL(request.url), [, what, key = '', more, rest] = url.pathname.split('/'), reading = request.method === 'GET' || request.method === 'HEAD'
  if (what === 'b' && !key && more === undefined && reading) return listPage(await getDoc<BookingDoc>(env, 'booking'))
  if (rest !== undefined || !key) return null
  if (request.method === 'POST' && more === undefined) return what === 'b' ? book(request, env, key.toLowerCase(), url.origin) : what === 'm' ? change(request, env, key, url.origin) : null
  if (!reading) return null
  const embed = what === 'b' && url.searchParams.has('embed') ? themeOf(url.searchParams.get('embed')) : undefined, color = embed && /^#?([\da-f]{6})$/i.exec(url.searchParams.get('color') ?? '')?.[1]
  if (tooMany(request, 'look', 240) || !(await room(env, request, 'looks', 0))) return page('Too many visits', '<p>Wait a minute and try again.</p>', 429, embed)
  const range = (): [number, number] | null => {
    const from = Number(url.searchParams.get('from')), to = Number(url.searchParams.get('to'))
    return Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= 0 && to > from && to < 8e15 ? [Math.max(from, Date.now()), to] : null
  }

  if (what === 'b' && /^[\w-]{1,80}$/.test(key)) {
    const slug = key.toLowerCase()
    if (more === 'embed.js') return new Response(embedScript(`${url.origin}/b/${slug}`, themeOf(url.searchParams.get('theme'))), { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=300, stale-while-revalidate=3600', 'cross-origin-resource-policy': 'cross-origin', 'x-content-type-options': 'nosniff' } })
    const s = await load(env, request), cal = s?.doc.calendars.find(c => c.slug === slug && c.on)
    if (!s || !cal) return more === 'times' ? problem('This booking page is not open any more.', 404) : more === undefined ? closed(embed) : null
    if (more === 'times') { const r = range(); return r ? json({ ...await times(env, s, cal.team?.guestPicks ? onlyWith(cal, url.searchParams.get('with') ?? undefined) : cal, ...r), ticket: await newTicket(env, slug) }) : problem('Which days?') }
    if (more !== undefined) return null
    const part = url.searchParams.get('c'), guest = await guestIn(s.doc, part), now = Date.now()
    return html(request, { ...pageData(s.doc, cal), mode: 'book', api: `/b/${slug}`, times: await times(env, s, cal, now, now + LOOK), ticket: await newTicket(env, slug), embed, ...(color && { color: `#${color}` }), consent: await consentOn(env, s.doc, cal, url.origin), ...(guest && { guest: { name: guest.name, email: guest.email }, c: part! }) })
  }

  if (what === 'm' && /^[\w-]{20,40}$/.test(key)) {
    const s = await load(env, request), found = s && await findBooking(env, s, key)
    if (!s || !found) return more === 'times' ? problem('This link does not work any more.', 404) : page('This link does not work any more', '<p>The appointment may be long over, or was taken off the calendar.</p>', 404)
    const { cal, now, state } = found
    if (more === 'times') { const r = range(); return r ? json(await times(env, s, cal, ...r, now.id)) : problem('Which days?') }
    if (more === 'appointment.ics') return state === 'cancelled' ? null : calendarFile(s.doc, cal, now, `${url.origin}/m/${key}`)
    if (more !== undefined) return null
    return html(request, { ...pageData(s.doc, cal), mode: 'manage', api: `/m/${key}`, times: null, booking: view(s.doc, cal, now, state, url.origin) })
  }
  return null
}
