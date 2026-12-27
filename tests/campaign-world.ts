import { TZDate } from '@date-fns/tz'
import { eq, sql } from 'drizzle-orm'
import { vi } from 'vitest'
import { boxesOf, type EmailStats, type PeopleInput, type PersonView, type Wording } from '../shared/campaigns.ts'
import type { DayKey, SettingsPatch, WorkflowStep } from '../shared/types.ts'
import { emailSteps, fromEmails, wordingsOf } from '../shared/workflows.ts'
import { activities, blocklist, companies, db, emailEvents, emailSends, mailboxes, messages, notifications, opportunities, workflowPeople, workflowRuns, workflows, withDeleted, silenced } from '../server/db/index.ts'
import { eventsSettled } from '../server/lib/bus.ts'
import { setSetting } from '../server/lib/settings.ts'
import { listMailboxes } from '../server/services/mailboxes.ts'
import type { Outgoing } from '../server/services/email-dress.ts'
import { NO_STATS, statsByWorkflow } from '../server/services/email-report.ts'
import { block, listBlocked } from '../server/services/never-email.ts'
import { listSenders } from '../server/workflows/boxes.ts'
import { checkWorkflow } from '../server/workflows/check.ts'
import { recoverRuns, restart as restartEngine, tick as engineTick, workflowsSettled } from '../server/workflows/engine.ts'
import { addPeople, listActivity, listPeople, personsOf, removePeople, updatePeople } from '../server/workflows/people.ts'
import * as plan from '../server/workflows/plan.ts'
import { getWorkflow } from '../server/workflows/runs.ts'
import { restart as restartSender, tick as senderTick } from '../server/workflows/sender.ts'
import { createWorkflow, duplicateWorkflow, listSummaries, pauseWorkflow, publish, saveWorkflow, summaryOf } from '../server/workflows/store.ts'
import { eraseContacts, allContacts, createContact } from '../server/services/contacts.ts'
import { receiveMessage } from '../server/services/messages.ts'

/**
 * Lets the tests about sending to a list speak the way they did when a list was a campaign with emails and days between them. What they
 * check is what leaves, when, from where and to whom, so it holds for automations word for word.
 */

export const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, ZONE = 'America/New_York'
/** A time on the wall in New York. */
export const at = (y: number, m: number, d: number, h = 0, min = 0) => new TZDate(y, m - 1, d, h, min, 0, ZONE).getTime()
export const local = (ms: number, zone = ZONE) => new TZDate(ms, zone)

export type Sent = { id: string; at: number; to: string; mailbox: string; subject: string; body: string; html: string | null; threadId: string | null; contactId: string; cc: string | null; bcc: string | null; headers: Record<string, string> }
/** Stands in for Gmail: it remembers what left, and looks in Sent before it sends the same email again, as the real one does. */
export const world = { sent: [] as Sent[], fail: (_m: Outgoing): string | null => null, refresh: async (_id: string): Promise<void> => {}, noMail: new Set<string>(), offline: new Set<string>(), /** The CRM closes at this point: just before Gmail takes an email, or just after. */ crash: null as 'before' | 'after' | null, /** Takes its time before anything happens. */ slow: null as ((m: Outgoing) => Promise<void> | void) | null }
export const fakeProvider = (mailboxId: string) => ({
  name: 'gmail', connected: () => true, from: () => db.select({ email: mailboxes.email }).from(mailboxes).where(eq(mailboxes.id, mailboxId)).get()?.email ?? null,
  send: async (m: Outgoing) => {
    await world.slow?.(m)
    const why = world.fail(m)
    if (why) throw new Error(why)
    if (world.crash === 'before') return new Promise<never>(() => {})
    const known = world.sent.find(s => s.id === m.id)
    if (!known) world.sent.push({ id: m.id, at: Date.now(), to: m.toAddress!, mailbox: mailboxId, subject: m.subject ?? '', body: m.body, html: m.html, threadId: m.threadId || null, contactId: m.contactId, cc: m.cc, bcc: m.bcc, headers: m.headers ?? {} })
    if (world.crash === 'after') return new Promise<never>(() => {})
    return { providerId: `g-${m.id}`, threadId: known?.threadId ?? (m.threadId || `t-${m.id}`), rfcMessageId: `<${m.id}@example.com>` }
  },
})

