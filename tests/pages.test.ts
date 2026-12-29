import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PageAnswer } from '../shared/accounts.ts'
import { onTopics } from '../server/lib/bus.ts'
import { beginDuty, duty } from '../server/lib/duty.ts'
import { keeper } from '../server/lib/inside.ts'
import { removeSetting } from '../server/lib/settings.ts'
import { goneAccounts, listAccounts, onSignedIn, removeAccount, saveAccount, signedIn, signedOut } from '../server/services/accounts.ts'
import { answerJob, askPage, computer, nextJob, onComputer, settled, type PageAsk } from '../server/services/pages.ts'

const idOf = (n: number) => `account-${String(n).padStart(8, '0')}`
const LINKED = { id: idOf(1), name: 'LinkedIn', url: 'https://www.linkedin.com' }
const profile: PageAsk = { run: 'one', account: LINKED, do: 'open', url: 'https://www.linkedin.com/in/ava-stone' }
const page = (more: object = {}): PageAnswer => ({ url: profile.url, title: 'Ava Stone', text: 'Owner at Stone Dental', links: [], signedOut: false, ...more })
const quiet = () => new AbortController().signal
const pass = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1_000)
const topics: string[] = []
onTopics(some => { topics.push(...some) })
const went = vi.fn(), signed = vi.fn()
onComputer(went)
onSignedIn(signed)
const outcome = (asked: Promise<PageAnswer>) => { const got: { answer?: PageAnswer; code?: string } = {}; asked.then(answer => { got.answer = answer }, err => { got.code = err.code ?? err.message }); return got }
async function stay(seconds: number) {
  const app = new AbortController()
  void (async () => { while (!app.signal.aborted && (await nextJob(app.signal)).some); })()
  try { await pass(seconds) } finally { app.abort() }
  await pass(0)
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  saveAccount(LINKED)
  await pass(200)
  vi.clearAllMocks()
  topics.length = 0
})
afterEach(async () => {
  duty.closing = false
  removeSetting('accounts')
  removeSetting('accounts_gone')
  await pass(300)
  vi.useRealTimers()
})

describe('accounts', () => {
  it('takes only a safe address on the public internet', () => {
    for (const url of ['http://example.com', 'https://localhost:4747', 'https://192.168.1.4', 'nothing', 'file:///etc/hosts']) expect(() => saveAccount({ id: idOf(2), name: 'Other', url }), url).toThrow()
    expect(listAccounts()).toEqual([{ ...LINKED, url: 'https://www.linkedin.com/', signedOut: false }])
    expect(saveAccount({ id: idOf(2), name: 'Other', url: 'example.com/team' })[1]).toEqual({ id: idOf(2), name: 'Other', url: 'https://example.com/team', signedOut: false })
  })
  it('knows who has to sign in again, and tells whoever waits for it once they did', async () => {
    signedOut(LINKED.id)
    expect(listAccounts()[0].signedOut).toBe(true)
    await pass(1)
    expect(topics).toContain('accounts')
    expect(signed).not.toHaveBeenCalled()
    expect(signedIn(LINKED.id)[0].signedOut).toBe(false)
    expect(signed).toHaveBeenLastCalledWith(LINKED.id)
    signedOut(LINKED.id)
    expect(saveAccount(LINKED)).toMatchObject([{ id: LINKED.id, signedOut: false }])
    expect(signed).toHaveBeenCalledTimes(2)
    signedOut(idOf(9))
    expect(() => signedIn(idOf(9))).toThrow('Account not found')
    expect(listAccounts()).toHaveLength(1)
  })
  it('names the last 50 that were removed on purpose, and never one that is there', () => {
    for (let n = 2; n < 60; n++) { saveAccount({ ...LINKED, id: idOf(n) }); removeAccount(idOf(n)) }
    expect(listAccounts().map(a => a.id)).toEqual([LINKED.id])
    expect(goneAccounts()).toEqual(Array.from({ length: 50 }, (_, i) => idOf(i + 10)))
    saveAccount({ ...LINKED, id: idOf(59) })
    expect(goneAccounts()).not.toContain(idOf(59))
    expect(() => removeAccount(idOf(77))).toThrow('Account not found')
  })
})

