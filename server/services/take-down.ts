import { disconnectCompany, isConnected, signIns } from '../ai/companies.ts'
import { db, domains, sites } from '../db/index.ts'
import { AppError } from '../lib/errors.ts'
import { disconnectCloud, publicPage } from '../providers/cloud.ts'
import { connectedMailboxIds, disconnectAnyMailbox, providerMailbox } from '../providers/email-adapter.ts'
import { getState } from '../providers/twilio-api.ts'
import { disconnect } from '../providers/twilio-setup.ts'
import { forgetDomain, resting } from './domains.ts'
import { madeForTexts } from './registration.ts'
import { dropSite } from './site-publish.ts'

const online = () => { const away = resting(); return db.select({ id: sites.id, name: sites.name, live: sites.live }).from(sites).all().filter(s => s.live || away[s.id]) }
const mailOf = (id: string) => providerMailbox(id).from() ?? 'a mailbox'
const list = (words: string[]) => new Intl.ListFormat('en').format(words)

export function outside() {
  const names = online().map(s => s.name), numbers = (getState()?.lines ?? []).map(l => l.number), rows = db.select().from(domains).all(), led = rows.filter(d => d.siteId || d.forward).map(d => d.host), bought = rows.filter(d => d.state?.bought).map(d => d.host)
  return {
    goes: [
      ...(names.length ? [`${names.length > 1 ? 'The websites' : 'The website'} ${list(names)}`] : []),
      ...(led.length ? [`${list(led)}, which then ${led.length > 1 ? 'lead' : 'leads'} nowhere`] : []),
      ...(publicPage() ? ['Your booking pages, forms and website chat'] : []),
      ...(connectedMailboxIds().length ? [`The connection to ${list(connectedMailboxIds().map(mailOf))}`] : []),
    ],
    stays: [
      ...(numbers.length ? [`${list(numbers)} at Twilio. ${numbers.length > 1 ? 'They go' : 'It goes'} on costing money every month.`] : []),
      ...(madeForTexts().length ? ['Your registration for US texts at Twilio, which can cost money every month.'] : []),
      ...(bought.length ? [`${list(bought)} at Cloudflare, which may renew every year.`] : []),
    ],
  }
}

export async function takeDown(anyway: boolean) {
  const left: string[] = []
  const step = async (what: string, job: () => unknown) => {
    try { await job() } catch (err) {
      console.error('[delete workspace]', what, err)
      if (!anyway) left.push(`${what}: ${(err instanceof AppError ? err.message : 'This did not work').replace(/\.?$/, '.')}`)
    }
  }
  for (const { id, name } of online()) await step(name, () => dropSite(id))
  for (const { id, host } of db.select().from(domains).all()) await step(host, () => forgetDomain(id))
  await step('Your booking page', () => disconnectCloud(true))
  await step('Twilio', () => disconnect(false))
  for (const id of connectedMailboxIds()) await step(mailOf(id), () => disconnectAnyMailbox(id, false))
  for (const company of signIns.filter(isConnected)) await step(company, () => disconnectCompany(company))
  if (left.length) throw new AppError(`The workspace is still here, because not everything outside could be taken down. ${left.join(' ')}`, { status: 409, code: 'left_behind' })
}
