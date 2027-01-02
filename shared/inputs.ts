import { z } from 'zod'
import { isWebLink, REMINDER_CHANNELS } from './booking.ts'
import { EMAIL_STATUSES, INTERESTS } from './campaigns.ts'
import { NOTICE_KINDS, RIGHTS, isPhone, type Right } from './team.ts'
import { isWorkspaceId } from './workspaces.ts'

/** Input rules shared by the API routes and the AI tools, so both accept exactly the same thing. */
const text = z.string().max(20_000)
const short = z.string().max(500)
const maybe = short.nullish()
const id = z.string().min(1).max(64)
const maybeId = id.nullish()
const ms = z.number().int().positive()
const custom = z.record(z.string(), z.unknown())
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/)
/** Whose it is. Null is nobody. Giving something to anybody but yourself needs the right to, and the door looks after that (server/lib/rights.ts). */
const assignedId = id.nullable()
/** Whose things a list shows: mine, nobody's, both of these, or those of one person by id. Left out, everybody's. */
export const whose = z.union([z.enum(['me', 'none', 'both']), id])
/** When it was opened, for something that is saved as a whole. If somebody else saved it since, the answer is 409 `stale` with who and when. */
const openedAt = ms

export const conditionGroup = z.object({
  match: z.enum(['all', 'any']),
  conditions: z.array(z.object({
    field: short,
    op: z.enum(['is', 'is_not', 'contains', 'not_contains', 'starts_with', 'is_empty', 'is_not_empty', 'gt', 'lt', 'gte', 'lte', 'includes_any', 'includes_all', 'includes_none', 'before', 'after', 'in_last_days', 'not_in_last_days', 'in_next_days', 'is_true', 'is_false', 'between', 'not_between']),
    value: z.unknown().optional(),
  })).max(50),
})

export const dndInput = z.object({ all: z.boolean(), sms: z.boolean(), email: z.boolean(), call: z.boolean() }).partial()
export const contactInput = z.object({
  name: short, firstName: short, lastName: short, email: maybe, phone: maybe, additionalEmails: z.array(short).max(20), additionalPhones: z.array(short).max(20),
  companyId: maybeId, companyName: short, projectId: maybeId, segmentId: maybeId, jobTitle: maybe, emailStatus: z.enum(EMAIL_STATUSES).nullish(), type: z.enum(['lead', 'customer', 'cold', 'other']), source: maybe, website: maybe,
  address1: maybe, city: maybe, state: maybe, postalCode: maybe, country: maybe, timezone: maybe, dateOfBirth: maybe,
  dnd: dndInput, aiMode: z.enum(['off', 'suggest']), custom, tags: z.array(short).max(100), assignedId,
}).partial()
/** A line of an imported file. `texts` is what it says about agreeing to texts: which kind, when, where and for which number. */
export const importRow = contactInput.extend({ texts: z.object({ info: z.boolean(), marketing: z.boolean(), stopped: z.boolean(), at: z.number().int(), where: short, phone: short }).partial({ stopped: true, at: true, where: true, phone: true }).optional() })
export const contactQuery = z.object({
  search: short, filters: conditionGroup, sort: short, dir: z.enum(['asc', 'desc']), limit: z.number().int().min(1).max(500), offset: z.number().int().min(0), companyId: id, projectId: id, segmentId: id, who: whose,
}).partial()
export const companyInput = z.object({
  name: short, website: maybe, domain: maybe, phone: maybe, email: maybe, industry: maybe, description: text.nullish(), address1: maybe, city: maybe, state: maybe, postalCode: maybe, country: maybe, projectId: maybeId, segmentId: maybeId, custom, assignedId,
}).partial()
export const tagInput = z.object({ name: short.min(1), color, description: maybe }).partial()

export const fieldInput = z.object({
  object: z.enum(['contact', 'company', 'opportunity']), name: short.min(1),
  type: z.enum(['text', 'longtext', 'number', 'money', 'date', 'select', 'multiselect', 'checkbox', 'url', 'email', 'phone', 'member']), options: z.array(short.min(1)).max(200), position: z.number().int(), key: short.optional(),
  folder: z.string().trim().max(80).transform(v => v || null).nullish(),
})
export const valueInput = z.object({ name: short.min(1), value: text, key: short.optional() })

