import { and, count, eq, gte, inArray, isNull, or } from 'drizzle-orm'
import { z } from 'zod'
import { FIRST_ID, type Give } from '../../shared/team.ts'
import { activities, db } from '../db/index.ts'
import { currentActor } from '../lib/bus.ts'
import { AppError } from '../lib/errors.ts'
import { formatPhone } from '../lib/phone.ts'
import { assign, follow, unfollow } from '../services/assign.ts'
import { getAppointment, listAppointments } from '../services/calendars.ts'
import { getCompany } from '../services/companies.ts'
import { findContact, getContact, listContacts } from '../services/contacts.ts'
import { listConversations } from '../services/conversations.ts'
import { acting, alone, firstPerson, isHere, lite, nameOf, team, type Person } from '../services/members.ts'
import { EVENTS } from '../services/metric-sources.ts'
import { getOpportunity, listOpportunities } from '../services/opportunities.ts'
import { getTask, listTasks } from '../services/tasks.ts'
import { contactLink, money } from './context.ts'
import { contactId, id, lines, own, who } from './registry.ts'
import { people } from './tools-setup.ts'
import { dealLine, taskLine, visitLine } from './tools.ts'
import { inline, when } from './voice.ts'

const available = () => !alone()
/** Claude knows the name and not the id. Either works, also a first name that only one of them has. */
function person(value: string): Person {
  if (/^me$/i.test(value.trim())) return acting() ?? firstPerson()
  const all = team().filter(isHere), is = (name: string) => name.trim().toLowerCase() === value.trim().toLowerCase()
  const found = all.find(p => p.id === value) ?? all.find(p => is(p.name)), first = all.filter(p => is(p.name.split(' ')[0]))
  if (found) return found
  if (first.length === 1) return first[0]
  throw new AppError(`${first.length ? `${first.length} teammates are called ${value}` : `Nobody in the team is called "${value}"`}. There is: ${all.map(p => p.name).join(', ')}`, { status: 404, code: 'not_found' })
}
const facts = (p: Person) => [p.title && inline(p.title), p.role !== 'member' && p.role, p.status === 'invited' && 'has not joined yet', p.status === 'paused' && 'paused', lite(p).away && (p.awayUntil && p.awayUntil > Date.now() ? `away until ${when(p.awayUntil)}` : 'away today')].filter(Boolean).join(', ')
/** `none`: what belongs to nobody. */
const held = (of: string) => ({ contacts: listContacts({ who: of, limit: 20 }), deals: listOpportunities({ who: of, status: 'open' }), tasks: listTasks({ who: of, done: false }), visits: listAppointments({ who: of, upcoming: true }) })
const said = (h: ReturnType<typeof held>) => `${h.contacts.total} contacts, ${h.deals.length} open opportunities worth ${money(h.deals.reduce((n, d) => n + d.valueCents, 0))}, ${h.tasks.length} open tasks, ${h.visits.length} coming appointments`

own({
  name: 'list_team', label: 'Look at the team', group: 'Look up', risk: 'read', available, description: 'Who works here and how much each of them has. With a person: what they have in detail, who waits for an answer from them, and what they did in the last 7 days. For questions about teammates, workload and who has whom.',
  input: z.object({ person: z.string().min(1).max(200).optional().describe('Name or id of a teammate') }), title: a => (a.person ? `See what ${person(a.person).name} has` : 'Look at the team'),
  run: a => {
    // Somebody who only sees part of it would be told that a colleague has nothing.
    const { eyes } = currentActor(), part = !!eyes && eyes.sees !== 'all', PART = 'Only what this person may see is in here. What the others have beyond that is not known.'
    if (!a.person) return `${lines(team().filter(p => p.status !== 'left' && p.status !== 'leaving').map(p => `${inline(p.name)} (id ${p.id})${facts(p) && `, ${facts(p)}`}${part && p.id !== eyes.id ? '' : `: ${said(held(p.id))}`}`))}${part && eyes.sees === 'own' ? '' : `\n- Unassigned: ${said(held('none'))}`}${part ? `\n${PART}` : ''}`
    const p = person(a.person), has = held(p.id), since = Date.now() - 7 * 86_400_000
    // Not what an automation did because of them. Lines from before there was a team are the first person's.
    const theirs = p.id === FIRST_ID ? or(eq(activities.memberId, p.id), and(isNull(activities.memberId), eq(activities.actor, 'me'))) : eq(activities.memberId, p.id)
    const did = db.select({ type: activities.type, n: count() }).from(activities).where(and(theirs, inArray(activities.actor, ['me', 'agent']), gte(activities.createdAt, since))).groupBy(activities.type).all().sort((x, y) => y.n - x.n)
    return [
      `${inline(p.name)} (id ${p.id})${facts(p) && `, ${facts(p)}`}. ${[p.email, formatPhone(p.phone)].filter(Boolean).join(', ')}`, part && p.id !== eyes.id && PART, said(has),
      `Waiting for an answer:\n${lines(listConversations({ view: 'needs_reply', who: p.id, limit: 200 }).map(c => `${contactLink(c.contact)} since ${when(c.lastInboundAt)}: "${inline(c.lastPreview, 140)}"`), 'Nobody.', 15)}`,
      `Open tasks:\n${lines(has.tasks.map(taskLine), 'None.', 20)}`, `Coming appointments:\n${lines(has.visits.map(visitLine), 'None.', 15)}`, `Open opportunities:\n${lines(has.deals.sort((x, y) => y.valueCents - x.valueCents).map(dealLine), 'None.', 20)}`,
      `Contacts:\n${lines(has.contacts.rows.map(c => `${contactLink(c)} ${c.type}${c.lastActivityAt ? `, last active ${when(c.lastActivityAt)}` : ''}`), 'None.', 20)}`,
      `Done in the last 7 days: ${did.map(d => `${(EVENTS[d.type] ?? d.type.replaceAll('_', ' ')).toLowerCase()} ${d.n} times`).join(', ') || 'nothing that is written down'}.`,
    ].filter(Boolean).join('\n\n')
  },
})

