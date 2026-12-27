import { setTimeout as sleep } from 'node:timers/promises'
import { sql, type SQL } from 'drizzle-orm'
import { boxesOf, DEFAULT_EMAIL, openTo, sendsAs, type MailboxView } from '../../shared/campaigns.ts'
import type { Workflow } from '../../shared/types.ts'
import { emailSteps, wordingLetter, wordingsOf } from '../../shared/workflows.ts'
import { db } from '../db/index.ts'
import { emit, onEvent, runAs } from '../lib/bus.ts'
import { duty } from '../lib/duty.ts'
import { getSetting, setSetting } from '../lib/settings.ts'
import { every } from '../lib/ticker.ts'
import { refreshMailbox } from '../providers/google-sync.ts'
import { notify } from '../services/activity.ts'
import { statsByVariant } from '../services/email-report.ts'
import { accountFor, listMailboxes } from '../services/mailboxes.ts'
import { canSendNow, freeAt, resting } from '../services/protection.ts'
import { onAnswer } from './answers.ts'
import { listSenders, type Sender } from './boxes.ts'
import { giveTurn, workflowsSettled, type TurnResult } from './engine.ts'
import { addNote, startPeople } from './people.ts'
import { DAY, HOUR, isOpen, MINUTE, opening, PRACTICE_DAY, sendingDays, startOfDay, usable } from './plan.ts'
import { findWorkflow, getWorkflow, liveGraph, setWorkflow } from './runs.ts'
import { pauseWorkflow } from './store.ts'
import { keepers, makerOf } from './team.ts'

/** Decides whose turn it is for an email, and from which mailbox. Sending it is up to the engine, as with every other step. */

/** Lets everything that was just announced be heard first. */
const heard = () => new Promise(resolve => setImmediate(resolve))

/** Emails to people from its list that went out today, on its own clock, and how many of them were somebody's first one. */
export function sentToday(w: Workflow, now = Date.now()) {
  // The plus keeps SQLite on the few emails of one person. Without it, it walks through the whole automation for every one of them.
  return db.get<{ all: number; first: number }>(sql`select count(*) "all", coalesce(sum(not exists (select 1 from email_sends q where q.contact_id = s.contact_id and +q.workflow_id = s.workflow_id and q.practice = s.practice and q.sent_at > 0 and (q.sent_at, q.rowid) < (s.sent_at, s.rowid))), 0) "first"
    from email_sends s where s.workflow_id = ${w.id} and s.practice = ${Number(w.practice)} and s.paced and s.sent_at >= ${startOfDay(now, w.settings.sending!.timezone)}`)
}

