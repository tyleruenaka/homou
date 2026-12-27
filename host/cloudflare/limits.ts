import { nextFreeDay } from '../../shared/host.ts'

const words = (err: unknown) => String((err as Error)?.message ?? err)
export const isUsedUp = (err: unknown) => words(err).includes(USED_UP) || (/exceeded.*\b(free|allowed|daily|day|rows|duration)\b|free (tier|plan)|daily.*limit/i.test(words(err)) && !/\b(cpu|memory|time|timeout|spending)\b/i.test(words(err)))
/** The CRM itself has said it like this by the time it gets to the outside. */
export const USED_UP = 'Your CRM has used up what Cloudflare gives away for free in a day. It goes on by itself at midnight UTC. On the plan for $5 a month this does not happen.'
export const isCapped = (err: unknown) => /spending (cap|limit)/i.test(words(err))
export const CAPPED = 'Your Cloudflare account has reached the spending cap that was set there. Raise it at Cloudflare, and your CRM goes on. Nothing in it is lost.'
export const backAt = () => nextFreeDay(Date.now() - 5 * 60_000)