/** As in the bar for many: past this many a mistake is a lot of work to put right. */
const MANY = 25
const KINDS = ['contacts', 'companies', 'opportunities', 'tasks', 'appointments'] as const
const ONE: Record<(typeof KINDS)[number], (id: string) => string> = { contacts: i => findContact(i)?.name ?? 'a contact', companies: i => getCompany(i).name, opportunities: i => `"${getOpportunity(i).name}"`, tasks: i => `"${getTask(i).title}"`, appointments: i => `"${getAppointment(i).title}"` }
type What = { what: (typeof KINDS)[number]; ids?: string[]; list?: string; filters?: Parameters<typeof people>[0]['filters'] }
/** Contacts can also be named by a list or a filter. That only ever finds the ones they see. */
function things({ what, ids, list, filters }: What): string[] {
  const all = what === 'contacts' ? people({ contactIds: ids, list, filters }) : [...new Set(ids)]
  if (!all.length) throw new AppError(what === 'contacts' ? 'Nobody fits that' : 'Say which ones, by id')
  return all
}
own({
  name: 'assign', label: 'Assign', group: 'Contacts', risk: 'write', description: 'Changes whom contacts, companies, opportunities, tasks or appointments are assigned to. One person gets all of it, several take turns, nobody means unassigned. Contacts also by a saved list or filters.',
  input: z.object({ what: z.enum(KINDS), ids: z.array(id).max(2000).optional(), list: who.list, filters: who.filters, to: z.array(z.string().min(1).max(200)).max(100).describe('Names or ids of teammates, or "me". Empty for nobody'), also: z.boolean().optional().describe('Of contacts: their open opportunities and tasks that had the same person too') }),
  careful: a => things(a).length > MANY,
  title: a => { const all = things(a), what = all.length === 1 ? ONE[a.what](all[0]) : `${all.length.toLocaleString('en-US')} ${a.what}`, to = a.to.map(n => person(n).name || 'you'); return to.length > 1 ? `Share ${what} out between ${new Intl.ListFormat('en').format(to)}` : to.length ? `Give ${what} to ${to[0]}` : `Take ${what} away from whoever has ${all.length === 1 ? 'it' : 'them'}` },
  run: a => {
    const to = [...new Set(a.to.map(n => person(n).id))], give: Give = !to.length ? { kind: 'nobody' } : to.length === 1 ? { kind: 'member', id: to[0] } : { kind: 'shared', people: to.map(id => ({ id, share: 1 })), skipAway: true }
    const { given } = assign({ what: a.what, ids: things(a), to: give, also: a.also }), got = Object.entries(given).filter(([, n]) => n).map(([p, n]) => `${nameOf(p) || 'You'} got ${n}`)
    return to.length ? `Done. ${got.join(', ') || 'Nothing changed'}` : 'Done. They belong to nobody now'
  },
})
own({
  name: 'follow_contact', label: 'Make a teammate follow a contact', group: 'Contacts', risk: 'write', available, description: 'Lets a teammate see a contact and hear of it without giving it to them, or ends that.',
  input: z.object({ contactId, person: z.string().min(1).max(200).describe('Name or id of a teammate, or "me"'), stop: z.boolean().optional() }),
  title: a => `${a.stop ? 'Stop' : 'Make'} ${person(a.person).name || 'you'} ${a.stop ? 'from following' : 'follow'} ${getContact(a.contactId).name}`,
  run: a => { const p = person(a.person); if (a.stop) unfollow(a.contactId, p.id); else follow(a.contactId, [p.id]); return 'Done' },
})
