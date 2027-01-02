import type { Writing } from './calls.ts'
import type { ConnectionKey } from './connections.ts'
import type { Ring } from './team.ts'
import type { Actor, AppointmentView, Call, ConversationView, OpportunityView, TaskView, Workflow, WorkflowRun } from './types.ts'

/** What keeps it from sending right now: the limit that bites first, and when it goes on. `action` is the one button next to it. `calm`: just the rhythm of the days, it goes on by itself. */
export type HoldUp = { text: string; calm?: true; mailboxId?: string; action?: 'sign_in' | 'share_out' | 'add_people' | 'settings' }
export type WorkflowSummary = Workflow & {
  /** How many people are in the middle of it. */
  activeRuns: number
  totalRuns: number
  failedRuns: number
  lastRunAt: number | null
  hasUnpublishedChanges: boolean
  /** Emails a list: has `sending` and an email step. Shows "Email campaign". */
  campaign: boolean
  /** `added`: by you, from a file or a list, not by something that started it. */
  people: { total: number; waiting: number; going: number; over: number; added: number }
  /** 0 to 1. Null: not counted, or it writes to nobody. */
  opened: number | null
  answered: number | null
  shown?: Pick<WorkflowSummary, 'people' | 'opened' | 'answered'>
  nextSendAt: number | null
  holdUp: HoldUp | null
}
export type WorkflowRunView = WorkflowRun & { workflowName: string; contactName: string | null; stepName: string | null }

/** Whether carriers let the texts of a number through. `setting_up`: registered, but no text from it has arrived yet. `missing`: it still has to be registered. `cannot`: it is for calls only. */
export type PhoneTexting = { state: 'registered' | 'setting_up' | 'not_needed' | 'waiting' | 'refused' | 'missing' | 'cannot'; message: string; link: string | null }
export type Price = { amount: number; currency: string }
export type PhoneUse = { kind: 'automation' | 'agent'; id: string; name: string; link: string }
/** One of your numbers, to choose from. `problem`: why nothing can go out from it. */
export type PhoneChoice = { number: string; label: string | null; sms: boolean; voice: boolean; problem: string | null; /** Whose it is. Null or left out: everybody's. */ memberId?: string | null; /** Calls on it are recorded. */ recorded?: true }
export type PhoneLine = PhoneChoice & {
  sid: string
  isDefault: boolean
  /** Who rings when somebody calls. Null or left out: its person, or else the first. */
  ring?: Ring | null
  texting: PhoneTexting
  /** What Twilio charges a month. Null when it did not say. */
  monthly: Price | null
  usedBy: PhoneUse[]
  /** Its own greeting. Null: the one for all numbers. */
  greeting: string | null
  /** Does not ring here. */
  toVoicemail: boolean
  /** Whether its calls are recorded, and what the other side hears about that, or would if they were. Empty: nothing. */
  record: boolean
  notice: string
  /** Its recordings are written down. */
  transcripts: boolean
  /** It is not on the account any more. */
  gone: boolean
  /** What its calls go to, when somebody changed that at Twilio. */
  elsewhere: string | null
}
/** A number on the account that is not used here. `usedBy` names another tool it is set up for. */
export type PhoneOwned = { sid: string; phoneNumber: string; sms: boolean; voice: boolean; usedBy: string | null }
export type NumberKind = 'local' | 'mobile' | 'national' | 'toll_free'
export type PhoneCountry = { code: string; name: string; kinds: NumberKind[] }
/** A number that can be bought. `label`: where it is from. */
export type PhoneOffer = { phoneNumber: string; label: string; sms: boolean; voice: boolean; monthly: Price }
/** `connected`: there is at least one number. An account without one has only `accountName`. */
export type PhoneStatus = {
  connected: boolean
  accountName: string | null
  /** The default one. */
  number: string | null
  lines: PhoneLine[]
  /** Numbers on the account that are not used here. Only filled while none is, `GET /phone/owned` has them later on. */
  numbers: PhoneOwned[]
  voicemailGreeting: string
  ringSeconds: number
  /** Greetings that were spoken, by the number, the id of the person or "all". The one of a number counts first, then that of whose number it is, then what is written for the number, and then what is for all. */
  spoken: Record<string, { fileId: string; seconds: number }>
  lastSyncAt: number | null
  problem: string | null
  /** Twilio does not accept the saved key. The account has to be connected again, and the numbers stay as they are. */
  needsKey: boolean
}
/** What giving a number back would touch. */
export type PhoneUses = { usedBy: PhoneUse[]; planned: number; people: number; nextDefault: string | null }
export type RecentCall = { id: string; contactId: string; name: string; phone: string; direction: 'in' | 'out'; status: Call['status']; startedAt: number; durationSec: number; /** The id of a result, see shared/calls.ts. */ outcome: string | null; notes: string | null; /** Who made or took it. */ memberId?: string | null; /** The teammate whose contact it is, when you do not see that contact. Then there is no name. */ of?: string | null; /** Which of your numbers it was on. */ line: string | null; /** What was said around the words that were searched for. */ found?: string; /** Empty: it was deleted. */ recordingFileId?: string; /** What was said can be read. */ written?: true; writing?: Writing }
/** A teammate a call can be given to. `can`: whether they could answer right now, in the CRM or on their own phone, and else why not. */
export type CanAnswer = { id: string; can: 'here' | 'phone' | 'busy' | 'away' | 'closed' }
/**
 * A call that is given to somebody else. `asking`: the two talk first and the customer hears music. `ringing`: it rings whoever gets it. `back`: nobody took it, and it rings whoever had it.
 * `taken`: `by` has it now, whoever that is. `to`: whom it was meant for.
 */
