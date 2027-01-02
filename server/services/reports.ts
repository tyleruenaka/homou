import { TZDate } from '@date-fns/tz'
import { format } from 'date-fns'
import { eq, isNull, sql, type SQL } from 'drizzle-orm'
import { MACHINE } from '../../shared/calls.ts'
import { cardLink, MY_ACCOUNT, TOPICS } from '../../shared/connections.ts'
import type { HomeView } from '../../shared/metrics.ts'
import { FIRST_ID, type Todo, type Whose } from '../../shared/team.ts'
import type { OverviewReport, TodayView } from '../../shared/views.ts'
import { contacts, conversations, db, sites } from '../db/index.ts'
import { asCrm, currentActor } from '../lib/bus.ts'
import { startOf } from '../lib/day.ts'
import { AppError } from '../lib/errors.ts'
import { WORKSPACE } from '../lib/paths.ts'
import { getAccount, getPref } from '../lib/settings.ts'
import { blueboxSettings } from '../providers/bluebox.ts'
import { listAppointments } from './calendars.ts'
import { contactsById } from './contacts.ts'
import { acting, memberOf, type Person } from './members.ts'
import { answers, asked, CALLED, DID, HAND, HOST, readyMessages, REAL_RUN, WENT } from './metric-sources.ts'
import { listOpportunities, listPipelines } from './opportunities.ts'
import { connected } from './setup.ts'
import { listTasks } from './tasks.ts'
import { viewOf } from './team.ts'

const DAY = 86_400_000
/** Every timezone offset is a multiple of 15 minutes, so 15-minute groups from SQL always fall inside one local day. */
const SLOT = 900_000
// Written into the SQL as a whole number. A bound number arrives as a decimal, which would turn "/" into a decimal division.
const PER_SLOT = sql.raw(`/ ${SLOT}`)
const rows = <T>(query: SQL) => db.all<T>(query)
const count = (query: SQL) => rows<{ n: number }>(query)[0].n

const nextDay = (day: string, n = 1) => new Date(Date.parse(day) + n * DAY).toISOString().slice(0, 10)
const today = (timezone: string, now: number) => format(new TZDate(now, timezone), 'yyyy-MM-dd')

// ---- Home ----

/** What `who` of a list means, for a piece of SQL that says whose something is. */
const countsFor = (who: Whose | undefined) => (whose: string): SQL => {
  const x = sql.raw(whose), me = currentActor().by ?? FIRST_ID
  return !who || who === 'all' ? sql`true` : who === 'none' ? sql`${x} is null` : who === 'both' ? sql`(${x} = ${me} or ${x} is null)` : sql`${x} = ${who === 'me' ? me : who}`
}
/** More than anybody works through on Home. The rest is in the inbox, and `waitingTotal` still says how many there are. */
const MOST_WAITING = 300
/**
 * People whose last message has no answer yet, by the same rules as the "To reply" view in Conversations.
 * Unread ones always show. Ones you have read drop off after two weeks.
 */