export const pipelineInput = z.object({
  name: short.min(1), projectId: maybeId, position: z.number().int(),
  stages: z.array(z.object({ id: id.optional(), name: short, color: color.optional(), probability: z.number().int().min(0).max(100).optional(), staleDays: z.number().int().min(1).max(365).nullish() })).min(1).max(50),
  /** Where the opportunities of a removed stage go: removed stage id to new stage id. */
  moveTo: z.record(id, id), openedAt, /** Who of the team sees it. Null: everybody. */ people: z.array(id).max(500).nullable(),
}).partial()
export const opportunityInput = z.object({
  name: short, contactId: maybeId, companyId: maybeId, projectId: maybeId, segmentId: maybeId, pipelineId: id, stageId: id, status: z.enum(['open', 'won', 'lost', 'abandoned']), valueCents: z.number().int().min(0),
  source: maybe, lostReason: maybe, expectedCloseAt: ms.nullish(), position: z.number(), custom, assignedId,
}).partial()
export const opportunityQuery = z.object({
  pipelineId: id, contactId: id, companyId: id, projectId: id, segmentId: id, status: z.enum(['open', 'won', 'lost', 'abandoned']),
  search: short, filters: conditionGroup, who: whose, limit: z.number().int().min(1).max(1000), offset: z.number().int().min(0),
}).partial()
export const taskInput = z.object({
  title: short, description: text.nullish(), type: z.enum(['todo', 'call', 'sms', 'email']), priority: z.enum(['none', 'low', 'medium', 'high']), dueAt: ms.nullish(), completedAt: ms.nullish(),
  contactId: maybeId, companyId: maybeId, opportunityId: maybeId, assignedId,
  repeat: z.object({ every: z.enum(['day', 'weekday', 'week', 'month', 'year']), n: z.number().int().min(1).max(52) }).nullish(),
}).partial()
/** Several at once, each with its own values, so Undo can put every one of them back. */
export const taskChanges = z.object({ changes: z.array(taskInput.extend({ id })).min(1).max(5000) })
const many = <T extends z.ZodType>(own: T) => z.object({ ids: z.array(id).max(100_000), values: z.record(short, z.unknown()), changes: z.array(own).max(100_000), undo: z.string().max(5_000_000), automations: z.boolean() }).partial()
export const manyContacts = many(contactInput.pick({ companyId: true, projectId: true, segmentId: true, jobTitle: true, type: true, source: true, website: true, address1: true, city: true, state: true, postalCode: true, country: true, timezone: true, dateOfBirth: true, custom: true }).extend({ id }))
export const manyCompanies = many(companyInput.pick({ projectId: true, segmentId: true, website: true, industry: true, city: true, state: true, custom: true }).extend({ id }))
export const manyOpportunities = many(opportunityInput.pick({ projectId: true, segmentId: true, stageId: true, position: true, status: true, lostReason: true, valueCents: true, source: true, expectedCloseAt: true, custom: true }).extend({ id, dates: short.optional() }))
/** Whom it names with @. They hear of it, if they see what it is about. */
const mentionIds = z.array(id).max(20)
export const noteInput = z.object({ body: text, pinned: z.boolean(), mentionIds, contactId: maybeId, companyId: maybeId, opportunityId: maybeId }).partial()
export const folderNames = z.array(short.trim().min(1)).max(1000)
export const fileInput = z.object({ name: short.min(1), folder: maybe, contactId: maybeId, companyId: maybeId, opportunityId: maybeId }).partial()

export const sendInput = z.object({
  id: z.uuid().optional(), contactId: id, channel: z.enum(['sms', 'email', 'comment']), body: text, subject: short.optional(), html: z.string().max(500_000).optional(), to: short.optional(), cc: short.optional(), bcc: short.optional(),
  threadId: short.optional(), fileIds: z.array(id).max(20).optional(), scheduledAt: ms.optional(), mailboxId: id.optional(), fromNumbers: z.array(short).max(100).optional(),
  mentionIds: mentionIds.optional(),
  /** The newest message that was on screen. When a teammate wrote since, the answer is 409 `answered`, unless `again` says to send it anyway. */
  seenId: id.nullish(), again: z.boolean().optional(),
})
/** `unread` and `snoozedUntil` are for whoever changes them, `status` and `starred` for everybody. */
export const conversationPatch = z.object({ status: z.enum(['open', 'closed']), starred: z.boolean(), snoozedUntil: ms.nullable(), unread: z.number().int().min(0) }).partial()
export const templateInput = z.object({ name: short.min(1), channel: z.enum(['sms', 'email']), subject: maybe, body: z.string().max(500_000), /** For the whole team. Without it, it is for whoever made it. */ shared: z.boolean(), openedAt }).partial()
export const smartListInput = z.object({ object: z.enum(['contact', 'company', 'opportunity']), name: short.min(1), filters: conditionGroup, columns: z.array(short).nullable(), position: z.number().int(), sort: z.object({ by: short, dir: z.enum(['asc', 'desc']) }).nullable(), shared: z.boolean() }).partial()

