import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { aboutPart, CONNECTIONS, MY_ACCOUNT, type ConnectionCard, type ConnectionKey, type ConnectionTest, type Fix, type TestKind } from '../../shared/connections.ts'
import { COMPANIES, COMPANY, type CompanyKey, type ModelId } from '../../shared/models.ts'
import type { MailboxView } from '../../shared/campaigns.ts'
import type { MessageView } from '../../shared/types.ts'
import type { PhoneTexting } from '../../shared/views.ts'
import { aMonth, nextFreeDay, SIZES, whenFree } from '../../shared/host.ts'
import { aiSettings, assertReady, callModel, monthStart } from '../ai/client.ts'
import { accountOf } from '../host/accounts.ts'
import { hostOf } from '../host/index.ts'
import { usage } from '../host/usage.ts'
import { teamAddress } from '../lib/address.ts'
import { isConnected, modelAt, modeOf, refreshCompany, spentBy, stateOf, stillOn } from '../ai/companies.ts'
import { db, forgotten, knowledge, mailboxes } from '../db/index.ts'
import { changed } from '../lib/bus.ts'
import { AppError, needs, notConnected } from '../lib/errors.ts'
import { WORKSPACE } from '../lib/paths.ts'
import { formatPhone, normalizePhone } from '../lib/phone.ts'
import { getAccount, getSetting, setQuietly } from '../lib/settings.ts'
import { blueboxNow, blueboxOn, blueboxStatus } from '../providers/bluebox.ts'
import { checkCloud, cloudStatus, publicPage } from '../providers/cloud.ts'
import { askPage, cloudflare, CloudflareError, PageError, visitPage } from '../providers/cloud-setup.ts'
import { githubStatus, listRepos, readOneFile, whoAmI } from '../providers/github.ts'
import { accountIds, call, describeProblem, googleApp, GoogleError, inAccount, isSomebodys, mainAccount, state as googleState, teammates, teamUri, urls, usesCalendar } from '../providers/google-auth.ts'
import { accountHealth } from '../providers/google-sync.ts'
import { mailbox } from '../providers/google.ts'
import { mailSender } from '../providers/index.ts'
import { mailboxState, passesSoon } from '../providers/mailbox-keys.ts'
import { searchStatus, searchWeb, TRY_SEARCH } from '../providers/perplexity.ts'
import { ONLY_AT_HOME } from '../providers/smtp-imap.ts'
import { account as twilioAccount, defaultLine, getState, readyLines, readyState, reason, twilio, TwilioError, type Json, type Line } from '../providers/twilio-api.ts'
import { whyBlocked } from '../providers/twilio-calls.ts'
import { checkNumbers, checkTexting, health, inOrder } from '../providers/twilio-setup.ts'
import { outcome, sending } from '../providers/twilio.ts'
import { access, link } from '../sync/state.ts'
import { download, readRows, removeObjects, rpc, SupabaseError, upload, type About } from '../sync/supabase.ts'
import { TABLES } from '../sync/tables.ts'
import { notify } from './activity.ts'
import { TRY } from './booking.ts'
import { lineCalls } from './call-list.ts'
import { checkMailbox, listMailboxes } from './mailboxes.ts'
import { owners } from './phone-numbers.ts'
import { assertCarriersTake, noteCarrier, textingOf as textingNow } from './registration.ts'
import { status as supabaseStatus, syncByHand } from './sync.ts'
import { anybody, isDeleted } from './trash.ts'

/** How long the tests wait for something out there. */
export const pace = { look: 2_000, mail: 45_000, phone: 90_000, page: 15_000, ticket: 2_100 }

// ---- Running one ----

type Result = string | { text: string; state?: 'note'; fix?: Fix }
/** `always`: also runs after something failed, to clean up. `alone`: the ones after it can still tell something when it fails. */
export type Check = { title: string; always?: boolean; alone?: boolean; run: () => Promise<Result> }
/** Went wrong in a way that is known, with what solves it. */
class Stuck extends Error { fix?: Fix; constructor(message: string, fix?: Fix) { super(message); this.fix = fix } }

const tests = new Map<ConnectionKey, ConnectionTest>()
const tell = () => changed('connections')

/**
 * More steps for the test of a connection, from the part of the CRM they belong to. Runs before the last step, which cleans up.
 * The free test registration for US texts goes in here.
 */
export const moreChecks = new Map<ConnectionKey, () => Check[]>()

