import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { FIRST_ID, phonesIn, readPhone } from '../../shared/team.ts'
import type { PhoneStatus } from '../../shared/views.ts'
import { visitorOf } from '../lib/door.ts'
import { currentActor } from '../lib/bus.ts'
import { AppError, notConnected } from '../lib/errors.ts'
import { body } from '../lib/http.ts'
import { note } from '../services/audit.ts'
import { callInBluebox, disconnectBluebox, takeBackFromBluebox } from '../providers/bluebox-calls.ts'
import { blueboxStatus, changeBluebox, connectBluebox } from '../providers/bluebox.ts'
import { callProvider } from '../providers/call-provider.ts'
import { identityOf, readyState, voiceToken } from '../providers/twilio-api.ts'
import { callOf, logCall, prepareCall, recentCalls, recordingOf, updateCall, whoIsCalling, whyBlocked, writeCallAgain } from '../providers/twilio-calls.ts'
import { dropGreeting, setGreeting } from '../providers/twilio-greetings.ts'
import { giveBack as takeBack, giveNow, handOver, handoverView, talkIs, whoCanAnswer } from '../providers/twilio-handover.ts'
import { buyNumber, countries, giveBack, searchNumbers } from '../providers/twilio-numbers.ts'
import { SCRIPT } from '../providers/twilio-function.ts'
import { connect, disconnect, FOR_ALL, leaveNumber, lineOf, ownedNumbers, phoneStatus, pickNumber, repairNumber, saveLine, saveOptions, sendRingPlans, sidOf } from '../providers/twilio-setup.ts'
import { isTeammate, syncNow } from '../providers/twilio-sync.ts'
import { BLUEBOX_MODES, THEN, type Then } from '../../shared/calls.ts'
import { ringInput } from '../../shared/inputs.ts'
import { addCalls, checkCalls, holdLine, listCalls } from '../services/call-list.ts'
import { addResult, listResults, saveResults } from '../services/call-results.ts'
import { alone, isAdmin, noRight } from '../services/members.ts'
import { byHand, cannotRing, personOf, usualNumber, usesOf, whoseNumber } from '../services/phone-numbers.ts'
import { lookNow, numberBought } from '../services/registration.ts'

export const phoneRoutes = new Hono()
const short = z.string().max(200)
const firstSync = () => { void syncNow().catch(err => console.error('[phone]', err.message)) }
// Twilio keeps at most 450 bytes per setting.
const greeting = z.string().trim().refine(v => Buffer.byteLength(v) <= 450, 'Keep it under 450 characters')

/** Somebody who sets nothing up gets their own numbers, and nothing about the account or what it costs. */
const forWhom = (c: Context, status: PhoneStatus): PhoneStatus => {
  const { person, as } = visitorOf(c), who = as ?? person
  if (isAdmin(who)) return status
  const lines = status.lines.filter(l => l.memberId === who.id).map(l => ({ ...l, monthly: null, usedBy: [] }))
  return { ...status, accountName: null, numbers: [], lines, spoken: Object.fromEntries(Object.entries(status.spoken).filter(([k]) => k === FOR_ALL || k === who.id || lines.some(l => l.number === k))) }
}
phoneRoutes.get('/status', async c => c.json(forWhom(c, await phoneStatus())))
phoneRoutes.post('/connect', async c => { const b = await body(c, z.object({ accountSid: short, authToken: short })); await connect(b.accountSid, b.authToken); note('connected', { detail: { name: 'Twilio' } }); if (readyState()) firstSync(); return c.json(await phoneStatus()) })

// ---- Getting numbers ----
phoneRoutes.get('/countries', async c => c.json(await countries()))
phoneRoutes.get('/available', async c => { const q = c.req.query(); return c.json(await searchNumbers({ country: q.country || undefined, kind: z.enum(['local', 'mobile', 'national', 'toll_free']).catch('local').parse(q.kind), areaCode: q.areaCode, place: q.place, contains: q.contains })) })
phoneRoutes.get('/owned', async c => c.json(await ownedNumbers()))
phoneRoutes.post('/buy', async c => { const b = await body(c, z.object({ phoneNumber: short, monthly: z.object({ amount: z.number(), currency: z.string().length(3) })})); await buyNumber(b.phoneNumber, b.monthly); await numberBought(b.phoneNumber).catch(err => console.error('[registration]', err.message)); firstSync(); return c.json(await phoneStatus()) })
phoneRoutes.post('/use', async c => { const b = await body(c, z.object({ sid: short, takeOver: z.boolean().default(false) })); await pickNumber(b.sid, b.takeOver); firstSync(); return c.json(await phoneStatus()) })

