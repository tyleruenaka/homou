import { eq, inArray, sql } from 'drizzle-orm'
import { boxesOf, sendsAs, type Check } from '../../shared/campaigns.ts'
import { accountFields } from '../../shared/fields.ts'
import type { ModelChoice } from '../../shared/models.ts'
import { isLink, lookUp, needOfTag, needText, type UseKey } from '../../shared/needs.ts'
import type { ConditionGroup, ContactView, Workflow, WorkflowGraph, WorkflowStep } from '../../shared/types.ts'
import { FIRST_ID, type SendAs } from '../../shared/team.ts'
import { sells } from '../../shared/widget.ts'
import { durationMs, eachStep, emailsBefore, emailSteps, findProblems, peopleIn, startsWithEmail, stepDef, threadOf, triggerDef, wordingLetter, wordingsOf, type Problem } from '../../shared/workflows.ts'
import { target, whyNot } from '../ai/companies.ts'
import { agents, db } from '../db/index.ts'
import { companies } from '../db/schema.ts'
import { currentActor } from '../lib/bus.ts'
import { getSetting } from '../lib/settings.ts'
import { bookingLinks } from '../services/booking.ts'
import { listCalendars } from '../services/calendars.ts'
import { companyRecord } from '../services/companies.ts'
import { aiCallHeldBackAmong, heldBackAmong } from '../services/consent.ts'
import { contactRecord, contactsById } from '../services/contacts.ts'
import { buildContext, personRecord } from '../services/context.ts'
import { brokenTags, isBlank, needsOf, tagsIn, toPlain } from '../services/email-text.ts'
import { listMailboxes } from '../services/mailboxes.ts'
import { acting, alone, isHere, memberOf, nameOf } from '../services/members.ts'
import { isThere } from '../services/needs.ts'
import { numberOf } from '../services/phone-numbers.ts'
import { protection } from '../services/protection.ts'
import { listSenders, picksBoxes, theirBox } from './boxes.ts'
import { lookOf } from './email.ts'
import { after, isAhead, locate } from './graph.ts'
import { people as say } from './outlook.ts'
import { admission, isAddress, tagInWords, waysOf } from './people.ts'
import { DAY, dayOf, daysToFinish, opening, sendingDays, usable, weekday } from './plan.ts'
import { getVersion, getWorkflow, stepTitle } from './runs.ts'
import { deletedThings } from './store.ts'

export { changesOf } from './live.ts'

type Person = { id: string; contactId: string; versionId: string | null; stepId: string | null; status: string | null; resumeAt: number | null; fresh: number; leftOut: string | null; vars: string }
/** Everyone who still gets something. From practice to real everyone starts over, also who was held back in practice. */
const stillIn = (w: Workflow, again: boolean) => db.all<Person>(sql`select p.id, p.contact_id contactId, r.version_id versionId, r.step_id stepId, r.status, r.resume_at resumeAt, (p.last_email_at is null or r.id is null or p.last_email_at < r.created_at) fresh, p.left_out leftOut, p.vars from workflow_people p left join workflow_runs r on r.id = p.run_id
  where p.workflow_id = ${w.id} ${again ? sql`` : sql`and p.paused_at is null and ((p.run_id is null and p.left_out is null) or r.status in ('active', 'waiting'))`}`)

/** Its emails one after another with the days between them, along the path with the most of them. For an estimate. */
export function longestWay(graph: WorkflowGraph): { stepId: string; waitDays: number }[] {
  let wait = 0
  const days = (step: WorkflowStep) => (step.type === 'wait' && step.config.mode === 'duration' ? durationMs(step.config.duration) / DAY : 0)
  const walk = (list: WorkflowStep[]): { stepId: string; waitDays: number }[] => list.flatMap(step => {
    if (step.disabled) return []
    if (step.type === 'send_email') { const waitDays = wait; wait = 0; return [{ stepId: step.id, waitDays }] }
    wait += days(step)
    if (!step.branches?.length) return []
    const before = wait, ways = step.branches.map((b, i) => { wait = before + (['wait_reply', 'wait_call', 'wait_until'].includes(step.type) && i ? durationMs(step.config.timeout) / DAY : 0); return { emails: walk(b.steps), left: wait } }).sort((a, b) => b.emails.length - a.emails.length || b.left - a.left)
    wait = ways[0].left
    return ways[0].emails
  })
  return walk(graph.steps)
}