/** Starts it and comes back at once. The steps are filled in as they happen. */
export function startTest(key: ConnectionKey, input: { kind: TestKind; account?: string; phone?: string }): ConnectionTest {
  const running = tests.get(key)
  if (running?.state === 'running') return running
  const { kind } = input, checks = kind === 'check' ? [...PLANS[key](input.account), ...moreChecks.get(key)?.() ?? []] : ownPhone(kind, input.phone ?? '')
  checks.sort((a, b) => Number(!!a.always) - Number(!!b.always))
  const test: ConnectionTest = { kind, state: 'running', startedAt: Date.now(), finishedAt: null, steps: checks.map(c => ({ title: c.title, state: 'waiting', text: '' })) }
  tests.set(key, test)
  void run(test, checks)
  return test
}
async function run(test: ConnectionTest, checks: Check[]) {
  let stopped = false
  for (const [i, check] of checks.entries()) {
    const step = test.steps[i]
    if (stopped && !check.always) { step.state = 'skipped'; continue }
    step.state = 'running'
    tell()
    try {
      const said = await check.run()
      Object.assign(step, { state: 'ok' }, typeof said === 'string' ? { text: said } : said)
    } catch (err) {
      Object.assign(step, { state: 'failed' }, await explain(err))
      stopped ||= !check.alone
    }
  }
  const has = (state: string) => test.steps.some(s => s.state === state)
  Object.assign(test, { finishedAt: Date.now(), state: has('failed') ? 'failed' : has('note') ? 'note' : 'ok' })
  tell()
}
async function explain(err: unknown): Promise<{ text: string; fix?: Fix }> {
  if (err instanceof Stuck) return { text: err.message, fix: err.fix }
  if (err instanceof GoogleError) {
    if (err.code === 'dropped') return { text: 'The connection to Google dropped. Try again.' }
    if (err.code === 'rejected' || err.code === 'gone' || err.code === 'failed') return { text: `Google said no: ${err.message}` }
    return googleFix(describeProblem(err.code))
  }
  if (err instanceof SupabaseError) {
    // A round of its own finds out what it is and remembers it, for the message and for what solves it.
    const { problem, offline } = await syncByHand()
    return offline ? { text: 'Supabase could not be reached. Check your internet connection.' } : problem ? { text: problem.message, fix: supabaseFix(problem) } : { text: `Supabase said: ${err.message}` }
  }
  if (err instanceof CloudflareError) return { text: err.message, ...(['token', 'permission'].includes(err.kind) && { fix: { label: 'Make a new token', url: cloudStatus().tokenUrl } }) }
  if (err instanceof PageError) return { text: err.status === 429 ? `Cloudflare's free limit for today is used up. It starts again ${whenFree()}.` : `${err.message}.` }
  if (err instanceof TwilioError) return { text: err.message, fix: { label: 'Open Twilio', url: TWILIO } }
  if (err instanceof AppError) return { text: err.message, ...(err.code === 'not_registered' && { fix: { label: 'See your registration', url: (err.data as { link: string }).link } }) }
  console.error('[connection test]', err)
  return { text: 'Something unexpected happened. The details are in the server log.' }
}
/** Asks again and again until there is an answer. Null when the time is up. */
async function until<T>(ms: number, look: () => Promise<T | null | undefined | false>): Promise<T | null> {
  for (const end = Date.now() + ms; ;) {
    const found = await look()
    if (found) return found
    if (Date.now() + pace.look > end) return null
    await sleep(pace.look)
  }
}
const many = (n: number, one: string) => `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`

// ---- What each one tries ----

/** The same for every AI company. */
const everyAi = <T>(make: (company: CompanyKey) => T) => Object.fromEntries(COMPANIES.map(c => [c, make(c)])) as Record<CompanyKey, T>
const PLANS: Record<ConnectionKey, (account?: string) => Check[]> = { ...everyAi(company => () => ai(company)), supabase, google, resend: account => mailServer('resend', account), smtp: account => mailServer('smtp', account), phone, bluebox, cloud, vercel, github, search }

function ai(company: CompanyKey): Check[] {
  const { name } = COMPANY[company], model = (tier: 'fast' | 'smart') => modelAt(company, tier) as ModelId, timeoutMs = company === 'ollama' ? 300_000 : undefined
  if (!isConnected(company)) throw company === 'claude' ? notConnected('claude') : new AppError(`Connect ${name} first`, { status: 409, code: 'not_connected', data: company })
  const short: Check = { title: 'Answering a short question', run: async () => {
    const at = Date.now(), { text } = await callModel({ system: 'Answer with one word.', prompt: 'Say ready.', model: model('fast'), timeoutMs })
    if (!text.trim()) throw new Stuck(`${name} answered with nothing. Try again.`)
    return `Answered in ${((Date.now() - at) / 1000).toFixed(1)} seconds`
  } }
  return [
    { title: 'Allowed to run', run: async () => { assertReady({ model: model('fast') }); return aiSettings().monthlyCapUsd && modeOf(company) === 'key' ? 'Not paused, and below your monthly limit' : 'Not paused' } },
    ...(company === 'claude' ? [short] : [
      { title: 'Reading its list of models', run: async () => `${many(await refreshCompany(company), 'model')} you can choose from` },
      short,
      // What everything in the CRM is built on, and where models differ the most.
      { title: 'Using a tool of the CRM', run: async (): Promise<Result> => {
        let used = false
        const word = randomUUID().slice(0, 8), { text } = await callModel({
          system: 'Use the tool, then answer with only the word it gives you.', prompt: 'What is the word of the day?', model: model('smart'), maxTurns: 4, timeoutMs,
          tools: [{ name: 'word_of_the_day', description: 'Gives the word of the day.', input: z.object({}), run: async () => { used = true; return { text: `The word of the day is ${word}` } } }],
        })
        return used && text.includes(word) ? 'Looked something up and used what it found' : { state: 'note', text: `${name} answers, but did not use the tool it was given. Choose another model for chats and agents.` }
      } },
    ]),
  ]
}

