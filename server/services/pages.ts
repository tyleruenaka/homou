import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { onSite, PRIVATE_HOST, PRIVATE_PATH, type Computer, type PageAnswer, type PageJob, type PageNews } from '../../shared/accounts.ts'
import { asCrm, changed } from '../lib/bus.ts'
import { duty, onDuty } from '../lib/duty.ts'
import { AppError } from '../lib/errors.ts'
import { keeper } from '../lib/inside.ts'
import { WORKSPACE } from '../lib/paths.ts'
import { goneAccounts, listAccounts } from './accounts.ts'

const POLL = 50_000, GAP = 10_000, START = 60_000, SETTLE = 90_000, ANSWER = 60_000, WORK = 2 * ANSWER
type WithoutId<J> = J extends unknown ? Omit<J, 'id'> : never
export type PageAsk = WithoutId<PageJob>
export const pageAnswer = z.union([z.object({ problem: z.string() }), z.object({ url: z.string(), title: z.string(), text: z.string(), links: z.array(z.object({ text: z.string(), url: z.string() })), signedOut: z.boolean() })])

type Asked = { job: PageJob; taken: boolean; late?: NodeJS.Timeout; end: (answer: PageAnswer | null) => void }
const jobs = new Map<string, Asked>(), bells = new Set<() => void>(), listeners: (() => void)[] = []
let began = 0, polls = 0, last = 0, since = 0, there = false, sure = false, later: NodeJS.Timeout | undefined
onDuty(() => { began = Date.now() })

const isHere = () => polls > 0 || Date.now() - last < GAP || [...jobs.values()].some(j => j.taken)
export const computer = (): Computer => (duty.closing ? 'soon' : isHere() ? 'here' : last < began && Date.now() - began < START ? 'soon' : 'away')
export const settled = () => sure && computer() === 'here'
export const onComputer = (fn: () => void) => { listeners.push(fn) }

function look() {
  if (isHere() === there) return
  there = !there
  if (there) { since = Date.now(); sure = false }
  changed('accounts')
  if (computer() === 'away') for (const asked of jobs.values()) asked.end(null)
}
function heard() {
  last = Date.now()
  clearTimeout(later)
  later = setTimeout(look, GAP + 50)
}
function wait(asked: Asked) {
  clearTimeout(asked.late)
  asked.late = setTimeout(() => {
    jobs.delete(asked.job.id)
    look()
    asked.end(computer() === 'away' ? null : { problem: 'That page did not load' })
  }, asked.taken ? WORK : ANSWER)
}
const next = () => [...jobs.values()].find(j => !j.taken)
async function forJob(signal: AbortSignal) {
  const { promise, resolve } = Promise.withResolvers<void>(), over = setTimeout(resolve, POLL)
  signal.addEventListener('abort', () => resolve(), { once: true })
  bells.add(resolve)
  await promise
  clearTimeout(over)
  bells.delete(resolve)
}

export async function nextJob(signal: AbortSignal, now = false): Promise<PageNews> {
  const some = listAccounts().length > 0, news = { job: null, gone: goneAccounts(), some, ...(!WORKSPACE && { others: keeper.ids() }) }
  if (!some) return news
  polls++
  try {
    look()
    if (!sure && Date.now() - since >= SETTLE) { sure = true; for (const fn of listeners) asCrm(fn) }
    if (!now && !signal.aborted && !next()) await forJob(signal)
    const asked = signal.aborted ? undefined : next()
    if (asked) { asked.taken = true; wait(asked) }
    return { ...news, job: asked?.job ?? null }
  } finally { polls--; heard() }
}
export function answerJob(id: string, answer: PageAnswer) {
  const asked = jobs.get(id)
  if (!asked) return
  asked.end(answer)
  heard()
}

const isPrivate = (address: string) => { try { const { hostname, pathname } = new URL(address); return PRIVATE_HOST.test(hostname) || PRIVATE_PATH.test(decodeURIComponent(pathname)) } catch { return true } }
const mayRead = (address: string, account: string) => !isPrivate(address) && onSite(address, account)
const CLOSED = { problem: 'That page is private or belongs to another site, so it stays closed' }
export async function askPage(ask: PageAsk, signal: AbortSignal): Promise<PageAnswer> {
  if (ask.do === 'open' && !mayRead(ask.url, ask.account.url)) return CLOSED
  signal.throwIfAborted()
  const away = () => new AppError('Your computer is off, or Homou is not open there', { status: 503, code: 'computer_gone' })
  if (computer() === 'away') throw away()
  const { promise, resolve, reject } = Promise.withResolvers<PageAnswer>(), id = randomUUID()
  const asked: Asked = { job: { ...ask, id }, taken: false, end(answer) { clearTimeout(asked.late); jobs.delete(id); if (answer) resolve(answer); else reject(away()) } }
  jobs.set(id, asked)
  wait(asked)
  signal.addEventListener('abort', () => { reject(signal.reason); if (!asked.taken) asked.end(null) }, { once: true })
  ;[...bells].at(-1)?.()
  const answer = await promise
  if ('problem' in answer || answer.signedOut) return answer
  return mayRead(answer.url, ask.account.url) ? { ...answer, links: answer.links.filter(l => !isPrivate(l.url)) } : CLOSED
}