const hhmm = z.string().regex(/^([01]\d|2[0-4]):[0-5]\d$/)
export const day = z.enum(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'])
const webLink = z.string().trim().max(2_000).refine(v => !v || isWebLink(v), 'This does not look like a web address')
/** The booking page of a type. What is left out stays as it is. */
export const bookingInput = z.object({
  on: z.boolean(), headline: short, thanks: z.string().max(2_000), redirectUrl: webLink, allowReschedule: z.boolean(), allowCancel: z.boolean(), tagIds: z.array(id).max(50),
  opportunity: z.object({ pipelineId: id, stageId: id }).nullable(),
  fields: z.array(z.object({
    id: z.string().regex(/^[\w-]{1,40}$/).refine(v => v !== 'name' && v !== 'email'), label: z.string().trim().min(1, 'Every question needs a text').max(300), type: z.enum(['text', 'longtext', 'phone', 'select', 'checkbox']), required: z.boolean(),
    options: z.array(z.string().trim().min(1).max(200)).max(50).optional(), saveTo: z.string().regex(/^contact\.[\w-]{1,80}$/).optional(),
  })).max(20),
}).partial()
const share = z.object({ id, share: z.number().int().min(0).max(100), priority: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional() })
export const sharesInput = z.union([z.literal('everyone'), z.array(share).max(500)])
/** Who gets something: one person, several in turn, whom a field names, or nobody. */
export const giveInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('member'), id }), z.object({ kind: z.literal('shared'), people: sharesInput, skipAway: z.boolean() }), z.object({ kind: z.literal('field'), path: short }), z.object({ kind: z.literal('nobody') }),
])
/** Who a message goes out from. Of an automation in its email settings, of a text step in its `sendAs`, of an agent in its scope. */
export const sendAsInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('usual') }), z.object({ kind: z.literal('assigned'), otherwise: z.union([z.enum(['usual', 'skip']), z.object({ id })]) }), z.object({ kind: z.literal('member'), id, otherwise: z.enum(['usual', 'skip']) }),
])
/** Whom a step, a notice or a question is for. */
export const whoInput = z.discriminatedUnion('kind', [z.object({ kind: z.enum(['assigned', 'deal', 'host', 'followers', 'admins', 'everyone']) }), z.object({ kind: z.literal('members'), ids: z.array(id).max(500) }), z.object({ kind: z.literal('field'), path: short })])
/** Who a type of appointment is with. */
export const calendarTeam = z.object({
  mode: z.enum(['one', 'shared', 'together']), people: z.union([z.literal('everyone'), z.array(share.extend({ place: short.optional() })).min(1).max(100)]), shareBy: z.enum(['free', 'even']),
  assignedFirst: z.boolean(), assignContact: z.boolean(), keepPerson: z.boolean(), guestPicks: z.boolean(),
})
export const calendarInput = z.object({
  name: short.min(1), slug: short, description: text.nullish(), color, durationMin: z.number().int().min(5).max(1440), intervalMin: z.number().int().min(5).max(1440),
  bufferBeforeMin: z.number().int().min(0).max(720), bufferAfterMin: z.number().int().min(0).max(720), minNoticeMin: z.number().int().min(0).max(100_000), maxDaysAhead: z.number().int().min(1).max(365), perSlot: z.number().int().min(1).max(100),
  locationType: z.enum(['google_meet', 'phone', 'custom']), locationValue: maybe, titleTemplate: short, notesTemplate: text.nullish(), confirmationMessage: text.nullish(), autoConfirm: z.boolean(), active: z.boolean(),
  availability: z.partialRecord(day, z.array(z.object({ start: hhmm, end: hhmm })).max(10)),
  booking: bookingInput, googleCalendarId: z.string().max(500).nullable(), conflictIds: z.array(z.string().max(500)).max(100).nullable(), team: calendarTeam.nullable(),
}).partial()
export const remindersInput = z.object({ on: z.boolean(), channel: z.enum(REMINDER_CHANNELS), before: z.array(z.object({ amount: z.number().int().min(1).max(365), unit: z.enum(['minutes', 'hours', 'days', 'weeks']) })).min(1, 'Pick at least one time').max(8) }).partial()
const dayText = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
export const bookingRulesInput = z.object({
  /** Whole days nobody can book, first and last day included. */
  daysOff: z.array(z.object({ from: dayText, to: dayText, label: short.optional() }).refine(d => d.to >= d.from, 'The last day must be after the first')).max(200),
  /** Most appointments with people per day, by calendar id. A missing one has no limit. */
  dailyLimits: z.record(z.string(), z.number().int().min(1).max(100)),
  /** One page that lists every type whose booking page is on. */
  listPage: z.boolean(),
  defaultId: id,
}).partial()
export type BookingRules = Required<z.infer<typeof bookingRulesInput>>
export const appointmentInput = z.object({
  calendarId: id, contactId: maybeId, opportunityId: maybeId, title: short, startAt: ms, endAt: ms, status: z.enum(['unconfirmed', 'confirmed', 'showed', 'no_show', 'cancelled', 'invalid']), location: maybe.describe('Where it happens: "Google Meet", and Google makes the link to join, "Phone call", an address, or a link. Left out for a new one, it is as the calendar says'), notes: text.nullish(),
  /** Whose time it is, and the others of the team who are in it. */
  assignedId, withIds: z.array(id).max(50),
}).partial()
export const accountInput = z.object({
  businessName: short, ownerName: short, ownerEmail: short, ownerPhone: short, website: short, address: short,
  timezone: short.refine(tz => { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true } catch { return false } }, 'Unknown timezone'),
  currency: z.string().length(3), emailSignature: text, aboutBusiness: text, aiVoice: text,
  logo: z.string().max(80_000, 'This picture is too large').regex(/^($|data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$)/, 'That is not a picture'),
}).partial()