function waiting(now: number, who: Whose | undefined): Pick<HomeView, 'waiting' | 'waitingTotal'> {
  const { by } = currentActor(), mine = countsFor(who)
  // What the others have read and put aside stands in a table of its own.
  const own = by && by !== FIRST_ID, snoozed = sql.raw(own ? 'k.snoozed_until' : 'c.snoozed_until'), unread = own ? sql`c.last_inbound_at > coalesce(k.read_at, ${memberOf(by)?.joinedAt ?? 0})` : sql`c.unread > 0`
  // Which conversations are looked at goes by what this person sees. What was said in them needs no second look, and asking for it with every message takes several times as long.
  const seen = rows<{ id: string }>(sql`
    select c.id from conversations c join contacts p on p.id = c.contact_id where c.status = 'open' and c.last_inbound_at is not null and ${mine('p.assigned_id')}
      and not coalesce(json_extract(p.dnd, '$.all') or json_extract(p.dnd, '$.' || coalesce(c.last_channel, 'none')), 0)`).map(r => r.id)
  if (!seen.length) return { waiting: [], waitingTotal: 0 }
  return asCrm(() => {
    const found = rows<{ id: string; since: number; total: number; snoozed: number | null; unread: number }>(sql`
      with open_ones as (select c.id, ${snoozed} snoozed, ${unread} unread, (
        select min(m.created_at) from messages m where m.conversation_id = c.id and m.direction = 'in' and m.channel != 'comment' and m.created_at > coalesce((
          select max(a.created_at) from messages a where a.conversation_id = c.id and a.channel != 'comment' and (
            (a.direction = 'out' and a.channel in ('sms', 'email') and a.status in ('sending', 'sent', 'delivered') and (a.source != 'workflow' or a.id in (select id from approvals))) or (a.channel = 'call' and a.id in (select message_id from calls where status = 'completed')))
        ), 0)
      ) since
      from conversations c ${own ? sql`left join conversation_marks k on k.conversation_id = c.id and k.member_id = ${by}` : sql``}
      where c.id in (select value from json_each(${JSON.stringify(seen)})) and (${snoozed} is null or ${snoozed} <= ${now}) and (${unread} or c.last_inbound_at > ${now - 14 * DAY}))
      select id, since, snoozed, unread, count(*) over () total from open_ones where since is not null order by since limit ${MOST_WAITING}`)
    const list = new Map(db.select().from(conversations).where(sql`${conversations.id} in (select value from json_each(${JSON.stringify(found.map(r => r.id))}))`).all().map(c => [c.id, c])), people = contactsById([...list.values()].map(c => c.contactId))
    return { waitingTotal: found[0]?.total ?? 0, waiting: found.map(r => { const c = list.get(r.id)!; return { ...c, ...(own ? { unread: r.unread, snoozedUntil: r.snoozed } : {}), contact: people.get(c.contactId)!, waitingSince: r.since } }) }
  })
}

/** What a teammate still lacks and can see to without an admin. Numbers are given out, so they are not on it. */
const TODO: Partial<Record<Todo, [label: string, link: string]>> = {
  sign_in: ['Sign in to your mailbox again', MY_ACCOUNT], mailbox: ['Connect your mailbox', MY_ACCOUNT], hours: ['Set your hours', '/settings/profile#hours'], photo: ['Add a picture', '/settings/profile'],
}
const teammateSteps = (p: Person): TodayView['setup'] => (getPref('own_setup_dismissed') ? [] : viewOf(p).todo.flatMap(key => { const t = TODO[key]; return t ? [{ key, label: t[0], done: false, link: t[1] }] : [] }))
function setupSteps(): TodayView['setup'] {
  const me = acting()
  if (me && me.role !== 'owner') return teammateSteps(me)
  if (getPref('setup_dismissed')) return []
  const has = connected(), online = process.env.CRM_HOST
  const steps = [
    { key: 'about', label: 'Tell AI what your business does', done: !!getAccount().aboutBusiness.trim(), link: '/settings/business#about' },
    { key: 'contacts', label: 'Add your first contacts', done: !!db.select({ id: contacts.id }).from(contacts).where(eq(contacts.sample, false)).limit(1).get(), link: '/contacts' },
    { key: 'site', label: 'Make your website', done: !!db.select({ id: sites.id }).from(sites).where(isNull(sites.deletedAt)).limit(1).get(), link: '/sites/new' },
    // One of a topic is enough. Code is for the few who sell software, so nobody is asked about it here.
    ...TOPICS.filter(t => t.key !== 'knowledge' && !(t.key === 'data' && (online === 'cloudflare' || (WORKSPACE && me && me.id !== FIRST_ID)))).map(t => (t.key === 'website'
      ? { key: t.key, label: 'Websites, forms, booking links and chat', done: has.cloud, link: cardLink('cloud') }
      : { key: t.key, label: t.key === 'texts' && !has.phone && has.bluebox ? (blueboxSettings().mode === 'Rehearsal' ? 'Practice calls' : 'Calls') : t.name, done: t.cards.some(c => has[c.key]), link: t.cards.filter(c => !c.more).length > 1 ? `/settings/connections#${t.key}` : cardLink(t.cards[0].key) })),
    { key: 'online', label: 'Run it online', done: !!online, link: '/settings/connections#online' },
  ]
  return steps.every(s => s.done || ['online', 'site'].includes(s.key)) ? [] : steps
}

