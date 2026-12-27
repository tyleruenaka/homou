import type { blocklist, emailEvents, emailSends, mailboxes, workflowPeople } from '../server/db/schema.ts'
import type { Give, SendAs } from './team.ts'
import type { DayKey, EmailSettings, Sending } from './types.ts'
import type { Duration, Problem } from './workflows.ts'

/** One wording of an email. Several of them are an A/B test. In a reply the subject is kept and not used. */
export type Wording = { id: string; subject: string; html: string }
export const DEFAULT_EMAIL: EmailSettings = {
  mailboxes: [], mailboxTags: [], shares: null, sharesSince: 0, trackOpens: false, trackClicks: false, textOnly: 'off', cc: [], bcc: [],
  optOut: 'none', optOutText: 'Not a fit? Just reply "stop" and I will not email again.', optOutHeader: true, autoPick: null,
}
/** On top of DEFAULT_EMAIL for a list of people. The server adds every connected mailbox that is not paused. */
export const LIST_EMAIL = { textOnly: 'first', optOut: 'line' } as const satisfies Partial<EmailSettings>
export const OFFICE_HOURS: Sending['windows'] = [{ days: ['mon', 'tue', 'wed', 'thu', 'fri'], start: '09:00', end: '17:00' }]
export const ANY_TIME: Sending['windows'] = [{ days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], start: '00:00', end: '24:00' }]
export const DEFAULT_SENDING: Omit<Sending, 'timezone'> = {
  windows: OFFICE_HOURS, startDate: null, endDate: null, dailyLimit: 100, newPerDay: null, followUpsFirst: true, gapMin: null, gapRandom: null, perCompanyDay: null,
  stopOnAutoReply: false, stopForCompany: true, pauseOnBounces: true, bounceLimit: null, onInterested: null, includeCustomers: false, includeBusy: false, sharedAddresses: false,
}
/** On top of DEFAULT_SENDING when it only spreads the emails to people who were added: nobody is refused, held up or stopped because of it. */
export const SPREAD_ONLY = { includeCustomers: true, includeBusy: true, sharedAddresses: true, perCompanyDay: 0, stopForCompany: false, stopOnAutoReply: false } as const satisfies Partial<Sending>

/** What counts for everything that is sent to many. Every limit is a ceiling, and the lowest one wins. */
export type Protection = {
  /** Percent of emails that may come back before an automation or a mailbox is paused, and after how many emails that is looked at. */
  bounceLimit: number
  bounceAfter: number
  /** Most people at the same company who get an automation's email on one day, over all automations. Null is no limit. */
  perCompany: number | null
  /** The first email goes out as plain text, whatever an automation says. */
  firstPlain: boolean
  /** What a new list of people starts with instead of the usual. */
  defaults: Partial<Pick<Sending, 'windows' | 'dailyLimit' | 'newPerDay'> & Pick<EmailSettings, 'trackOpens' | 'trackClicks'>>
}
export const DEFAULT_PROTECTION: Protection = { bounceLimit: 5, bounceAfter: 40, perCompany: 2, firstPlain: false, defaults: {} }

/** What someone's answer means. Set by AI when Claude is connected, and changed by hand at any time. */
export const INTERESTS = ['interested', 'meeting', 'question', 'later', 'not_interested', 'wrong_person', 'out_of_office'] as const
export type Interest = (typeof INTERESTS)[number]
export const POSITIVE: Interest[] = ['interested', 'meeting', 'question']
/** Only the label Interested, as a filter of people. The filter `interested` is all of the good ones. */
export const ONLY_INTERESTED = 'only_interested'
export const INTEREST_LABELS: Record<Interest, string> = { interested: 'Interested', meeting: 'Wants to meet', question: 'Has a question', later: 'Not now', not_interested: 'Not interested', wrong_person: 'Wrong person', out_of_office: 'Out of office' }

/** What the file someone came from says about their address, or a hard bounce. Never found out by asking a mail server. */
export const EMAIL_STATUSES = ['valid', 'catch_all', 'unknown', 'invalid'] as const
export type EmailStatus = (typeof EMAIL_STATUSES)[number]
export const EMAIL_STATUS_LABELS: Record<EmailStatus, string> = { valid: 'Checked and working', catch_all: 'Catch-all, their server accepts everything', unknown: 'Nobody could check it', invalid: 'Does not work' }