/** Conditions that ask what became of an email, with the step they are in. */
function asksAbout(graph: WorkflowGraph) {
  const out: { step: WorkflowStep; emailId: string; what: string }[] = []
  const look = (step: WorkflowStep, group?: ConditionGroup) => { for (const c of group?.conditions ?? []) { const [, emailId, what] = /^emails\.(.+)\.(opened|clicked|answered|sent)$/.exec(c.field) ?? []; if (emailId) out.push({ step, emailId, what }) } }
  eachStep(graph.steps, s => { if (s.disabled) return; look(s, s.config.filters); for (const b of s.branches ?? []) look(s, b.filters) })
  return out
}
const TAKES_TIME = ['wait', 'wait_reply', 'wait_call', 'wait_until', 'goal', 'drip']
/** Whether anything between an email and a later step takes time. Without that nobody can have opened it yet. */
function timeBetween(graph: WorkflowGraph, emailId: string, stepId: string) {
  let on = false, found = false
  eachStep(graph.steps, s => { if (s.id === stepId) on = false; if (on && (TAKES_TIME.includes(s.type) || (s.type === 'send_email' && s.id !== emailId))) found = true; if (s.id === emailId) on = true })
  return found
}

/** Emails with nothing that takes time between them and the one before, on any path. Those reach the same person an hour apart. */
function backToBack(graph: WorkflowGraph) {
  const close = new Set<string>()
  const walk = (list: WorkflowStep[], fresh: boolean): boolean => list.reduce((was, s) => {
    if (s.disabled) return was
    if (s.type === 'send_email') { if (was) close.add(s.id); return true }
    const on = was && !TAKES_TIME.includes(s.type) && s.type !== 'end' && s.type !== 'go_to'
    // Every path is walked, whatever the ones before it end with.
    return s.branches?.length ? s.branches.map(b => walk(b.steps, on)).some(x => x) : on
  }, fresh)
  walk(graph.steps, false)
  return emailSteps(graph).filter(e => close.has(e.step.id))
}

/** Something that is not counted or linked without this, and what happens instead. */
const without = (name: UseKey): Problem => { const n = lookUp(name)!; return { need: name, message: `${n.title}. ${n.without}`.replace(/\.$/, '') } }

/** What can be wrong with the emails themselves, apart from what is simply empty. */
function emailProblems(w: Workflow, practice: boolean, bad: (p: Problem) => void, note: (p: Problem) => void, crowd: number) {
  const graph = w.draft, look = lookOf(w), all = emailSteps(graph), nameOf = (id: string) => all.find(e => e.step.id === id)?.name
  all.forEach(({ step, name }) => {
    if (step.disabled) return
    const words = wordingsOf(step), on = words.filter(x => !w.wordingsOff.includes(`${step.id}/${x.id}`)), stepId = step.id, reply = threadOf(graph, step) === 'reply'
    if (!on.length) return bad({ stepId, message: `${name} has every wording switched off` })
    for (const x of on) {
      const which = `${name}${words.length > 1 ? `, wording ${wordingLetter(words.indexOf(x))},` : ''}`, said = reply ? x.html : `${x.subject}\n${x.html}`, [broken] = brokenTags(said)
      if (broken) bad({ stepId, message: `${which} has a tag that is not finished: ${toPlain(broken).slice(0, 40)}` })
      // Ready-made and AI-written emails leave these for the owner to fill in.
      const spot = /\[[^[\]\n]{3,80}\]/.exec(toPlain(said))?.[0]
      if (spot && !practice) bad({ stepId, message: `${which} still says ${spot}` })
    }
    for (const x of String(step.config.cc ?? '').split(',').map(x => (/<([^<>]+)>/.exec(x)?.[1] ?? x).trim())) if (x && !x.includes('{{') && !isAddress(x)) bad({ stepId, message: `${name}: "${x}" in Cc is not an email address` })
    if (step.config.approve && w.settings.sending && !practice && crowd > 10) bad({ stepId, message: `${name} asks you before each email. For this list that is ${crowd.toLocaleString('en-US')} questions`, fix: { label: 'Switch it off', step: { id: stepId, config: { approve: false } } } })
    const { always, without } = emailsBefore(graph, stepId)
    if (reply && !always && !startsWithEmail(graph)) note({ stepId, message: `${name} replies to the email before it. ${without.length ? `People who come by ${without.map(x => `"${x}"`).join(' or ')} have had none` : 'Some people have had none'}, so they skip it`, fix: { label: 'Start a new email', step: { id: stepId, config: { thread: 'new' } } } })
  })
  for (const { step, emailId, what } of asksAbout(graph)) {
    const email = nameOf(emailId), title = `"${stepTitle(step, graph, all)}"`, stepId = step.id
    if (!email || !emailsBefore(graph, stepId).ids.includes(emailId)) { bad({ stepId, message: `${title} asks about an email that ${email ? 'comes later' : 'was deleted'}` }); continue }
    if (what !== 'opened' && what !== 'clicked') continue
    const first = !emailsBefore(graph, emailId).ids.length, isPlain = what === 'opened' && (look.textOnly === 'all' || (first && (look.textOnly === 'first' || protection().firstPlain))), counts = what === 'opened' ? look.trackOpens : look.trackClicks, things = what === 'opened' ? 'opens' : 'clicks'
    if (!counts || (isPlain && look.textOnly !== 'off')) bad({ stepId, message: `${title} can never be ${step.type === 'if_else' ? 'Yes' : 'true'}, because ${things} of ${email} are not tracked`, fix: { label: `Track ${things}`, settings: { email: what === 'opened' ? { trackOpens: true, ...(isPlain && { textOnly: 'off' }) } : { trackClicks: true } } } })
    else if (isPlain) bad({ stepId, message: `${title} can never be ${step.type === 'if_else' ? 'Yes' : 'true'}, because first emails always go out as plain text. That is set under Mailboxes, Protection`, tab: 'mailboxes' })
    if (!practice && !isThere('opens_clicks')) bad({ stepId, tab: 'settings', at: 'tracking', need: 'opens_clicks', message: `${lookUp('opens_clicks')!.title}, and ${title} asks about that` })
    if (step.type !== 'wait_until' && !timeBetween(graph, emailId, stepId)) bad({ stepId, message: `Nobody can have ${what === 'opened' ? 'opened' : 'clicked in'} ${email} yet. Put a wait before ${title}` })
  }
}