// ---- Automations ----

const zone = z.string().max(100).refine(tz => { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true } catch { return false } }, 'Unknown timezone')
const between = (least: number, most: number, low: string, high: string) => z.number().int('Whole numbers only').min(least, low).max(most, high)
const address = z.string().trim().toLowerCase().max(320).pipe(z.email('That is not an email address'))
/** Settings are sent key by key, so everything may be left out. What does not fit together is refused by the server. */
export const sendingInput = z.object({
  windows: z.array(z.object({ days: z.array(day).max(7), start: hhmm, end: hhmm })).min(1, 'Keep at least one').max(20), timezone: zone, startDate: dayText.nullable(), endDate: dayText.nullable(),
  dailyLimit: between(1, 10_000, 'Send at least 1 a day', '10,000 is the most'), newPerDay: between(1, 10_000, 'At least 1 a day', '10,000 is the most').nullable(), followUpsFirst: z.boolean(),
  gapMin: between(1, 240, 'Leave at least 1 minute', 'Leave at most 4 hours').nullable(), gapRandom: between(0, 240, 'This cannot be less than 0', 'Add at most 4 hours').nullable(),
  perCompanyDay: between(0, 1000, 'This cannot be less than 0', '1,000 is the most').nullable(), bounceLimit: z.number().min(1, 'At least 1 percent').max(50, 'At most 50 percent').nullable(),
  stopOnAutoReply: z.boolean(), stopForCompany: z.boolean(), pauseOnBounces: z.boolean(), onInterested: z.object({ pipelineId: id, stageId: id }).nullable(), includeCustomers: z.boolean(), includeBusy: z.boolean(), sharedAddresses: z.boolean(),
}).partial()
export const emailSettingsInput = z.object({
  mailboxes: z.array(id).max(200), mailboxTags: z.array(z.string().trim().min(1).max(30)).max(50), shares: z.record(id, between(0, 100, 'This cannot be less than 0', '100 is the most')).nullable(),
  trackOpens: z.boolean(), trackClicks: z.boolean(), textOnly: z.enum(['off', 'first', 'all']), cc: z.array(address).max(10), bcc: z.array(address).max(10),
  optOut: z.enum(['line', 'link', 'none']), optOutText: z.string().max(500), optOutHeader: z.boolean(), autoPick: z.enum(['replies', 'opens', 'clicks']).nullable(), sendAs: sendAsInput,
}).partial()
export const settingsPatchInput = z.object({
  allowReentry: z.boolean(), stopOnResponse: z.boolean(), window: z.object({ start: hhmm, end: hhmm, days: z.array(day).max(7) }).nullable(), email: emailSettingsInput, sending: sendingInput.nullable(),
}).partial()

