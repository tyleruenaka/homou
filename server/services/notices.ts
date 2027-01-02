import { TZDate } from '@date-fns/tz'
import { format } from 'date-fns'
import { and, desc, eq, gt, inArray, isNull, like, lte, or, sql } from 'drizzle-orm'
import { sayAnswer } from '../../shared/form-kit/rules.ts'
import { formatValue, type Dashboard, type DataColumn, type WidgetData } from '../../shared/metrics.ts'
import { FIRST_ID, type NoticeKind, type NoticeWay } from '../../shared/team.ts'
import { contacts, conversations, db, formAnswers, forms, notifications, sessions } from '../db/index.ts'
import { teamAddress } from '../lib/address.ts'
import { changed, runAs, tabsOpen } from '../lib/bus.ts'
import { startOf } from '../lib/day.ts'
import { getAccount, getPref, getSetting, setSetting } from '../lib/settings.ts'
import { cannotSend } from '../providers/email-adapter.ts'
import { goesLater } from '../providers/google.ts'
import { everyday, mailSender, myNumbers, smsProvider } from '../providers/index.ts'
import { notify } from './activity.ts'
import type { Outgoing } from './email-dress.ts'
import { listAppointments } from './calendars.ts'
import { dashboardData, dataText, listDashboards } from './dashboards.ts'
import { alone, can, eyesOf, firstPerson, hoursOn, isAway, team, wants, type Person } from './members.ts'
import { listTasks } from './tasks.ts'

/**
 * News for teammates who are not in the CRM right now. What stands in the bell (activity.ts) also goes to them by email, and by text for whoever switched that on.
 * Everything a person missed is one email. It goes out from the main mailbox and belongs to no contact, so like a test email it does not go through sendMessage.
 */
type News = typeof notifications.$inferSelect
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
/** Whoever has the CRM open sees the bell, so they are only written to when it stays unread for this long. Nobody gets more than one email in that time. */
const PATIENCE = 5 * MIN
const mailed = new Map<string, number>()
const SHARED: NoticeKind[] = ['message', 'call', 'form'], WAYS: NoticeWay[] = ['crm', 'computer', 'email', 'text']

/** Whether they are looking at the CRM. The first person does not sign in at their own computer, so there it is any open tab. */
function isLooking(p: Person, now: number) {
  if (p.id === FIRST_ID && tabsOpen()) return true
  const last = db.select({ at: sessions.seenAt }).from(sessions).where(eq(sessions.memberId, p.id)).orderBy(desc(sessions.seenAt)).limit(1).get()
  return !!last && last.at > now - 2 * MIN
}
/** A message of somebody who is nobody's is in every bell until one of them answers. As an email to all of them it would only be noise. */
function forEverybody(n: News) {
  if (!SHARED.includes(n.kind ?? 'trouble') || !n.link) return false
  const talk = /^\/conversations\/([\w-]+)$/.exec(n.link)?.[1]
  if (talk && db.select({ who: contacts.assignedId }).from(conversations).innerJoin(contacts, eq(contacts.id, conversations.contactId)).where(eq(conversations.id, talk)).get()?.who) return false
  return db.select({ who: notifications.memberId }).from(notifications).where(and(eq(notifications.link, n.link), eq(notifications.kind, n.kind!), gt(notifications.createdAt, n.createdAt - MIN), lte(notifications.createdAt, n.createdAt + MIN))).all().some(o => o.who !== n.memberId)
}
/** Whoever wants nothing of a kind under the bell gets it there as read from the start, and may still want it by email. */
const unread = () => or(isNull(notifications.readAt), lte(notifications.readAt, notifications.createdAt))
const mark = (rows: News[], mail: News['mail']) => { db.update(notifications).set({ mail }).where(inArray(notifications.id, rows.map(n => n.id))).run() }
const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const more = (n: number) => (n > 1 ? `, and ${n - 1} more` : '')
/** Names and words from outside are in here, so all of it is text. The way in is only there when the CRM can be opened from somewhere else. */
export function mailOf(rows: Pick<News, 'title' | 'body' | 'link'>[], where = 'Settings, Notifications') {
  const home = teamAddress(), at = (n: Pick<News, 'link'>) => (home && n.link?.startsWith('/') ? `${home}${n.link}` : null), lines = (n: Pick<News, 'body'>) => n.body?.split(LINE) ?? []
  return {
    subject: `${rows[0].title}${more(rows.length)}`.replace(/\s+/g, ' ').slice(0, 200),
    body: rows.map(n => [n.title, ...lines(n), at(n)].filter(Boolean).join('\n')).join('\n\n'),
    html: rows.map(n => `<p>${at(n) ? `<a href="${escape(at(n)!)}">${escape(n.title)}</a>` : `<b>${escape(n.title)}</b>`}${lines(n).map(l => `<br>${escape(l)}`).join('')}</p>`).join('') + `<p style="color:#6b7280;font-size:12px">From ${escape(getAccount().businessName || 'your CRM')}. What you get by email is up to you: ${escape(where)}.</p>`,
  }
}
/** Between the parts of a summary. */
const LINE = ' · '

