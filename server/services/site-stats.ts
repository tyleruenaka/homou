import type { SiteStats, StatsRow } from '../../shared/sites.ts'
import { addDay, between, daysBetween } from '../../shared/metrics.ts'
import { db, forms } from '../db/index.ts'
import { AppError, needs } from '../lib/errors.ts'
import { whenFree } from '../../shared/host.ts'
import { getAccount } from '../lib/settings.ts'
import { onPush } from '../providers/cloud-hooks.ts'
import { publicPage } from '../providers/cloud.ts'
import { askPage, PageError } from '../providers/cloud-setup.ts'

type Row = { name: string; visits: number }
type Live = { page: string; source: string; country: string; place: string; device: string; at: number }
type Totals = SiteStats['before']
type Answer = {
  live: Live[]
  days: { day: string; visitors: number; visits: number; views: number; seconds: number; bounced: number }[]
  goalDays: { day: string; goals: number }[]; goals: { name: string; count: number }[]
  pages: (Row & { views: number; seconds: number })[]
  sources: Row[]; tags: Row[]; countries: Row[]; cities: (Row & { country: string })[]; devices: Row[]; browsers: Row[]
  over: string[]
}

onPush('visits', () => ({ timezone: getAccount().timezone, page: publicPage()?.url ?? null }))

const MINUTE = 60_000, LONGEST = 396
const kept = new Map<string, { at: number; until: number; answer: Promise<unknown> }>()
export const forgetStats = () => kept.clear()

const said = (status: number) => status === 0 ? 'Could not reach your page at Cloudflare. Check your internet connection. Nothing is lost, visits are counted there all the same.'
  : status === 429 ? `Cloudflare's free limit for today is used up, so the visitors cannot be shown right now. It starts again ${whenFree()}.`
  : status === 404 || status === 401 ? 'Your page at Cloudflare is being updated. The visitors are here again in a few minutes.' : 'Cloudflare has a problem right now. Nothing is lost. Try again in a few minutes.'
function ask<T>(query: Record<string, string>, keep: (answer: T) => number = () => MINUTE): { at: number; answer: Promise<T> } {
  const page = publicPage()
  if (!page) throw needs('websites')
  const path = `/sync/stats?${new URLSearchParams(query)}`, now = Date.now(), key = page.url + path, known = kept.get(key)
  if (known && known.until > now) return known as { at: number; answer: Promise<T> }
  for (const [k, v] of kept) if (v.until <= now) kept.delete(k)
  const entry = { at: now, until: now + MINUTE, answer: askPage<T>(page, page, path) }
  kept.set(key, entry)
  entry.answer = entry.answer.then(a => { entry.until = now + keep(a); return a }, err => { kept.delete(key); throw err instanceof PageError ? new AppError(said(err.status), { status: 502, code: 'page_away' }) : err })
  return entry
}

const REGIONS = new Intl.DisplayNames(['en'], { type: 'region' })
const country = (code: string) => { try { return /^[A-Z]{2}$/.test(code) && code !== 'XX' ? REGIONS.of(code) ?? code : 'Unknown' } catch { return code } }
const city = (r: { name?: string; place?: string; country: string }) => { const name = r.name ?? r.place ?? ''; return !name ? country(r.country) : name.includes(', ') || !r.country ? name : `${name}, ${country(r.country)}` }
const GOALS: Record<string, string> = { call: 'Clicked to call you', text: 'Clicked to text you', email: 'Clicked to email you', chat: 'Opened the chat', booking: 'Opened your booking page', book: 'Booked a time' }

function totals(days: Answer['days'], goalDays: Answer['goalDays'], from: string, to: string): Totals {
  const inside = <T extends { day: string }>(rows: T[]) => rows.filter(r => r.day >= from && r.day <= to), sum = (key: 'visitors' | 'visits' | 'views' | 'seconds' | 'bounced') => inside(days).reduce((n, d) => n + d[key], 0), visits = sum('visits')
  return { visitors: sum('visitors'), visits, views: sum('views'), seconds: visits ? Math.round(sum('seconds') / visits) : 0, bounce: visits ? sum('bounced') / visits : 0, goals: inside(goalDays).reduce((n, d) => n + d.goals, 0) }
}

export async function siteStats(siteId: string, from: string, to: string): Promise<SiteStats> {
  if (!/^\d{4}-\d\d-\d\d$/.test(from) || !/^\d{4}-\d\d-\d\d$/.test(to) || !(Date.parse(from) <= Date.parse(to))) throw new AppError('Pick a first and a last day')
  if (daysBetween(from, to) > LONGEST) from = addDay(to, 1 - LONGEST)
  const { before } = between(from, to), known = before.from > addDay(new Date().toISOString().slice(0, 10), -LONGEST)
  const asked = ask<Answer>({ site: siteId, since: known ? before.from : from, from, to }, a => Math.min(30, Math.max(1, a.days.reduce((n, d) => n + d.visits, 0) / 1_000)) * MINUTE), a = await asked.answer
  const live = Date.now() - asked.at < MINUTE ? a.live : (await ask<Pick<Answer, 'live'>>({ site: siteId }, () => Math.min(30, Math.max(1, (a.days.find(d => d.day === to)?.visits ?? 0) / 2_000)) * MINUTE).answer).live
  const now = totals(a.days, a.goalDays, from, to), all = Math.max(1, now.visits), rows = (list: Row[], name = (r: Row) => r.name): StatsRow[] => list.map(r => ({ name: name(r), visits: r.visits, share: r.visits / all }))
  const names = new Map(db.select({ id: forms.id, name: forms.name }).from(forms).all().map(f => [f.id, f.name])), daily = new Map(a.days.map(d => [d.day, d])), goals = new Map(a.goalDays.map(d => [d.day, d.goals]))
  return {
    from, to, ...now, before: totals(a.days, a.goalDays, before.from, before.to),
    days: Array.from({ length: daysBetween(from, to) }, (_, i) => { const day = addDay(from, i), d = daily.get(day); return { day, visitors: d?.visitors ?? 0, views: d?.views ?? 0, goals: goals.get(day) ?? 0 } }),
    pages: a.pages.map(p => ({ name: p.name, visits: p.visits, share: p.visits / all, views: p.views, seconds: p.views ? Math.round(p.seconds / p.views) : 0 })),
    sources: rows(a.sources), tags: rows(a.tags), countries: rows(a.countries, r => country(r.name)), cities: rows(a.cities, r => city(r as Answer['cities'][number])), devices: rows(a.devices), browsers: rows(a.browsers),
    goalList: a.goals.map(g => { const form = /^form:(.+)$/.exec(g.name)?.[1], name = form && names.get(form); return { name: form ? (name ? `Sent the form "${name}"` : 'Sent a form you deleted') : GOALS[g.name] ?? g.name, count: g.count, ...(name && { to: `/forms/${form}` }) } }),
    now: live.length, live: live.slice(0, 8).map(l => ({ page: l.page, source: l.source, place: city(l), device: l.device, at: l.at })), ...(a.over.length && { over: a.over }),
  }
}

export const formCounts = async (formId: string, from: string, to: string): Promise<Record<string, number>> => Object.fromEntries((await ask<{ names: Answer['goals'] }>({ form: formId, from, to }).answer).names.map(r => [r.name, r.count]))
