import type {
  activities, agents, aiRuns, appointments, approvals, calendars, calls, companies, contacts, conversations, customFields,
  customValues, files, googleEvents, knowledge, knowledgeChunks, messages, notes, notifications, opportunities, pipelines, smartLists, stages,
  tags, tasks, templates, workflowLogs, workflowRuns, workflows, workflowVersions,
} from '../server/db/schema.ts'

import type { Writing } from './calls.ts'
import type { Interest } from './campaigns.ts'
import type { SendAs } from './team.ts'

export type Channel = 'sms' | 'email' | 'call' | 'comment'
export type Actor = 'me' | 'workflow' | 'agent' | 'sync' | 'contact' | 'campaign'
/** true means "do not contact on this channel". `all` covers every channel. */
export type Dnd = { all?: boolean; sms?: boolean; email?: boolean; call?: boolean }

export type DayKey = 'sun' | 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat'
/** Weekly hours as "HH:MM" in the account timezone. A missing day is closed. */
export type Availability = Partial<Record<DayKey, { start: string; end: string }[]>>

export type Operator =
  | 'is' | 'is_not' | 'contains' | 'not_contains' | 'starts_with'
  | 'is_empty' | 'is_not_empty' | 'gt' | 'lt' | 'gte' | 'lte'
  | 'includes_any' | 'includes_all' | 'includes_none'
  | 'before' | 'after' | 'in_last_days' | 'not_in_last_days' | 'in_next_days'
  | 'is_true' | 'is_false'
  | 'between' | 'not_between'
export type Condition = { field: string; op: Operator; value?: unknown }
export type ConditionGroup = { match: 'all' | 'any'; conditions: Condition[] }

export type WorkflowTrigger = { id: string; type: string; config: Record<string, any>; filters?: ConditionGroup }
export type WorkflowBranch = { id: string; name: string; description?: string; percent?: number; filters?: ConditionGroup; steps: WorkflowStep[] }
/** Steps run top to bottom. After a branching step finishes a branch, the run carries on with the step below it. */
export type WorkflowStep = { id: string; type: string; name?: string; disabled?: boolean; config: Record<string, any>; branches?: WorkflowBranch[] }
export type WorkflowGraph = { triggers: WorkflowTrigger[]; steps: WorkflowStep[] }
export type WorkflowSettings = {
  allowReentry: boolean
  stopOnResponse: boolean
  /** Messages to people who are not paced wait for these hours. */
  window?: { start: string; end: string; days: DayKey[] } | null
  /** Where its emails come from and how they look. What is missing comes from DEFAULT_EMAIL. */
  email?: Partial<EmailSettings>
  /** Emails to people you add go out a few at a time. Null or missing: everything goes out right away. */
  sending?: Sending | null
}
export type EmailSettings = {
  /** Empty, and no tag either: the mailbox they know, or else the main one. */
  mailboxes: string[]
  /** Every mailbox with one of these tags sends too, also one that gets it later. */
  mailboxTags: string[]
  /** Percent per mailbox, whole numbers that add up to 100. Null: they take turns. */
  shares: Record<string, number> | null
  /** When mailboxes or shares last changed. Shares count from here on. Set by the server. */
  sharesSince: number
  trackOpens: boolean
  trackClicks: boolean
  /** Plain text lands in the inbox more often. `first`: someone's first email from this automation. */
  textOnly: 'off' | 'first' | 'all'
  /** On every email, next to the Cc of a step. Not to people who asked for no emails or are on the never-email list. */
  cc: string[]
  bcc: string[]
  /** How someone can say no: a line that asks them to reply, a link, or nothing. */
  optOut: 'line' | 'link' | 'none'
  optOutText: string
  /** The unsubscribe button that mail apps show next to the sender. */
  optOutHeader: boolean
  /** Drops the weaker wordings by itself once there is enough to go by. */
  autoPick: 'replies' | 'opens' | 'clicks' | null
  /** The mailbox of a person instead of the ones above. Left out or `usual`: those. */
  sendAs?: SendAs
}
export type Sending = {
  /** When emails may go out, "HH:MM" in `timezone`. One or more, and where they overlap they are one. */
  windows: { days: DayKey[]; start: string; end: string }[]
  timezone: string
  /** Calendar days, "YYYY-MM-DD". */
  startDate: string | null
  endDate: string | null
  /** Most emails a day to people you added, all mailboxes together. */
  dailyLimit: number
  /** Most people who start per day. Null is no limit of its own. */
  newPerDay: number | null
  followUpsFirst: boolean
  /** Least minutes between two emails of one mailbox, and how many more there may be. Null: the mailbox's own. The longer one counts. */
  gapMin: number | null
  gapRandom: number | null
  /** Most people at one company who get an email of this automation on one day. Null: the limit over all automations, under Protection. 0 is no limit. */
  perCompanyDay: number | null
  stopOnAutoReply: boolean
  /** One answer stops everyone at the same company. */
  stopForCompany: boolean
  pauseOnBounces: boolean
  /** Percent that may come back before it pauses. Null: the limit under Protection. */
  bounceLimit: number | null
  /** Adds an opportunity here when someone is interested. */
  onInterested: { pipelineId: string; stageId: string } | null
  includeCustomers: boolean
  /** Also people who are in the middle of another email campaign. */
  includeBusy: boolean
  /** Also info@, sales@ and other addresses that several people read. */
  sharedAddresses: boolean
}
/** Merged key by key. `sending: null` takes the pacing off, which only works while nobody is in it. */
export type SettingsPatch = Partial<Omit<WorkflowSettings, 'email' | 'sending'>> & { email?: Partial<EmailSettings>; sending?: Partial<Sending> | null }
export type WaitFor =
  | { type: 'time' }
  | { type: 'reply'; channel?: 'sms' | 'email' | 'any' }
  | { type: 'conditions'; filters: ConditionGroup }
  /** For how a call with them went. */
  | { type: 'call' }
  /** For its turn in line, see workflow_runs.turnAt. */
  | { type: 'turn' }