/** Every tag its texts and emails cannot do without, step by step. */
function eachTag(w: Workflow, fn: (step: WorkflowStep, tags: string[]) => void) {
  eachStep(w.draft.steps, s => {
    if (s.disabled || !['send_sms', 'send_email', 'ai_call'].includes(s.type)) return
    const said = s.type === 'send_sms' ? [s.config.body ?? ''] : s.type === 'ai_call' ? [s.config.prompt ?? ''] : wordingsOf(s).filter(x => !w.wordingsOff.includes(`${s.id}/${x.id}`)).flatMap(x => (threadOf(w.draft, s) === 'reply' ? [x.html] : [x.subject, x.html]))
    for (const tags of said.flatMap(needsOf)) fn(s, tags)
  })
}
/** Why a link of yours would be blank for everyone: Cloudflare is not connected, or its page is turned off. Null when it is not. */
function linkGap(tag: string): Problem | null {
  const need = needOfTag(tag)
  if (!need || !isLink(tag)) return null
  if (!isThere(need)) return { need, message: needText(need) }
  if (need === 'move_links' || bookingLinks()[tag.slice(8)]) return null
  const page = listCalendars().find(c => c.slug === tag.slice(8))
  return page ? { need, link: '/calendar#booking-links', message: `The booking page of "${page.name}" is turned off, so its link would be blank` } : { message: `{{${tag}}} belongs to no appointment type any more. Pick another link` }
}
/** Said once for everything that waits for the same. */
function linkGaps(w: Workflow, say: (p: Problem) => void) {
  const said = new Set<string>()
  eachTag(w, (step, tags) => { const gaps = tags.map(linkGap), [gap] = gaps; if (gap && gaps.every(g => g) && !said.has(gap.message)) { said.add(gap.message); say({ stepId: step.id, ...gap }) } })
}