/**
 * `timezone`: whose today. Home shows the times of the computer in front of you, which can be somewhere else than the business. `who`: whose things. "Mine" also has
 * who waits for an answer and is nobody's, or a new customer would wait and nobody would see it.
 */
export function todayView(now = Date.now(), timezone = getAccount().timezone, who?: Whose): HomeView {
  const day = today(timezone, now)
  const start = startOf(day, timezone), end = startOf(nextDay(day), timezone)
  const week = now - 7 * DAY, month = now - 30 * DAY, mine = countsFor(who), me = currentActor().by ?? FIRST_ID
  /** Everybody a meeting is with has it on their day. One without a person is the first one's. */
  const isWith = (a: { assignedId: string | null; withIds: string[] }) => !who || (who !== 'none' && [a.assignedId ?? FIRST_ID, ...a.withIds].includes(who === 'me' || who === 'both' ? me : who))
  // Each stage says how long is too long, a week unless changed in Settings.
  const patience = new Map(listPipelines().flatMap(p => p.stages.map(s => [s.id, s.staleDays])))
  const deals = rows<{ openDeals: number; openValueCents: number; wonDeals30d: number; wonValueCents30d: number }>(sql`
    select count(*) filter (where status = 'open') openDeals, coalesce(sum(value_cents) filter (where status = 'open'), 0) openValueCents,
      count(*) filter (where status = 'won' and closed_at >= ${month}) wonDeals30d, coalesce(sum(value_cents) filter (where status = 'won' and closed_at >= ${month}), 0) wonValueCents30d
    from opportunities where ${mine('assigned_id')}`)[0]
  return {
    appointments: listAppointments({ from: start, to: end }).filter(isWith).filter(a => a.status !== 'cancelled' && a.status !== 'invalid'),
    tasks: listTasks({ done: false, who }).filter(t => t.dueAt != null && t.dueAt < end),
    ...waiting(now, who === 'me' ? 'both' : who),
    stalled: listOpportunities({ status: 'open', who }).map(o => ({ ...o, daysInStage: Math.floor((now - o.stageChangedAt) / DAY) })).filter(o => o.daysInStage >= (patience.get(o.stageId) || Infinity))
      .sort((a, b) => b.valueCents - a.valueCents || b.daysInStage - a.daysInStage).slice(0, 100),
    counts: { newContacts7d: count(sql`select count(*) n from contacts where type <> 'cold' and created_at >= ${week} and ${mine('assigned_id')}`), ...deals },
    setup: setupSteps(),
    practiced: count(sql`select exists (select 1 from messages where provider = 'practice') n`) > 0,
  }
}

// ---- Reports ----

export type ReportQuery = {
  /** First and last day, "YYYY-MM-DD", both included, in the account timezone. */
  from: string
  to: string
  /** Narrows everything about deals. Contacts, messages, calls and the rest are not tied to a pipeline. */
  pipelineId?: string
  /** What to compare with. The same number of days just before, unless said otherwise. */
  before?: { from: string; to: string }
  /** Only what counts for one teammate: work for whoever did it, results for whoever has it. */
  who?: Whose
}
type Mine = ReturnType<typeof countsFor>
type Span = { start: number; end: number }

/**
 * Messages in a period, found through the index alone. All of them: what went out and came in stays counted when somebody is deleted. Emails can be large, and reading any column stored after the
 * body of 50,000 of them takes long enough to notice, so callers read only the short columns before it.
 */