let n = 0
export const box = (id: string, more: Partial<typeof mailboxes.$inferInsert> = {}) => { db.insert(mailboxes).values({ id, email: `${id}@send.example.com`, name: 'Sam Reed', dailyLimit: 30, rampUp: false, gapMin: 8, ...more }).run(); return id }
export const person = (more: Parameters<typeof createContact>[0] = {}) => { n++; return createContact({ firstName: `P${n}`, lastName: 'Test', email: `p${n}@company${n}.example`, type: 'cold', ...more }) }

// ---- Emails with days between them ----

export type Variant = Wording & { off?: boolean }
export type Step = { id: string; waitDays: number; variants: Variant[] }
export const step = (id: string, waitDays: number, wordings: string | string[] = `<p>${id} for {{firstName | there}}</p>`, subject = waitDays ? '' : 'Hello'): Step => ({ id, waitDays, variants: [wordings].flat().map((html, i) => ({ id: `${id}-${String.fromCharCode(97 + i)}`, subject: subject && (i ? `${subject} ${i}` : subject), html })) })
/** A blank subject after the first email is a reply in the same thread. */
const graphOf = (steps: Step[]) => ({ triggers: [], steps: fromEmails(steps.map(s => ({ id: s.id, waitDays: s.waitDays, wordings: s.variants }))) })
const offIn = (steps: Step[]) => steps.flatMap(s => s.variants.filter(v => v.off).map(v => `${s.id}/${v.id}`))

type Old = Partial<{
  days: DayKey[]; start: string; end: string; timezone: string; startDate: string | null; endDate: string | null; dailyLimit: number; newPerDay: number | null; followUpsFirst: boolean; stopOnReply: boolean; stopOnAutoReply: boolean; stopForCompany: boolean; pauseOnBounces: boolean
  onInterested: { pipelineId: string; stageId: string } | null; includeCustomers: boolean; includeBusy: boolean; trackOpens: boolean; trackClicks: boolean; textOnly: 'off' | 'first' | 'all'; optOut: 'line' | 'link' | 'none'; optOutText: string; autoPick: 'replies' | 'opens' | 'clicks' | null; mailboxTags: string[]
}>
const HOURS = { days: ['mon', 'tue', 'wed', 'thu', 'fri'] as DayKey[], start: '09:00', end: '17:00' }
function settingsOf(old: Old = {}, mailboxIds?: string[], before?: SettingsPatch): SettingsPatch {
  const { days, start, end, stopOnReply, trackOpens, trackClicks, textOnly, optOut, optOutText, autoPick, mailboxTags, ...sending } = old, [was = HOURS] = before?.sending?.windows ?? []
  const look = Object.fromEntries(Object.entries({ trackOpens, trackClicks, textOnly, optOut, optOutText, autoPick, mailboxTags, mailboxes: mailboxIds }).filter(([, v]) => v !== undefined))
  return { ...(stopOnReply !== undefined && { stopOnResponse: stopOnReply }), email: look, sending: { ...sending, ...((days || start || end) && { windows: [{ days: days ?? was.days, start: start ?? was.start, end: end ?? was.end }] }) } }
}
export type CampaignInput = { name?: string; steps?: Step[]; settings?: Old; mailboxIds?: string[] }