type Box = Pick<Sender, 'id' | 'email'>
/** How old the last look at the mailbox may be before a follow-up goes out. */
const FRESH = MINUTE
/** Finds someone of this automation for this mailbox to write to, and calls them up. */
async function takeTurn(w: Workflow, from: Box, all: MailboxView[] = []): Promise<TurnResult> {
  const today = sentToday(w), s = w.settings.sending!
  if (!w.practice && today.all >= s.dailyLimit) return 'next'
  const inLine = (which: SQL) => db.all<{ id: string }>(sql`select r.id from workflow_runs r join workflow_people p on p.workflow_id = r.workflow_id and p.contact_id = r.contact_id
    where r.workflow_id = ${w.id} and r.status = 'waiting' and r.turn_at <= ${Date.now()} and r.test = 0 and p.paused_at is null and ${which} order by r.turn_at, r.created_at, r.rowid limit 50`).map(r => r.id)
  // A mailbox that was taken out still finishes the people it wrote to.
  const takes = boxesOf(w.settings.email, all).includes(from.id) && !w.settings.email?.shares && !sendsAs(w.settings.email)
  const next = () => inLine(sql`p.last_email_at >= r.created_at ${w.practice ? (sendsAs(w.settings.email) ? sql`and coalesce(p.mailbox_id, ${from.id}) = ${from.id}` : sql``) : sql`and p.mailbox_id = ${from.id}`}`)
  const fresh = () => (w.practice || s.newPerDay == null || today.first < s.newPerDay ? inLine(sql`(p.last_email_at is null or p.last_email_at < r.created_at) and (${w.practice || takes ? sql`p.mailbox_id is null or` : sql``} p.mailbox_id = ${from.id})`) : [])
  // Whoever just answered must not get another one, so their answers are read first, wherever they go.
  const read = async () => {
    if (w.practice) return true
    const replyTo = all.find(m => m.id === from.id)?.replyTo
    try { for (const id of new Set([from.id, (replyTo && accountFor(replyTo)) || from.id])) await refreshMailbox(id, FRESH); await heard(); return true } catch { resting.set(from.id, Date.now() + 5 * MINUTE); return false }
  }
  for (const [kind, find] of (s.followUpsFirst ? [['next', next], ['fresh', fresh]] : [['fresh', fresh], ['next', next]]) as ['next' | 'fresh', () => string[]][]) {
    const people = find()
    if (!people.length) continue
    if (kind === 'next' && !(await read())) return 'enough'
    // Reading takes a moment. The owner may have paused the mailbox or changed its numbers meanwhile.
    const box = w.practice ? null : listMailboxes().find(m => m.id === from.id)
    if (!w.practice && !(box && canSendNow(box, Date.now(), s).ok)) return 'enough'
    for (const id of people) {
      // The owner may have paused it or changed it while the last one was going out.
      const now = findWorkflow(w.id)
      if (!now?.settings.sending || now.status === 'paused' || now.practice !== w.practice || (!w.practice && !isOpen(now.settings.sending, Date.now()))) return 'enough'
      const result = await giveTurn(id, { id: from.id, email: from.email })
      if (result !== 'next') return result
    }
  }
  return 'next'
}

// ---- Every few seconds ----

/** Automations with somebody in line who may go now. One that was switched off still finishes the people who are in it. */
const inUse = (practice: boolean) => db.all<{ id: string }>(sql`select w.id from workflows w where w.status <> 'paused' and w.practice = ${Number(practice)} and json_type(w.settings, '$.sending') = 'object'
  and exists (select 1 from workflow_runs r where r.workflow_id = w.id and r.status = 'waiting' and r.turn_at <= ${Date.now()}) order by w.launched_at, w.rowid`).map(w => getWorkflow(w.id))
/** When each automation last had a turn with each mailbox, so that several share it fairly. */
const turns = new Map<string, number>()
let turn = 0

async function sendReal() {
  const now = Date.now(), live = inUse(false).filter(w => isOpen(w.settings.sending!, now))
  if (!live.length) return
  const all = listMailboxes(), free = all.filter(m => canSendNow(m).ok).map(m => ({ m, used: m.sentToday / m.limitToday, at: freeAt(m) })).sort((a, b) => a.used - b.used || a.at - b.at)
  // One after the other, also when all of them are free because the Mac was asleep.
  let room = 1 + Math.floor(all.length / 20)
  for (const { m } of free) {
    for (const w of live.filter(w => canSendNow(m, now, w.settings.sending).ok).sort((a, b) => (turns.get(`${a.id} ${m.id}`) ?? 0) - (turns.get(`${b.id} ${m.id}`) ?? 0))) {
      const result = await takeTurn(w, m, all)
      if (result === 'next') continue
      if (result === 'sent') { turns.set(`${w.id} ${m.id}`, ++turn); room-- }
      break
    }
    if (!room) return
  }
}
const AT_ONCE = 5
/** Practice has no mailboxes to spare and no hours to keep, so it only has to look right. */
async function sendPractice() {
  for (const w of inUse(true)) {
    const boxes = [...listSenders(w).values()]
    let sent = 0, idle = 0
    while (sent < AT_ONCE && idle < boxes.length) { const result = await takeTurn(w, boxes[turn++ % boxes.length]); if (result === 'enough') break; if (result === 'sent') { sent++; idle = 0 } else idle++ }
  }
}