const messagesIn = ({ start, end }: Span, mine: Mine | null) => mine ? sql`(
  select m.created_at t, m.channel, m.direction from all_message_facts m where m.channel in ('sms', 'email') and ${sql.raw(WENT)} and m.created_at >= ${start} and m.created_at < ${end}
    and case m.direction when 'out' then ${mine(DID('m.wrote', HAND('m.source')))} else ${mine('(select p.assigned_id from contacts p where p.id = m.contact_id)')} end)` : sql`(
  select rowid r, conversation_id c, created_at t from all_messages indexed by messages_conversation where conversation_id > '' and created_at >= ${start} and created_at < ${end}
) i cross join all_messages m on m.rowid = i.r and m.channel in ('sms', 'email') and m.status in ('sent', 'delivered', 'received')`

/** How long people waited for each answer you sent by text or email. */
function replyGaps({ start, end }: Span, mine: Mine | null) {
  if (mine) return rows<{ at: number; gap: number }>(sql`select rp.answered_at at, rp.answered_at - rp.asked_at gap from ${sql.raw(asked(start, end))} rp where rp.answered_at >= ${start} and ${mine(DID('rp.answered_member', HAND('rp.answered_by')))}`)
  const said = `select m.rowid r, m.id, m.conversation_id, m.contact_id, m.channel, m.direction, null source, null wrote, i.t at from (
    select rowid r, created_at t from all_messages indexed by messages_conversation where conversation_id > '' and created_at >= ${start - 90 * DAY} and created_at < ${end}) i cross join all_messages m on m.rowid = i.r and m.channel in ('sms', 'email') and ${WENT}`
  return rows<{ at: number; gap: number }>(sql.raw(`select answered_at at, answered_at - asked_at gap from ${answers(said)} where answered_at >= ${start}`))
}
function median(values: number[]) {
  if (!values.length) return null
  const sorted = values.toSorted((a, b) => a - b), mid = sorted.length >> 1
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function totals({ start, end }: Span, inPipeline: SQL, mine: Mine, gaps: ReturnType<typeof replyGaps>): OverviewReport['totals'] {
  const deals = rows<{ newDeals: number; wonDeals: number; lostDeals: number; wonValueCents: number; avgDaysToWin: number | null }>(sql`
    select count(*) filter (where o.created_at >= ${start} and o.created_at < ${end}) newDeals,
      count(*) filter (where o.status = 'won' and closed_at >= ${start} and closed_at < ${end}) wonDeals,
      count(*) filter (where o.status = 'lost' and closed_at >= ${start} and closed_at < ${end}) lostDeals,
      coalesce(sum(value_cents) filter (where o.status = 'won' and closed_at >= ${start} and closed_at < ${end}), 0) wonValueCents,
      avg((closed_at - o.created_at) / ${DAY}) filter (where o.status = 'won' and closed_at >= ${start} and closed_at < ${end}) avgDaysToWin
    from opportunities o where ${inPipeline}`)[0]
  // Deals that were open when the period ended, so an earlier period can be compared fairly.
  const open = rows<{ openValueCents: number; forecastCents: number }>(sql`
    select coalesce(sum(o.value_cents), 0) openValueCents, cast(round(coalesce(sum(o.value_cents * s.probability / 100.0), 0)) as integer) forecastCents
    from opportunities o join stages s on s.id = o.stage_id where ${inPipeline} and o.created_at < ${end} and (o.status = 'open' or o.closed_at >= ${end})`)[0]
  const wait = median(gaps.filter(g => g.at >= start && g.at < end).map(g => g.gap))
  return {
    newContacts: count(sql`select count(*) n from contacts where type <> 'cold' and created_at >= ${start} and created_at < ${end} and ${mine('assigned_id')}`),
    ...deals, ...open,
    winRate: deals.wonDeals + deals.lostDeals ? deals.wonDeals / (deals.wonDeals + deals.lostDeals) : null,
    replyMinutes: wait == null ? null : Math.round(wait / 60_000),
  }
}

export function overview({ from, to, pipelineId, before: earlier, who }: ReportQuery): OverviewReport {
  const { timezone } = getAccount()
  const length = Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1
  if (!(length > 0)) throw new AppError('The end date must be on or after the start date')
  if (length > 1830) throw new AppError('Pick a range of up to 5 years')
  const days = Array.from({ length }, (_, i) => nextDay(from, i))
  const starts = days.map(d => startOf(d, timezone))
  const span: Span = { start: starts[0], end: startOf(nextDay(to), timezone) }
  const before: Span = earlier ? { start: startOf(earlier.from, timezone), end: startOf(nextDay(earlier.to), timezone) } : { start: startOf(nextDay(from, -length), timezone), end: span.start }
  const { start, end } = span
  const mine = countsFor(who), inPipeline = sql`${pipelineId ? sql`o.pipeline_id = ${pipelineId}` : sql`true`} and ${mine('o.assigned_id')}`, theirs = mine('(select p.assigned_id from contacts p where p.id = contact_id)')
  if (who) readyMessages()
  const gaps = replyGaps({ start: before.start, end }, who ? mine : null)

  /** One entry per day, zeros included. `add` puts each 15-minute group into its day. */
  const byDay = <P extends object, R extends { slot: number }>(empty: P, found: R[], add: (point: P, row: R) => void) => {
    const points = days.map(day => ({ day, ...empty }))
    for (const row of found) {
      let lo = 0, hi = starts.length - 1
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= row.slot * SLOT) lo = mid; else hi = mid - 1 }
      add(points[lo], row)
    }
    return points
  }

  const sources = new Map<string, OverviewReport['sources'][number]>()
  const source = (name: string | null) => {
    const label = name?.trim() || 'No source', key = label.toLowerCase()
    return sources.get(key) ?? sources.set(key, { source: label, contacts: 0, won: 0, wonValueCents: 0 }).get(key)!
  }
  for (const r of rows<{ source: string | null; n: number }>(sql`select source, count(*) n from contacts where type <> 'cold' and created_at >= ${start} and created_at < ${end} and ${mine('assigned_id')} group by source`)) source(r.source).contacts += r.n
  for (const r of rows<{ source: string | null; n: number; value: number }>(sql`
    select coalesce(nullif(trim(o.source), ''), c.source) source, count(*) n, sum(o.value_cents) value from opportunities o left join contacts c on c.id = o.contact_id
    where ${inPipeline} and o.status = 'won' and o.closed_at >= ${start} and o.closed_at < ${end} group by 1`)) { const s = source(r.source); s.won += r.n; s.wonValueCents += r.value }

  return {
    totals: totals(span, inPipeline, mine, gaps),
    previous: totals(before, inPipeline, mine, gaps),
    contactsByDay: byDay({ count: 0 }, rows<{ slot: number; n: number }>(sql`select created_at ${PER_SLOT} slot, count(*) n from contacts where type <> 'cold' and created_at >= ${start} and created_at < ${end} and ${mine('assigned_id')} group by 1`), (p, r) => { p.count += r.n }),
    wonByDay: byDay({ valueCents: 0 }, rows<{ slot: number; value: number }>(sql`select o.closed_at ${PER_SLOT} slot, sum(o.value_cents) value from opportunities o where ${inPipeline} and o.status = 'won' and o.closed_at >= ${start} and o.closed_at < ${end} group by 1`), (p, r) => { p.valueCents += r.value }),
    messagesByDay: byDay({ smsIn: 0, smsOut: 0, emailIn: 0, emailOut: 0 }, rows<{ slot: number; channel: 'sms' | 'email'; direction: 'in' | 'out'; n: number }>(sql`
      select t ${PER_SLOT} slot, channel, direction, count(*) n from ${messagesIn(span, who ? mine : null)} group by 1, 2, 3`), (p, r) => { p[`${r.channel}${r.direction === 'in' ? 'In' : 'Out'}`] += r.n }),
    callsByDay: byDay({ answered: 0, missed: 0 }, rows<{ slot: number; answered: number; missed: number }>(sql`
      select started_at ${PER_SLOT} slot, count(*) filter (where status = 'completed' and not ${sql.raw(MACHINE)}) answered, count(*) filter (where direction = 'in' and status not in ('completed', 'ringing', 'in_progress')) missed
      from all_calls k where started_at >= ${start} and started_at < ${end} and ${mine(`coalesce(${CALLED}, (select p.assigned_id from contacts p where p.id = k.contact_id))`)} group by 1`), (p, r) => { p.answered += r.answered; p.missed += r.missed }),
    // "Reached" follows deals added in this period: every stage each one has been in, from its history and where it is now.
    funnel: rows(sql`
      with added as (select o.id, o.stage_id from opportunities o where ${inPipeline} and o.created_at >= ${start} and o.created_at < ${end}),
      moves as (select a.opportunity_id id, a.meta from activities a where a.type = 'stage_changed' and a.created_at >= ${start} and a.opportunity_id in (select id from added)),
      been as (select id, stage_id from added union select id, json_extract(meta, '$.from') from moves union select id, json_extract(meta, '$.to') from moves),
      reached as (select stage_id, count(*) n from been group by stage_id),
      now as (select o.stage_id, count(*) n, sum(o.value_cents) value from opportunities o where o.status = 'open' and ${mine('o.assigned_id')} group by o.stage_id)
      select s.id stageId, s.name, s.color, coalesce(now.n, 0) count, coalesce(now.value, 0) valueCents, coalesce(reached.n, 0) reached
      from stages s join pipelines p on p.id = s.pipeline_id left join now on now.stage_id = s.id left join reached on reached.stage_id = s.id
      ${pipelineId ? sql`where p.id = ${pipelineId}` : sql``} order by p.position, s.position`),
    sources: [...sources.values()].sort((a, b) => b.contacts - a.contacts || b.wonValueCents - a.wonValueCents || a.source.localeCompare(b.source)),
    lostReasons: rows(sql`
      select coalesce(nullif(trim(o.lost_reason), ''), 'No reason given') reason, count(*) count from opportunities o
      where ${inPipeline} and o.status = 'lost' and o.closed_at >= ${start} and o.closed_at < ${end} group by 1 order by 2 desc, 1`),
    appointments: rows<OverviewReport['appointments']>(sql`
      select count(*) booked, count(*) filter (where status = 'showed') showed, count(*) filter (where status = 'no_show') noShow, count(*) filter (where status = 'cancelled') cancelled
      from appointments ap where status != 'invalid' and start_at >= ${start} and start_at < ${end} and ${mine(HOST)}`)[0],
    tasks: rows<OverviewReport['tasks']>(sql`
      select count(*) filter (where completed_at >= ${start} and completed_at < ${end}) done, count(*) filter (where completed_at is null and due_at < ${Date.now()}) overdue from tasks t where ${mine(DID('t.assigned_id', 't.completed_at is not null'))}`)[0],
    automations: {
      workflowRuns: count(sql`select count(*) n from workflow_runs r where ${sql.raw(REAL_RUN)} and created_at >= ${start} and created_at < ${end} and ${theirs}`),
      ...rows<{ aiRuns: number; aiCostUsd: number }>(sql`select count(*) aiRuns, coalesce(sum(cost_usd), 0) aiCostUsd from all_ai_runs where created_at >= ${start} and created_at < ${end} and ${mine(`coalesce(member_id, '${FIRST_ID}')`)}`)[0],
      messagesSent: count(sql`select count(*) n from all_activities where type in ('sms_sent', 'email_sent') and actor in ('workflow', 'campaign', 'agent') and created_at >= ${start} and created_at < ${end} and ${theirs}`),
    },
  }
}