/** What goes out has no contact and no conversation. */
const blank = (now: number) => ({
  id: crypto.randomUUID(), conversationId: '', contactId: '', direction: 'out' as const, status: 'sending' as const, cc: null, bcc: null, providerId: null, rfcMessageId: null, error: null, source: 'me' as const, runId: null, workflowId: null, stepId: null,
  memberId: null, mentionIds: null, tokenId: null, offer: false, simulated: false, scheduledAt: null, createdAt: now, call: null, files: [],
})
const bellOf = ({ id }: Person) => id === FIRST_ID ? or(isNull(notifications.memberId), eq(notifications.memberId, id)) : eq(notifications.memberId, id)
type Mail = Pick<Outgoing, 'toAddress' | 'subject' | 'body' | 'html'> & Partial<Pick<Outgoing, 'cc' | 'bcc' | 'files'>>
export async function sendMail(mail: Mail, now = Date.now()) {
  const box = everyday(), from = mailSender(box)
  await from.send({ ...blank(now), channel: 'email', fromAddress: null, threadId: '', provider: from.name, mailboxId: box === 'main' ? null : box, headers: { 'Auto-Submitted': 'auto-generated' }, ...mail })
}
export const canMail = () => mailSender(everyday()).connected() && !cannotSend(everyday())
const textsFrom = () => myNumbers().find(n => n.sms)?.number
export const canText = () => !!textsFrom()
export const sendText = (text: Pick<Outgoing, 'toAddress' | 'body'> & Partial<Pick<Outgoing, 'files'>>, now = Date.now()) => smsProvider({ sample: false }).send({ ...blank(now), channel: 'sms', subject: null, html: null, fromAddress: textsFrom()!, threadId: null, provider: 'twilio', mailboxId: null, ...text })
async function byEmail(p: Person, now: number) {
  const due = db.select().from(notifications).where(and(bellOf(p), eq(notifications.mail, 'due'), unread(), gt(notifications.createdAt, now - DAY))).orderBy(notifications.createdAt).all(), noise = due.filter(forEverybody), rows = due.filter(n => !noise.includes(n))
  if (noise.length) mark(noise, null)
  if (!rows.length || !p.email || !canMail() || now - (mailed.get(p.id) ?? 0) < PATIENCE || (now - rows[0].createdAt < PATIENCE && isLooking(p, now))) return
  // Written down before it leaves. After a crash one is missing, and none comes twice.
  mark(rows, 'sent')
  mailed.set(p.id, now)
  const { subject, body, html } = mailOf(rows)
  try { await sendMail({ subject, body, html, toAddress: p.email }, now) } catch (err) {
    // Without a connection it never left, so it goes with the next one.
    mark(rows, goesLater((err as Error).message) ? 'due' : 'failed')
  }
}