/** Nothing starts by itself and everyone is through. It stays on, so whoever is added later goes on right away. */
function closeFinished(now = Date.now()) {
  for (const { id } of db.all<{ id: string }>(sql`select w.id from workflows w where w.status = 'published' and w.finished_at is null and exists (select 1 from workflow_people p where p.workflow_id = w.id)`)) {
    const w = getWorkflow(id), s = w.settings.sending, graph = liveGraph(w)
    if (s && !w.practice && s.endDate && sendingDays(s).length && opening(s, now) == null) { pauseWorkflow(id, 'It reached its last day. Pick a later one to carry on', { title: `"${w.name}" reached its last day`, body: 'It has stopped sending.' }); continue }
    if (graph.triggers.some(t => t.type !== 'manual')) continue
    if (db.get<{ n: number }>(sql`select exists (select 1 from workflow_people p left join workflow_runs r on r.id = p.run_id where p.workflow_id = ${id} and ((p.run_id is null and p.left_out is null) or r.status in ('active', 'waiting'))) n`).n) continue
    setWorkflow(id, { finishedAt: now })
    const n = db.get<{ got: number; answered: number }>(sql`select count(first_email_at) got, count(first_answer_at) answered from workflow_people where workflow_id = ${id}`)
    if (n.got && s) notify(`"${w.name}" is finished`, { body: `${n.got.toLocaleString('en-US')} ${n.got === 1 ? 'person' : 'people'} got it and ${n.answered.toLocaleString('en-US')} replied so far.`, link: `/workflows/${id}`, to: keepers(w) })
  }
}

/** This long after the last email nobody counts on an answer any more. */
const SILENCE = 3, SEEN = 'campaign_silence_until'
/** Tells other automations about people who got every email and did not answer. */
function announceSilence(now = Date.now()) {
  const until = getSetting<Record<string, number>>(SEEN) ?? {}, next = { ...until }
  let save = false
  for (const practice of [false, true]) {
    const wait = SILENCE * (practice ? PRACTICE_DAY : DAY), from = until[String(practice)] ?? now - wait, to = now - wait
    next[String(practice)] = Math.max(from, to)
    save ||= to - from > HOUR || !until[String(practice)]
    for (const p of db.all<{ id: string; contactId: string; workflowId: string }>(sql`select p.id, p.contact_id contactId, p.workflow_id workflowId from workflow_runs r join workflow_people p on p.workflow_id = r.workflow_id and p.run_id = r.id join workflows w on w.id = p.workflow_id
      where r.status = 'completed' and r.finished_at > ${from} and r.finished_at <= ${to} and r.outcome is null and w.practice = ${Number(practice)} and json_type(w.settings, '$.sending') = 'object' and p.last_email_at >= r.created_at and p.last_answer_at is null`)) {
      save = true
      runAs({ actor: 'campaign', depth: 0 }, () => emit('campaign.finished', { contactId: p.contactId, data: { workflowId: p.workflowId, personId: p.id } }))
    }
  }
  // Every save makes open tabs look at the settings again, so not each time.
  if (save) setSetting(SEEN, next)
}

const ENOUGH = 60
/** Switches off wordings that do clearly worse: chance alone would make a gap like that less than once in 20 times. */
export function pickWinners() {
  for (const { id } of db.all<{ id: string }>(sql`select id from workflows where status = 'published' and not practice and json_extract(settings, '$.email.autoPick') is not null`)) {
    const w = getWorkflow(id), autoPick = w.settings.email!.autoPick!, stats = statsByVariant(id), off: string[] = []
    const rate = (x: { n: number; hits: number }) => x.hits / x.n, percent = (x: { n: number; hits: number }) => `${Math.round(rate(x) * 1000) / 10}%`, what = { replies: 'replied', opens: 'opened it', clicks: 'clicked' }[autoPick]
    for (const { step, name } of emailSteps(liveGraph(w))) {
      const words = wordingsOf(step), key = (id: string) => `${step.id}/${id}`
      const all = words.filter(x => usable(x) && !w.wordingsOff.includes(key(x.id))).map(x => { const s = stats.get(key(x.id)); return { x, n: s?.contacted ?? 0, hits: (autoPick === 'replies' ? s?.replied : autoPick === 'opens' ? s?.opened : s?.clicked) ?? 0 } })
      if (all.length < 2 || all.some(x => x.n < ENOUGH)) continue
      const best = all.reduce((a, b) => (rate(b) > rate(a) ? b : a)), letter = (id: string) => wordingLetter(words.findIndex(x => x.id === id))
      for (const x of all) {
        const both = (best.hits + x.hits) / (best.n + x.n), spread = Math.sqrt(both * (1 - both) * (1 / best.n + 1 / x.n))
        if (x === best || !spread || (rate(best) - rate(x)) / spread < 1.96) continue
        off.push(key(x.x.id))
        addNote(id, `Switched off wording ${letter(x.x.id)} of ${name}. ${percent(x)} ${what}, against ${percent(best)} for wording ${letter(best.x.id)}`)
      }
    }
    if (off.length) setWorkflow(id, { wordingsOff: [...w.wordingsOff, ...off] })
  }
}