/** A setting nothing reads. Always the same one, so at most one trace of a deleted record stays behind. */
const TRY_ROW = 'connection_test'
function supabase(): Check[] {
  const to = access(), l = link()
  if (!l) throw needs('supabase')
  const word = randomUUID(), file = `connection-test-${word}.txt`, made = { row: false, file: false }
  // The same function and the same key as for everything else that goes up.
  const push = (what: { put?: Json; drop?: Json }) => rpc<{ epoch?: string; behind?: unknown[] }>(to!, 'sync_push', { device: l.device, epoch: l.epoch, base: link()!.after, no: link()!.pushNo, put: what.put ? [{ t: 'settings', rows: [what.put] }] : [], drop: what.drop ? [{ t: 'settings', rows: [what.drop] }] : [] })
  const find = async () => (await readRows<{ key: string; value: { word?: string } | null }>(to!, 'settings', ['key', 'value'], { key: TRY_ROW })).find(r => r.key === TRY_ROW)
  const drop = async () => { await push({ drop: { key: TRY_ROW, _at: Date.now() + l.offset + 1 } }); made.row = !!await find(); return !made.row }
  return [
    { title: 'Getting in', run: async () => {
      const { problem } = supabaseStatus()
      if (!to || problem?.fix === 'choose') throw new Stuck(problem!.message, supabaseFix(problem!))
      const about = await rpc<About>(to, 'sync_about', undefined)
      if (about.epoch !== l.epoch) throw new Stuck('Another computer put its own data in this project.', { label: 'Choose which to keep' })
      return WORKSPACE ? 'Connected' : `Connected to ${l.name}`
    } },
    { title: 'The tables', run: async () => {
      const there = new Set((await readRows<{ name: string }>(to!, '_tables', ['name'])).map(t => t.name)), missing = TABLES.filter(t => !there.has(t.name)).map(t => t.name)
      if (missing.length) throw new Stuck(`Missing: ${missing.join(', ')}. Start the CRM again, and it adds them by itself.`)
      return `All ${TABLES.length} of them`
    } },
    { title: 'Writing, reading and deleting a record', run: async () => {
      made.row = true
      await push({ put: { key: TRY_ROW, value: { word }, secret: false, updated_at: Date.now(), _at: Date.now() + l.offset } })
      if ((await find())?.value?.word !== word) throw new Stuck('The record was sent, but it is not in the table.')
      if (!await drop()) throw new Stuck('The record was written, but could not be deleted again.')
      return 'It came back the same, and is gone again'
    } },
    { title: 'Saving, reading and deleting a file', run: async () => {
      const here = path.join(os.tmpdir(), file), back = `${here}.back`
      try {
        fs.writeFileSync(here, word)
        made.file = true
        await upload(to!, file, here, 'text/plain')
        if (!await download(to!, file, back) || fs.readFileSync(back, 'utf8') !== word) throw new Stuck('The file was sent, but did not come back the same.')
        await removeObjects(to!, [file])
        made.file = false
        return 'It came back the same, and is gone again'
      } finally { for (const f of [here, back]) fs.rmSync(f, { force: true }) }
    } },
    { title: 'Staying in step', alone: true, run: async () => {
      const { phase, waiting, refused, files } = await syncByHand()
      if (refused.length) return { state: 'note', text: `Supabase did not take ${many(refused.length, 'record')}. They are safe on this computer, and the list is above.` }
      if (phase !== 'live' || waiting) return { state: 'note', text: `${many(waiting, 'change')} still on the way. You can go on working.` }
      return files.waiting ? { state: 'note', text: `${many(files.waiting, 'file')} still on the way` } : 'Nothing is waiting'
    } },
    { title: 'Cleaning up', always: true, run: async () => {
      if (!made.row && !made.file) return 'Nothing is left of the test'
      if (made.row && !await drop()) throw new Stuck(`Delete the record ${TRY_ROW} in the table settings yourself.`, { label: 'Open the tables', url: supabaseStatus().project!.tablesUrl })
      if (made.file) await removeObjects(to!, [file])
      return 'Nothing is left of the test'
    } },
  ]
}
const supabaseFix = (p: { fix: string | null; url?: string }): Fix | undefined => (p.fix === 'open' ? { label: 'Open Supabase', url: p.url } : p.fix === 'token' ? { label: 'Paste a new token' } : p.fix === 'choose' ? { label: 'Choose which to keep' } : p.fix === 'first' ? { label: 'See what to do' } : undefined)

const testEmail = (toAddress: string | null, says: string): MessageView => ({
  id: randomUUID(), conversationId: '', contactId: '', channel: 'email', direction: 'out', status: 'sending', subject: 'Test from your CRM', body: `This is the test you just started in your CRM. ${says}`, html: null, fromAddress: null, toAddress, cc: null, bcc: null,
  provider: 'gmail', providerId: null, threadId: null, rfcMessageId: null, error: null, source: 'me', runId: null, mailboxId: null, workflowId: null, stepId: null, memberId: null, mentionIds: null, tokenId: null, offer: false, simulated: false, scheduledAt: null, createdAt: Date.now(), call: null, files: [],
})
const ourBoxes = (provider: 'resend' | 'smtp') => { const theirs = teammates(); return db.select({ id: mailboxes.id }).from(mailboxes).where(eq(mailboxes.provider, provider)).limit(1).get() ? listMailboxes().filter(m => m.provider === provider && !theirs.has(m.id)) : [] }
const mailFix = ({ id, fix, problem }: MailboxView): Fix => (typeof fix === 'object' && fix ? fix : { label: fix ? 'Update the login' : problem === ONLY_AT_HOME ? 'See what to do' : 'Check the connection', ...(problem !== ONLY_AT_HOME && { mailbox: id }) })
function mailServer(provider: 'resend' | 'smtp', account?: string): Check[] {
  const all = ourBoxes(provider), box = all.find(m => m.id === account) ?? all[0], to = getAccount().ownerEmail || box?.email
  if (!box) throw new AppError('No mailbox is connected here yet')
  return [
    { title: 'Signing in', run: async () => {
      const now = await checkMailbox(box.id)
      if (now.problem) throw new Stuck(now.problem, mailFix(now))
      return `Signed in as ${box.email}`
    } },
    { title: 'Sending yourself an email', run: async () => {
      await mailSender(box.id).send(testEmail(to, 'It works.')).catch(err => { throw new Stuck((err as Error).message.replace(/ This email goes out by itself.*$/, '')) })
      return `Sent to ${to}. Look whether it is in your inbox, and not in spam.`
    } },
  ]
}