export type HandoverView = { sid: string; state: 'asking' | 'ringing' | 'back' | 'taken'; by: string; from: string; to: { memberId?: string; phone?: string }; /** It rings on a phone that was picked up. Whether somebody pressed 1 there or its voicemail answered is not known yet. */ picked?: boolean }
/** A text or an email to many people that is still going out. `why`: what it waits for, when that is something else than its turn. */
export type ManyView = { id: string; channel: 'sms' | 'email'; text: string; total: number; left: number; failed: number; next: number; last: number; doneAt: number; paused: boolean; practice: boolean; why: string | null; /** Nothing gets through at the moment, so nobody can say when it will be done. */ stuck: boolean; /** Who sends it. */ memberId: string }
/** The Google app every account signs in with. The owner makes it once. */
export type GoogleAppView = {
  ready: boolean
  clientId: string | null
  /** It only lets in the account that made it. */
  personal: boolean
  redirectUri: string
  /** What is known to be right at Google. Null: not known yet. */
  done: Record<'app' | 'address' | 'apis' | 'published', boolean | null>
}
export type GoogleStatus = {
  /** Some account is connected. */
  connected: boolean
  /** Where everyday email goes out from. */
  email: string | null
  app: GoogleAppView
  /** The calendar of at least one account counts. */
  syncCalendar: boolean
  signatureFromCrm: boolean
  /** Google emails people about appointments you book, move or cancel. */
  inviteGuests: boolean
  /** The second address Google has to know once the CRM is opened from anywhere else than this computer, and whether it does. */
  teamUri: { url: string; works: boolean } | null
}
/** An email that was left out, because no person seems to have written it. `detail`: the tab, or the words in it. */
export type LeftOut = { id: string; mailbox: string; from: string; name: string; subject: string; at: number; why: 'newsletter' | 'automatic' | 'calendar' | 'tab' | 'warmup' | 'word' | 'not_contact'; detail?: string }
/** The last week, newest first. */
export type LeftOutView = { today: number; list: LeftOut[] }
/** How a sign-in in the Google window is going. `why` is a ProblemCode. */
export type SignInView = { state: 'waiting' | 'connected' | 'failed'; account: string | null; email: string | null; why: string | null }

export type TodayView = {
  appointments: AppointmentView[]
  tasks: TaskView[]
  /** People waiting on an answer, longest wait first. */
  waiting: (ConversationView & { waitingSince: number })[]
  /** Open deals that have sat in one stage for a week or more. */
  stalled: (OpportunityView & { daysInStage: number })[]
  counts: { newContacts7d: number; openDeals: number; openValueCents: number; wonValueCents30d: number; wonDeals30d: number }
  /** First-run checklist, empty once everything is done or dismissed. */
  setup: { key: string; label: string; done: boolean; link: string }[]
  /** Something was written in practice. Whoever never writes to anybody has no use for hearing about it. */
  practiced: boolean
}
/** Automations are on hold since the owner went back to a backup. `to`: when that backup was made. `campaigns`: the automations among them that email a list. */
export type HoldView = { at: number; to: number; waiting: { people: number; campaigns: number; messages: number; agents: number } }
/** The short setup a brand new copy starts with. */
export type SetupView = {
  pending: boolean
  pipeline: string | null
  pipelines: { key: string; name: string; description: string; stages: { name: string; probability: number; color: string }[] }[]
  connected: Record<ConnectionKey, boolean>
}
type Point = { day: string }
export type OverviewReport = {
  totals: { newContacts: number; newDeals: number; wonDeals: number; lostDeals: number; wonValueCents: number; openValueCents: number; forecastCents: number; winRate: number | null; avgDaysToWin: number | null; replyMinutes: number | null }
  /** Same totals for the period just before, for the up or down arrows. */
  previous: OverviewReport['totals']
  contactsByDay: (Point & { count: number })[]
  wonByDay: (Point & { valueCents: number })[]
  messagesByDay: (Point & { smsIn: number; smsOut: number; emailIn: number; emailOut: number })[]
  callsByDay: (Point & { answered: number; missed: number })[]
  funnel: { stageId: string; name: string; color: string; count: number; valueCents: number; reached: number }[]
  sources: { source: string; contacts: number; won: number; wonValueCents: number }[]
  lostReasons: { reason: string; count: number }[]
  appointments: { booked: number; showed: number; noShow: number; cancelled: number }
  tasks: { done: number; overdue: number }
  automations: { workflowRuns: number; aiRuns: number; aiCostUsd: number; messagesSent: number }
}

/** How long something that was deleted can still come back. */
export const DELETED_DAYS = 30
export type DeletedKind = 'contact' | 'company' | 'opportunity'
/** `byName`: the automation or agent that did it, or the teammate when it went along with something and was not theirs. `detail`: an address, or whose deal it is. */
export type DeletedItem = { id: string; kind: DeletedKind; name: string; detail: string | null; actor: Actor; byName: string | null; deletedAt: number; /** Who deleted it, and whose it was. */ memberId: string | null; assignedId: string | null }
/** `ids`: everything that matches, only with the first page. */
export type DeletedList = { total: number; ids?: string[]; rows: DeletedItem[] }

export type PushView = { key: string; phones: { id: string; device: string | null; here: boolean }[] }