// ---- The numbers you have ----
const line = z.object({ label: z.string().trim().max(40).nullable(), greeting: greeting.nullable(), toVoicemail: z.boolean(), isDefault: z.literal(true), memberId: short.nullable(), ring: ringInput, record: z.boolean(), notice: greeting, transcripts: z.boolean() }).partial()
/** `:sid` can be the number itself, which is how somebody changes their own: who rings and the greeting. The rest is for admins. */
phoneRoutes.patch('/lines/:sid', async c => {
  const b = await body(c, line), sid = sidOf(c.req.param('sid')), { person } = visitorOf(c)
  if (!isAdmin(person) && (personOf(lineOf(sid).number) !== person.id || Object.keys(b).some(k => !['greeting', 'toVoicemail', 'ring'].includes(k)))) throw noRight('admin')
  const was = phonesIn(whoseNumber(lineOf(sid).number).ring), added = phonesIn(b.ring).filter(p => !was.includes(p)), why = added.map(p => cannotRing(readPhone(p).phone)).find(Boolean)
  if (added.length && person.role !== 'owner') throw noRight('owner')
  if (why) throw new AppError(why)
  await saveLine(sid, b)
  return c.json(forWhom(c, await phoneStatus()))
})
phoneRoutes.post('/lines/:sid/repair', async c => { await repairNumber(c.req.param('sid')); return c.json(await phoneStatus()) })
phoneRoutes.get('/lines/:sid/uses', c => { const { sid, number } = lineOf(c.req.param('sid')); return c.json(usesOf(sid, number)) })
phoneRoutes.post('/lines/:sid/leave', async c => { await leaveNumber(c.req.param('sid')); return c.json(await phoneStatus()) })
phoneRoutes.post('/lines/:sid/give-back', async c => { await giveBack(c.req.param('sid'), (await body(c, z.object({ number: short }))).number); return c.json(await phoneStatus()) })

// ---- Greetings in one's own voice ----
/** `:who`: a number, a person or "all". What is for all numbers is up to whoever pays for them. */
const greetingFor = (c: Context) => { const key = c.req.param('who')!; if (key === FOR_ALL && visitorOf(c).person.role !== 'owner') throw noRight('owner'); return key }
phoneRoutes.put('/greetings/:who', async c => { await setGreeting(greetingFor(c), (await body(c, z.object({ fileId: short }))).fileId); return c.json(forWhom(c, await phoneStatus())) })
phoneRoutes.delete('/greetings/:who', async c => { await dropGreeting(greetingFor(c)); return c.json(forWhom(c, await phoneStatus())) })

phoneRoutes.post('/disconnect', async c => { await disconnect((await body(c, z.object({ force: z.boolean().default(false) }))).force); note('disconnected', { detail: { name: 'Twilio' } }); return c.json(await phoneStatus()) })
phoneRoutes.patch('/settings', async c => {
  await saveOptions(await body(c, z.object({ voicemailGreeting: greeting.refine(v => v, 'Write a short greeting'), ringSeconds: z.number().int().min(5).max(60) }).partial()))
  return c.json(await phoneStatus())
})
phoneRoutes.get('/token', c => {
  const s = readyState()
  if (!s) throw notConnected('phone')
  if (alone()) return c.json({ token: voiceToken(s), identity: s.identity })
  const { person } = visitorOf(c), identity = identityOf(s, person)
  // An older script does not know anybody but the first person. The newer one is on its way as soon as somebody joins.
  if (person.id !== FIRST_ID && s.script !== SCRIPT) { void sendRingPlans().catch(err => console.error('[who rings]', err.message)); throw new AppError('The phone line is being set up for you. Try again in a minute.', { status: 409, code: 'busy' }) }
  // Short, so whoever leaves is off the phone soon.
  return c.json({ token: voiceToken(s, identity, 600), identity })
})
phoneRoutes.post('/sync', async c => { await syncNow(); await lookNow().catch(err => console.error('[registration]', err.message)); return c.json({ ok: true }) })
phoneRoutes.get('/recordings/:callId', c => c.redirect(`/api/files/${recordingOf(c.req.param('callId'))}/content`))