/** Every account but those of teammates, which only they look after. */
const ours = () => { const theirs = teammates(); return accountIds().filter(id => !theirs.has(id)) }
function google(account = mainAccount()): Check[] {
  if (!ours().includes(account)) throw notConnected('google')
  const here = <T>(job: () => T) => inAccount(account, job), { email } = here(googleState), calendar = here(usesCalendar)
  let mail: { id: string; messageId: string } | null = null, event: string | null = null
  const look = async (id: string) => (await call<{ labelIds?: string[] }>(`${urls.gmail}/messages/${id}?format=minimal`)).labelIds ?? []
  const checks: Check[] = [
    { title: 'Signing in', run: async () => `Signed in as ${(await call<{ emailAddress: string }>(`${urls.gmail}/profile`)).emailAddress}` },
    { title: 'Sending yourself an email', run: async () => {
      // The way every email leaves, except that it belongs to nobody, so it shows up in no conversation and counts nowhere.
      const sent = await mailbox(account).send(testEmail(email, 'It works.\n\nThe CRM moves this email to the trash by itself.')).catch(err => { throw err instanceof GoogleError ? err : new Stuck((err as Error).message.replace(/ This email goes out by itself.*$/, '')) })
      mail = { id: sent.providerId.split('/').at(-1)!, messageId: sent.rfcMessageId ?? '' }
      return `Sent from ${email}`
    } },
    { title: 'Seeing it arrive', run: async () => {
      const labels = await until(pace.mail, async () => { const now = await look(mail!.id); return now.some(l => l === 'INBOX' || l === 'SPAM') && now })
      if (labels?.includes('SPAM')) return { state: 'note', text: 'It arrived, but in spam. Open Gmail and choose "Not spam".' }
      // A filter in Gmail may file it away, so that alone is no reason to say it is broken.
      return labels ? 'It is in your inbox' : { state: 'note', text: 'It went out, but is not in your inbox. A filter in Gmail may have put it somewhere else.' }
    } },
    ...(calendar ? [{ title: 'Adding an event to your calendar', run: async () => {
      const id = `crmtest${randomUUID().replaceAll('-', '')}`, start = Date.now() + 7 * 86_400_000, at = (ms: number) => ({ dateTime: new Date(ms).toISOString() })
      event = id
      await call(`${urls.calendar}?sendUpdates=none`, { method: 'POST', body: { id, summary: 'Test from your CRM', description: 'The CRM takes this away again by itself.', start: at(start), end: at(start + 900_000), transparency: 'transparent', visibility: 'private', reminders: { useDefault: false } } })
      if ((await call<{ id: string }>(`${urls.calendar}/${id}`)).id !== id) throw new Stuck('Google took the event, but does not show it.')
      return 'It is there, a week from now, with nobody invited'
    } }] : []),
    { title: 'Cleaning up', always: true, run: async () => {
      const left: string[] = []
      if (mail) await call(`${urls.gmail}/messages/${mail.id}/trash`, { method: 'POST' }).catch(() => left.push('the email "Test from your CRM" from your inbox'))
      if (event) await call(`${urls.calendar}/${event}?sendUpdates=none`, { method: 'DELETE' }).catch(err => { if (!(err instanceof GoogleError && err.code === 'gone')) left.push('the event "Test from your CRM" from your calendar') })
      if (left.length) throw new Stuck(`Delete ${left.join(' and ')} yourself. Google did not let the CRM do it.`)
      return mail ? `The email is in your trash${event ? ' and the event is gone' : ''}` : 'Nothing is left of the test'
    } },
  ]
  // What Google complains about is put into words in here, where it is known which account it is about.
  return checks.map(c => ({ ...c, run: () => here(async () => {
    try { return await c.run() } catch (err) {
      if (!(err instanceof GoogleError)) throw err
      const { text, fix } = await explain(err)
      throw new Stuck(text, fix?.label === 'Sign in again' ? { ...fix, account: { id: account, email: email ?? '' } } : fix)
    }
  }) }))
}
/** Everything Google wants done is a page there or a new sign-in. */
const googleFix = ({ message, fix, quiet }: ReturnType<typeof describeProblem>): { text: string; fix?: Fix; quiet?: boolean } => ({ text: message, quiet, fix: fix === 'sign_in' ? { label: 'Sign in again' } : fix ?? undefined })

const TWILIO = 'https://1console.twilio.com', LOW_BALANCE = 5
/** Whether carriers take texts from a number, as its registration here tells it. Undefined while nobody has looked. */
const textingOf = (l: Line) => { const known = getSetting<Record<string, PhoneTexting>>('phone_texting')?.[l.sid]; return known && textingNow(l, known) }
/** What somebody changed at Twilio since a number was set up here. */
const strayed = (lines: Line[]) => lines.flatMap(l => (l.goneAt ? [`${formatPhone(l.number)} is not on your Twilio account any more.`] : l.elsewhere ? [`Calls to ${formatPhone(l.number)} go to ${l.elsewhere} now.`] : []))
function phone(): Check[] {
  const s = readyState()
  if (!s) throw notConnected('phone')
  const one = readyLines(s).length === 1
  return [
    { title: one ? 'Your number' : 'Your numbers', run: async () => {
      await checkNumbers(s)
      const lines = inOrder(), wrong = strayed(lines)
      if (wrong.length) throw new Stuck(wrong.join(' '))
      return lines.map(l => formatPhone(l.number)).join(', ')
    } },
    { title: 'What answers your calls', alone: true, run: async () => {
      const missing = (err: unknown) => { if (err instanceof TwilioError && err.twilioStatus === 404) throw new Stuck('What answers your calls is gone from your Twilio account. Disconnect Twilio here and connect it again.'); throw err }
      await twilio(s, 'GET', `https://serverless.twilio.com/v1/Services/${s.serviceSid}`).catch(missing)
      const app = await twilio(s, 'GET', `${twilioAccount(s)}/Applications/${s.appSid}.json`).catch(missing)
      if (app.voice_url !== `https://${s.domain}/voice`) throw new Stuck('Calls you make from here go somewhere else now. Disconnect Twilio here and connect it again.')
      return 'The script that answers is in your Twilio account'
    } },
    { title: 'Reading new texts', alone: true, run: async () => { await twilio(s, 'GET', `${twilioAccount(s)}/Messages.json?PageSize=1&To=${encodeURIComponent(defaultLine(s)!.number)}`); return 'Twilio shows them to the CRM' } },
    { title: 'Money on your Twilio account', alone: true, run: async () => {
      // An account under another one has no balance of its own.
      const { balance, currency } = await twilio(s, 'GET', `${twilioAccount(s)}/Balance.json`).catch(err => { if (err instanceof TwilioError && [401, 403, 404].includes(err.twilioStatus)) return {} as Json; throw err }), left = Number(balance)
      if (balance == null || Number.isNaN(left)) return { state: 'note', text: 'Twilio does not show it to the CRM.', fix: { label: 'See it at Twilio', url: TWILIO } }
      const text = `${new Intl.NumberFormat('en-US', { style: 'currency', currency: String(currency ?? 'USD') }).format(left)} left`
      return left < LOW_BALANCE ? { state: 'note', text: `${text}. When it is used up, calls and texts stop. Twilio can top it up by itself.`, fix: { label: 'Add money', url: TWILIO } } : text
    } },
    { title: 'Texting US phones', alone: true, run: async () => {
      await checkTexting(s)
      const lines = inOrder(), open = lines.flatMap(l => { const t = textingOf(l); return t && ['missing', 'refused', 'waiting', 'setting_up', 'cannot'].includes(t.state) ? [{ ...t, number: l.number }] : [] }), [first] = open
      return first ? { state: 'note', text: `${one ? '' : `${formatPhone(first.number)}: `}${first.message}${open.length > 1 ? ` The same goes for ${many(open.length - 1, 'more number')}.` : ''}`, ...(first.link && { fix: { label: first.link.startsWith('/') ? 'See your registration' : 'Open Twilio', url: first.link } }) }
        : one ? 'Yes, your number is registered' : 'Yes, all of your numbers are registered'
    } },
  ]
}