const ALL_FORMS = '/forms', ANSWERS = 'answers_to_mail', waiting = () => getSetting<string[]>(ANSWERS) ?? []
export const mailsAnswers = (on: boolean | undefined) => on ?? mailSender(everyday()).connected()
export function mailAnswer(id: string, link: string) {
  setSetting(ANSWERS, [...waiting(), id].slice(-100))
  db.update(notifications).set({ mail: null }).where(and(inArray(notifications.link, [link, ALL_FORMS]), bellOf(firstPerson()), eq(notifications.mail, 'due'))).run()
}
async function mailAnswers(now: number) {
  const ids = waiting(), { email } = firstPerson()
  if (!ids.length || !email || !canMail()) return
  setSetting(ANSWERS, [])
  const rows = db.select({ id: formAnswers.id, formId: forms.id, form: forms.name, answers: formAnswers.answers, result: formAnswers.result, score: formAnswers.score }).from(formAnswers).innerJoin(forms, eq(forms.id, formAnswers.formId)).where(inArray(formAnswers.id, ids)).orderBy(formAnswers.createdAt).all()
  if (!rows.length) return
  const { subject, body, html } = mailOf(rows.map(r => {
    const said = (...types: string[]) => r.answers.filter(a => types.includes(a.type)).map(sayAnswer).join(' ')
    return { title: `${said('name', 'first_name', 'last_name') || said('email') || said('phone') || 'Somebody'} filled in "${r.form}"`, body: [...r.answers.map(a => `${a.label.replace(/[:?]+$/, '')}: ${sayAnswer(a) || 'left empty'}`), r.result && `Result: ${r.result}`, r.score !== null && `Points: ${r.score}`].filter(Boolean).join(LINE), link: `/forms/${r.formId}?tab=answers&answer=${r.id}` }
  }), 'Forms, the settings of the form')
  try { await sendMail({ subject, body, html, toAddress: email }, now) } catch (err) {
    if (goesLater((err as Error).message)) setSetting(ANSWERS, [...ids, ...waiting()])
    else console.error('[answers by email]', (err as Error).message)
  }
}
/** Up to when somebody was texted. After a restart one may be missing, and none comes twice. */
let texted: number | null = null
/** To their own phone, only for what they switched on. Twilio charges for it. */
async function byText(p: Person, since: number, now: number) {
  const rows = db.select().from(notifications).where(and(bellOf(p), unread(), gt(notifications.createdAt, since), lte(notifications.createdAt, now))).orderBy(notifications.createdAt).all().filter(n => wants(p, n.kind ?? 'trouble', 'text') && !forEverybody(n))
  if (!rows.length || !canText() || !p.phone) return
  await sendText({ body: `${rows[0].title}${more(rows.length)}`, toAddress: p.phone }, now)
}

