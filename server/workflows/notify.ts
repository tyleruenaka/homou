import { inArray } from 'drizzle-orm'
import { needText } from '../../shared/needs.ts'
import { FIRST_ID } from '../../shared/team.ts'
import { db, files } from '../db/index.ts'
import { asSeen } from '../lib/bus.ts'
import { AppError, needs, notFound } from '../lib/errors.ts'
import { normalizePhone } from '../lib/phone.ts'
import { notify } from '../services/activity.ts'
import { buildContext } from '../services/context.ts'
import { everybodyAt } from '../services/contacts.ts'
import { ensureConversation } from '../services/conversations.ts'
import { acting, alone, firstPerson, memberOf, who as whom } from '../services/members.ts'
import { htmlToText } from '../services/messages.ts'
import { blockedAs } from '../services/never-email.ts'
import { canMail, canText, sendMail, sendText } from '../services/notices.ts'
import { listOpportunities } from '../services/opportunities.ts'
import { locate } from './graph.ts'
import { isAddress } from './people.ts'
import { getWorkflow } from './runs.ts'
import { attached, idsOf, short, skip, text, type Plan, type Visit } from './steps.ts'
import { called, keepers, names, toldAbout } from './team.ts'
import { renderHtml } from './text.ts'

type Channel = 'email' | 'sms'
type Recipient = { id: string | null; name: string; address: string | null }
type Written = { subject: string | null; body: string; html: string | null; files: (typeof files.$inferSelect)[] }

const SAYS = { email: { does: 'email', did: 'Emailed', address: 'email address', need: 'email' }, sms: { does: 'text', did: 'Texted', address: 'phone number', need: 'texts' } } as const
const HOUR = 3_600_000, MOST_AN_HOUR = { email: 50, sms: 20 }
const sentTo = new Map<string, number[]>()
const list = (all: string[]) => new Intl.ListFormat('en').format(all)
const upper = (s: string) => s[0].toUpperCase() + s.slice(1)

function landing({ run, config }: Visit) {
  const { contactId } = run
  if (!contactId) return `/workflows/${run.workflowId}`
  const deal = config.page === 'opportunity' && (run.opportunityId ?? listOpportunities({ contactId, status: 'open' })[0]?.id)
  return deal ? `/opportunities?deal=${deal}` : config.page === 'conversation' ? `/conversations/${ensureConversation(contactId).id}` : `/contacts/${contactId}`
}
function meantBy(c: Visit, onlyFollowers = false) {
  const { meant, told } = onlyFollowers ? { meant: [], told: [] } : toldAbout(c.w, idsOf(c), c.config.to), followers = c.config.followers ? toldAbout(c.w, idsOf(c), { kind: 'followers' }).told : []
  return { meant, told: [...new Set([...told, ...followers])] }
}
const nobody = (meant: string[]) => (meant.length ? `. ${names(meant)} ${meant.length > 1 ? 'do' : 'does'} not see this contact` : '. Nobody it is for is here')

function inApp(c: Visit): Plan {
  const title = text(c, c.config.title), body = text(c, c.config.body), said = `${title}${body ? `. ${body}` : ''}`
  const { meant, told } = alone() ? { meant: [], told: [FIRST_ID] } : meantBy(c), who = alone() ? 'you' : told.length ? names(told) : 'the admins'
  return { would: `notify ${who}: ${said}`, act: () => {
    notify(title, { to: told.length ? told : { kind: 'admins' }, kind: 'automation', ...(!alone() && !c.config.mail && { mail: false }), about: c.run.contactId, body: body || undefined, link: landing(c) })
    return { detail: `Notified ${who}: ${title}${told.length ? '' : nobody(meant)}` }
  } }
}