const STATUS = { draft: 'draft', published: 'active', paused: 'paused' } as const
/** An automation, in the words of a campaign. */
export function reload({ id }: { id: string }) {
  const w = getWorkflow(id), emails = emailSteps(w.draft), s = w.settings.sending
  return {
    id: w.id, name: w.name, practice: w.practice, pausedReason: w.pausedReason, launchedAt: w.launchedAt, status: w.finishedAt && w.status === 'published' ? 'done' as const : STATUS[w.status], mailboxIds: w.settings.email?.mailboxes ?? [],
    steps: emails.map(({ step }, i): Step => { const all = w.draft.steps, wait = all[all.indexOf(step) - 1]; return { id: step.id, waitDays: i && wait?.type === 'wait' ? wait.config.duration.amount : 0, variants: wordingsOf(step).map(v => ({ ...v, ...(w.wordingsOff.includes(`${step.id}/${v.id}`) && { off: true }) })) } }),
    settings: { ...s!, ...(s?.windows[0] ?? HOURS) }, workflow: w,
  }
}
const lead = (p: PersonView) => ({ ...p, reason: p.note, lastSentAt: p.lastEmailAt, repliedAt: p.lastAnswerAt, sentSteps: p.emails })
export const leadOf = (campaignId: string, contactId: string) => lead(listPeople(campaignId, { ids: db.select({ id: workflowPeople.id }).from(workflowPeople).where(sql`workflow_id = ${campaignId} and contact_id = ${contactId}`).all().map(p => p.id) }).rows[0])
const view = (id: string) => {
  const w = summaryOf(id), stats: EmailStats = statsByWorkflow(id).get(id) ?? NO_STATS, c = reload({ id })
  return { ...c, stats, leads: { total: w.people.total, waiting: w.people.waiting, active: w.people.going, finished: w.people.over }, nextSendAt: w.nextSendAt, holdUp: w.holdUp?.text ?? null, summary: w }
}

/** The names they had. */
export const store = {
  createCampaign(input: CampaignInput) {
    const steps = input.steps ?? []
    return view(createWorkflow({ name: input.name ?? 'X', list: true, graph: graphOf(steps), settings: settingsOf(input.settings, input.mailboxIds), wordingsOff: offIn(steps) }).id)
  },
  /** `live` off: only written down, as in an open builder. */
  updateCampaign(id: string, { steps, settings, mailboxIds, name }: CampaignInput, live = true) {
    const w = getWorkflow(id)
    saveWorkflow(id, { name, graph: steps && graphOf(steps), wordingsOff: steps && offIn(steps), ...((settings || mailboxIds) && { settings: settingsOf(settings, mailboxIds, w.settings) }) })
    if (steps && live && w.status === 'published') publish(id, { people: 'move', finished: true })
    return view(id)
  },
  launchCampaign(id: string, { practice }: { practice?: boolean } = {}) {
    const made = listPeople(id, { limit: 500 }).rows, onlySamples = made.length > 0 && made.every(p => allContacts().find(c => c.id === p.contactId)?.sample)
    publish(id, { practice: practice ?? onlySamples, people: 'move' })
    return view(id)
  },
  duplicateCampaign: (id: string) => view(duplicateWorkflow(id).id),
  pauseCampaign: (id: string) => { pauseWorkflow(id); return view(id) },
  summaryOf: view,
  listCampaigns: () => listSummaries().toSorted((a, b) => b.createdAt - a.createdAt).map(w => view(w.id)),
  checkCampaign: (id: string, practice = false) => { const { problems, warnings, ...rest } = checkWorkflow(id, practice); return { problems: problems.map(p => ({ ...p, text: p.message })), warnings: warnings.map(p => ({ ...p, text: p.message })), ...rest } },
  addPeople: (id: string, input: PeopleInput) => addPeople(id, input),
  listLeads: (id: string, q: Parameters<typeof listPeople>[1] = {}) => { const found = listPeople(id, q); return { total: found.total, rows: found.rows.map(lead) } },
  setLeads: (id: string, ids: string[], to: 'paused' | 'active' | 'stopped') => updatePeople(id, { ids, action: ({ paused: 'pause', active: 'resume', stopped: 'stop' } as const)[to] }),
  removeLeads: (id: string, { ids = [], contactIds = [] }: { ids?: string[]; contactIds?: string[] }) => removePeople(id, [...ids, ...db.select().from(workflowPeople).where(eq(workflowPeople.workflowId, id)).all().filter(p => contactIds.includes(p.contactId)).map(p => p.id)]),
  campaignsOf: personsOf, listActivity, block, listBlocked,
  listSenders: (c: { id: string }) => { const w = getWorkflow(c.id), all = listSenders(w), picked = boxesOf(w.settings.email, listMailboxes()); return new Map([...all].filter(([id]) => picked.includes(id))) },
}
export const edit = store.updateCampaign

