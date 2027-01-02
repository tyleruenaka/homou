import type { DayOff } from './slots.ts'
import type { Availability } from './types.ts'

/** The id of the first person, the same in every CRM. */
export const FIRST_ID = 'owner'
/** White letters are easy to read on each of these, also in the dark. Given out in this order. */
export const COLORS = ['#2563EB', '#0E7490', '#047857', '#A16207', '#C2410C', '#DC2626', '#BE185D', '#7C3AED', '#64748B']
/** Whose things a screen shows: mine, nobody's, both of these, everybody's (`all`), or those of one person by id. */
export type Whose = 'me' | 'none' | 'both' | 'all' | (string & {})
export type Role = 'owner' | 'admin' | 'member'
export type Sees = 'all' | 'open' | 'own'
/** `guest`: somebody else looks through them (See it as). Then nothing personal is there. `admin`: an owner or admin, who also has what others deleted. */
export type Eyes = { id: string; sees: Sees; guest?: true; admin?: true }

export const RIGHTS = {
  write: 'Write and change things', calls: 'Call people', ai: 'Use AI', reports: 'See reports', give: 'Give things to teammates',
  // Off for members. One that is added later starts off as well, and admins get a notice that it is there.
  delete: 'Delete and merge', export: 'Export', import: 'Import', bulk: 'Write to many people at once', automations: 'Automations and AI agents', setup: 'Pipelines, fields, templates, calendars, websites and forms', leads: 'Find leads',
} as const
export type Right = keyof typeof RIGHTS
export const MOST_WITHOUT_BULK = 25
/** What a member may do until somebody changes it. Owners and admins may do all of it, always. */
export const MEMBER_RIGHTS: readonly Right[] = ['write', 'calls', 'ai', 'reports', 'give']
/** What is left for somebody without `write`, such as an accountant: they may look, and nothing they do changes anything. All other rights are off with it, whatever they say. */
export const LOOKING_RIGHTS: readonly Right[] = ['ai', 'reports', 'export']

export type MemberLite = { id: string; name: string; color: string; photoId: string | null; status: 'invited' | 'active' | 'paused' | 'leaving' | 'left'; away: boolean; awayUntil: number | null }
/** What a person still lacks, the most pressing first. `sign_in`: their mailbox has to be signed in again. `registration`: carriers do not let their number text yet. */
export type Todo = 'sign_in' | 'mailbox' | 'registration' | 'calls' | 'hours' | 'photo'
export type MemberView = MemberLite & {
  email: string | null; phone: string | null; title: string | null; role: Role; sees: Sees; rights: Record<Right, boolean>
  numbers: string[]; number: string | null; mailboxes: string[]; mailboxId: string | null
  timezone: string | null; locale: string | null; hours: Availability | null; daysOff: DayOff[]
  signature: string; ringPhone: boolean; ringInHours: boolean; notices: Notices; aiCapUsd: number | null
  lastSeenAt: number | null; joinedAt: number | null; leftAt: number | null; twoStep: boolean; todo: Todo[]
}
export type Me = MemberView & {
  alone: boolean
  /** Everybody, yourself first and whoever left last. Empty while alone. */
  team: MemberLite[]
  /** `home`: at the computer the CRM runs on, without signing in. */
  door: 'home' | 'team'
  /** The CRM can be opened from other computers. */
  online: boolean
  /** Looking at it as somebody else. Nothing can be changed then. */
  lookingAs: { id: string; name: string } | null
  groups?: { projects: { id: string; name: string; archived?: true }[]; segments: boolean }
}

/** Whom a step, a notice or a question is for. */
export type Who = { kind: 'assigned' | 'deal' | 'host' | 'followers' | 'admins' | 'everyone' } | { kind: 'members'; ids: string[] } | { kind: 'field'; path: string }
export type Share = { id: string; share: number; priority?: 1 | 2 | 3 }
/** Several people. `everyone`: whoever is in the team at that moment, each the same. */
export type Shares = Share[] | 'everyone'
/** Who somebody new, a contact or a meeting goes to. `path`: an own field of the type Teammate, or `call.answered_by`. */
export type Give = { kind: 'member'; id: string } | { kind: 'shared'; people: Shares; skipAway: boolean } | { kind: 'field'; path: string } | { kind: 'nobody' }
/** Where new contacts go. `first`: whoever answers them first by hand, if nobody has them. `ownNumber`: whoever writes to or calls a teammate directly is theirs. */
export type NewContacts = { to: Give | { kind: 'first' }; ownNumber: boolean }
/** Who a message goes out from. `usual` is the rule from before there was a team. */
export type SendAs = { kind: 'usual' } | { kind: 'assigned'; otherwise: 'usual' | 'skip' | { id: string } } | { kind: 'member'; id: string; otherwise: 'usual' | 'skip' }
/**
 * Who a message goes out from, worked out in one place (services/speaker.ts). `memberId` null: the CRM, or nobody of the team. Without `mailboxId` or `number`: the way it
 * always went. `note`: to show before sending, or to write in the log. `theirs`: the number or mailbox they wrote to, or last heard from, when it is another one.
 */