export function borrowsAccounts({ steps }: Pick<WorkflowGraph, 'steps'>): WorkflowStep | undefined {
  const me = acting(), found: WorkflowStep[] = []
  if (me && me.role !== 'owner') eachStep(steps, s => { if (s.type === 'ai_research' && !s.disabled && s.config.accounts?.length) found.push(s) })
  return found[0]
}
function cannotLookUp(model: ModelChoice, who: string) {
  const { spec } = target(model, who) ?? {}
  return spec && !spec.can.tools ? `${spec.name} can only write and not look anything up. Choose another model` : null
}
/** A model that was chosen for a step, or for the agent it starts, and cannot be used any more. */
function modelGaps(w: Workflow, bad: (p: Problem) => void) {
  const all = emailSteps(w.draft)
  eachStep(w.draft.steps, s => {
    if (s.disabled || !stepDef(s.type)?.ai) return
    const agent = s.type === 'ai_agent' ? db.select({ name: agents.name, model: agents.model }).from(agents).where(eq(agents.id, s.config.agentId ?? '')).get() : null, looksUp = s.type === 'ai_research', model = agent ? agent.model : s.config.model ?? (looksUp ? 'fast' : undefined), who = w.memberId ?? FIRST_ID
    const why = whyNot(model, who) ?? (looksUp ? cannotLookUp(model, who) : null)
    if (why) bad({ stepId: s.id, message: `${agent ? agent.name : `"${stepTitle(s, w.draft, all)}"`} cannot work. ${why}`.replace(/\.$/, '') })
  })
}

const OWN = /^(user|location)\./
/** Your own name and business go to everyone the same way, so a gap there is in every message. */
function ownBlanks(w: Workflow, bad: (p: Problem) => void) {
  const ctx = buildContext(), all = emailSteps(w.draft)
  eachTag(w, (s, tags) => {
    if (!tags.every(t => OWN.test(t) && isBlank({ ctx, vars: {} }, t))) return
    const [tag] = tags
    bad({ stepId: s.id, at: 'business', need: needOfTag(tag) ?? undefined, message: `${accountFields.find(f => f.path === tag)?.label ?? 'Something about you'} is not filled in, so "${stepTitle(s, w.draft, all)}" would go out with a gap` })
  })
}
/** The texts that go out without asking you first: reminders and answers, offers, or both. */
function kindsOf(w: Workflow): { offer: boolean }[] {
  const kinds = new Set<boolean>()
  eachStep(w.draft.steps, s => { if (!s.disabled && s.type === 'send_sms' && !s.config.approve) kinds.add(s.config.about === 'offer') })
  return [...kinds].sort().map(offer => ({ offer }))
}
/** Says who gets none of them, because they never agreed to that kind. `pretend`: texts are played for now, so nobody is left out yet. */
function saysNo(w: Workflow, people: ContactView[], pretend: boolean, note: (p: Problem) => void) {
  const reach = people.filter(p => p.phone && !p.dnd.all && !p.dnd.sms)
  for (const { offer } of kindsOf(w)) {
    const now = pretend ? 0 : heldBackAmong(reach, { offer }).length, later = now || heldBackAmong(reach, { offer, really: true }).length, one = later === 1
    if (now) note({ tab: 'people', message: `${say(now)} never agreed to get ${offer ? 'offers by text' : 'texts'}, so ${one ? 'that person is' : 'they are'} left out of those` })
    else if (later) note({ tab: 'people', message: `Once it is real, ${say(later)} would get no ${offer ? 'offers by text' : 'texts'}, because ${one ? 'that person' : 'they'} never agreed to any` })
  }
  let hasAiCall = false
  eachStep(w.draft.steps, s => { if (!s.disabled && s.type === 'ai_call') hasAiCall = true })
  if (hasAiCall) {
    const reachCalls = people.filter(p => p.phone && !p.dnd.all && !p.dnd.call)
    const now = pretend ? 0 : aiCallHeldBackAmong(reachCalls).length, later = now || aiCallHeldBackAmong(reachCalls, { really: true }).length, one = later === 1
    if (now) note({ tab: 'people', message: `${say(now)} never agreed to get AI calls, so ${one ? 'that person is' : 'they are'} left out of those` })
    else if (later) note({ tab: 'people', message: `Once it is real, ${say(later)} would get no AI calls, because ${one ? 'that person' : 'they'} never agreed to any` })
  }
}
/** A text that reads like an offer and is not marked as one would go to people who only said yes to reminders. */
function hiddenOffers(w: Workflow, note: (p: Problem) => void) {
  const all = emailSteps(w.draft)
  eachStep(w.draft.steps, s => { if (!s.disabled && s.type === 'send_sms' && s.config.about !== 'offer' && sells(s.config.body ?? '')) note({ stepId: s.id, message: `"${stepTitle(s, w.draft, all)}" reads like an offer. Offers only go to people who agreed to those`, fix: { label: 'Mark it as an offer', step: { id: s.id, config: { about: 'offer' } } } }) })
}

