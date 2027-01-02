import { AsyncLocalStorage } from 'node:async_hooks'
import type { Eyes } from '../../shared/team.ts'
import type { Actor } from '../../shared/types.ts'
import { duty } from './duty.ts'

export type EventType =
  | 'contact.created' | 'contact.updated' | 'contact.tag_added' | 'contact.tag_removed' | 'contact.dnd_changed'
  | 'note.created' | 'task.created' | 'task.completed' | 'file.added'
  | 'opportunity.created' | 'opportunity.updated' | 'opportunity.stage_changed' | 'opportunity.status_changed'
  | 'appointment.booked' | 'appointment.updated' | 'appointment.status_changed'
  | 'message.received' | 'message.sent' | 'message.failed' | 'call.completed' | 'call.result'
  | 'approval.decided' | 'form.submitted'
  | 'email.opened' | 'email.clicked' | 'email.replied' | 'email.bounced' | 'email.unsubscribed' | 'campaign.started' | 'campaign.labelled' | 'campaign.finished'

export type CrmEvent = {
  type: EventType
  contactId?: string | null
  opportunityId?: string | null
  appointmentId?: string | null
  messageId?: string | null
  data: Record<string, any>
  actor: Actor
  /** The teammate behind it. Null: the CRM itself, or there was no team. */
  by: string | null
  /** Workflow run or AI run that caused this event, if any. */
  runId?: string
  /** How many automations deep this event is. Automations stop starting new ones past a limit. */
  depth: number
}

export type ActorContext = {
  actor: Actor
  runId?: string
  depth: number
  /** The teammate behind it, however far it went. Null: the CRM itself, or there is no team. */
  by: string | null
  alone?: boolean
  atThisComputer?: boolean
  /** What that person may see. Also there while they change something, so a service can ask `seesAll`. Null: everything. */
  eyes: Eyes | null
  /** Questions to the database only find what `eyes` may see. Only while somebody reads: a change is checked at the door and then sees everything. */
  looks: boolean
  project?: string | null
  token?: { id: string; asks: boolean }
}
export const NO_START = 98
type Switch = Pick<ActorContext, 'actor' | 'depth'> & Partial<ActorContext>
const NOBODY: ActorContext = { actor: 'me', depth: 0, by: null, eyes: null, looks: false }
const store = new AsyncLocalStorage<ActorContext>()
export const currentActor = (): ActorContext => store.getStore() ?? NOBODY
/** Runs fn so everything it changes is recorded as done by this actor. Who is behind it and what they see stay as they are unless they are given. `runId` left out is none. */
export const runAs = <T>(ctx: Switch, fn: () => T): T => { const { by, eyes, looks, alone, token, project } = currentActor(); return store.run({ by, eyes, looks, token, project, ...(!('by' in ctx) && { alone }), ...ctx }, fn) }
/** The CRM's own work, whoever caused it: it sees everything. `by` stays, so what comes of it still says who was behind it. */
export const asCrm = <T>(fn: () => T): T => runAs({ ...currentActor(), eyes: null, looks: false, project: undefined }, fn)
/** The other way round, in the middle of a change: only what whoever is behind it sees. For a change that finds its records by a filter, a name or "whoever is next", because the door only checks ids. */
export const asSeen = <T>(fn: () => T): T => runAs({ ...currentActor(), looks: true }, fn)

export const inAllProjects = <T>(fn: () => T): T => runAs({ ...currentActor(), project: undefined }, fn)

type Handler = (event: CrmEvent) => void | Promise<void>
const handlers: Handler[] = []
const pending = new Set<Promise<void>>()
/** Right after what is going on now. Shared, because an import causes thousands of events at once, and a CRM that runs online may only have so many timers. */
let next: Promise<void> | null = null
const soon = () => next ??= new Promise(resolve => setImmediate(() => { next = null; resolve() }))

export const onEvent = (handler: Handler) => { handlers.push(handler) }

export function emit(type: EventType, event: Omit<CrmEvent, 'type' | 'actor' | 'by' | 'depth' | 'runId'>) {
  const ctx = currentActor()
  const full: CrmEvent = { ...event, type, actor: ctx.actor, by: ctx.by, runId: ctx.runId, depth: ctx.depth }
  if (!duty.mine()) return duty.forward(full)
  for (const handler of handlers) {
    const job = soon()
      .then(() => asCrm(() => handler(full)))
      .catch(err => console.error(`[event ${type}]`, err))
    pending.add(job)
    void job.finally(() => pending.delete(job))
  }
}

/** Resolves once every event handler has finished, including ones they triggered. */
export async function eventsSettled() {
  while (pending.size) await Promise.all(pending)
}

/** With whose tab it is, when somebody is signed in there. */
const listeners = new Map<(topics: string[]) => void, string | undefined>()
const followers = new Set<(topics: string[]) => void>()
let dirty = new Set<string>()
let timer: NodeJS.Timeout | null = null, long = 0

/** Whatever changes one of these may change its card under Connections. */
const ON_CARDS = ['ai', 'cloud', 'google', 'host', 'knowledge', 'registration', 'supabase']
/** Tells open browser tabs to refetch these topics. A topic is the first part of a client query key. */
export function changed(...topics: string[]) {
  if (topics.some(t => ON_CARDS.includes(t))) dirty.add('connections')
  // Home and Reports add up everything else, so any change can move their numbers.
  for (const t of [...topics, 'dashboard', 'reports']) dirty.add(t)
  timer ??= setTimeout(tell, long ? 1000 : 40)
}
let told = 0
const lately: string[][] = [], START = Date.now().toString(36)
/** Where a tab is that has heard everything up to now. */
export const upTo = () => `${START}-${told}`
/** What a tab missed since then. Null: nobody knows any more, such as after a restart. */
export function missedSince(mark: string | undefined): string[] | null {
  const [start, n] = mark?.split('-') ?? [], missed = told - Number(n)
  return start === START && missed >= 0 && missed <= lately.length ? [...new Set(lately.slice(lately.length - missed).flat())] : null
}
/** It stands for what several people did, so it is nobody's, and it sees everything: the booking page is made from here. */
const tell = () => runAs({ ...currentActor(), by: null, eyes: null, looks: false, project: undefined, token: undefined }, tellAll)
function tellAll() {
  const batch = [...dirty]
  dirty = new Set()
  timer = null
  told++
  if (lately.push(batch) > 500) lately.shift()
  for (const send of [...listeners.keys(), ...followers]) send(batch)
}
/** For work that goes through thousands of records in parts. Open tabs hear of it once a second and at the end, instead of asking for everything again after each part. */
export async function takingLong<T>(work: () => Promise<T>): Promise<T> {
  long++
  try { return await work() } finally { if (!--long && timer) { clearTimeout(timer); timer = setTimeout(tell, 40) } }
}
/** How many CRM tabs are open right now. */
export const openTabs = () => listeners.size
/** Whether somebody has the CRM open. */
export const isOpenFor = (memberId: string) => [...listeners.values()].includes(memberId)
export function onChanged(send: (topics: string[]) => void, whose?: string) {
  listeners.set(send, whose)
  return () => { listeners.delete(send) }
}
/** For parts of the server that follow what changes. Unlike an open tab, they do not count as someone looking. */
export const onTopics = (fn: (topics: string[]) => void) => { followers.add(fn); return () => { followers.delete(fn) } }
/** Whether anyone is looking at the CRM right now, so background checks can slow down when nobody is. */
export const tabsOpen = () => listeners.size > 0