export type ToolMode = 'auto' | 'ask' | 'off'
export type AgentToolSetting = { name: string; mode: ToolMode }
export type AgentTrigger =
  | { type: 'manual' }
  | { type: 'event'; event: string; filters?: ConditionGroup }
  | { type: 'schedule'; schedule: Schedule }
export type Schedule = { every: 'hour' | 'day' | 'week' | 'month'; time?: string; day?: DayKey; dayOfMonth?: number; weekdaysOnly?: boolean }

/** Something an agent may send to people. Either a file from Files or a link. */
export type AgentShare = { id: string; title: string; when: string; fileId?: string; url?: string }
/** Which messages an agent answers. Empty means every text and email a person wrote. */
export type AgentScope = { channels?: ('sms' | 'email')[]; /** Only people from these email campaigns. An empty list is any of them. */ workflowIds?: string[]; /** Leaves people from email campaigns to other agents. */ skipCampaigns?: boolean; /** Also answers out-of-office and other automatic replies. */ automatic?: boolean; /** Your numbers its texts go out from: one, or several that take turns. Left out, it is the one they know, or else the default. */ fromNumbers?: string[]; /** The number and mailbox of a person instead. */ sendAs?: SendAs }
/** Where a knowledge source comes from. `pages`: also read the pages below that address. `folders`: only these parts of the repository. */
export type KnowledgeConfig = { url?: string; pages?: boolean; fileId?: string; repo?: string; branch?: string; folders?: string[]; commit?: string; skipped?: number; tagKeys?: string[] }

/** One thing the AI did during a run, kept so every run can be reviewed. */
export type AiStep = { type: 'text'; text: string; at: number } | { type: 'tool'; name: string; label: string; input: Record<string, any>; result: string; status: 'done' | 'waiting' | 'failed'; approvalId?: string; at: number }