/** Teammates who are named and left, and people who are with nobody, or with somebody who has nothing to send from. */
function teamGaps(w: Workflow, people: ContactView[], practice: boolean, bad: (p: Problem) => void, note: (p: Problem) => void) {
  if (alone()) return
  const all = emailSteps(w.draft), left = (ids: string[]) => [...new Set(ids)].filter(id => { const p = memberOf(id); return !p || p.status === 'left' || p.status === 'leaving' })
  const say = (at: Pick<Problem, 'stepId' | 'triggerId' | 'tab'>, what: string, ids: string[]) => { for (const id of left(ids)) note({ ...at, message: `${what} still names ${nameOf(id) || 'somebody'}, who is not in the team any more` }) }
  for (const t of w.draft.triggers) say({ triggerId: t.id }, triggerDef(t.type)?.label ?? 'The trigger', peopleIn(t.config))
  eachStep(w.draft.steps, s => { if (!s.disabled) say({ stepId: s.id }, `"${stepTitle(s, w.draft, all)}"`, peopleIn(s.config)) })
  const as = sendsAs(w.settings.email), whose = Map.groupBy(people, p => p.assignedId), mails = all.some(e => !e.step.disabled)
  /** `has`: whether somebody can send. `usual`: where it comes from otherwise. */
  const check = (as: SendAs, has: (id: string) => boolean, what: 'mailbox' | 'number', usual: string, at: Pick<Problem, 'stepId' | 'tab'>) => {
    if (as.kind === 'usual') return
    const can = (id: string | null) => { const p = memberOf(id); return !!p && isHere(p) && has(p.id) }, thing = what === 'mailbox' ? 'email' : 'text'
    const other = as.otherwise === 'skip' ? `so nobody would get this ${thing}` : `so it goes out from ${usual}`
    if (as.kind === 'member') { if (!can(as.id)) (as.otherwise === 'skip' && !practice ? bad : note)({ ...at, message: `${nameOf(as.id) || 'Whoever it sends as'} has no ${what}, ${other}` }); return }
    if (typeof as.otherwise === 'object' && !can(as.otherwise.id)) note({ ...at, message: `${nameOf(as.otherwise.id)} has no ${what}, so whoever is with nobody hears from ${usual}` })
    const n = [...whose].reduce((n, [id, some]) => n + (can(id) ? 0 : some.length), 0), from = typeof as.otherwise === 'object' && can(as.otherwise.id) ? nameOf(as.otherwise.id) : usual
    if (n) note({ tab: 'people', ...(at.stepId && { stepId: at.stepId }), message: `${n.toLocaleString('en-US')} of ${people.length.toLocaleString('en-US')} ${people.length === 1 ? 'person' : 'people'} ${n === 1 ? 'is' : 'are'} with nobody, or with somebody who has no ${what}. ${as.otherwise === 'skip' ? `They get no ${thing}` : `They hear from ${from}`}` })
  }
  if (as && mails) check(as, id => !!listMailboxes().find(m => m.memberId === id), 'mailbox', listMailboxes().find(m => m.main)?.email ?? 'the main mailbox', { tab: 'settings' })
  eachStep(w.draft.steps, s => { if (!s.disabled && s.type === 'send_sms' && s.config.sendAs) check(s.config.sendAs, id => !!numberOf(id), 'number', 'the number they know', { stepId: s.id }) })
}