const duration = z.object({ amount: z.number().positive().max(10_000), unit: z.enum(['minutes', 'hours', 'days', 'weeks']) })
export const peopleInput = z.object({
  contactIds: z.array(id).max(100_000), rows: z.array(contactInput.extend({ vars: z.record(z.string().max(200), z.string().max(20_000)).optional() })).max(50_000), source: z.string().max(200),
  start: z.object({ at: ms, size: z.number().int().min(1).max(100_000), every: duration }).partial(), spread: z.boolean(), unsure: z.enum(['add', 'leave_out']), to: giveInput,
}).partial()
export const peoplePatch = z.object({ ids: z.array(id).min(1).max(100_000), action: z.enum(['pause', 'resume', 'stop', 'skip']).optional(), interest: z.enum(INTERESTS).nullable().optional() })
/** Emails with days between them, for whoever makes an automation out of them. */
export const emailsInput = z.array(z.object({
  id: id.optional(), waitDays: z.number().int().min(0).max(365), thread: z.enum(['reply', 'new']).optional(), wordings: z.array(z.object({ id: id.optional(), subject: z.string().max(1_000), html: z.string().max(200_000) })).min(1).max(10),
})).min(1).max(20)

// ---- The team ----

const email = z.string().trim().toLowerCase().max(320).pipe(z.email('That is not an email address'))
const role = z.enum(['owner', 'admin', 'member']), sees = z.enum(['all', 'open', 'own']), rights = z.partialRecord(z.enum(Object.keys(RIGHTS) as [Right, ...Right[]]), z.boolean())
const notice = z.object({ crm: z.boolean(), email: z.boolean(), text: z.boolean(), computer: z.boolean() }).partial()
const PUSH_SERVICES = /(^|\.)(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/
export const pushInput = z.object({ endpoint: z.url({ protocol: /^https$/, hostname: PUSH_SERVICES, error: 'This browser gets its notifications from a service the CRM does not know' }).max(2_000), keys: z.object({ p256dh: z.string().regex(/^[\w-]{87}$/), auth: z.string().regex(/^[\w-]{22}$/) }), again: z.boolean().optional() })
/** What somebody changes about themselves. */
export const meInput = z.object({
  name: z.string().trim().min(1, 'A name is needed').max(200), email: email.nullable(), phone: maybe, title: maybe, color, photoId: id.nullable(), signature: text.nullable(), timezone: zone.nullable(), locale: z.string().max(35).nullable(),
  hours: z.partialRecord(day, z.array(z.object({ start: hhmm, end: hhmm })).max(10)).nullable(), daysOff: z.array(z.object({ from: dayText, to: dayText, /** Works then, at these hours. Without them it is a day off. */ hours: z.array(z.object({ start: hhmm, end: hhmm }).refine(h => h.start < h.end, 'The end must be after the start')).min(1).max(5).optional() }).refine(d => d.to >= d.from, 'The last day must be after the first')).max(200), awayUntil: ms.nullable(),
  number: short.nullable(), mailboxId: id.nullable(), ringInHours: z.boolean(), notices: z.partialRecord(z.enum(NOTICE_KINDS), notice),
}).partial()
/** What an admin changes about somebody. `ringPhone` costs money, so only an owner may. */
export const personInput = meInput.extend({ role, sees, rights, ringPhone: z.boolean(), aiCapUsd: z.number().min(0).max(100_000).nullable() }).partial()
export const addPeopleInput = z.object({
  people: z.array(z.object({ name: z.string().trim().max(200).optional(), email: email.optional() }).refine(p => p.name || p.email, 'Give a name or an email address')).min(1).max(200), role: role.default('member'), sees: sees.default('all'), rights: rights.optional(),
  /** Asked once, when the team begins. */
  mainMailbox: z.enum(['mine', 'team']).optional(),
})
export const intoWorkspaceInput = z.object({ workspace: z.string().refine(id => !id || isWorkspaceId(id), 'There is no such workspace'), role: role.default('member'), sees: sees.default('all'), rights: rights.optional() })
const leaveKind = z.enum(['contacts', 'companies', 'opportunities', 'tasks', 'appointments', 'numbers', 'named'])
export const leavingInput = z.object({ to: giveInput.default({ kind: 'nobody' }), split: z.partialRecord(leaveKind, giveInput).optional(), mailbox: z.enum(['keep', 'disconnect']).default('keep'), messages: z.enum(['send', 'stop']).default('send') })
export const teamSettingsInput = z.object({ newContacts: z.object({ to: z.union([giveInput, z.object({ kind: z.literal('first') })]), ownNumber: z.boolean() }), /** Who rings on numbers that have nobody, asked once when the first person joins who may take calls. */ asked: z.enum(['ring']) }).partial()
export const assignInput = z.object({
  what: z.enum(['contacts', 'companies', 'opportunities', 'tasks', 'appointments', 'conversations']), ids: z.array(id).min(1).max(100_000), to: giveInput,
  /** Lets automations hear of it. Otherwise nothing starts because of it. */
  automations: z.boolean().optional(),
  /** Of contacts: their open deals and tasks that had the same person too. */
  also: z.boolean().optional(),
  /** Only what nobody has. The answer is 409 `taken` when somebody was quicker. */
  onlyFree: z.boolean().optional(),
  /** Whose things they are, when that person is away. Then all of it can be given back with one click. */
  awayId: id.optional(),
})
/** Who rings on a number, one group after the other. */
export const ringInput = z.array(z.union([z.literal('everyone'), z.array(id.refine(v => !isPhone(v) || /^\+[1-9]\d{7,14}(@[\w-]+)?$/.test(v), 'Write the whole phone number')).min(1).max(10)])).min(1).max(5).nullable()

export const tokenCreateInput = z.object({
  name: z.string().trim().min(1, 'Give the token a name').max(120),
  scopes: z.array(z.string().trim().min(1).max(60)).max(50).optional(),
  outboundMode: z.enum(['always_ask', 'follow_user']).optional(),
})

export const approvalStageInput = z.object({
  tool: z.string().trim().min(1).max(80),
  input: z.record(z.string(), z.unknown()).optional(),
  args: z.record(z.string(), z.unknown()).optional(),
  contactId: maybeId,
}).refine(v => v.input !== undefined || v.args !== undefined, 'Provide input for the action')

export const lockAcquireInput = z.object({
  targetKey: z.string().trim().min(1).max(200),
  ttlMs: z.number().int().min(1_000).max(86_400_000).optional(),
  ttlSeconds: z.number().int().min(1).max(86_400).optional(),
})

export const lockRenewInput = z.object({
  targetKey: z.string().trim().min(1).max(200),
  fencingToken: z.number().int().min(1).optional(),
  ttlMs: z.number().int().min(1_000).max(86_400_000).optional(),
  ttlSeconds: z.number().int().min(1).max(86_400).optional(),
})

export const lockReleaseInput = z.object({
  targetKey: z.string().trim().min(1).max(200),
  fencingToken: z.number().int().min(1).optional(),
})

export const projectInput = z.object({
  slug: short,
  name: short.min(1, 'Project needs a name'),
  domain: maybe,
  description: text.nullish(),
  status: z.enum(['active', 'paused', 'archived']),
}).partial()

export const segmentInput = z.object({
  projectId: maybeId,
  pipelineId: maybeId,
  slug: short,
  name: short.min(1, 'Segment needs a name'),
  status: z.enum(['active', 'testing', 'paused', 'ignored']),
  ignoredReason: maybe,
  icpSummary: text.nullish(),
  disqualifiers: text.nullish(),
  demandScore: z.number().int().min(0).max(100).nullish(),
  aeoScore: z.number().int().min(0).max(100).nullish(),
  notes: text.nullish(),
}).partial()

export const segmentStatusInput = z.object({
  status: z.enum(['active', 'testing', 'paused', 'ignored']),
  ignoredReason: maybe,
})
const mailServer = z.object({ host: z.string().trim().toLowerCase().max(255).regex(/^[a-z0-9.:-]+$/, 'Write only the name of the server, such as smtp.example.com'), port: between(1, 65_535, 'A port is a number from 1 to 65535', 'A port is a number from 1 to 65535'), secure: z.boolean(), user: z.string().trim().min(1, 'Type the username').max(320) })
export const mailboxLoginInput = z.object({
  apiKey: z.string().trim().max(500), webhookSecret: z.union([z.literal(''), z.string().trim().min(16, 'A signing secret has at least 16 characters').max(500)]),
  smtp: mailServer, smtpPass: z.string().max(500), imap: mailServer.extend({ mailbox: z.string().trim().min(1).max(200).default('INBOX') }).nullable(), imapPass: z.string().max(500),
}).partial()
export const connectMailboxInput = mailboxLoginInput.extend({ provider: z.enum(['resend', 'smtp']), email: z.string().trim().toLowerCase().max(320).pipe(z.email('That is not an email address')), name: z.string().trim().max(200).optional() })