// ---- People ----

/** `waiting`: nothing has reached them yet. `active`: in the middle. The rest are over, except `paused`. Worked out from their run, never stored. */
export type PersonStatus = 'waiting' | 'active' | 'paused' | 'replied' | 'done' | 'bounced' | 'unsubscribed' | 'stopped' | 'failed'
export type WorkflowPerson = typeof workflowPeople.$inferSelect
export type PersonView = WorkflowPerson & {
  status: PersonStatus
  workflowName: string
  /** In words: "In line for Email 2", "Wait 3 days", "Starts Mon 9:00 AM". */
  where: string
  /** Why they are held or over. */
  note: string | null
  stepId: string | null
  nextAt: number | null
  contact: { id: string; name: string; email: string | null; phone: string | null; companyName: string | null; jobTitle: string | null; emailStatus: EmailStatus | null }
  mailboxEmail: string | null
  emails: number
  opens: number
  clicks: number
  conversationId: string | null
}
/** `show`: a PersonStatus, `answered`, `interested`, ONLY_INTERESTED or another Interest. Several with commas. `at`: a step id. `ids` with commas in the address. */
export type PeopleQuery = { show?: string; at?: string; search?: string; sort?: string; dir?: 'asc' | 'desc'; limit?: number; offset?: number; ids?: string[] }
/** `counts`: how many there are for every value of `show`, without the filter. */
export type PeopleList = { total: number; rows: PersonView[]; counts: Record<string, number> }
export type PersonAction = 'pause' | 'resume' | 'stop' | /** Past a step that failed. */ 'skip'
/** One line of a file: the fields of a contact, and its other columns in `vars`. */
export type PersonRow = Record<string, unknown> & { vars?: Record<string, string> }
export type PeopleInput = {
  contactIds?: string[]
  rows?: PersonRow[]
  source?: string
  /** `at`: not before then. `size` and `every`: a few at a time. */
  start?: { at?: number; size?: number; every?: Duration }
  /** Spread the emails over the day. Left out, it is on from 11 people when there is an email to send. */
  spread?: boolean
  /** What to do with addresses that are catch-all or that nobody could check. Left out, nobody is added when there are any, and `ask` says how many. */
  unsure?: 'add' | 'leave_out'
  to?: Give
}
export type PeopleImport = { added: number; /** Were deleted and are here again, whether added or in it already. */ back?: number; contactIds: string[]; /** Why others were left out, most common first. */ skipped: { reason: string; count: number }[]; spread: boolean; /** Nobody was added yet: ask about these first and send it again with `unsure`. */ ask?: { status: 'catch_all' | 'unknown'; count: number }[] }

/** An email as this person will read it, signature and last line included. `answers`: the subject of the email it replies to. */
export type EmailPreview = { subject: string; html: string; text: string; missing: string[]; from: string; to: string; answers: string | null }

// ---- Before it starts, and before changes go live ----

/** `problems` stop it from being turned on. `warnings` are worth reading first. */
export type Check = { problems: Problem[]; warnings: Problem[]; /** Who still gets something, without the ones that are left out. */ people: number; perDay: number; /** What the mailboxes manage today. New ones start low. */ perDayNow: number; /** Roughly how many days until everyone got the first email, and every email. */ daysToReach: number | null; daysToFinish: number | null; /** Held since the pause, goes out at once. */ due: { texts: number; tasks: number; other: number } }
/** What "Make changes live" means for the people in it. `gone`: they stand at a step that was deleted. `past`: they are beyond a step that was added. `finished`: they are through. */
export type ChangeCheck = { people: number; finished: number; gone: { stepId: string; name: string; people: number; next: string | null }[]; past: { stepId: string; name: string; people: number }[] }

export type EmailSend = typeof emailSends.$inferSelect
export type EmailEvent = typeof emailEvents.$inferSelect
export type Mailbox = typeof mailboxes.$inferSelect
export type Blocked = typeof blocklist.$inferSelect