export type Speaker = { memberId: string | null; mailboxId?: string; number?: string; name: string; signature: string; note: string | null; theirs?: string }
export type SpeakerAnswer = Speaker | { skip: string } | { nothing: string }
export type Ring = (string[] | 'everyone')[]
export const isPhone = (id: string) => id.startsWith('+')
export const readPhone = (id: string) => { const [phone, hoursOf] = id.split('@') as [string, string?]; return { phone, hoursOf } }
export const phonesIn = (ring: Ring | null | undefined) => (ring ?? []).flatMap(g => (g === 'everyone' ? [] : g.filter(isPhone)))
export type CalendarTeam = {
  mode: 'one' | 'shared' | 'together'; people: (Share & { place?: string })[] | 'everyone'; shareBy: 'free' | 'even'
  /** The contact's own person first. */
  assignedFirst: boolean
  /** Whoever is booked becomes their person, never over somebody else. */
  assignContact: boolean
  /** Moved by the guest: same person. */
  keepPerson: boolean
  guestPicks: boolean
}
export const NOTICE_KINDS = ['given', 'message', 'call', 'form', 'task', 'meeting', 'soon', 'mention', 'automation', 'question', 'trouble', 'summary'] as const
export type NoticeKind = (typeof NOTICE_KINDS)[number]
export type NoticeWay = 'crm' | 'computer' | 'email' | 'text'
export type Notices = Partial<Record<NoticeKind, Partial<Record<NoticeWay, boolean>>>>
/** What comes by email as well until somebody changes it. Everything is under the bell, and nothing goes to a phone by itself. */
const MAILED: readonly NoticeKind[] = ['given', 'message', 'call', 'form', 'mention', 'automation', 'meeting', 'soon', 'summary']
const WAS_PART_OF: Partial<Record<NoticeKind, NoticeKind>> = { call: 'message', form: 'message', automation: 'message', soon: 'meeting' }
export const mergeNotices = (was: Notices, next: Notices): Notices => ({ ...was, ...Object.fromEntries(Object.entries(next).map(([kind, ways]) => [kind, { ...was[kind as NoticeKind], ...ways }])) })
export function wantsNotice(notices: Notices, kind: NoticeKind, way: NoticeWay, alone: boolean): boolean {
  const before = kind === 'automation' && way === 'email' ? 'mention' : WAS_PART_OF[kind], chosen = notices[kind]?.[way] ?? (before && notices[before]?.[way])
  if (chosen !== undefined) return chosen
  if (way === 'computer') return wantsNotice(notices, kind, 'crm', alone)
  return way === 'crm' ? !(alone && kind === 'summary') : way === 'email' && !alone && MAILED.includes(kind)
}

export type AssignWhat = 'contacts' | 'companies' | 'opportunities' | 'tasks' | 'appointments'
/** A row that was changed along with it: only the columns that are different, as they were and as they are now. Null: it was not there before, or is not there any more. */
export type RowChange = { table: string; key: Record<string, string>; was: Record<string, unknown> | null; now: Record<string, unknown> | null }
/** What was given away in one go: the id of each thing, who had it, and who has it now. `changes`: everything else somebody was named in when they left. */
export type AssignedItems = Partial<Record<AssignWhat, [id: string, was: string | null, now: string | null][]>> & { changes?: RowChange[] }
/** What somebody has, counted before it is given to others. `waiting`: questions that wait for their yes. `messages`: planned ones. Automations, agents and calendars: theirs, and those that name them. */
export type Has = Record<AssignWhat | 'waiting' | 'messages' | 'numbers' | 'mailboxes' | 'automations' | 'agents' | 'calendars', number>
/** `named`: automations, agents, appointment types and everything else that names them. */
export type LeaveKind = AssignWhat | 'numbers' | 'named'
/** How somebody is taken out. `split`: a kind of thing that goes to somebody else than the rest. */
export type Leaving = { to: Give; split?: Partial<Record<LeaveKind, Give>>; mailbox: 'keep' | 'disconnect'; messages: 'send' | 'stop' }
/**
 * What is still open after somebody left. `meetings`: nobody has heard yet that somebody else has them (`given`) or is in them instead, for as long as Undo is there. `boxes`: their mailboxes, until Google has
 * moved the meetings out of their calendars, and `boxTo`, who gets them. `log`: the line in `assign_log` that brings all of it back. `by`: who took them out.
 */
export type StillLeaving = { meetings: [id: string, given: boolean][]; boxes: string[]; mailbox: Leaving['mailbox']; boxTo: string | null; log: string; by: string }
/** What is said with a 409 `stale`, when something is saved as a whole and somebody else did that since. */
export type Stale = { by: string; at: number }
/** One line of what happened in the team: sign-ins, rights, links, and what was deleted or given away in bulk. `undoId`: it can still be taken back. */
export type TeamLogLine = { id: string; at: number; who: MemberLite | null; what: string; about: string | null; detail: Record<string, unknown> | null; undoId?: string }
/** The whole of Settings, Team. `ask`: what has to be asked once: who rings on these numbers, and how many contacts belong to nobody. */
export type TeamSettings = { newContacts: NewContacts; online: boolean; address: string | null; doorProblem: string | null; ask: { ring: string[]; unassigned: number } }