function bluebox(): Check[] {
  if (!blueboxOn()) throw needs('bluebox')
  return [
    { title: 'Bluebox on this computer', run: async () => { const { running, problem, url } = await blueboxStatus(); if (!running) throw new Stuck(problem!); return `It answers at ${url.replace('http://', '')}` } },
    { title: 'How it calls', run: async () => (blueboxNow().mode === 'Rehearsal' ? { state: 'note', text: 'It is set to practice here, so nobody is really called.' } : 'It calls through your iPhone') },
  ]
}

/** One text or call to the owner's own phone. The price is on the button that leads here. */
function ownPhone(kind: 'text' | 'call', input: string): Check[] {
  const s = readyState(), to = normalizePhone(input), line = defaultLine(s)
  if (!s || !line) throw notConnected('phone')
  if (!to) throw new AppError('Type your own phone number')
  // Prices elsewhere are many times higher than what the button says.
  if (!lineCalls(to)) throw new AppError('This test only works with a phone in the US or Canada')
  if (s.lines.some(l => l.number === to)) throw new AppError('That is a number of the CRM itself. Type the one of your own phone.')
  // Many add themselves as their first contact, to try things out.
  const contact = anybody({ phone: to }), you = getSetting<{ ownerPhone?: string; ownerName?: string; ownerEmail?: string }>('account'), same = (a?: string | null, b?: string | null) => !!a?.trim() && a.trim().toLowerCase() === b?.trim().toLowerCase()
  if (contact && to !== normalizePhone(you?.ownerPhone) && !same(contact.name, you?.ownerName) && !same(contact.email, you?.ownerEmail)) throw new AppError(`That number belongs to ${contact.name}${isDeleted(contact.id) ? ', whom you deleted' : ''}. If that is you, enter it as your phone under Settings, My profile.`)
  let sid = ''
  const url = () => `${twilioAccount(s)}/${kind === 'text' ? 'Messages' : 'Calls'}/${sid}.json`
  if (kind === 'text') return [
    { title: `Texting ${formatPhone(to)}`, run: async () => {
      await assertCarriersTake(line.number, to)
      // It belongs to nobody, so the sync must not take it for a text to a customer.
      const mark = `test ${randomUUID()}`
      sending.add(mark)
      try {
        sid = (await twilio(s, 'POST', `${twilioAccount(s)}/Messages.json`, { From: line.number, To: to, Body: 'Test from your CRM. Texting works, no need to reply.' })).sid
        db.insert(forgotten).values({ sid }).onConflictDoNothing().run()
      } finally { sending.delete(mark) }
      return `Handed to Twilio from ${formatPhone(line.number)}`
    } },
    { title: 'Arriving', run: async () => {
      let handed = false
      const end = await until(pace.phone, async () => { const now = await twilio(s, 'GET', url()), out = outcome(now); handed ||= out?.status === 'sent'; return out && out.status !== 'sent' && { ...out, code: Number(now.error_code) } })
      if (end?.status === 'failed') throw new Stuck(end.error ?? reason(null), end.code === 30034 ? { label: 'See how to register', url: '/settings/phone' } : undefined)
      if (end) noteCarrier({ from: line.number, to, status: end.status, error_code: end.code })
      return end ? 'Delivered to your phone' : { state: 'note', text: handed ? 'The carrier has it, but does not say whether it arrived. Look at your phone.' : 'It is still on its way. Look at your phone in a minute.' }
    } },
  ]
  return [
    { title: `Calling ${formatPhone(to)}`, run: async () => {
      sid = (await twilio(s, 'POST', `${twilioAccount(s)}/Calls.json`, { From: line.number, To: to, Timeout: '30', Twiml: '<Response><Say>Hello. This is the test call from your C R M. It works. Goodbye.</Say></Response>' })).sid
      return `Ringing from ${formatPhone(line.number)}`
    } },
    { title: 'Picking up', run: async () => {
      const end = await until(pace.phone, async () => { const { status } = await twilio(s, 'GET', url()); return ['completed', 'busy', 'no-answer', 'failed', 'canceled'].includes(status) && String(status) })
      if (end === 'completed') return 'You picked up and heard it'
      const blocked = end === 'failed' && await whyBlocked()
      if (blocked) throw new Stuck(blocked, { label: 'See how', url: '/settings/phone/registration' })
      if (end === 'failed') throw new Stuck('Twilio could not put the call through. Check the number.', { label: 'Open Twilio', url: TWILIO })
      return { state: 'note', text: end === 'busy' ? 'It rang, but the line was busy or you declined.' : end ? 'It rang, but nobody picked up.' : 'The call is still going on.' }
    } },
  ]
}