// ---- Texts and calls ----
phoneRoutes.get('/bluebox', async c => c.json(await blueboxStatus()))
phoneRoutes.post('/bluebox/connect', async c => { await connectBluebox((await body(c, z.object({ url: short.optional() }))).url); note('connected', { detail: { name: 'Bluebox' } }); return c.json(await blueboxStatus()) })
phoneRoutes.patch('/bluebox', async c => { changeBluebox(await body(c, z.object({ mode: z.enum(BLUEBOX_MODES), voice: short.nullable() }).partial())); return c.json(await blueboxStatus()) })
phoneRoutes.post('/bluebox/disconnect', async c => { disconnectBluebox(); note('disconnected', { detail: { name: 'Bluebox' } }); return c.json(await blueboxStatus()) })
phoneRoutes.get('/bluebox/calls/:sid', c => c.json(callInBluebox(c.req.param('sid'))))
phoneRoutes.delete('/bluebox/calls/:sid', async c => { await takeBackFromBluebox(c.req.param('sid')); return c.json({ ok: true }) })
phoneRoutes.get('/from', c => c.json(usualNumber(c.req.query('contactId') || null, c.req.query('for') === 'call' ? 'voice' : 'sms', byHand())))
phoneRoutes.post('/dial', async c => {
  const ctx = z.object({ taskId: short.nullish(), opportunityId: short.nullish(), appointmentId: short.nullish(), goal: z.string().max(2_000).nullish(), place: short.nullish() }).optional()
  const b = await body(c, z.object({ phone: short, contactId: short.nullish(), from: short.optional(), provider: z.enum(['twilio', 'bluebox']).nullish(), taskId: short.optional(), again: z.boolean().optional(), tab: short.optional(), check: z.boolean().optional(), context: ctx })), to = prepareCall(b), start = !b.check && to.provider && callProvider(to.provider)?.start
  if (!start) return c.json(to)
  const about = { ...b.context, taskId: b.taskId ?? b.context?.taskId }
  try { return c.json({ ...to, approve: await start(to, about) }) } catch (err) { if (b.tab) holdLine(b.tab, false); throw err }
})
/** Which window is on a call, so that no other one starts a second. */
phoneRoutes.post('/line', async c => { const b = await body(c, z.object({ tab: short, on: z.boolean() })); holdLine(b.tab, b.on); return c.json({ ok: true }) })
phoneRoutes.get('/blocked', async c => c.json({ why: await whyBlocked() }))
phoneRoutes.get('/caller', c => c.json(whoIsCalling(c.req.query('phone') ?? '', c.req.query('line') || undefined)))
phoneRoutes.get('/calls', c => { const { contactId, since, who, number, missed, search, limit, before } = c.req.query(); return c.json(recentCalls({ contactId, since: Number(since) || undefined, who: who === 'me' ? currentActor().by ?? undefined : who, number, missed: !!missed, search, limit: z.coerce.number().int().min(1).max(1_000).catch(30).parse(limit), before })) })
phoneRoutes.get('/calls/:id', c => c.json(callOf(c.req.param('id'))))
phoneRoutes.post('/calls/:id/write', c => { writeCallAgain(c.req.param('id')); return c.json({ ok: true }) })
// ---- Giving a call to somebody else while it goes on ----
const callSid = z.string().regex(/^CA[0-9a-zA-Z]{32}$/), one = z.object({ sid: callSid })
phoneRoutes.get('/handover', c => c.json(handoverView(c.req.query('sid') ?? '')))
phoneRoutes.get('/handover/who', c => c.json(whoCanAnswer(visitorOf(c).person.id)))
phoneRoutes.post('/handover', async c => { const b = await body(c, one.extend({ to: z.object({ memberId: short, phone: short }).partial(), ask: z.boolean() })); return c.json(await handOver(b.sid, b.to, b.ask, visitorOf(c).person)) })
/** Which call the talk before it is. */
phoneRoutes.post('/handover/talk', async c => { const b = await body(c, one.extend({ talk: callSid })); await talkIs(b.sid, b.talk, visitorOf(c).person); return c.json({ ok: true }) })
phoneRoutes.post('/handover/now', async c => c.json(await giveNow((await body(c, one)).sid, visitorOf(c).person)))
phoneRoutes.post('/handover/back', async c => { await takeBack((await body(c, one)).sid, visitorOf(c).person); return c.json({ ok: true }) })
const notes = z.string().max(20_000), at = z.number().int().min(0).optional()
phoneRoutes.post('/calls', async c => {
  const b = await body(c, z.object({ phone: short, contactId: short.nullish(), direction: z.enum(['in', 'out']), sid: callSid.optional(), line: short.optional(), answered: z.boolean().optional(), outcome: short.optional(), notes: notes.optional(), practice: z.boolean().optional(), taskId: short.optional(), at }))
  // A teammate's own phone is no contact, so nothing is kept of that call.
  return c.json(!b.contactId && isTeammate(b.phone) ? null : logCall(b))
})
phoneRoutes.patch('/calls/:id', async c => c.json(updateCall(c.req.param('id'), await body(c, z.object({ outcome: short.nullish(), taskId: short.optional(), at, notes: notes.optional(), onContact: z.boolean().optional() })))))

// ---- How calls went, and going through a list of them ----
const name = z.string().trim().min(1, 'Give it a name').max(40), then = z.enum(Object.keys(THEN) as [Then, ...Then[]])
phoneRoutes.get('/results', c => c.json(listResults()))
phoneRoutes.post('/results', async c => { const b = await body(c, z.object({ name, then })); return c.json(addResult(b.name, b.then)) })
phoneRoutes.patch('/results', async c => c.json(saveResults((await body(c, z.object({ results: z.array(z.object({ id: short, name, then, off: z.boolean().optional() })).min(1).max(60) }))).results)))
const ids = z.object({ ids: z.array(short).min(1).max(100_000) })
phoneRoutes.get('/list', c => c.json(listCalls(undefined, undefined, c.req.query('tab'))))
phoneRoutes.post('/list/check', async c => { const b = await body(c, ids.extend({ agreed: z.boolean().optional() })); return c.json(checkCalls(b.ids, b.agreed)) })
phoneRoutes.post('/list', async c => c.json(await addCalls((await body(c, ids)).ids)))