const connected = (channel: Channel) => (channel === 'email' ? canMail() : canText())
const addressOf = (channel: Channel, id: string) => { const p = memberOf(id); return (channel === 'email' ? p?.email : p?.phone) || null }
const optedOut = (channel: Channel, address: string) => (channel === 'email' && !!blockedAs(address)) || everybodyAt(channel === 'email' ? { email: address } : { phone: address }).some(({ dnd }) => dnd.all || dnd[channel])
const bare = (address: string) => (/<([^<>]+)>/.exec(address)?.[1] ?? address).trim().toLowerCase()
const copies = (addresses = '') => addresses.split(',').map(a => a.trim()).filter(a => isAddress(bare(a)) && !optedOut('email', bare(a))).join(', ') || undefined
function recipients(c: Visit, channel: Channel): { people: Recipient[]; note: string } {
  const typed = String(c.config[channel === 'email' ? 'address' : 'phone'] ?? '').trim(), { custom } = c.config, { meant, told } = alone() ? { meant: [], told: custom ? [] : [FIRST_ID] } : meantBy(c, custom)
  const ids = told.length || custom ? told : whom({ kind: 'admins' }), people = ids.map((id): Recipient => ({ id, name: called(id), address: addressOf(channel, id) }))
  if (custom) people.unshift({ id: null, name: typed, address: channel === 'email' ? (isAddress(typed) ? typed : null) : normalizePhone(typed) })
  return { people, note: told.length || custom ? '' : nobody(meant) }
}
function refused(channel: Channel, { id, name, address }: Recipient): string | null {
  const says = SAYS[channel]
  if (!connected(channel)) return needText(says.need)
  if (id && memberOf(id)?.status !== 'active') return `${upper(name)} has not joined yet`
  if (!address) return id ? `${upper(name)} ${name === 'you' ? 'have' : 'has'} no ${says.address}` : `"${name}" is not ${channel === 'email' ? 'an email address' : 'a phone number'}`
  const lately = (sentTo.get(address) ?? []).filter(at => at > Date.now() - HOUR)
  if (lately.length >= MOST_AN_HOUR[channel]) return `${upper(name)} already got ${lately.length} of them in the last hour`
  sentTo.set(address, [...lately, Date.now()])
  return null
}
const deliver = (channel: Channel, toAddress: string, { subject, body, html, files }: Written, copies: { cc?: string; bcc?: string } = {}) => (channel === 'email' ? sendMail({ toAddress, subject, body, html, files, ...copies }) : sendText({ toAddress, body, files }))
function written({ config, ctx }: Pick<Visit, 'config' | 'ctx'>, channel: Channel, fileIds: string[] = []): Written {
  const html = channel === 'email' ? renderHtml(config.html, ctx) : null, rows = fileIds.length ? db.select().from(files).where(inArray(files.id, fileIds)).all() : []
  return { subject: channel === 'email' ? text({ ctx }, config.subject) : null, body: html === null ? text({ ctx }, config.message) : htmlToText(html), html, files: rows }
}

function outside(c: Visit, channel: Channel): Plan {
  const message = written(c, channel, attached(c)), title = short(message.subject ?? message.body), { people, note } = recipients(c, channel), { does, did } = SAYS[channel]
  if (!message.body && !message.files.length) return skip('there is no text in it')
  const cutOff = c.vars.started?.stepId === c.step.id ? 'The CRM closed while this was going out, so it may not have arrived' : null
  return { would: `${does} ${list(people.map(p => p.name))}: ${title}`, send: async () => {
    const reached = new Map<string, string>(), missed: { to: string[]; why: string }[] = [], cc = copies(c.config.cc), bcc = copies(c.config.bcc)
    for (const person of people) {
      const { id, name, address } = person
      if (address && reached.has(address)) continue
      const no = !id && !!address && optedOut(channel, address), why = no ? `${name} does not want to hear from you` : cutOff ?? refused(channel, person) ?? await deliver(channel, address!, message, reached.size ? {} : { cc, bcc }).then(() => null, err => { sentTo.set(address!, sentTo.get(address!)!.slice(0, -1)); return (err as Error).message })
      if (why) missed.push({ to: id ? [id] : no ? [] : keepers(c.w), why }); else reached.set(address!, name)
    }
    const whys = [...new Set(missed.map(m => m.why.replace(/\.$/, '')))].join('. '), inside = [...new Set(missed.flatMap(m => m.to))]
    if (inside.length) notify(title, { to: inside, kind: 'automation', mail: false, about: c.run.contactId, body: `${whys}.`, link: landing(c) })
    const instead = inside.length ? `${whys}, so it is under the bell instead` : whys
    return reached.size ? { detail: `${did} ${list([...reached.values()])}: ${title}${note}${instead && `. ${instead}`}` } : { status: 'skipped', detail: `Skipped: ${instead}` }
  } }
}

const channelOf = (config: Visit['config']): Channel | null => (config.type === 'email' || config.type === 'sms' ? config.type : null)
export const notifyStep = (c: Visit): Plan => { const channel = channelOf(c.config); return channel ? outside(c, channel) : inApp(c) }

export async function testNotification(workflowId: string, { stepId, contactId }: { stepId: string; contactId?: string }) {
  const step = locate(getWorkflow(workflowId).draft, stepId)?.step, channel = step?.type === 'notify_me' ? channelOf(step.config) : null
  if (!step || !channel) throw notFound('Notification')
  if (!connected(channel)) throw needs(SAYS[channel].need)
  const to = addressOf(channel, (acting() ?? firstPerson()).id)
  if (!to) throw needs(channel === 'email' ? 'your_email' : 'your_phone')
  const message = written({ config: step.config, ctx: asSeen(() => buildContext({ contactId })) }, channel, step.config.fileIds)
  if (!message.body && !message.files.length) throw new AppError('Write the message first')
  await deliver(channel, to, message).catch(err => { throw new AppError((err as Error).message, { status: 502, code: 'not_sent' }) })
  return { to }
}