function cloud(): Check[] {
  const p = publicPage()
  if (!p) { if (process.env.CRM_HOST === 'cloudflare' && !WORKSPACE) return [online()]; throw needs('cloud') }
  const token = `test${randomUUID().replaceAll('-', '')}`, d1 = `/accounts/${p.accountId}/d1/database/${p.databaseId}/query`
  let used = false
  return [
    { title: 'The saved token', run: async () => { const { name } = await cloudflare<{ name: string }>(p.token, 'GET', `/accounts/${p.accountId}/workers/workers/${p.workerId}`); return `Your page is there, under the name ${name}` } },
    { title: 'Your page', run: async () => {
      const res = await visitPage(p, '/')
      if (!res.ok) throw new PageError(res.status)
      return p.url.replace('https://', '')
    } },
    { title: 'Tracking an open', run: async () => {
      used = true
      const seen = await visitPage(p, `/o/${token}.gif`)
      if (!seen.ok) throw new PageError(seen.status)
      const noted = await until(pace.page, async () => {
        for (let after = 0; ;) {
          const { events, more } = await askPage<{ events: { n: number; kind: string; token: string }[]; more: boolean }>(p, p, `/sync/pull?after=${after}`)
          if (events.some(e => e.token === token && e.kind === 'open')) return true
          if (!more) return false
          after = events.at(-1)!.n
        }
      })
      if (!noted) throw new Stuck('The page answered, but did not write the open down.')
      return 'A picture was loaded like in an email, and the CRM saw it'
    } },
    { title: 'Booking a time', run: async () => {
      TRY.seen.clear()
      TRY.on = true
      await checkCloud()
      const day = 86_400_000, now = Date.now()
      const open = await visitPage(p, `/b/${TRY.id}/times?from=${now + 350 * day}&to=${now + 352 * day}`)
      if (!open.ok) throw new Stuck('The page did not show the test calendar. Try again in a minute.')
      const { slots, ticket } = await open.json() as { slots: number[]; ticket: string }
      // The page turns away anyone who fills in a form faster than a person can.
      await sleep(pace.ticket)
      const said = async (res: Response) => { const json = await res.json().catch(() => ({})) as { error?: string; booking?: { token: string } }; if (!res.ok || !json.booking) throw new Stuck(`The page said: ${json.error ?? `error ${res.status}`}`); return json.booking }
      const booking = await said(await visitPage(p, `/b/${TRY.id}`, { id: randomUUID(), ticket, startAt: slots.at(-1), name: 'Connection test', email: 'test@example.com', timezone: 'UTC', answers: {} }))
      await said(await visitPage(p, `/m/${booking.token}`, { action: 'cancel' }))
      await checkCloud()
      if (!TRY.seen.has('booked') || !TRY.seen.has('cancelled')) throw new Stuck('The time was booked, but the CRM did not hear of it.')
      return 'Booked a year from now, seen by the CRM and cancelled again'
    } },
    { title: 'Cleaning up', always: true, run: async () => {
      if (TRY.on) { TRY.on = false; await checkCloud() }
      if (used) await cloudflare(p.token, 'POST', d1, { sql: `delete from events where token = '${token}'; delete from bookings where calendar_id = '${TRY.id}'` })
      return 'Nothing is left of the test'
    } },
  ]
}

/** The account, and the CRM there when it runs there. */
function vercel(): Check[] {
  const at = accountOf('vercel')
  if (process.env.CRM_HOST === 'vercel') return [online()]
  if (!at) throw needs('vercel')
  return [{ title: 'The saved token', run: async () => {
    const { accounts, problem } = await hostOf('vercel').check(at.token, {})
    if (problem || !accounts.some(a => a.id === at.account)) throw new Stuck(problem ?? `It does not open "${at.name}" any more. Disconnect, then connect again with a new token.`)
    return `It opens "${at.name}"`
  } }]
}
/** Whoever sees this came in that way, so what is left to look at is where everything else leads. */
const online = (): Check => ({ title: 'Your CRM', run: async () => `Runs here, at ${teamAddress()?.replace(/^https?:\/\//, '')}` })

function github(): Check[] {
  if (!githubStatus().connected) throw needs('github')
  let repo = ''
  return [
    { title: 'Signing in', run: async () => `Signed in as ${await whoAmI()}` },
    { title: 'Your repositories', run: async () => {
      const repos = await listRepos(), used = db.select().from(knowledge).where(and(eq(knowledge.kind, 'repo'), eq(knowledge.enabled, true))).all().map(k => k.config.repo)
      if (!repos.length) throw new Stuck('This sign-in cannot see any repository. Give the token access to the ones you need.', { label: 'Open your tokens', url: 'https://github.com/settings/personal-access-tokens' })
      repo = used.find(r => r) ?? repos[0].name
      return repos.length === 100 ? '100 or more of them' : `${repos.length} of them`
    } },
    { title: 'Reading one file', run: async () => {
      const file = await readOneFile(repo)
      return file ? `Read ${file.name} in ${repo}` : { state: 'note', text: `${repo} has no file at its top to try. Everything before that worked.` }
    } },
  ]
}

function search(): Check[] {
  if (!searchStatus()) throw needs('search')
  return [{ title: 'Searching the web', run: async () => { const { found, usd } = await searchWeb(TRY_SEARCH); return `Found ${many(found.length, 'page')}. That cost $${usd}` } }]
}

// ---- How it is going ----