// ---- Numbers ----

/**
 * People, not emails, unless it says otherwise. Every rate is out of `contacted`, except opens and clicks, which are out of `openable` and
 * `clickable`, and bounces, which are out of `sent`.
 * With a range everything counts on the day it happened, so an answer to last week's email is part of this week.
 * Opportunities, meetings and won ones came to be after the automation first wrote to that person and within 90 days of it, and count for the
 * last automation, step and mailbox that wrote to them before.
 */
export type EmailStats = { contacted: number; /** Emails. */ sent: number; /** Got an email that counts opens, or clicks. */ openable: number; clickable: number; opened: number; clicked: number; replied: number; autoReplied: number; positive: number; /** Emails. */ bounced: number; unsubscribed: number; opportunities: number; opportunityCents: number; meetings: number; won: number; wonCents: number }
/** `removed`: it was deleted after it had gone out to people. Those come last. */
export type StepStats = EmailStats & { stepId: string; name: string; removed?: boolean; variants: (EmailStats & { variantId: string; letter: string; subject: string; off: boolean; removed?: boolean })[] }
export type DayStats = { day: string; sent: number; contacted: number; opened: number; clicked: number; replied: number; positive: number; bounced: number; unsubscribed: number }
export type EmailReport = {
  totals: EmailStats
  previous: EmailStats
  byDay: DayStats[]
  /** Empty when it is about more than one automation. */
  steps: StepStats[]
  mailboxes: (EmailStats & { mailboxId: string; email: string })[]
  /** Answers by hour of the day (0 to 23) and weekday they came in, account timezone. */
  replyTimes: { day: DayKey; hour: number; count: number }[]
  interests: { interest: Interest | null; count: number }[]
}
/** Two days, both included, or nothing for all time. `before` is what to compare with. Left out, it is the same number of days just before. */
export type StatsRange = { from?: string; to?: string; before?: { from: string; to: string } }
export type Outcomes = { opportunities: number; opportunityCents: number; meetings: number; won: number; wonCents: number }
/** `people`: started. `reached`: something got to them. */
export type PeopleStats = Outcomes & { people: number; reached: number; answered: number; interested: number }
type StepLine = { stepId: string; name: string; /** Deleted since. */ removed?: boolean }
type Credit = Pick<Outcomes, 'meetings' | 'won' | 'wonCents'>
export type AutomationStats = {
  /** Only what was played. Never mixed with what was real. */
  practice: boolean
  /** Texts, calls, tasks and emails count per step from then on. Null: from the start. */
  since: number | null
  /** People, right now, whatever the range is. */
  /** `leftOut`: part of `over`, those who never started. */
  now: { waiting: number; going: number; over: number; failed: number; leftOut: number }
  people: PeopleStats
  previous: PeopleStats | null
  /** Null: it has and had no email step. */
  email: EmailReport | null
  /** Emails that were due and did not go out, and why. `same`: that is the reason for all of them. */
  unsent: { emails: number; why: string; same: boolean } | null
  texts: (StepLine & Credit & { sent: number; people: number; delivered: number; failed: number; answered: number; stopped: number })[]
  calls: (StepLine & Credit & { tasks: number; done: number; open: number; late: number; called: number; reached: number })[]
  tasks: (StepLine & { added: number; done: number; open: number; late: number })[]
  other: (StepLine & { type: string; done: number; skipped: number; failed: number; here: number; paths: { id: string; name: string; runs: number }[] })[]
}
/** `step`: "Email 2". `note`: something the CRM did by itself, such as switching a weaker wording off. What it was is in `detail`. */
export type Activity = { id: string; type: 'sent' | EmailEvent['type'] | 'note'; at: number; contactId: string | null; name: string; email: string | null; step: string | null; variant: string | null; url: string | null; machine: boolean; detail: string | null; conversationId: string | null }