export async function make(steps: Step[], people: { id: string }[], settings: Old = {}, more: CampaignInput & { practice?: boolean } = {}) {
  const { practice, ...rest } = more
  const c = store.createCampaign({ name: `Campaign ${++n}`, steps, settings: { timezone: ZONE, stopForCompany: false, ...settings }, ...rest })
  const got = await store.addPeople(c.id, { contactIds: people.map(p => p.id) })
  if (got.added !== people.length) throw new Error(JSON.stringify(got.skipped))
  return store.launchCampaign(c.id, { practice: practice ?? false })
}
/** An automation of its own, for whatever is more than emails with days between them. */
export const flow = (steps: WorkflowStep[], settings: SettingsPatch = {}, triggers: { id: string; type: string; config: Record<string, unknown> }[] = []) => createWorkflow({ name: `Flow ${++n}`, list: true, graph: { triggers, steps }, settings: { ...settings, sending: { timezone: ZONE, stopForCompany: false, ...settings.sending } } })

type OldHours = { days: readonly DayKey[]; start: string; end: string; timezone: string; startDate: string | null; endDate: string | null }
const hoursOf = ({ days, start, end, ...rest }: OldHours) => ({ ...rest, windows: [{ days: [...days], start, end }] })
export const opening = (s: OldHours, ms: number) => plan.opening(hoursOf(s), ms)
export const dueAfter = (s: OldHours, sentAt: number, days: number) => plan.dueAfter(hoursOf(s), sentAt, days)
export const pickVariant = (s: Step, sent: number) => plan.pickWording(s.id, s.variants.filter(v => !v.off && plan.usable(v)), sent)

// ---- Time ----

/** Everything the CRM does every few seconds, once: people start and waits end, whoever's turn it is gets an email, and what follows from that. */
export async function tick() { engineTick(); await settled(); await senderTick(); await settled() }
const settled = async () => { await workflowsSettled(); await eventsSettled() }
export async function goTo(ms: number) { vi.setSystemTime(ms); await tick() }
/** As if the CRM had just started. */
export function restart() { restartEngine(); restartSender(); recoverRuns() }
/** Lets time pass in steps, as it does while the CRM is open. */
export async function run(until: number, every = 2 * MIN) { while (Date.now() < until) await goTo(Math.min(until, Date.now() + every)) }
/** Working days from 8:30 to 17:30, asleep in between. */
export async function runDays(days: number, every = 2 * MIN) {
  for (let i = 0; i < days; i++) {
    const d = local(Date.now()), day = (plus: number, h: number, m: number) => at(d.getFullYear(), d.getMonth() + 1, d.getDate() + plus, h, m)
    if (Date.now() < day(0, 8, 30)) await goTo(day(0, 8, 30))
    await run(day(0, 17, 30), every)
    await goTo(day(0, 22, 0))
    vi.setSystemTime(day(1, 0, 5))
  }
}
/** An email that comes in from someone, as the sync would file it. */
export async function reply(s: Pick<Sent, 'contactId' | 'to' | 'mailbox' | 'threadId'> & { id?: string }, body = 'Thanks', more: Partial<Parameters<typeof receiveMessage>[0]> = {}) {
  const m = receiveMessage({ channel: 'email', from: s.to, body, subject: 'Re: Hello', provider: 'gmail', providerId: crypto.randomUUID(), mailboxId: s.mailbox === 'main' ? undefined : s.mailbox, contactId: s.contactId, answers: s.id ? [`<${s.id}@example.com>`] : undefined, createdAt: Date.now(), ...more })
  await settled()
  return m
}
export function clean() {
  Object.assign(world, { sent: [], fail: () => null, refresh: async () => {}, noMail: new Set(), offline: new Set(), crash: null, slow: null })
  restartEngine(); restartSender()
  db.delete(workflowRuns).run()
  eraseContacts(withDeleted(allContacts).map(c => c.id))
  for (const table of [silenced, workflows, emailSends, emailEvents, blocklist, mailboxes, notifications, opportunities, companies, activities, messages]) db.delete(table).run()
  for (const key of ['campaign_silence_until', 'campaign_bounces_from', 'campaign_mailboxes_known', 'protection', 'workflow_alerts']) setSetting(key, null)
}
/** The same numbers every time. */
export function dice(seed: number) { let s = seed; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32 } }