type Now = Pick<ConnectionCard, 'state' | 'detail' | 'next'> & { costs?: string | null; problem?: ConnectionCard['problem']; accounts?: ConnectionCard['accounts'] }
const OFF: Now = { state: 'off', detail: '' }, HOUR = 3_600_000
const day = (ms: number) => new Date(ms).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })
const clock = (ms: number) => `${day(ms) === day(Date.now()) ? 'today' : `on ${day(ms)}`} at ${new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`
function aiNow(company: CompanyKey): Now {
  const mode = modeOf(company), { paused, ...claude } = aiSettings(), { keyHint = null, problem = null } = company === 'claude' ? claude : stateOf(company) ?? {}, { name } = COMPANY[company]
  if (!mode) return OFF
  const how = mode === 'signin' ? company === 'openai' ? 'Your ChatGPT plan' : `Your ${name} sign-in` : mode === 'local' ? 'On this computer' : `API key ending in ${keyHint}`
  const costs = mode === 'signin' ? `Nothing on top of your ${name} plan` : mode === 'local' ? 'Free' : `$${(spentBy(monthStart())[company] ?? 0).toFixed(2)} this month`
  const at = { state: 'on' as const, detail: `${how}${paused ? ', paused' : ''}`, costs }, now = stillOn(problem)
  if (paused) return at
  if (now) return { ...at, problem: { text: `${company === 'perplexity' ? aboutPart(company, now.message) : now.message}${now.until ? ` It works again ${clock(now.until)}.` : ''}`, fix: { label: 'See what to do' }, inside: true, quiet: ['offline', 'overloaded'].includes(now.code) || (now.until ?? Infinity) < Date.now() + HOUR } }
  try { assertReady({ model: modelAt(company, 'smart') ?? undefined }) } catch (err) { if (err instanceof AppError) return { ...at, problem: { text: err.message, ...(err.code === 'ai_limit' && { fix: { label: 'Change the limit', url: '/settings/ai' } }) } }; throw err }
  return at
}
function nearlyUsedUp(): ConnectionCard['problem'] {
  const now = usage()
  return now && now.share >= 0.8 ? { text: `Your CRM has nearly used up what Cloudflare gives away for free in a day. If it runs out, your CRM stops, and starts again ${whenFree(now.until).replace('tomorrow ', '')}. The plan "Workers Paid", for $5 a month, has no daily limit.`, fix: { label: 'Open Cloudflare', url: 'https://dash.cloudflare.com/?to=/:account/workers-and-pages' } } : null
}
export function watchFreeDay() {
  const problem = nearlyUsedUp(), said = getSetting<number>('cloud_free_day') || 0, day = problem ? nextFreeDay() : 0
  if (day === said) return
  setQuietly('cloud_free_day', day)
  if (problem) notify('Your CRM may stop for today', { body: problem.text, to: owners(), link: '/settings/connections#cloud' })
  changed('host')
}
function mailNow(provider: 'resend' | 'smtp'): Now {
  const boxes = ourBoxes(provider), bad = boxes.filter(m => m.problem), soonOver = (m: MailboxView) => { const { trouble } = mailboxState(m.id); return !!trouble && passesSoon(trouble) }, first = bad.find(m => !soonOver(m)) ?? bad[0], left = bad.length - 1
  if (!boxes.length) return OFF
  return {
    state: 'on', detail: `${boxes[0].email}${boxes.length > 1 ? ` and ${boxes.length - 1} more` : ''}`, accounts: boxes.map(m => ({ id: m.id, name: m.email })),
    problem: first ? { text: `${first.email} does not work right now. ${first.problem}${left ? ` ${left} more ${left === 1 ? 'needs' : 'need'} you too.` : ''}`, fix: left ? { label: 'See all of them' } : mailFix(first), inside: true, quiet: soonOver(first) } : null,
  }
}
/** What is so right now, from what the CRM knows already. Asks nobody, so it is there at once. */
const NOW: Record<ConnectionKey, () => Now> = {
  ...everyAi(company => () => aiNow(company)),
  supabase: () => {
    const { project, phase, problem, refused, work, offline } = supabaseStatus()
    if (!project) return problem ? { ...OFF, problem: { text: problem.message, fix: supabaseFix(problem), inside: true, quiet: true } } : OFF
    const at = { state: phase === 'live' || problem ? 'on' as const : 'busy' as const, detail: `${project.name}${offline ? ', not reachable right now' : ''}` }
    if (problem) return { ...at, problem: { text: problem.message, fix: supabaseFix(problem), inside: true, quiet: problem.quiet } }
    if (work.state === 'nobody') return { ...at, problem: { text: `Nothing is sent and no automation runs right now. ${work.computer ?? 'The other computer'} does that, and is off or offline.`, fix: { label: 'See what to do' }, inside: true } }
    return refused.length ? { ...at, problem: { text: `Supabase did not take ${many(refused.length, 'record')}. They are safe on this computer.`, fix: { label: 'See which' }, inside: true } } : at
  },
  google: () => {
    const ids = ours(), main = mainAccount(), accounts = ids.map(id => ({ id, name: inAccount(id, googleState).email ?? 'Google account' })).sort((a, b) => Number(b.id === main) - Number(a.id === main))
    if (!ids.length) return googleApp()?.secret ? { state: 'started', detail: 'The Google app is ready. Your own account is still missing.' } : OFF
    // Publishing the app is for this card. What only one account needs is solved where that one stands.
    const bad = accounts.flatMap(a => { const { problem, endsAt } = accountHealth(a.id); return problem ? [{ ...a, inside: !isSomebodys(a.id), ...inAccount(a.id, () => googleFix(problem)) }] : endsAt ? [{ ...a, inside: true, text: `Google signs it out on ${day(endsAt)}, because your Google app is not published yet.`, fix: { label: 'See what to do' } as Fix, quiet: endsAt > Date.now() + 48 * HOUR }] : [] }).filter((a, _, all) => !a.quiet || all.every(b => b.quiet))
    const [first] = bad, inside = bad.every(a => a.inside), who = ids.length > 1 ? `${first?.name}: ` : '', moved = process.env.CRM_HOST && googleApp()?.secret && teamUri()?.works === false
    return {
      state: 'on', detail: `${accounts[0].name}${ids.length > 1 ? ` and ${ids.length - 1} more` : ''}`, accounts,
      problem: !googleApp()?.secret ? { text: 'Your account is here, but your Google app has no secret any more. Email and calendar wait until you paste a new one.', fix: { label: 'See what to do' }, inside: true }
        : first ? { text: `${who}${first.text}${bad.length > 1 ? ` ${bad.length - 1} more ${bad.length === 2 ? 'account needs' : 'accounts need'} you too.` : ''}`, fix: bad.length > 1 ? { label: 'See all of them', ...(!inside && { url: bad.every(a => isSomebodys(a.id)) ? MY_ACCOUNT : '/workflows?tab=mailboxes' }) } : first.fix?.label === 'Sign in again' ? { ...first.fix, account: { id: first.id, email: first.name } } : first.fix, inside, quiet: first.quiet }
        : moved ? { text: 'Google does not know the new address of your CRM yet. Until you add it there, no other account can be connected.', fix: { label: 'See what to do' }, inside: true, quiet: true } : null,
    }
  },
  resend: () => mailNow('resend'),
  smtp: () => mailNow('smtp'),
  phone: () => {
    const s = getState(), lines = inOrder(s), [main] = lines, see: Fix = { label: 'See what to do', url: '/settings/phone' }
    if (!s) return OFF
    if (!main) return { state: 'started', detail: `${s.accountName}. Now it needs a number.`, next: { label: 'Get a number', url: '/settings/phone' }, problem: health.problem ? { text: health.problem, inside: true, quiet: !health.needsKey } : null }
    const at = { state: 'on' as const, detail: `${formatPhone(main.number)}${lines.length > 1 ? ` and ${lines.length - 1} more` : ''}` }, [lost] = strayed(lines)
    if (health.problem || lost) return { ...at, problem: { text: health.problem ?? lost, fix: health.needsKey ? { label: 'Connect again' } : lost ? see : undefined, inside: !!health.problem, quiet: !!health.problem && !health.needsKey } }
    const silent = lines.find(l => textingOf(l)?.state === 'refused') ?? lines.find(l => textingOf(l)?.state === 'missing'), why = silent && textingOf(silent)!
    return { ...at, problem: silent ? { text: `Texts from ${formatPhone(silent.number)} do not get through yet. ${why!.message}`, fix: why!.link?.startsWith('/') ? { ...see, url: why!.link } : see, quiet: why!.state === 'missing' } : null }
  },
  bluebox: () => {
    if (!blueboxOn()) return OFF
    const { problem, mode } = blueboxNow()
    return { state: 'on', detail: mode === 'Rehearsal' ? 'Practice calls, nobody is really called' : 'Calls from this computer, through your iPhone', problem: problem ? { text: problem, quiet: true } : null }
  },
  vercel: () => {
    const { card, memory } = hostOf('vercel')
    if (process.env.CRM_HOST === 'vercel') { const has = memory?.own(); return { state: 'on', detail: `Your CRM runs here: ${teamAddress()?.replace(/^https?:\/\//, '')}`, costs: has && `About ${aMonth(has.gb, has.region)} a month (estimate)` } }
    const at = accountOf('vercel'), region = card.memory?.region, costs = region && `From about ${aMonth(SIZES[0].gb, region)} a month (estimate)`
    return !at ? { ...OFF, costs } : { state: 'on', costs, detail: `${at.name}. Your CRM still runs on this computer.`, problem: supabaseStatus().project ? null : { text: 'Vercel has no database, so Homou keeps your data in your own Supabase. Connect Supabase to host here.', fix: { label: 'Connect Supabase', url: '/settings/connections#supabase' }, quiet: true } }
  },
  cloud: () => {
    if (process.env.CRM_HOST === 'cloudflare' && (!WORKSPACE || cloudStatus().connected)) return { state: 'on', detail: `Your CRM runs here: ${teamAddress()?.replace(/^https?:\/\//, '')}`, problem: nearlyUsedUp() }
    const { connected, url, starting, problem, needsToken } = cloudStatus(), detail = url?.replace('https://', '') ?? ''
    if (!connected) return OFF
    return { state: starting ? 'busy' : 'on', detail: starting ? 'A new address takes a few minutes until it works everywhere' : detail, problem: problem ? { text: problem, ...(needsToken && { fix: { label: 'Paste a new token' } }), inside: true, quiet: !needsToken } : null }
  },
  github: () => {
    const { connected, login, viaMac } = githubStatus()
    if (!connected) return OFF
    const broken = db.select().from(knowledge).where(and(eq(knowledge.kind, 'repo'), eq(knowledge.status, 'failed'), eq(knowledge.enabled, true))).all()
    return { state: 'on', detail: `${login}${viaMac ? ', through this computer' : ''}`, problem: broken.length ? { text: `${broken[0].config.repo ?? broken[0].title} could not be read. ${broken[0].error ?? ''}`.trim(), fix: { label: 'See your sources', url: '/settings/knowledge' }, quiet: !/sign-in|signed in/.test(broken[0].error ?? '') } : null }
  },
  search: () => {
    const now = searchStatus()
    if (!now) return OFF
    const { keyHint, trouble } = now
    return { state: 'on', detail: `API key ending in ${keyHint}`, problem: trouble && { text: aboutPart('search', trouble.message), inside: true, fix: trouble.code === 'search_credit' ? { label: 'Add credit', url: COMPANY.perplexity.billingUrl! } : { label: 'Paste a new key' } } }
  },
}
const triesAi = (company: CompanyKey) => {
  const mode = modeOf(company), what = company === 'claude' ? 'one short question' : 'two short questions'
  return mode === 'local' ? `Asks ${what}. Costs nothing, and nothing leaves this computer.` : `Asks ${COMPANY[company].name} ${what}. Costs ${mode === 'key' ? 'far less than a cent' : 'nothing extra on your plan'}.`
}
const TRIES = (key: ConnectionKey) => ({
  ...everyAi(triesAi),
  supabase: 'Writes a record and a file, reads both back and deletes them. Costs nothing.',
  google: 'Sends yourself an email, adds an event to your calendar and takes both away again. Costs nothing.',
  resend: 'Signs in and sends you one email. Costs nothing.',
  smtp: 'Signs in and sends you one email. Costs nothing.',
  phone: 'Looks at your numbers, at what answers your calls and at your balance. Costs nothing and rings nobody.',
  bluebox: 'Asks Bluebox whether it runs. Costs nothing and rings nobody.',
  cloud: 'Opens your page, tracks a test open, books a time and cancels it. Costs nothing.',
  vercel: 'Looks whether Vercel still accepts the saved token. Costs nothing.',
  github: 'Reads one file. It can never change anything.',
  search: 'Does one quick search. Costs a tenth of a cent.',
})[key]

export function connectionCards(): ConnectionCard[] {
  return CONNECTIONS.map(key => {
    const now = NOW[key]()
    // What was tried before it was disconnected says nothing about the next one.
    if (now.state === 'off' && tests.get(key)?.state !== 'running') tests.delete(key)
    return { key, costs: null, ...now, problem: now.problem ?? null, accounts: now.accounts ?? [], tries: TRIES(key), test: tests.get(key) ?? null }
  })
}
