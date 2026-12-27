import { randomBytes } from 'node:crypto'
import { TZDate } from '@date-fns/tz'
import { eq, inArray, like, sql } from 'drizzle-orm'
import type { PipelineView, Sending, WorkflowGraph, WorkflowStep } from '../../shared/types.ts'
import { DEFAULT_EMAIL, DEFAULT_SENDING, POSITIVE, type Interest } from '../../shared/campaigns.ts'
import { emailSteps, fromEmails, stepDef, wordingsOf } from '../../shared/workflows.ts'
import { getAccount, getSetting, removeSetting, setSetting } from '../lib/settings.ts'
import { listCalendars } from '../services/calendars.ts'
import { ensureConversation } from '../services/conversations.ts'
import { createOpportunity, listPipelines, updateOpportunity } from '../services/opportunities.ts'
import { toPlain } from '../services/email-text.ts'
import { activities, appointments, blocklist, calls, companies, contacts, conversations, db, emailEvents, emailSends, messages, opportunities, tasks, workflowLogs, workflowPeople, workflowRuns, workflows, workflowVersions } from './index.ts'

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR
const FIRST = ['Ava', 'Ben', 'Carla', 'Dev', 'Erin', 'Felix', 'Grace', 'Hugo', 'Iris', 'Jonah', 'Kira', 'Leo', 'Mina', 'Noah', 'Olive', 'Paul', 'Quinn', 'Rosa', 'Seth', 'Tara', 'Uma', 'Victor', 'Wendy', 'Xavier', 'Yara', 'Zane', 'Alma', 'Boris', 'Celia', 'Dario', 'Edith', 'Frank'], LAST = ['Abbott', 'Bright', 'Castro', 'Dunn', 'Ellis', 'Fowler', 'Grant', 'Hayes', 'Ibarra', 'Jensen', 'Keller', 'Lowe', 'Mercer', 'Nolan', 'Ortiz', 'Pruitt', 'Reyes', 'Sato', 'Turner', 'Underhill', 'Vance', 'Walsh', 'Young']
type Answer = [person: number, email: number, days: number, text: string, interest: Interest | null, more?: { auto?: true; stop?: true; deal?: number; won?: true }]
type Letters = [waitDays: number, ...wordings: [subject: string, text: string][]][]
type Made = {
  name: string; firms: string[]; industry: string; titles: string[]; people: number; daysAgo: number; perDay: number; /** Working days until it was paused. Null: it went on to the end. */ ran: number | null; opens: number; clicks: number; bounced: number[]
  settings?: Partial<Sending>; emails: Letters; answers: Answer[]; /** What comes between the emails. */ around?: (emails: WorkflowStep[]) => WorkflowStep[]; texts?: Record<number, string>
}
const EMAIL_1 = 'send_email_1'
const MADE: Made[] = [
  {
    name: 'Creative agencies, client requests', firms: ['Fernwood', 'Bluebird', 'Halfmoon', 'Papercut', 'Tall Pine', 'Lantern', 'Marigold', 'Driftwood', 'Copperline', 'Silver Birch', 'Quiet Fox', 'North Pier', 'Oak & Iron', 'Honeycomb', 'Saltbox', 'Wildflower'].map(n => `${n} Studio`), industry: 'Agencies and marketing', titles: ['Founder', 'Managing Director', 'Head of Operations'], people: 48, daysAgo: 27, perDay: 16, ran: null, opens: 0.2, clicks: 0.05, bounced: [30],
    emails: [[0, ['client requests at {{contact.company_name}}', 'Hi {{contact.first_name | there}},\n\nMost agencies your size tell me the same thing: client requests come in by email, chat and phone, and one of them always gets lost.\n\nWe built one place for all of them. It takes an afternoon to set up.\n\nIs that something {{contact.company_name}} runs into as well?'], ['one lost request a week', 'Hi {{contact.first_name | there}},\n\nHow does {{contact.company_name}} keep track of what clients ask for between meetings?\n\nI ask because most studios we talk to lose about one request a week that way, and only hear about it when the client is annoyed.\n\nWorth a short look?']],
      [3, ['', 'Hi {{contact.first_name | there}},\n\nThe short version of my last email: every client request in one list, with who is on it and when it is done.\n\nWant me to send a two minute video?']], [4, ['', 'Hi {{contact.first_name | there}},\n\nLast one from me. If this is not a problem right now, no worries at all.\n\nIf it is, reply "show me" and I will send a couple of times.']]],
    answers: [
      [2, 0, 0.1, 'This is exactly our problem. Can you show me how it works sometime this week?', 'meeting', { deal: 3600, won: true }], [9, 0, 1.2, 'Interesting. What does it cost for a team of 9?', 'question', { deal: 2400 }], [17, 1, 0.3, 'Sure, send the video over.', 'interested', { deal: 1800 }], [22, 0, 0.6, 'Not right now, we just switched tools. Try me again in the spring.', 'later'],
      [35, 2, 0.2, 'Please remove me from your list.', 'not_interested', { stop: true }], [41, 1, 0.01, 'Thank you for your message. I am out of the office until Monday with limited access to email.', 'out_of_office', { auto: true }], [6, 0, 0.01, 'I am away from my desk this week. For urgent matters please contact the studio.', 'out_of_office', { auto: true }],
    ],
  },
  {
    name: 'Property managers, maintenance messages', firms: ['Harbor View', 'Elmwood', 'Stonegate', 'Riverbend', 'Maple Court', 'Hillcrest', 'Lakeside', 'Westfield', 'Cedar Park', 'Summit', 'Brookside', 'Orchard'].map(n => `${n} Property Group`), industry: 'Property management', titles: ['Property Manager', 'Owner', 'Operations Manager'], people: 40, daysAgo: 17, perDay: 3, ran: 11, opens: 0.4, clicks: 0.05, bounced: [], settings: { stopForCompany: false },
    emails: [[0, ['maintenance messages', 'Hi {{contact.first_name | there}},\n\nHow many tenant messages about repairs does {{contact.company_name}} get in a normal week?\n\nTeams your size usually spend a full day on them. We cut that to about an hour, without a new app for the tenants.\n\nOpen to a quick call?']], [3, ['', 'Hi {{contact.first_name | there}},\n\nOne example of what I mean: a tenant texts a photo of a leak, the plumber gets it with the address, and you only hear about it when it is fixed.\n\nWould that help your team?']], [4, ['', 'Hi {{contact.first_name | there}},\n\nShould I check back in a few months instead? Either answer is fine.']]],
    around: ([one, wait, two, later, three]) => [
      one, wait,
      { id: 'if_else_1', type: 'if_else', name: 'Did they open Email 1?', config: {}, branches: [
        { id: 'opened', name: 'Yes', filters: { match: 'all', conditions: [{ field: `emails.${EMAIL_1}.opened`, op: 'is_true' }] }, steps: [{ id: 'create_task_1', type: 'create_task', config: { title: 'Call {{contact.first_name}} about maintenance messages', type: 'call', priority: 'medium', due: { amount: 1, unit: 'days' } } }] },
        { id: 'none', name: 'No', steps: [two] },
      ] },
      { id: 'wait_3', type: 'wait', config: { mode: 'duration', duration: { amount: 2, unit: 'days' } } },
      { id: 'send_sms_1', type: 'send_sms', config: { about: 'offer', body: 'Hi {{contact.first_name}}, I sent you an email about repair messages at {{contact.company_name}}. Would two minutes on the phone this week be okay?' } },
      later, three,
      { id: 'wait_4', type: 'wait', config: { mode: 'duration', duration: { amount: 2, unit: 'days' } } },
      { id: 'create_task_2', type: 'create_task', config: { title: 'Find someone else at {{contact.company_name}}', type: 'todo', priority: 'low', due: { amount: 3, unit: 'days' } } },
    ],
    answers: [[1, 0, 0.4, 'We get about 60 a week and it is a mess. Happy to talk, Thursday afternoon works.', 'meeting', { deal: 4800 }], [12, 0, 0.8, 'I am not the right person for this, please contact our operations lead.', 'wrong_person']],
    // The first one picks up the phone, wants to hear more and books by text.
    texts: { 4: 'Good talking to you. Tuesday at 10 works for the demo.', 9: 'STOP', 15: '' },
  },
]

