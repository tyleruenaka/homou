import { TZDate } from '@date-fns/tz'
import { format } from 'date-fns'
import { and, desc, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { INTEREST_LABELS, INTERESTS, POSITIVE, type Interest, type WorkflowPerson } from '../../shared/campaigns.ts'
import type { Who } from '../../shared/team.ts'
import type { ContactView, Message, Workflow } from '../../shared/types.ts'
import { onlyEmailsAhead } from '../../shared/workflows.ts'
import { askJson, claudeReady } from '../ai/client.ts'
import { fence, inline } from '../ai/voice.ts'
import { activities, contacts, db, emailSends, messages, withDeleted, workflowPeople, workflowRuns, workflows } from '../db/index.ts'
import { changed, currentActor, emit, runAs, type CrmEvent } from '../lib/bus.ts'
import { AppError } from '../lib/errors.ts'
import { getSetting } from '../lib/settings.ts'
import { logActivity, notify, takeBack } from '../services/activity.ts'
import { findContact, setDnd, updateContact } from '../services/contacts.ts'
import { noteEvent } from '../services/email-log.ts'
import { checkBounces, listMailboxes } from '../services/mailboxes.ts'
import { saysHowToStop } from '../services/messages.ts'
import { block, domainOf } from '../services/never-email.ts'
import { createOpportunity, listOpportunities } from '../services/opportunities.ts'
import { tooManyBack } from '../services/protection.ts'
import { isDeleted } from '../services/trash.ts'
import { endRun } from './engine.ts'
import { addNote, endPerson, resumeHoles, sameCompany } from './people.ts'
import { DAY, PRACTICE_DAY } from './plan.ts'
import { engine, findPerson, findWorkflow, getRun, getVersion, getWorkflow, setPerson } from './runs.ts'
import { BOUNCES, BOUNCES_FROM, pauseWorkflow } from './store.ts'

// ---- What an answer says, by simple rules ----

/** The first things they wrote, without the greeting, the signature and anything below it. */
function opener(text: string) {
  const lines = text.replace(/[’‘]/g, "'").split(/\r?\n/).map(l => l.trim()).filter(l => l && !/^(hi|hello|hey|dear|good (morning|afternoon|evening))\b[^.!?]{0,30}[,.!]?$/i.test(l))
  const end = lines.findIndex((l, i) => i > 0 && /^(--|—|_{3,}|\*{3,}|sent from|get outlook|best|regards|kind regards|warm regards|thanks|thank you|cheers|sincerely|>)/i.test(l))
  return (end < 0 ? lines : lines.slice(0, end)).slice(0, 4)
}
const STOP_ALONE = /^\W*(?:please |pls )?(?:stop|unsubscribe|remove|opt[ -]?out|take me off)(?:[ ,]+(?:me|us|it|this|now|please|pls|thanks|thank you|asap|immediately|emails?|from (?:the|your|this) (?:list|emails?|mailing list)))*\W*$/i
const STOP_ASKED = /\b(?:(?:please|kindly) unsubscribe|unsubscribe (?:me|us)|remove (?:me|us|my (?:e-?mail|name|address|info))|take (?:me|us|my (?:e-?mail|name)) off|opt(?:ing)? (?:me |us )?out|stop (?:e-?mailing|mailing|sending|contacting|messaging|writing|spamming|bothering)|(?:do not|don't|dont|never) (?:e-?mail|contact|write|message|send|bother)(?: to)? (?:me|us)(?! (?:before|until|till|on|at|during|after|this|next|yet|between|the|an?|any(?! more))\b)|no more e-?mails|leave (?:me|us) alone)\b/i
/** Whether a short answer asks to be left alone. A long one is for a person to read. */
export function asksToStop(text: string) {
  const lines = opener(text), head = lines.join(' ')
  if (!head || head.split(/\s+/).length > 45) return false
  return lines.slice(0, 2).some(l => STOP_ALONE.test(l)) || STOP_ASKED.test(head)
}
engine.asksToStop = asksToStop
const RULES: [Interest, RegExp, sure?: boolean][] = [
  ['wrong_person', /\b(wrong (person|contact|guy)|not the (right|best|correct) (person|contact)|no longer (with|at|works?|working)|(has|have) left the (company|firm|team|business)|doesn't work here|(you should|please|try to) (contact|reach out to|speak (to|with)|talk to|e-?mail) (?!me\b|us\b)|i('ve| have) (forwarded|passed) (this|your|it)|cc'?ing)/i],
  ['later', /\b(not (right )?now|not at (this|the) (time|moment)|maybe (later|next)|(next|early|later|end of|after the) (year|quarter|month|spring|summer|fall|autumn|winter|q[1-4]|new year|holidays)|in (a few|\d+|two|three|six|several|a couple of) (weeks|months)|(check|circle|come|touch|follow|reach) (back|base|up|out)( again)? (in|next|after|later)|too busy (right )?now|bad timing)\b/i],
  ['not_interested', /\b(not interested|no interest|(we|i)('re| are|'m| am) not (looking|interested|in the market)|no,? thanks|no,? thank you|not (a|the right|a good) fit|not for (us|me)|(i|we)('ll| will) pass|pass on this|(we|i) (already|currently) (have|use|work with)|(we're|we are|i'm|i am) (all set|good|happy with)|don't need|no need)\b/i],
  ['meeting', /\b((let's|lets|can we|could we|happy to|glad to|love to|want to|i can|we can|available to|free to) (\w+ ){0,3}(talk|chat|meet|call|connect|speak|hop on|jump on)|(set up|schedule|book|arrange) (a|some|the)? ?(\w+ )?(call|time|meeting|demo|chat)|(send|share) (me |us )?(your )?(calendar|availability|booking link|some times)|call me|give me a (call|ring)|works for me|i'm (free|available|open) (on|at|this|next|tomorrow|monday|tuesday|wednesday|thursday|friday))\b/i],
  ['interested', /\b((i'm|i am|we're|we are|yes,?|very|definitely|might be|would be) interested|interested in (learning|hearing|this|seeing|knowing|more)|tell me more|(send|share) (me |us |over )?(some |more |the |over )*(info|information|details|examples?|it over|it along|pricing)|sounds (good|great|interesting|like a plan)|(i'd|i would|we'd|we would) (love|like) to (know|see|hear|learn|try)|yes,? please|sure,? (send|go ahead|please)|sign (me|us) up|let's do it)\b/i],
]
/** What it probably means, or null when only a reader can tell. Every "no" is looked for before any "yes", so "not interested" is never taken for "interested". */
export function guess(text: string): Interest | null {
  const head = opener(text).join(' ')
  if (asksToStop(text)) return 'not_interested'
  const hit = RULES.find(([, pattern]) => pattern.test(head))?.[0]
  if (hit) return hit
  if (/^\W*(yes|yep|yeah|sure|ok|okay|absolutely|definitely|interested)\W*$/i.test(head)) return 'interested'
  if (/^\W*(no|nope|nah)\W*$/i.test(head)) return 'not_interested'
  return /\?\s*$|\?\s/.test(head) || /\b(how much|what (does|is|are|would)|do you (have|offer|work|support))\b/i.test(head) ? 'question' : null
}
const IS_AWAY = /out of (the )?office|vacation|holiday|on (annual |parental |maternity |paternity |sick |medical )?leave|\baway\b|\booo\b|\b(back|return\w*) (on|in|to)\b|limited access/i

// ---- Labels ----

const LABEL = 'campaign_interest'
const labels = (personId: string) => db.select().from(activities).where(and(eq(activities.type, LABEL), sql`json_extract(${activities.meta}, '$.personId') = ${personId}`)).orderBy(desc(activities.createdAt), sql`rowid desc`).all()
const current = (p: Pick<WorkflowPerson, 'id'>) => db.select().from(workflowPeople).where(eq(workflowPeople.id, p.id)).get()
/** Copies the label to the emails that were answered, where it is counted. */
function copyLabel(p: WorkflowPerson) {
  const now = current(p)?.interest
  db.update(emailSends).set({ positive: !!now && POSITIVE.includes(now) }).where(and(eq(emailSends.workflowId, p.workflowId), eq(emailSends.contactId, p.contactId), sql`${emailSends.repliedAt} is not null`)).run()
}
/** Adds the opportunity for someone interested, at most once in their life in this automation. Returns its id. */
function addDeal(w: Workflow, contact: ContactView, p: WorkflowPerson): string | undefined {
  const to = w.settings.sending?.onInterested
  if (!to || labels(p.id).some(a => a.meta.opportunityId) || listOpportunities({ contactId: contact.id, pipelineId: to.pipelineId, status: 'open' }).length) return
  try { return createOpportunity({ name: contact.companyName || contact.name, contactId: contact.id, companyId: contact.companyId, pipelineId: to.pipelineId, stageId: to.stageId, source: `Automation: ${w.name}`, ...(contact.assignedId && { assignedId: contact.assignedId }) }).id } catch (err) {
    if (!(err instanceof AppError)) throw err
    addNote(w.id, `No opportunity was added for ${contact.name}. ${err.message}`)
  }
}
export function setInterest(p: WorkflowPerson, interest: Interest | null, messageId?: string | null): boolean {
  const contact = findContact(p.contactId), w = getWorkflow(p.workflowId)
  if (!contact || p.interest === interest) return false
  db.transaction(() => {
    setPerson(p.id, { interest, interestAt: interest ? Date.now() : null })
    copyLabel(p)
    const opportunityId = interest && POSITIVE.includes(interest) ? addDeal(w, contact, p) : undefined
    logActivity({ type: LABEL, title: interest ? `Marked "${INTEREST_LABELS[interest]}" in "${w.name}"` : `Label removed in "${w.name}"`, contactId: contact.id, meta: { workflowId: w.id, personId: p.id, interest, ...(opportunityId && { opportunityId }) } })
    if (interest) emit('campaign.labelled', { contactId: contact.id, messageId, data: { workflowId: w.id, personId: p.id, interest, before: p.interest } })
  })
  changed('workflows', 'emails', 'conversations')
  return true
}
/** What someone's answer means, said by hand or by AI. `ids` are rows of workflow_people. Says for how many it changed. */
export function labelPeople(workflowId: string, ids: string[], interest: Interest | null): number {
  getWorkflow(workflowId)
  return db.select().from(workflowPeople).where(and(eq(workflowPeople.workflowId, workflowId), sql`${workflowPeople.id} in (select value from json_each(${JSON.stringify(ids)}))`)).all().filter(p => setInterest(p, interest)).length
}

const NEWS: Partial<Record<Interest, string>> = { interested: 'is interested', meeting: 'wants to meet', question: 'has a question' }
/** Whoever has them, and whose mailbox they wrote to. With neither, everybody who sees them. */
function theirs(contact: ContactView, reply: Message): Who | string[] {
  const box = listMailboxes().find(m => m.id === (reply.mailboxId ?? 'main')), ids = [contact.assignedId, box?.memberId].filter(id => id != null)
  return ids.length ? ids : { kind: 'everyone' }
}
/** They are already in the bell as "emailed you". Good news takes the place of that line instead of adding one. */
function tell(contact: ContactView, w: Workflow, reply: Message, interest: Interest) {
  const title = NEWS[interest] && `${contact.name} ${NEWS[interest]}`, link = `/conversations/${reply.conversationId}`
  if (!title) return
  const line = takeBack('messages', link)
  if (line || Date.now() - reply.createdAt < DAY) notify(title, { body: line?.body ?? `Replied to "${w.name}"`, link, group: 'answers', who: contact.name, kind: 'message', about: contact.id, to: theirs(contact, reply) })
}

const reading = (contact: ContactView, reply: Message, ours: Message | undefined) => [ours && `The business wrote: ${inline(ours.subject)}. ${inline(ours.body, 1000)}`, `The reply:\n${fence(contact.name, reply.body, 3000)}`].filter(Boolean).join('\n\n')
/** Claude reads the answer when it is connected. Whatever goes wrong there, the label from the rules stays. */
async function ask<T extends z.ZodType>(contact: ContactView, reply: Message, sendId: string, schema: T, system: string): Promise<z.infer<T> | null> {
  if (!claudeReady()) return null
  const ours = db.select().from(messages).where(eq(messages.id, sendId)).get()
  // On the AI of whoever this automation belongs to.
  try { return (await runAs({ ...currentActor(), actor: 'workflow', runId: ours?.runId ?? undefined }, () => askJson({ kind: 'workflow', title: 'Read a reply to an email', contactId: contact.id, model: 'fast', schema, system, prompt: reading(contact, reply, ours) }))).data } catch (err) {
    if (!(err instanceof AppError)) console.error('[answer]', err)
    return null
  }
}

// ---- What happens after an answer ----

/** One answer stops everyone at the same company, in every list that is set to do that. */
function stopColleagues(contact: ContactView, practice: boolean) {
  const domain = domainOf(contact.email)
  for (const { p, w, them } of db.select({ p: workflowPeople, w: workflows, them: { id: contacts.id, companyId: contacts.companyId, email: contacts.email } }).from(workflowPeople).innerJoin(workflows, eq(workflows.id, workflowPeople.workflowId)).innerJoin(contacts, eq(contacts.id, workflowPeople.contactId)).leftJoin(workflowRuns, eq(workflowRuns.id, workflowPeople.runId))
    .where(and(eq(workflows.practice, practice), sql`${contacts.id} <> ${contact.id}`, sql`(${contacts.companyId} = ${contact.companyId} or substr(${contacts.email}, ${-domain.length - 1}) = ${`@${domain}`})`, sql`((${workflowPeople.runId} is null and ${workflowPeople.leftOut} is null) or ${workflowRuns.status} in ('active', 'waiting'))`)).all())
    if (w.settings.sending?.stopForCompany && sameCompany(contact, them)) endPerson(p, 'stopped', `${contact.name} at the same company replied`)
}

type Sent = { sendId: string; workflowId: string | null }
/** They asked for no more emails in an answer. */
function leaves(e: CrmEvent, reply: Message) {
  const { sendId, workflowId } = e.data as Sent, p = findPerson(workflowId ?? '', e.contactId)
  noteEvent(sendId, { type: 'unsubscribe', at: reply.createdAt, detail: 'Asked for it in a reply', ref: `unsubscribe:${reply.id}` })
  if (p) setInterest(p, 'not_interested', reply.id)
}
/** All that counts of an answer from somebody who is deleted and did not come back for it. */
function repliedGone(e: CrmEvent) {
  const { sendId, workflowId, automatic } = e.data as Sent & { automatic: boolean }, reply = db.select().from(messages).where(eq(messages.id, e.messageId ?? '')).get()
  if (reply && !automatic && asksToStop(reply.body) && saysHowToStop({ workflowId, messageId: sendId })) leaves(e, reply)
}
/** Stopping the run is up to the engine (events.ts), which knows whether a step was waiting for this very answer. Here it is about what the answer means. */
async function replied(e: CrmEvent) {
  const { sendId, workflowId, automatic } = e.data as Sent & { automatic: boolean }
  const contact = findContact(e.contactId), reply = db.select().from(messages).where(eq(messages.id, e.messageId ?? '')).get(), w = workflowId ? findWorkflow(workflowId) : undefined, p = findPerson(workflowId ?? '', contact?.id), sending = w?.settings.sending
  if (!contact || !reply) return
  const leave = () => leaves(e, reply)
  // What you write by hand is between you and them, unless it went to many at once: that one says to answer "stop".
  if (!workflowId) return !automatic && asksToStop(reply.body) && saysHowToStop({ workflowId, messageId: sendId }) ? leave() : undefined
  if (automatic) return w && p && sending ? away(w, p, contact, reply, sendId) : undefined

  if (w && p) {
    // Someone who had got everything answered after all.
    const run = p.runId ? getRun(p.runId) : undefined
    if (run && w.settings.stopOnResponse && !['active', 'waiting'].includes(run.status)) endRun(run, 'replied', 'They replied')
    if (sending?.stopForCompany) stopColleagues(contact, w.practice)
  }
  if (asksToStop(reply.body)) return leave()
  if (contact.type === 'cold') updateContact(contact.id, { type: 'lead' })
  if (!p || !w) return
  copyLabel(p)
  // A label you set yourself stays, whatever they write next.
  if (labels(p.id)[0]?.actor === 'me') return
  const label = (interest: Interest | null) => { const now = current(p); if (now && interest && setInterest(now, interest, reply.id) && sending) tell(contact, w, reply, interest) }
  label(guess(reply.body))
  // Rules are enough for a welcome email. Only answers to a list are worth asking Claude about.
  if (!sending) return
  const after = current(p)?.interest ?? null
  const read = await ask(contact, reply, sendId, z.object({ meaning: z.enum([...INTERESTS.filter(i => i !== 'out_of_office'), 'stop', 'unclear']) }), `You sort replies to cold emails. Pick what this reply means:
interested: wants to know more or go on. meeting: wants to talk or meet, or gives a time. question: asks something before deciding. later: not now, maybe another time. not_interested: says no. wrong_person: someone else decides this, or they left. stop: clearly asks not to be emailed again. unclear: none of these, such as only "thanks".`)
  // Labelled by hand while Claude was reading.
  if (!read || read.meaning === 'unclear' || (current(p)?.interest ?? null) !== after) return
  if (read.meaning === 'stop') leave(); else label(read.meaning)
}

async function away(w: Workflow, p: WorkflowPerson, contact: ContactView, reply: Message, sendId: string) {
  const { stopOnAutoReply, timezone } = w.settings.sending!, isAway = IS_AWAY.test(`${reply.subject ?? ''}\n${reply.body.slice(0, 2000)}`)
  if (isAway && !p.interest) setInterest(p, 'out_of_office', reply.id)
  if (stopOnAutoReply) return void endPerson(p, 'stopped', 'Sent an automatic reply')
  const going = () => { const now = current(p), run = now?.runId ? getRun(now.runId) : undefined; return run && ['active', 'waiting'].includes(run.status) ? run : undefined }
  if (!isAway || !going()) return
  const written = format(new TZDate(reply.createdAt, timezone), 'EEEE, MMMM d yyyy')
  const read = await ask(contact, reply, sendId, z.object({ back: z.string().describe('The first day they are back, as YYYY-MM-DD. Blank when it does not say') }), `This is an automatic out-of-office reply, sent on ${written}. Find the first day this person is back at work. Never guess.`)
  const [y, m, d] = /^(\d{4})-(\d\d)-(\d\d)$/.exec(read?.back ?? '')?.slice(1).map(Number) ?? []
  if (!y) return
  // Not on the first day back, when everything that waited is in front of them.
  const after = new TZDate(y, m - 1, d + 1, timezone).getTime(), run = going()
  if (!(after > Date.now() && after < Date.now() + 180 * DAY) || !run) return
  const until = w.practice ? Date.now() + Math.ceil((after - Date.now()) / DAY) * PRACTICE_DAY : after
  setPerson(p.id, { awayUntil: until })
  if (run.turnAt && run.turnAt < until) db.update(workflowRuns).set({ turnAt: until }).where(and(eq(workflowRuns.id, run.id), eq(workflowRuns.status, 'waiting'))).run()
}

const addressOf = (sendId: string, contact: ContactView | null) => db.select({ to: messages.toAddress }).from(messages).where(eq(messages.id, sendId)).get()?.to ?? contact?.email
function bounced(e: CrmEvent) {
  const { sendId, workflowId, detail, hard } = e.data as Sent & { detail?: string; hard?: boolean }
  const contact = findContact(e.contactId), p = findPerson(workflowId ?? '', contact?.id), run = p?.runId ? getRun(p.runId) : undefined, address = addressOf(sendId, contact)
  // A mailbox that is full today may not be next month.
  if (address && hard !== false) {
    block([address], 'bounced')
    db.update(contacts).set({ emailStatus: 'invalid' }).where(eq(contacts.email, address)).run()
  }
  // A text or a call later on can still reach them. Their emails are passed over.
  if (run && (!run.stepId || onlyEmailsAhead(getVersion(run.versionId)!.graph, run.stepId))) endRun(run, 'bounced', detail ?? 'The email bounced')
  const w = workflowId ? findWorkflow(workflowId) : undefined
  if (w) checkWorkflowBounces(w)
  // After the automation, so that one bad list pauses that and not also every mailbox it used.
  const from = db.select({ id: emailSends.mailboxId, practice: emailSends.practice }).from(emailSends).where(eq(emailSends.messageId, sendId)).get()
  if (workflowId && from?.id && !from.practice) checkBounces(from.id)
}
function checkWorkflowBounces(w: Workflow) {
  const s = w.settings.sending
  if (!s?.pauseOnBounces || w.status !== 'published') return
  const since = getSetting<Record<string, number>>(BOUNCES_FROM)?.[w.id] ?? 0
  const n = db.select({ sent: sql<number>`count(*)`, back: sql<number>`count(${emailSends.bouncedAt})` }).from(emailSends).where(and(eq(emailSends.workflowId, w.id), eq(emailSends.practice, w.practice), sql`${emailSends.sentAt} > ${since}`)).get()!
  if (!tooManyBack(n, s.bounceLimit)) return
  pauseWorkflow(w.id, `${BOUNCES}, ${n.back} of ${n.sent}. Check the addresses before you carry on`, { body: `${n.back} of its ${n.sent} emails bounced. More of them would hurt your mailboxes, so check the addresses first.` })
}

function unsubscribed(e: CrmEvent) {
  const { sendId, workflowId } = e.data as Sent, contact = findContact(e.contactId)
  if (!contact) return
  const p = findPerson(workflowId ?? '', contact.id), address = addressOf(sendId, contact)
  if (p) endPerson(p, 'unsubscribed', 'They unsubscribed')
  if (!contact.dnd.email) setDnd(contact.id, { email: true }, 'Unsubscribed from emails')
  if (address) block([address], 'unsubscribed')
}

/** What an answer, a bounce or an unsubscribe means. The runs themselves hear of it in events.ts. */
export async function onAnswer(e: CrmEvent): Promise<void> {
  if (!e.contactId) return
  switch (e.type) {
    case 'email.replied': return isDeleted(e.contactId) ? withDeleted(() => repliedGone(e)) : replied(e)
    // Both also count for somebody who was deleted.
    case 'email.bounced': return withDeleted(() => bounced(e))
    case 'email.unsubscribed': return withDeleted(() => unsubscribed(e))
    // What was blank for them may be there now.
    case 'contact.updated': return resumeHoles(eq(workflowPeople.contactId, e.contactId))
  }
}