const KNOWN = 'campaign_mailboxes_known'
/**
 * The first mailbox comes after the first draft for most people, and the ones for cold email after the everyday one. A draft that waits for one,
 * or that uses all there were, gets the new ones too, as a new list does. Once somebody has made a choice it stays that way.
 */
function welcomeMailboxes(all: MailboxView[]) {
  const known = getSetting<string[]>(KNOWN) ?? [], can = all.filter(m => m.connected), news = can.filter(m => !known.includes(m.id))
  if (!news.length) return
  for (const { id } of db.all<{ id: string }>(sql`select id from workflows where status = 'draft' and json_type(settings, '$.sending') = 'object'`)) {
    const w = getWorkflow(id), email = { ...DEFAULT_EMAIL, ...w.settings.email }, uses = boxesOf(email, all), ours = can.filter(m => openTo(m, makerOf(w))), fresh = ours.filter(m => news.includes(m)).map(m => m.id), before = ours.filter(m => known.includes(m.id) && !m.paused).map(m => m.id)
    if (sendsAs(email) || !fresh.length) continue
    if (!uses.length || (before.length && !email.mailboxTags.length && !email.shares && before.every(b => uses.includes(b)))) setWorkflow(id, { settings: { ...w.settings, email: { ...email, mailboxes: [...uses, ...fresh.filter(f => !uses.includes(f))] } } })
  }
  setSetting(KNOWN, [...known, ...news.map(m => m.id)])
}

let lastTick = 0, quietUntil = 0, lastLook = 0, busy = false
/** Two at once could both find the same mailbox free. */
export async function tick() {
  if (busy) return
  busy = true
  try { await look() } finally { busy = false }
}
async function look() {
  const now = Date.now(), all = listMailboxes()
  // Started up, or back from sleep. What came in meanwhile is read before anyone hears from us.
  if (Math.abs(now - lastTick) > 10 * MINUTE) quietUntil = lastTick || all.some(m => m.connected) ? now + MINUTE : 0
  lastTick = now
  // None of these may keep the emails from going out.
  const aside = (job: () => void) => { try { job() } catch (err) { console.error('[sender]', err) } }
  aside(() => welcomeMailboxes(all))
  if (now - lastLook >= 10 * MINUTE || now < lastLook) { lastLook = now; aside(pickWinners) }
  aside(() => announceSilence(now))
  if (now >= quietUntil) await sendReal()
  await sendPractice()
  aside(() => closeFinished(now))
}
/** Only for tests: as if the CRM had just started. */
export const restart = () => { lastTick = quietUntil = lastLook = 0; busy = false; resting.clear(); turns.clear() }

/** So that something happens as soon as someone is added or it is turned on. */
export function nudge() {
  if (!duty.here()) return
  startPeople()
  // They get in line a moment later. A step that takes long, such as AI, is not waited for.
  Promise.race([workflowsSettled(), sleep(2_000, undefined, { ref: false })]).then(tick).catch(err => console.error('[sender]', err))
}
/** Started once, when the CRM starts. */
export function startSender() {
  onEvent(onAnswer)
  every(15_000, 'sender', tick)
}