const TOLD = 'summaries_told', LATEST = 4 * HOUR
const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
/** When their day begins, on the days they work. Null: today they do not. */
function begins(p: Person, now: number): string | null {
  if (isAway(p, now)) return null
  const hours = hoursOn(p, now)
  return hours ? hours[0]?.start ?? null : '08:00'
}
/** Once a day, when they begin: what is due and whom they meet. With neither, nothing. */
function tellAboutToday(p: Person, now: number) {
  if (!WAYS.some(way => wants(p, 'summary', way))) return
  const timezone = p.timezone ?? getAccount().timezone, local = new TZDate(now, timezone), day = format(local, 'yyyy-MM-dd'), told = getSetting<Record<string, string>>(TOLD) ?? {}, start = begins(p, now)
  if (told[p.id] === day || !start || format(local, 'HH:mm') < start) return
  setSetting(TOLD, { ...told, [p.id]: day })
  const [h, m] = start.split(':').map(Number), first = startOf(day, timezone)
  // The computer was asleep all morning. By now they know.
  if (now - (first + h * HOUR + m * MIN) > LATEST) return
  const end = first + DAY, due = listTasks({ done: false, who: alone() ? undefined : p.id }).filter(t => t.dueAt != null && t.dueAt < end), late = due.filter(t => t.dueAt! < first).length
  const meets = listAppointments({ from: now, to: end }).filter(a => (a.assignedId ?? FIRST_ID) === p.id || a.withIds.includes(p.id)).filter(a => a.contactId && a.status !== 'cancelled' && a.status !== 'invalid')
  if (!due.length && !meets.length) return
  const body = [...meets.map(a => `${format(new TZDate(a.startAt, timezone), 'h:mm a')} ${a.title}${a.contactName && !a.title.includes(a.contactName) ? `, ${a.contactName}` : ''}`), ...due.slice(0, 10).map(t => `${t.title}${t.dueAt! < first ? ' (late)' : ''}`), due.length > 10 && `${due.length - 10} more tasks`]
  notify(`Today: ${[meets.length && many(meets.length, 'meeting'), due.length && `${many(due.length, 'task')}${late ? `, ${late} late` : ''}`].filter(Boolean).join(' and ')}`, { to: [p.id], kind: 'summary', link: '/', body: body.filter(Boolean).join(LINE) })
}

/**
 * Once a teammate has answered, or taken somebody who was nobody's, the others need not look any more: the line about it leaves their bells. Whoever did it keeps theirs.
 * A message to somebody's own number from a colleague's contact stays with both until one of them answers.
 */
function clearAnswered() {
  const talk = sql`(select c.contact_id from conversations c where c.id = substr(${notifications.link}, 16))`
  const gone = db.delete(notifications).where(and(inArray(notifications.kind, ['message', 'call']), isNull(notifications.readAt), like(notifications.link, '/conversations/%'), or(
    sql`exists (select 1 from messages m where m.conversation_id = substr(${notifications.link}, 16) and m.direction = 'out' and m.source in ('me', 'sync') and m.status not in ('failed', 'scheduled') and m.created_at > ${notifications.createdAt} and coalesce(m.member_id, ${FIRST_ID}) <> ${notifications.memberId})`,
    sql`exists (select 1 from assign_log l, json_each(l.items, '$.contacts') j where l.at >= ${notifications.createdAt} and json_extract(j.value, '$[0]') = ${talk} and json_extract(j.value, '$[1]') is null and coalesce(json_extract(j.value, '$[2]'), ${notifications.memberId}) <> ${notifications.memberId})`,
  ))).run().changes
  if (gone) changed('notifications')
}

// ---- Reports, every Monday ----

const REPORTED = 'reports_mailed', LAST_WEEK = 'last_week', ROWS = 10
/** One number, or the first rows of a table, with the week before in small. */
function asHtml(d: WidgetData, currency: string) {
  const value = (n: number | null | undefined, before: number | null | undefined, format: DataColumn['format']) => `${escape(formatValue(n, format, currency))}${before == null ? '' : ` <span style="color:#6b7280;font-size:12px">${escape(formatValue(before, format, currency))} before</span>`}`
  const cell = (html: string, right = false) => `<td style="padding:4px 12px 4px 0;border-bottom:1px solid #e5e7eb${right ? ';text-align:right' : ''}">${html}</td>`
  if (d.error || !d.columns.length) return '<p style="margin:4px 0;color:#6b7280">Nothing in this period.</p>'
  if (!d.group) return d.columns.map(c => `<p style="margin:4px 0;font-size:18px">${value(c.total, c.before, c.format)}</p>`).join('')
  const head = `<tr>${[d.group, ...d.columns.map(c => c.label)].map((t, i) => cell(`<b>${escape(t)}</b>`, i > 0)).join('')}</tr>`
  return `<table style="border-collapse:collapse;font-size:14px">${head}${d.rows.slice(0, ROWS).map(r => `<tr>${cell(escape((d.time && r.title) || r.label))}${d.columns.map((c, i) => cell(value(r.values[i], r.before?.[i], c.format), true)).join('')}</tr>`).join('')}</table>${d.rows.length > ROWS ? `<p style="margin:4px 0;color:#6b7280;font-size:12px">${d.rows.length - ROWS} more on the page.</p>` : ''}`
}
/**
 * The pages somebody chose under Reports, with last week's numbers, when their Monday begins. Everybody chooses for themselves, and only what they see is counted. While you
 * work alone the same.
 */