/** Values only known once someone gets there. */
const LATER = /^(steps|message|appointment|calendar|opportunity|host)\./
/** Tags in the emails that are blank for some of the people who are still to be written to, and for how many. */
function blankTags(w: Workflow, crowd: Person[]): { tag: string; people: number; stepId?: string }[] {
  // Whoever is given to somebody on the way has a name there by then.
  let gives = false
  eachStep(w.draft.steps, s => { if (s.type === 'assign' && !s.disabled) gives = true })
  const needs = [...new Map(emailSteps(w.draft).filter(e => !e.step.disabled).flatMap(({ step }) => wordingsOf(step).filter(x => usable(x) && !w.wordingsOff.includes(`${step.id}/${x.id}`)).flatMap(x => [...(threadOf(w.draft, step) === 'reply' ? [] : needsOf(x.subject)), ...needsOf(x.html)])).filter(n => !n.some(t => LATER.test(t) || (gives && t.startsWith('assigned.')))).map(n => [n.join('|'), n])).values()]
  if (!needs.length || !crowd.length) return []
  const shared = buildContext(), records = new Map<string | null, Record<string, any>>(), person = (id: string | null) => records.get(id) ?? records.set(id, personRecord(memberOf(id))).get(id)!, none = { lastInboundAt: null, lastOutboundAt: null, openOpportunities: 0 }, blanks = new Map<string, number>()
  // What is the same for everyone, such as your own name, is looked at once.
  const open = needs.filter(n => n.every(t => isBlank({ ctx: shared, vars: {} }, t)))
  if (!open.length) return []
  for (let i = 0; i < crowd.length; i += 500) {
    const some = crowd.slice(i, i + 500), who = contactsById(some.map(p => p.contactId)), theirs = [...who.values()].flatMap(c => c.companyId ?? [])
    const firms = new Map(theirs.length ? db.select().from(companies).where(inArray(companies.id, theirs)).all().map(c => [c.id, companyRecord(c)]) : [])
    for (const p of some) {
      const contact = who.get(p.contactId)!, reader = { ctx: { ...shared, contact: contactRecord(contact, none), company: firms.get(contact.companyId ?? '') ?? {}, ...(contact.assignedId && { assigned: person(contact.assignedId) }) }, vars: JSON.parse(p.vars) }
      for (const tag of new Set(open.filter(n => n.every(t => isBlank(reader, t))).map(n => n.at(-1)!))) blanks.set(tag, (blanks.get(tag) ?? 0) + 1)
    }
  }
  const used = (tag: string) => emailSteps(w.draft).find(({ step }) => !step.disabled && wordingsOf(step).some(x => tagsIn(`${x.subject}\n${x.html}`).includes(tag)))?.step.id
  return [...blanks].map(([tag, people]) => ({ tag, people, stepId: used(tag) })).sort((a, b) => b.people - a.people)
}

/** What happens at once when it carries on, because its time came during the pause. */
function dueNow(w: Workflow, crowd: Person[]): Check['due'] {
  const due = { texts: 0, tasks: 0, other: 0 }
  if (w.status !== 'paused') return due
  for (const p of crowd) {
    if (p.status !== 'waiting' || !p.resumeAt || p.resumeAt > Date.now() || !p.versionId || !p.stepId) continue
    const { graph } = getVersion(p.versionId)!, here = locate(graph, p.stepId)?.step, next = here && (TAKES_TIME.includes(here.type) ? after(graph, here.id) : here.id), type = next && locate(graph, next)?.step.type
    if (type === 'send_sms') due.texts++; else if (type === 'create_task') due.tasks++; else if (type && type !== 'send_email') due.other++
  }
  return due
}