export type Contact = typeof contacts.$inferSelect
export type Company = typeof companies.$inferSelect
export type Tag = typeof tags.$inferSelect
export type CustomField = typeof customFields.$inferSelect
export type CustomValue = typeof customValues.$inferSelect
export type Pipeline = typeof pipelines.$inferSelect
export type Stage = typeof stages.$inferSelect
export type Opportunity = typeof opportunities.$inferSelect
export type Conversation = typeof conversations.$inferSelect
export type Message = typeof messages.$inferSelect
export type Call = typeof calls.$inferSelect
export type FileRow = typeof files.$inferSelect
export type Note = typeof notes.$inferSelect
export type Task = typeof tasks.$inferSelect
export type Calendar = typeof calendars.$inferSelect
export type Appointment = typeof appointments.$inferSelect
export type GoogleEvent = typeof googleEvents.$inferSelect
export type Activity = typeof activities.$inferSelect
export type SmartList = typeof smartLists.$inferSelect
export type ListSort = { by: string; dir: 'asc' | 'desc' }
export type SmartListView = SmartList & { sort: ListSort | null }
export type Template = typeof templates.$inferSelect
export type Workflow = typeof workflows.$inferSelect
export type WorkflowVersion = typeof workflowVersions.$inferSelect
export type WorkflowRun = typeof workflowRuns.$inferSelect
export type WorkflowLog = typeof workflowLogs.$inferSelect
export type Agent = typeof agents.$inferSelect
export type AiRun = typeof aiRuns.$inferSelect
export type Approval = typeof approvals.$inferSelect
export type Knowledge = typeof knowledge.$inferSelect
export type KnowledgeChunk = typeof knowledgeChunks.$inferSelect
export type Notification = typeof notifications.$inferSelect

/** What list and detail endpoints return: the row plus the related names the UI always needs. */
export type ContactView = Contact & { name: string; companyName: string | null; tags: Tag[] }
export type CompanyView = Company & { contactCount: number; openValueCents: number }
export type OpportunityView = Opportunity & { contactName: string | null; contactEmail: string | null; contactPhone: string | null; contactAssignedId: string | null; companyName: string | null; stageName: string; stageColor: string; pipelineName: string }
/** `staleDays`: an open deal that sits in the stage this long is marked as stale. Null means never. */
export type PipelineView = Pipeline & { stages: (Stage & { staleDays?: number | null })[]; /** Who of the team sees it, besides owners and admins. Left out: everybody. */ people?: string[] }
/** `lastFailed` is only filled in by the inbox list. */
/** `waiting`: their last message has no answer yet, not counting an automatic one. Only on a single conversation. */
/** `campaign`: the email campaign they answered last, and what that answer means. */
/** `stranger`: got in touch without being in the CRM, and the owner has not said yet who it is. Only on a single conversation. */
export type ConversationView = Conversation & { contact: ContactView; lastFailed?: boolean; lastOpened?: boolean; /** Whose the last words were, when they are not from the contact. Only with a team. */ lastMemberId?: string | null; /** In the list of who waits for an answer: since when. */ waitingSince?: number | null; waiting?: boolean; stranger?: boolean; campaign?: { id: string; name: string; personId: string; interest: Interest | null } }
/** `sentBy`: the workflow or agent that wrote it, and where to see what it did. */
/** `writer`: who wrote an email, or got it, when that is somebody else than the person whose conversation it is in. */
export type MessageView = Message & { call: (Call & { writing?: Writing }) | null; files: FileRow[]; openedAt?: number | null; sentBy?: { name: string; link: string | null }; writer?: { name: string; contactId: string | null } }
export type TaskRepeat = { every: 'day' | 'weekday' | 'week' | 'month' | 'year'; n: number }
/** `companyName`: the company it is about, or else the one the contact works for. */
export type TaskView = Task & { contactName: string | null; companyName: string | null; opportunityName: string | null; repeat?: TaskRepeat | null }
export type NoteView = Note & { contactName: string | null }
export type FileView = FileRow & { contactName: string | null }
export type AppointmentView = Appointment & { contactName: string | null; /** Google can only write to somebody with an email address. */ hasEmail: boolean; calendarName: string; calendarColor: string }
export type ActivityView = Activity & { contactName: string | null }

export type AccountSettings = {
  businessName: string
  ownerName: string
  ownerEmail: string
  ownerPhone: string
  website: string
  address: string
  timezone: string
  currency: string
  emailSignature: string
  /** Business background and writing style, given to every AI prompt. */
  aboutBusiness: string
  aiVoice: string
}
