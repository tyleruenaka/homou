import { fingerprint } from './booking.ts'
import { networkOf, type Env } from './store.ts'

export const SHARE = { visits: [50_000, 10_000], forms: [12_000, 2_400], opens: [62_000, 12_000], chat: [3_000, 600], booking: [8_000, 1_600], unsubscribe: [12_000, 1_000], looks: [80_000, 16_000] }
const VISITS_AND_OPENS = 62_000, STEP = 50, KEEP_DAYS = 396, SHARED = "who in ('visits', 'opens')"
const TAKE = `insert into day_use (day, who, used) values (?1, ?2, ?3) on conflict (day, who) do update set used = used + ?3
  where used + ?3 <= ?4 and (?5 or (select sum(used) from day_use where day = ?1 and ${SHARED}) + ?3 <= ${VISITS_AND_OPENS}) returning used`
export const daysOver = (days: string) => `select day from day_use where ${days} and ${SHARED} group by day having sum(used) > ${VISITS_AND_OPENS - STEP - 1} or sum(used * (who = 'visits')) > ${SHARE.visits[0] - STEP - 1}`

let day = ''
const purses = new Map<string, { left: number; used: number; empty: boolean }>()
async function draw(env: Env, what: keyof typeof SHARE, network: string, rows: number, most: number, free = 0) {
  const key = network ? `${what} ${network}` : what, purse = purses.get(key) ?? { left: free, used: 0, empty: false }
  purses.set(key, purse)
  if (purse.empty) return false
  if (purse.left < rows) {
    const more = Math.max(rows, Math.min(STEP, purse.used)), who = network ? `${what} ${await fingerprint(env, `${day} ${key}`)}` : what
    const got = await env.DB.prepare(TAKE).bind(day, who, more + 1, most, Number(what !== 'visits' && what !== 'opens')).first<{ used: number }>()
    if (!got) { purse.empty = rows <= STEP; return false }
    if (got.used === more + 1 && !network) await env.DB.prepare("delete from day_use where day < ?1 and (day < ?2 or instr(who, ' '))").bind(day, new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10)).run()
    purse.left += more
  }
  purse.left -= rows
  purse.used += rows
  return true
}
export async function room(env: Env, request: Request | null, what: keyof typeof SHARE, rows: number) {
  const now = new Date().toISOString().slice(0, 10), network = request && networkOf(request)
  if (now !== day || purses.size > 20_000) { purses.clear(); day = now }
  const [all, each] = SHARE[what]
  return (!network || await draw(env, what, network, rows, each, STEP)) && draw(env, what, '', rows, all)
}