/** Everything worth knowing before it is turned on, carries on or its changes go live. */
export function checkWorkflow(id: string, practice = false): Check {
  const w = getWorkflow(id), { draft } = w, problems: Problem[] = [...findProblems(draft), ...deletedThings(draft)], warnings: Problem[] = [], bad = (p: Problem) => { if (!problems.some(x => x.message === p.message && x.stepId === p.stepId)) problems.push(p) }, note = (p: Problem) => { warnings.push(p) }
  const again = w.practice && !practice, crowd = stillIn(w, again), sending = w.settings.sending, ways = waysOf(draft), look = lookOf(w)
  emailProblems(w, practice, bad, note, crowd.length)
  modelGaps(w, bad)
  const borrows = borrowsAccounts(draft)
  if (borrows) bad({ stepId: borrows.id, message: 'Only an owner can turn on an automation that uses signed-in accounts' })
  // With practice mode on nothing really leaves, so what is not connected yet is only worth knowing. Nobody from a list gets an email with a hole in it, though.
  const pretend = getSetting('practice_mode') === true
  if (!practice) { ownBlanks(w, bad); linkGaps(w, pretend && !sending ? note : bad) }
  const none = { problems, warnings, people: crowd.length, perDay: 0, perDayNow: 0, daysToReach: null, daysToFinish: null, due: dueNow(w, crowd) }
  if (practice) note({ message: 'Texts and emails are played. Tasks, tags and everything else are not made' })

  // Who is left out, and why. Whoever did not start yet is asked again right before.
  const who = new Map<string, ContactView>()
  for (let i = 0; i < crowd.length; i += 500) for (const [key, c] of contactsById(crowd.slice(i, i + 500).map(p => p.contactId))) who.set(key, c)
  const refuse = admission(practice === w.practice ? w : { ...w, practice }), refused = new Set<string>(), why = new Map<string, number>(), made = sending && !practice ? crowd.filter(p => who.get(p.contactId)?.sample) : []
  for (const p of made) refused.add(p.id)
  for (const p of crowd) {
    if (refused.has(p.id) || (p.status && !again)) continue
    const no = refuse(who.get(p.contactId)!)?.reason.replace(/^(Nothing takes email at) .*/, '$1 their domain')
    if (no) { refused.add(p.id); why.set(no, (why.get(no) ?? 0) + 1) }
  }
  if (made.length) (made.length === crowd.length ? bad : note)({ tab: 'people', message: made.length === crowd.length ? 'Everyone in it is made up. Try it in practice, or add real people' : `${say(made.length)} from the sample data ${made.length === 1 ? 'is' : 'are'} left out` })
  const alone = !draft.triggers.some(t => t.type !== 'manual')
  for (const [reason, n] of [...why].sort((a, b) => b[1] - a[1])) (alone && n === crowd.length ? bad : note)({ tab: 'people', message: `${say(n)} ${n === 1 ? 'is' : 'are'} left out: ${reason[0].toLowerCase()}${reason.slice(1)}` })
  const going = crowd.filter(p => !refused.has(p.id)), theirs = going.flatMap(p => who.get(p.contactId) ?? [])
  hiddenOffers(w, currentActor().token ? bad : note)
  saysNo(w, theirs, practice || pretend, note)
  teamGaps(w, theirs, practice, bad, note)
  if (!ways.email) return { ...none, people: going.length }

  if (sending) {
    if (!sending.windows.some(x => x.days.length)) bad({ tab: 'settings', message: 'Pick at least one day to send on' })
    else if (!sendingDays(sending).length) bad({ tab: 'settings', message: 'The sending hours end before they begin' })
    if (sending.startDate && sending.endDate && sending.endDate < sending.startDate) bad({ tab: 'settings', message: 'The last day is before the first' })
    else if (sending.endDate && sending.endDate < dayOf(Date.now(), sending.timezone)) bad({ tab: 'settings', message: 'The last day has already passed' })
    if (!crowd.length && alone && !db.get(sql`select 1 from workflow_people where workflow_id = ${w.id}`)) note({ tab: 'people', message: 'Nobody is in it yet' })
  }
  const boxes = listMailboxes(), senders = [...listSenders({ settings: w.settings, practice: false }, boxes).values()], mine = senders.filter(m => m.chosen), able = mine.filter(m => !m.why), named = boxesOf(look, boxes).length, as = sendsAs(look)
  if (!practice) {
    if (!able.length && (sending || picksBoxes(w))) bad({ tab: mine.length || !senders.length ? 'mailboxes' : 'settings', ...(!senders.length && { need: 'email', link: '/workflows?tab=mailboxes' }), message: !senders.length ? 'Connect a mailbox to send from' : mine.length === 1 ? `${mine[0].email} ${mine[0].why}` : mine.length ? 'None of its mailboxes can send' : as ? 'Nobody it sends as has a mailbox' : named ? 'Its mailboxes were removed. Pick another one' : 'Pick at least one mailbox to send from' })
    else {
      for (const m of mine) if (m.why) note({ tab: 'mailboxes', message: `${m.email} ${m.why}. ${look.shares || as ? 'Its people wait for it' : `The other ${able.length === 1 ? 'one does' : `${able.length} do`} the work`}` })
      for (const m of boxes.filter(m => mine.some(x => x.id === m.id))) {
        if (m.health === 'bad' && m.healthNote) note({ tab: 'mailboxes', message: `${m.email}: ${m.healthNote}` })
        if (m.answersLost) note({ tab: 'mailboxes', message: `Replies to ${m.email} go to ${m.replyTo ?? 'an inbox'}, which is not connected here. Nobody counts them, and people who reply still get the follow-ups` })
      }
    }
    // New lists take every mailbox there is. Whoever has some just for this rarely wants the everyday one among them.
    const main = as ? undefined : boxes.find(m => m.main && look.mailboxes.includes(m.id)), rest = look.mailboxes.filter(m => m !== main?.id)
    if (main && sending && !sending.includeCustomers && !look.shares && boxes.some(m => rest.includes(m.id))) note({ tab: 'settings', message: `${main.email} is your everyday mailbox and sends these too. When people mark them as spam, your normal email suffers`, fix: { label: 'Leave it out', settings: { email: { mailboxes: rest } } } })
    if (look.optOut === 'link' && !isThere('unsubscribe_links')) note({ tab: 'settings', ...without('unsubscribe_links') })
    if ((look.trackOpens || look.trackClicks) && !isThere('opens_clicks') && !problems.some(p => p.need === 'opens_clicks')) note({ tab: 'settings', at: 'tracking', ...without('opens_clicks') })
  }
  if (!sending) return { ...none, people: going.length }
  const close = backToBack(draft)
  if (close.length) note({ stepId: close[0].step.id, message: `${close.map(e => e.name).join(', ').replace(/, ([^,]*)$/, ' and $1')} ${close.length === 1 ? 'goes' : 'go'} out about an hour after the email before. Put a wait of a few days in front of ${close.length === 1 ? 'it' : 'each'}` })
  // Spread out for customers and other people who know the owner, there is nothing to say no to.
  if (look.optOut === 'none' && !sending.includeCustomers) note({ tab: 'settings', message: 'Nothing in the emails says how to stop them. Most countries ask for that' })
  for (const { tag, people: n, stepId } of blankTags(w, going)) {
    const gap = linkGap(tag)
    if (gap && practice) note({ stepId, ...gap })
    if (gap || (!practice && OWN.test(tag))) continue
    const name = tagInWords(tag).replace(/^./, c => c.toUpperCase())
    if (n === going.length) bad({ tab: 'steps', stepId, message: `${name} is blank for everyone, so nobody would get that email. Check how it is written` })
    else note({ tab: 'steps', stepId, message: `${name} is blank for ${say(n)}. They wait until it is filled in. In the email you can give it a word to use instead` })
  }

  const way = longestWay(draft), at = new Map<number, number>(), days = sendingDays(sending), from = weekday(Math.max(Date.now(), opening(sending, Date.now()) ?? 0), sending.timezone)
  for (const p of going) if (!p.fresh && !again && p.stepId) { const i = way.findIndex(e => e.stepId === p.stepId || (!!locate(draft, p.stepId!) && isAhead(draft, p.stepId!, e.stepId))); if (i > 0) at.set(i, (at.get(i) ?? 0) + 1) }
  const fresh = going.filter(p => p.fresh || again).length, perDay = (day: number) => Math.min(sending.dailyLimit, able.reduce((n, m) => n + m.room(day), 0)), estimate = (n: number, room: (day: number) => number, steps = way) => (days.length && way.length ? daysToFinish(steps, { fresh: n, after: n === fresh && steps === way ? at : new Map() }, room, sending.newPerDay, days, from) : null)
  if (look.shares && able.length > 1 && fresh) {
    // The whole list is as slow as its busiest mailbox.
    const each = able.map(m => ({ m, days: estimate(Math.ceil(fresh * (look.shares![m.id] ?? 0) / 100), m.room) ?? 0 })).sort((a, b) => b.days - a.days)
    if (each[0].days > each[1].days * 1.5 && each[0].days - each[1].days > 3) note({ tab: 'settings', message: `${each[0].m.email} needs about ${each[0].days} days for its share, the ${each.length === 2 ? 'other' : 'others'} ${each[1].days}` })
  }
  // Everybody waits for the one mailbox of their person, so it takes as long as the busiest of them.
  const each = as && fresh ? [...Map.groupBy(going.filter(p => p.fresh || again), p => who.get(p.contactId)?.assignedId)].flatMap(([, some]) => { const box = theirBox(w, some[0].contactId, boxes), s = box && 'id' in box ? senders.find(x => x.id === box.id) : undefined; return s && !s.why ? [{ n: some.length, room: s.room }] : [] }) : []
  const slowest = (steps?: typeof way) => each.reduce((n, x) => Math.max(n, estimate(x.n, d => Math.min(perDay(d), x.room(d)), steps) ?? 0), 0) || null
  return { ...none, people: going.length, perDay: perDay(1_000), perDayNow: perDay(1), daysToReach: each.length ? slowest(way.slice(0, 1)) : estimate(fresh, perDay, way.slice(0, 1)), daysToFinish: each.length ? slowest() : estimate(fresh, perDay) }
}