async function mailReports(p: Person, now: number) {
  const { timezone, currency, businessName } = getAccount(), local = new TZDate(now, p.timezone ?? timezone), day = format(local, 'yyyy-MM-dd'), start = begins(p, now) ?? '08:00', told = getSetting<Record<string, string>>(REPORTED) ?? {}
  if (local.getDay() !== 1 || format(local, 'HH:mm') < start || told[p.id] === day || !p.email || !can(p, 'reports')) return
  const box = everyday(), from = mailSender(box), as = { actor: 'me' as const, by: alone() ? null : p.id, eyes: alone() ? null : eyesOf(p), looks: true, depth: 0 }
  if (!from.connected()) return
  // Written down before it leaves, as with the news.
  setSetting(REPORTED, { ...told, [p.id]: day })
  const pages = await runAs(as, async () => {
    const chosen = getPref<string[]>('report_mail') ?? [], out: { page: Dashboard; data: Record<string, WidgetData> }[] = []
    for (const page of listDashboards().filter(d => chosen.includes(d.id))) out.push({ page, data: await dashboardData(page.id, LAST_WEEK) })
    return out
  })
  if (!pages.length) return
  const home = teamAddress(), parts = pages.map(({ page, data }) => ({ page, widgets: page.widgets.flatMap(w => (data[w.id] ? [{ title: w.title, d: data[w.id] }] : [])) }))
  const body = parts.map(({ page, widgets }) => [page.name, ...widgets.map(({ title, d }) => `${title}\n${dataText(d, ROWS)}`)].join('\n\n')).join('\n\n\n')
  const html = parts.map(({ page, widgets }) => `<h2 style="font-size:18px;margin:24px 0 8px">${home ? `<a href="${escape(`${home}/reports/${page.id}`)}">${escape(page.name)}</a>` : escape(page.name)}</h2>${widgets.map(({ title, d }) => `<p style="margin:16px 0 4px"><b>${escape(title)}</b></p>${asHtml(d, currency)}`).join('')}`).join('')
    + `<p style="color:#6b7280;font-size:12px;margin-top:24px">${p.sees === 'all' || alone() ? '' : 'Only people you see are counted. '}From ${escape(businessName || 'your CRM')}. You chose this under Reports, in the menu of each page.</p>`
  try { await from.send({ ...blank(now), channel: 'email', subject: `Last week: ${pages.map(x => x.page.name).join(', ')}`.slice(0, 200), body, html, fromAddress: null, toAddress: p.email, threadId: '', provider: from.name, mailboxId: box === 'main' ? null : box, headers: { 'Auto-Submitted': 'auto-generated' } }) } catch (err) { console.error('[report by email]', (err as Error).message) }
}

export async function sendNotices(now = Date.now()) {
  // Whoever was added and never came in yet hears nothing. The CRM sends no invitations.
  const single = alone(), here = single ? [firstPerson()] : team().filter(p => p.status === 'active')
  for (const p of here) await mailReports(p, now)
  await mailAnswers(now)
  const since = texted ?? now
  texted = now
  if (!single) clearAnswered()
  for (const p of here) tellAboutToday(p, now)
  for (const p of here) {
    await byEmail(p, now)
    await byText(p, since, now).catch(err => console.error('[notice by text]', (err as Error).message))
  }
}