describe('the computer with the accounts', () => {
  it('may still come for a minute after the start, and is away after that', async () => {
    beginDuty()
    expect(computer()).toBe('soon')
    await pass(59)
    expect(computer()).toBe('soon')
    await pass(2)
    expect(computer()).toBe('away')
  })
  it('is here while it asks and ten seconds longer, and the screens hear when that changes', async () => {
    await pass(100)
    const app = new AbortController(), asked = nextJob(app.signal)
    await pass(1)
    expect([computer(), topics.includes('accounts')]).toEqual(['here', true])
    topics.length = 0
    app.abort()
    expect(await asked).toEqual({ job: null, gone: [], some: true, others: [] })
    await pass(9)
    expect([computer(), topics]).toEqual(['here', []])
    await pass(2)
    expect([computer(), topics.includes('accounts')]).toEqual(['away', true])
  })
  it('is asked to wait 50 seconds when there is nothing to do', async () => {
    const asked = vi.fn()
    void nextJob(quiet()).then(asked)
    await pass(49)
    expect(asked).not.toHaveBeenCalled()
    await pass(2)
    expect(asked).toHaveBeenCalledWith({ job: null, gone: [], some: true, others: [] })
  })
  it('is told at once which other workspaces there are when it asks for the first time', async () => {
    keeper.ids = () => ['bbbbbbbb']
    expect(await nextJob(quiet(), true)).toEqual({ job: null, gone: [], some: true, others: ['bbbbbbbb'] })
    expect(computer()).toBe('here')
    keeper.ids = () => []
  })
  it('does not count while there is no account, and is answered at once', async () => {
    removeAccount(LINKED.id)
    await pass(100)
    expect(await nextJob(quiet())).toEqual({ job: null, gone: [LINKED.id], some: false, others: [] })
    expect(computer()).toBe('away')
  })
  it('is never away while the CRM stops for an update', async () => {
    await pass(100)
    expect(computer()).toBe('away')
    duty.closing = true
    expect([computer(), settled()]).toEqual(['soon', false])
  })
  it('has settled after 90 seconds in a row, not when it only wakes for a moment', async () => {
    for (let night = 0; night < 5; night++) {
      await stay(55)
      expect(settled()).toBe(false)
      await pass(30)
    }
    expect(went).not.toHaveBeenCalled()
    await stay(101)
    expect(settled()).toBe(true)
    expect(went).toHaveBeenCalledTimes(1)
    await pass(11)
    expect(settled()).toBe(false)
    await stay(101)
    expect(went).toHaveBeenCalledTimes(2)
  })
})