/** It sends as a person of the team, from their own mailbox. Null: from the ones that were picked. */
export const sendsAs = (email: Partial<EmailSettings> | undefined) => (email?.sendAs && email.sendAs.kind !== 'usual' ? email.sendAs : null)
/** What somebody may send from without being asked: the team's mailboxes, their own, and whatever is open to all. */
export const openTo = (m: Pick<Mailbox, 'memberId' | 'othersSend'>, memberId: string) => !m.memberId || m.memberId === memberId || m.othersSend
/** Whether it stands under My profile of this person, and not with the inboxes of the business. While they work alone nothing had to say whose it is, so there it is also the everyday one and whatever has a calendar, unless it stood with the shared ones before that. */
export const isOwn = (m: Pick<MailboxView, 'memberId' | 'main' | 'syncCalendar' | 'shared'>, me: { id: string; alone: boolean }) => m.memberId === me.id || (me.alone && !m.memberId && !m.shared && (m.main || m.syncCalendar))
type Box = Pick<Mailbox, 'id' | 'tags'> & Partial<Pick<MailboxView, 'memberId' | 'main'>>
/** The mailboxes an automation sends from: the ones that were picked, and every one with one of its tags. None picked: the main one, or the one they know. As a person: everybody's it can be, and the main one for whoever has nobody. */
export const boxesOf = (email: Partial<EmailSettings> | undefined, all: Box[]) => { const as = sendsAs(email); return as ? ofPeople(as, all) : pickedBoxes(email, all) }
function ofPeople(as: Exclude<SendAs, { kind: 'usual' }>, all: Box[]) {
  const theirs = all.filter(m => (as.kind === 'member' ? m.memberId === as.id : m.memberId)), usual = as.otherwise === 'usual' && (as.kind === 'assigned' || !theirs.length)
  return all.filter(m => theirs.includes(m) || (usual && m.main)).map(m => m.id)
}
const pickedBoxes = (email: Partial<EmailSettings> | undefined, all: Box[]) => [...new Set([...email?.mailboxes ?? [], ...all.filter(m => m.tags.some(t => email?.mailboxTags?.includes(t))).map(m => m.id)])]

/** `other`: another tab, or filed away by a rule. `missing`: it was not there after some minutes. `failed`: it did not go out. */
export type Landed = 'waiting' | 'inbox' | 'promotions' | 'other' | 'spam' | 'missing' | 'failed'
/** One email that went from a mailbox to the owner's other ones, to see where it lands. `today` is how many of these checks there were on that day. */
export type InboxCheck = { at: number; today: number; subject: string; results: { mailboxId: string; email: string; where: Landed; ref: string | null; note?: string }[] }
export type DnsHealth = { checkedAt: number; spf: boolean; dkim: boolean; dmarc: boolean; mx: boolean }
export type MailboxView = Mailbox & {
  /** Everyday email goes out from here. */
  main: boolean
  connected: boolean
  problem: string | null
  fix: 'sign_in' | { label: string; url: string } | null
  /** Google signs it out then, because the Google app is not published yet. */
  endsAt: number | null
  /** What people write to it and what it writes shows up in conversations. Off: only answers to automations. */
  syncMail: boolean
  /** Whoever writes to it becomes a contact. */
  newContactsFromMail: boolean
  /** Just connected, and nobody has chosen that yet. */
  asksWhose: boolean
  /** An inbox of the business that has a calendar or is the main one, from before there was a team. */
  shared: boolean
  /** Its calendar counts too. `calendarAllowed` is false until Google was asked for it. */
  syncCalendar: boolean
  calendarAllowed: boolean
  /** The address and its aliases. Empty while another computer reads its mail. */
  addresses: string[]
  /** Older mail is still coming in. */
  importing: boolean
  /** Automation emails sent today, and how many it may send today. */
  sentToday: number
  limitToday: number
  /** What else went out from here today, such as emails written by hand. No limit counts it. */
  otherToday: number
  /** Its answers go to an address that is not connected here, so nobody counts them. */
  answersLost: boolean
  stats30d: { sent: number; replied: number; bounced: number }
  health: 'good' | 'watch' | 'bad'
  healthNote: string | null
  /** How many automations send from it. */
  automations: number
  lastSyncAt: number | null
}
export type TrackingStatus = { connected: boolean; /** Where the pixel and links point. */ url: string | null; lastSyncAt: number | null; problem: string | null; tokenUrl: string }