/** The stage that is this far along, in whatever pipeline there is. */
export function stageAt({ stages }: PipelineView, at: number, status?: 'won' | 'lost') {
  const ends = { won: stages.find(s => s.probability === 100), lost: stages.findLast(s => s.probability === 0 && s.position > 0) }
  const open = stages.filter(s => s !== ends.won && s !== ends.lost)
  return (status && ends[status]) ?? open[Math.min(open.length - 1, Math.floor(at * open.length))]
}
const html = (text: string) => text.split('\n\n').map(p => `<p>${p}</p>`).join('')
/** Lists of people that were already emailed, with everyone in them and what they answered. All of it is made up and nothing of it can be sent. */
export function addSampleAutomations(now = Date.now()): string[] {
  const { timezone, ownerName } = getAccount(), today = new TZDate(now, timezone), companyIds: string[] = [], ids: string[] = []
  let seed = 11
  const roll = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 }
  /** That many working days after a day in the past, at a time during office hours. */
  const workday = (from: number, plus: number) => { let day = new TZDate(from, timezone); for (let left = plus; left > 0 || day.getDay() % 6 === 0;) { day = new TZDate(day.getFullYear(), day.getMonth(), day.getDate() + 1, 12, timezone); if (day.getDay() % 6) left-- } return day }
  const clock = (day: TZDate, share: number) => new TZDate(day.getFullYear(), day.getMonth(), day.getDate(), 9, 5 + Math.round(share * 440), Math.round(roll() * 59), timezone).getTime()
  const from = `${ownerName.split(' ')[0].toLowerCase() || 'you'}@`

  MADE.forEach((made, at) => {
    const letters = fromEmails(made.emails.map(([waitDays, ...wordings]) => ({ waitDays, wordings: wordings.map(([subject, text]) => ({ subject, html: html(text) })) }))), graph: WorkflowGraph = { triggers: [], steps: made.around?.(letters) ?? letters }
    const begin = new TZDate(today.getFullYear(), today.getMonth(), today.getDate() - made.daysAgo, 12, timezone).getTime(), stopAt = made.ran == null ? now - DAY : Math.min(now - HOUR, clock(workday(begin, made.ran), 1))
    const settings = { allowReentry: false, stopOnResponse: true, email: { ...DEFAULT_EMAIL, trackOpens: true, trackClicks: true, optOut: 'line' as const }, sending: { ...DEFAULT_SENDING, timezone, ...made.settings } }, launchedAt = clock(workday(begin, 0), 0)
    const w = db.insert(workflows).values({ name: made.name, draft: graph, settings, status: made.ran == null ? 'published' : 'paused', launchedAt, finishedAt: made.ran == null ? now - 3 * DAY : null, createdAt: begin - DAY }).returning().get()
    const version = db.insert(workflowVersions).values({ workflowId: w.id, version: 1, graph, settings, createdAt: launchedAt }).returning().get()
    db.update(workflows).set({ versionId: version.id }).where(eq(workflows.id, w.id)).run()
    ids.push(w.id)
    const emails = emailSteps(graph).map(e => e.step), first = wordingsOf(emails[0])
    const firms = made.firms.map((name, i) => db.insert(companies).values({ name, industry: made.industry, website: `https://${name.toLowerCase().replace(/[^a-z]/g, '')}.example.com`, createdAt: begin - DAY + i }).returning().get())
    companyIds.push(...firms.map(f => f.id))

    for (let i = 0; i < made.people; i++) {
      const firm = firms[i % firms.length], firstName = FIRST[(i * 7 + at * 13) % FIRST.length], lastName = LAST[(i * 5 + at * 3) % LAST.length], answer = made.answers.find(a => a[0] === i), [, onEmail = -1, days = 0, text = '', interest = null, more = {}] = answer ?? [], back = made.bounced.includes(i), said = made.texts?.[i]
      const email = `${firstName.toLowerCase()}.${lastName.toLowerCase()}@${firm.name.toLowerCase().replace(/[^a-z]/g, '')}.example.com`, wantsMore = !!said && said !== 'STOP'
      const person = db.insert(contacts).values({ firstName, lastName, email, ...(made.texts && { phone: `+1628555${String(100 + i).padStart(4, '0')}` }), companyId: firm.id, jobTitle: made.titles[i % made.titles.length], type: wantsMore || (answer && !more.auto && !more.stop) ? 'lead' : 'cold', source: 'Automation', sample: true, createdAt: begin - DAY + i, custom: { industry: made.industry }, dnd: more.stop ? { email: true } : {} }).returning().get()
      const conversation = ensureConversation(person.id), box = `sample-${(i % 2) + 1}`, fill = (s: string) => s.replace(/\{\{contact\.first_name[^}]*\}\}/g, firstName).replaceAll('{{contact.company_name}}', firm.name)
      const runId = crypto.randomUUID(), thread = `sample-${person.id}`, logs: (typeof workflowLogs.$inferInsert)[] = [], deals: { at: number; value: number; won: boolean }[] = []
      let when = clock(workday(begin, Math.floor(i / made.perDay)), (i % made.perDay) / made.perDay), firstEmail = 0, lastEmail = 0, opens = false, repliedAt: number | null = null, answeredAt: number | null = null, label: Interest | null = null, labelAt = 0, meetAt = 0, lastAt = 0
      let over: { outcome: 'replied' | 'bounced' | 'unsubscribed' | 'stopped'; reason: string } | null = null, waits: { stepId: string; resumeAt: number } | null = null
      const say = (m: Partial<typeof messages.$inferInsert> & Pick<typeof messages.$inferInsert, 'channel' | 'direction' | 'status' | 'createdAt'>) => db.insert(messages).values({ conversationId: conversation.id, contactId: person.id, source: m.direction === 'in' ? 'contact' as const : 'campaign' as const, provider: 'practice', providerId: `sample-${crypto.randomUUID()}`, simulated: true, ...m }).returning().get()
      const did = (step: WorkflowStep, detail: string, output?: Record<string, unknown>) => logs.push({ runId, workflowId: w.id, stepId: step.id, type: step.type, name: step.name || stepDef(step.type)!.label, status: 'done', detail, output, createdAt: when })
      const talk = (at: number, channel: 'email' | 'sms' | 'call', direction: 'in' | 'out', preview: string) => { lastAt = at; db.update(conversations).set({ lastPreview: preview.replace(/\s+/g, ' ').slice(0, 160), lastChannel: channel, lastDirection: direction, ...(direction === 'out' ? { lastOutboundAt: at } : {}) }).where(sql`${conversations.id} = ${conversation.id}`).run() }

      const send = (step: WorkflowStep) => {
        const n = emails.indexOf(step), wordings = wordingsOf(step), v = wordings[(i + n) % wordings.length], id = crypto.randomUUID(), body = fill(v.html), subject = n ? `Re: ${fill(first[i % first.length].subject)}` : fill(v.subject)
        const opened = !back && (onEmail === n || (wantsMore && !n) || roll() < made.opens) ? when + Math.round((0.2 + roll() * 20) * HOUR) : null, clicked = opened && roll() < made.clicks ? opened + 2 * MINUTE : null, answered = answer && onEmail === n ? Math.min(now - HOUR, more.auto ? when + 7 * MINUTE : days < 0.3 ? when + 40 * MINUTE : clock(workday(startOf(when) + Math.floor(days) * DAY, 1), roll())) : null
        say({ id, channel: 'email', direction: 'out', status: back ? 'failed' : 'sent', error: back ? 'This email bounced. That email address does not exist.' : null, providerId: `sample-${id}`, threadId: thread, subject, body: toPlain(body), html: body, fromAddress: `${from}${box}.example.com`, toAddress: email, mailboxId: box, runId, workflowId: w.id, stepId: step.id, createdAt: when })
        const reads = opened && opened < now ? opened : null, clicks = clicked && clicked < now ? clicked : null
        db.insert(emailSends).values({ messageId: id, token: randomBytes(12).toString('base64url'), contactId: person.id, workflowId: w.id, runId, stepId: step.id, variantId: v.id, mailboxId: box, sentAt: when, paced: true, tracksOpens: true, tracksClicks: true, openedAt: reads, clickedAt: clicks, bouncedAt: back ? when + MINUTE : null, repliedAt: answered && !more.auto ? answered : null, autoRepliedAt: answered && more.auto ? answered : null, unsubscribedAt: answered && more.stop ? answered : null, positive: !!answered && !!interest && POSITIVE.includes(interest) }).run()
        const happened = [reads && { type: 'open' as const, at: reads }, reads && roll() < 0.3 && { type: 'open' as const, at: Math.min(now, reads + 3 * HOUR) }, clicks && { type: 'click' as const, at: clicks, url: 'https://example.com/tour' }, back && { type: 'bounce' as const, at: when + MINUTE, detail: 'That email address does not exist.' }, answered && more.stop && { type: 'unsubscribe' as const, at: answered, detail: 'Asked for it in a reply' }].filter(e => !!e)
        if (happened.length) db.insert(emailEvents).values(happened.map(e => ({ messageId: id, ref: `sample:${crypto.randomUUID()}`, ...e }))).run()
        // On the timeline too, like every email that really goes out. Reports tell automatic ones from answers by it.
        if (!back) db.insert(activities).values({ type: 'email_sent', title: `Email sent: ${subject}`, contactId: person.id, actor: 'campaign', meta: { messageId: id }, createdAt: when }).run()
        firstEmail ||= when; lastEmail = when
        if (!n) opens = !!reads
        did(step, `Sent email: ${subject}`)
        talk(when, 'email', 'out', `${subject}: ${toPlain(body)}`)
        if (answered) {
          const reply = say({ channel: 'email', direction: 'in', status: 'received', providerId: `sample-r-${id}`, threadId: thread, subject: more.auto ? `Automatic reply: ${subject}` : `Re: ${subject.replace(/^Re: /, '')}`, body: text, fromAddress: email, toAddress: `${from}${box}.example.com`, mailboxId: box, createdAt: answered })
          db.insert(emailEvents).values({ messageId: id, type: more.auto ? 'auto_reply' : 'reply', at: answered, ref: `message:${reply.id}` }).run()
          label = interest; labelAt = answered
          talk(answered, 'email', 'in', `${reply.subject}: ${text}`)
          db.update(conversations).set({ lastMessageAt: answered, ...(more.auto ? {} : { lastInboundAt: answered, status: interest === 'not_interested' || interest === 'wrong_person' || interest === 'later' ? 'closed' as const : 'open' as const }) }).where(sql`${conversations.id} = ${conversation.id}`).run()
          if (!more.auto) {
            repliedAt = answered; answeredAt ??= answered
            over = more.stop ? { outcome: 'unsubscribed', reason: 'Asked not to get emails' } : { outcome: 'replied', reason: 'They replied' }
            if (more.deal) deals.push({ at: answered + HOUR, value: more.deal, won: !!more.won })
            if (interest === 'meeting') meetAt = answered + HOUR
          }
        }
        if (back) over = { outcome: 'bounced', reason: 'That email address does not exist.' }
      }
      const addTask = (step: WorkflowStep) => {
        const { type, priority, due } = step.config, title = fill(step.config.title), call = type === 'call', calledAt = when + Math.round((0.5 + roll() * 2) * HOUR), answers = wantsMore || roll() < 0.4, left = !wantsMore && (roll() < 0.3 || calledAt > now - HOUR)
        db.insert(tasks).values({ title, type, priority, dueAt: when + due.amount * DAY, completedAt: left ? null : calledAt + 10 * MINUTE, contactId: person.id, source: 'workflow', workflowId: w.id, stepId: step.id, createdAt: when, updatedAt: when }).run()
        did(step, `Added the task "${title}"`)
        if (!call || left) return
        const m = say({ channel: 'call', direction: 'out', status: 'sent', source: 'me', body: answers ? 'Outgoing call' : 'No answer', createdAt: calledAt })
        db.insert(calls).values({ messageId: m.id, contactId: person.id, direction: 'out', status: answers ? 'completed' : 'no_answer', startedAt: calledAt, durationSec: answers ? 60 + Math.round(roll() * 400) : 0 }).run()
        talk(calledAt, 'call', 'out', m.body)
        if (!answers) return
        answeredAt ??= calledAt; label = wantsMore ? 'interested' : 'later'; labelAt = calledAt
        if (wantsMore) deals.push({ at: calledAt + 30 * MINUTE, value: 6200, won: true })
      }
      const sendText = (step: WorkflowStep) => {
        const body = fill(step.config.body), failed = said === ''
        say({ channel: 'sms', direction: 'out', status: failed ? 'failed' : roll() < 0.1 ? 'sent' : 'delivered', error: failed ? 'The text could not be delivered. The number may be a landline.' : null, body, toAddress: person.phone, runId, workflowId: w.id, stepId: step.id, createdAt: when })
        did(step, `Sent text: ${body}`)
        if (failed) return
        talk(when, 'sms', 'out', body)
        if (!said) return
        const at = when + 50 * MINUTE
        say({ channel: 'sms', direction: 'in', status: 'received', body: said, fromAddress: person.phone, createdAt: at })
        talk(at, 'sms', 'in', said)
        if (!wantsMore) { db.update(contacts).set({ dnd: { sms: true } }).where(eq(contacts.id, person.id)).run(); over = { outcome: 'stopped', reason: 'Asked not to get texts' }; return }
        db.update(conversations).set({ lastMessageAt: at, lastInboundAt: at }).where(sql`${conversations.id} = ${conversation.id}`).run()
        answeredAt ??= at; repliedAt = at; label = 'meeting'; labelAt = at; meetAt = at + HOUR; over = { outcome: 'replied', reason: 'They replied' }
      }
      const walk = (list: WorkflowStep[]) => {
        for (const step of list) {
          if (over || waits) return
          if (step.type === 'send_email') send(step)
          else if (step.type === 'send_sms') sendText(step)
          else if (step.type === 'create_task') addTask(step)
          else if (step.type === 'if_else') { const path = step.branches![opens ? 0 : 1]; did(step, `Took "${path.name}"`, { path: path.id }); walk(path.steps) }
          else {
            const { amount } = step.config.duration, next = clock(workday(startOf(when) + (amount - 1) * DAY, 1), roll() * 0.9)
            if (next > stopAt) waits = { stepId: step.id, resumeAt: next }
            else { when = next; did(step, `Waited ${amount} days`) }
          }
        }
      }
      const started = when <= stopAt, begun = when
      if (started) {
        walk(graph.steps)
        const end = over as { outcome: 'replied' | 'bounced' | 'unsubscribed' | 'stopped'; reason: string } | null
        db.insert(workflowRuns).values({
          id: runId, workflowId: w.id, versionId: version.id, contactId: person.id, trigger: { type: 'manual', label: 'Added from leads.csv' }, depth: 1, createdAt: begun, outcome: end?.outcome, reason: end?.reason,
          // Whoever is in the middle stands at the wait before their next step.
          ...(waits ? { status: 'waiting' as const, waitFor: { type: 'time' as const }, ...waits as { stepId: string; resumeAt: number } } : { status: end ? 'removed' as const : 'completed' as const, finishedAt: Math.max(when, lastAt) }),
        }).run()
        db.insert(workflowLogs).values(logs).run()
      }
      db.insert(workflowPeople).values({
        workflowId: w.id, contactId: person.id, runId: started ? runId : null, source: 'leads.csv', startedAt: started ? begun : null, mailboxId: started ? box : null, mailboxAt: firstEmail || null, firstEmailAt: firstEmail || null, lastEmailAt: lastEmail || null,
        firstAnswerAt: answeredAt, lastAnswerAt: repliedAt ?? answeredAt, interest: label, interestAt: label ? labelAt : null, createdAt: begin - DAY + i,
      }).run()
      for (const d of deals) {
        const board = listPipelines()[0], stage = stageAt(board, 0.6, d.won ? 'won' : undefined)
        const deal = createOpportunity({ name: firm.name, contactId: person.id, companyId: firm.id, pipelineId: board.id, stageId: stage.id, valueCents: d.value * 100, source: `Automation: ${made.name}` })
        if (d.won) updateOpportunity(deal.id, { status: 'won' })
        db.update(opportunities).set({ createdAt: d.at, stageChangedAt: d.at, closedAt: d.won ? Math.min(now - HOUR, d.at + 9 * DAY) : null }).where(sql`${opportunities.id} = ${deal.id}`).run()
      }
      const calendar = meetAt ? listCalendars()[0] : undefined
      if (calendar) { const startAt = clock(workday(startOf(meetAt), 2), 0.8); db.insert(appointments).values({ calendarId: calendar.id, contactId: person.id, title: `${calendar.name} with ${firstName} ${lastName}`, startAt, endAt: startAt + calendar.durationMin * MINUTE, status: startAt < now ? 'showed' : 'confirmed', createdAt: Math.min(now, meetAt) }).run() }
      if (more.stop) db.insert(blocklist).values({ value: email, reason: 'unsubscribed', createdAt: repliedAt ?? now }).onConflictDoNothing().run()
      if (back) db.insert(blocklist).values({ value: email, reason: 'bounced', createdAt: lastEmail }).onConflictDoNothing().run()
      db.update(contacts).set({ lastActivityAt: repliedAt ?? (lastAt || begin) }).where(sql`${contacts.id} = ${person.id}`).run()
    }
  })
  setSetting('sample_automations', ids)
  return companyIds
  function startOf(ms: number) { const d = new TZDate(ms, timezone); return new TZDate(d.getFullYear(), d.getMonth(), d.getDate(), 12, timezone).getTime() }
}
/** Call after the made-up people are gone. An automation that has real people in it by now stays, without the numbers that were made up. */
export function removeSampleAutomations() {
  const ids = getSetting<string[]>('sample_automations') ?? []
  const made = db.select({ id: emailSends.messageId }).from(emailSends).where(like(emailSends.mailboxId, 'sample-%'))
  db.delete(emailEvents).where(inArray(emailEvents.messageId, made)).run()
  db.delete(emailSends).where(like(emailSends.mailboxId, 'sample-%')).run()
  db.delete(blocklist).where(like(blocklist.value, '%.example.com')).run()
  if (ids.length) db.delete(workflows).where(sql`${inArray(workflows.id, ids)} and not exists (select 1 from workflow_people p where p.workflow_id = ${workflows.id})`).run()
  removeSetting('sample_automations')
}