describe('a page that is asked for', () => {
  it('goes to the computer that waits, and its answer comes back', async () => {
    const poll = nextJob(quiet())
    const asked = askPage(profile, quiet()), { job } = await poll
    expect(job).toEqual({ ...profile, id: expect.any(String) })
    await pass(39)
    expect(computer()).toBe('here')
    answerJob(job!.id, page())
    expect(await asked).toEqual(page())
    expect(computer()).toBe('here')
    await pass(11)
    expect(computer()).toBe('away')
  })
  it('waits for the next poll when the computer is busy with another one', async () => {
    const poll = nextJob(quiet()), first = askPage(profile, quiet()), second = askPage({ run: 'two', account: LINKED, do: 'scroll' }, quiet()), { job } = await poll
    await pass(40)
    answerJob(job!.id, page())
    const then = (await nextJob(quiet())).job!
    expect(then).toMatchObject({ run: 'two', do: 'scroll' })
    await pass(40)
    answerJob(then.id, page({ text: 'More' }))
    expect([await first, await second]).toEqual([page(), page({ text: 'More' })])
  })
  it('goes to the poll that came last, because an older one may have lost its line', async () => {
    const old = nextJob(quiet()), fresh = nextJob(quiet()), asked = askPage(profile, quiet()), { job } = await fresh
    expect(job).toMatchObject({ run: 'one' })
    answerJob(job!.id, page())
    await asked
    await pass(51)
    expect((await old).job).toBeNull()
  })
  it('says that the computer is gone only when it really is', async () => {
    await pass(100)
    await expect(askPage(profile, quiet())).rejects.toMatchObject({ code: 'computer_gone' })
    const app = new AbortController(), poll = nextJob(app.signal)
    app.abort()
    await poll
    const waits = outcome(askPage(profile, quiet()))
    await pass(9)
    expect(waits).toEqual({})
    await pass(2)
    expect(waits).toEqual({ code: 'computer_gone' })
    const next = nextJob(quiet()), taken = outcome(askPage(profile, quiet()))
    await next
    await pass(119)
    expect(taken).toEqual({})
    await pass(2)
    expect(taken).toEqual({ code: 'computer_gone' })
  })
  it('is a page that did not load when the computer still asks for more', async () => {
    const poll = nextJob(quiet()), slow = outcome(askPage(profile, quiet()))
    await poll
    await stay(121)
    expect(slow).toEqual({ answer: { problem: 'That page did not load' } })
  })
  it('is not opened any more when nobody waits for it', async () => {
    const stop = new AbortController(), app = new AbortController(), poll = nextJob(app.signal)
    app.abort()
    await poll
    const asked = askPage(profile, stop.signal)
    stop.abort(new Error('enough'))
    await expect(asked).rejects.toThrow('enough')
    await expect(askPage(profile, stop.signal)).rejects.toThrow('enough')
    const then = nextJob(quiet())
    await pass(51)
    expect((await then).job).toBeNull()
  })
  it('is never a private one or one of another site, whoever asks', async () => {
    const poll = nextJob(quiet())
    for (const url of ['https://www.linkedin.com/messaging/thread/1', 'https://www.linkedin.com/%6Dessaging/', 'https://www.linkedin.com/logout', 'https://www.linkedin.com/logout.php', 'https://www.linkedin.com/settings.html', 'https://example.com/in/ava', 'https://linkedin.com.example.com/', 'http://www.linkedin.com/in/ava', 'nothing']) expect(await askPage({ ...profile, url }, quiet()), url).toEqual({ problem: expect.stringContaining('stays closed') })
    for (const [site, urls] of [['https://www.instagram.com', ['https://accountscenter.instagram.com/personal_info/', 'https://accountscenter.instagram.com/', 'https://www.instagram.com/accounts/edit/']], ['https://www.facebook.com', ['https://accountscenter.facebook.com/password_and_security', 'https://www.facebook.com/personal_info']]] as const) for (const url of urls) expect(await askPage({ ...profile, account: { ...LINKED, url: site }, url }, quiet()), url).toEqual({ problem: expect.stringContaining('stays closed') })
    const asked = askPage({ ...profile, url: 'https://uk.linkedin.com/in/ava-stone' }, quiet()), { job } = await poll
    expect(job).toMatchObject({ url: 'https://uk.linkedin.com/in/ava-stone' })
    answerJob(job!.id, page({ links: [{ text: 'Inbox', url: 'https://www.linkedin.com/messaging/' }, { text: 'Settings', url: 'https://accountscenter.instagram.com/' }, { text: 'Company', url: 'https://www.linkedin.com/accounts/12' }, { text: 'Her website', url: 'https://stone.example.com/about' }, { text: 'Broken', url: 'nothing' }] }))
    expect(await asked).toEqual(page({ links: [{ text: 'Company', url: 'https://www.linkedin.com/accounts/12' }, { text: 'Her website', url: 'https://stone.example.com/about' }] }))
  })
  it('gives nothing of a page that led somewhere private or to another site', async () => {
    for (const url of ['https://www.linkedin.com/messaging/', 'https://example.com/']) {
      const poll = nextJob(quiet()), asked = askPage(profile, quiet())
      answerJob((await poll).job!.id, page({ url, text: 'Private words' }))
      expect(JSON.stringify(await asked), url).not.toContain('Private words')
    }
    const poll = nextJob(quiet()), asked = askPage(profile, quiet())
    answerJob((await poll).job!.id, page({ url: 'https://www.linkedin.com/login', signedOut: true }))
    expect(await asked).toMatchObject({ signedOut: true })
  })
})
