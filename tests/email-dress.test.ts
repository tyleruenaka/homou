import { createHmac } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { EmailSettings } from '../shared/types.ts'
import { app } from '../server/app.ts'
import { db, emailSends, messages, workflows } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { eventsSettled, onEvent, runAs } from '../server/lib/bus.ts'
import { removeSetting, setAccount, setSecret } from '../server/lib/settings.ts'
import { pointAtFakeGoogle } from '../server/providers/google-auth.ts'
import { checkMany } from '../server/services/contact-bulk.ts'
import { createContact } from '../server/services/contacts.ts'
import { getMessage } from '../server/services/conversations.ts'
import { dress, undress } from '../server/services/email-dress.ts'
import { receiveMessage, sendMessage, type SendInput } from '../server/services/messages.ts'
import { onAnswer } from '../server/workflows/answers.ts'
import { FakeGoogle } from './google-fake.ts'

const PAGE = 'https://go.acme.workers.dev', KEY = 'a-signing-key'
const online = () => setSecret('cloud', { url: PAGE, token: 't', signKey: KEY, syncKey: 's', liveAt: 1 })
const fake = await new FakeGoogle().start()
beforeAll(async () => {
  seed()
  onEvent(onAnswer)
  setAccount({ emailSignature: 'Robin\nAcme' })
  pointAtFakeGoogle(fake.url, { retryMs: 2, lookupMs: 2, paceMs: 0 })
  await fake.connect(app)
})
afterAll(async () => { await eventsSettled(); fake.stop() })
beforeEach(online)

let n = 0
const person = () => createContact({ name: 'Maya', email: `maya${++n}@client.test` }).id
function campaign(settings: Partial<EmailSettings> = {}) {
  return db.insert(workflows).values({ name: 'Cold', draft: { triggers: [], steps: [] }, settings: { allowReentry: false, stopOnResponse: true, email: { optOut: 'line', ...settings } } }).returning().get().id
}
const HTML = '<p>Hi <a href="https://acme.com/a?x=1&amp;y=2">our site</a>, <a class="b" href=\'https://acme.com/b\'>https://acme.com/b</a>, <a href="https://acme.com/b">again</a>, <a href="mailto:me@acme.test">mail</a> or <a href="tel:+1555">call</a></p>'
const TEXT = 'Hi our site (https://acme.com/a?x=1&y=2), see https://acme.com/b. Mail me@acme.test'
/** Sends through the stand-in for Gmail, and gives back what left and what is stored. */
async function send(over: Partial<SendInput>, actor: 'me' | 'campaign' | 'workflow' = 'campaign') {
  const m = await runAs({ actor, depth: 0 }, () => sendMessage({ contactId: person(), channel: 'email', subject: 'Hello', body: TEXT, html: HTML, ...over }))
  expect(m.error).toBeNull()
  const mail = [...fake.mail.values()].find(x => fake.header(x.id, 'Message-ID') === m.rfcMessageId)!, parts = mail.payload.parts ?? [mail.payload], part = (type: string) => { const data = parts.find(p => p.mimeType === type)?.body.data; return data && Buffer.from(data, 'base64url').toString().replace(/\r\n/g, '\n') }
  return { m, html: part('text/html'), text: part('text/plain')!, header: (name: string) => fake.header(mail.id, name), row: db.select().from(emailSends).where(eq(emailSends.messageId, m.id)).get()! }
}
const link = (token: string, i: number, url: string) => `${PAGE}/c/${token}/${i}/${createHmac('sha256', KEY).update(`${token}\n${i}\n${url}`).digest('base64url')}?u=${encodeURIComponent(url)}`

describe('what goes out', () => {
  it('counts opens and links of a campaign, and keeps what it says', async () => {
    const { m, html, text, header, row } = await send({ origin: { workflowId: campaign(), stepId: 's1', tracksOpens: true, tracksClicks: true } })
    const [a, b] = [link(row.token, 0, 'https://acme.com/a?x=1&y=2'), link(row.token, 1, 'https://acme.com/b')]
    expect(row).toMatchObject({ links: ['https://acme.com/a?x=1&y=2', 'https://acme.com/b'], tracksOpens: true, tracksClicks: true })
    expect(html).toContain(`<a href="${a}">our site</a>, <a class="b" href="${b}">https://acme.com/b</a>, <a href="${b}">again</a>, <a href="mailto:me@acme.test">mail</a> or <a href="tel:+1555">call</a>`)
    expect(html).toContain(`<img src="${PAGE}/o/${row.token}.gif"`)
    expect(text).toContain(`Hi our site (${a}), see ${b}. Mail me@acme.test`)
    // The way out comes last, below the signature, and is not a counted link.
    expect(text.trim().endsWith('Acme\n\nNot a fit? Just reply "stop" and I will not email again.')).toBe(true)
    expect(html!.indexOf('Not a fit?')).toBeGreaterThan(html!.indexOf('Acme<'))
    expect(header('List-Unsubscribe')).toBe(`<${PAGE}/u/${row.token}>, <mailto:robin@gmail.com?subject=unsubscribe%20${row.token}>`)
    expect(header('List-Unsubscribe-Post')).toBe('List-Unsubscribe=One-Click')
    // The CRM keeps and shows it the way it was written.
    expect(getMessage(m.id)).toMatchObject({ html: HTML, body: TEXT })
  })
  it('leaves what you write by hand exactly as it is', async () => {
    const { html, text, header } = await send({}, 'me')
    expect(html).toBe(`${HTML}<br><div>Robin<br>Acme</div>`)
    expect(text.trim()).toBe(`${TEXT}\n\nRobin\nAcme`)
    expect([header('List-Unsubscribe'), header('List-Unsubscribe-Post')]).toEqual([undefined, undefined])
  })
  it('gives an email to many people a way out, and whoever uses it gets no more of them', async () => {
    const toMany = async (contactId = person()) => { const m = await runAs({ actor: 'me', runId: 'many:news', depth: 0 }, () => sendMessage({ contactId, channel: 'email', subject: 'News', body: TEXT, html: HTML })); return { m, contactId, mail: fake.mail.get(m.providerId!)!, row: db.select().from(emailSends).where(eq(emailSends.messageId, m.id)).get()! } }
    const read = (mail: { payload: { parts?: { mimeType: string; body: { data?: string } }[] } }) => mail.payload.parts!.map(p => Buffer.from(p.body.data!, 'base64url').toString()).join('\n')
    const one = await toMany()
    expect(read(one.mail)).toContain(`<a href="${PAGE}/u/${one.row.token}"`)
    expect(read(one.mail)).toContain(`Unsubscribe: ${PAGE}/u/${one.row.token}`)
    // Nobody asked to count anything, so nothing is.
    expect(read(one.mail)).not.toMatch(/\.gif|\/c\//)
    expect(fake.header(one.mail.id, 'List-Unsubscribe-Post')).toBe('List-Unsubscribe=One-Click')
    removeSetting('cloud')
    const two = await toMany()
    expect(read(two.mail)).toContain('Reply "stop" if you do not want these emails.')
    expect(fake.header(two.mail.id, 'List-Unsubscribe')).toBe(`<mailto:robin@gmail.com?subject=unsubscribe%20${two.row.token}>`)
    const others = [two.contactId, person()], left = () => { const c = checkMany({ ids: others, channel: 'email', subject: 'News', body: 'x' }); return [c.ready.length, c.optedOut + c.blocked] }
    const stop = (m: { toAddress: string | null; threadId: string | null }) => { receiveMessage({ channel: 'email', from: m.toAddress!, provider: 'gmail', providerId: crypto.randomUUID(), threadId: m.threadId ?? undefined, subject: 'Re: News', body: 'Stop' }); return eventsSettled() }
    expect(left()).toEqual([2, 0])
    await stop(two.m)
    expect(left()).toEqual([1, 1])
    // What you wrote to one person is between you and them.
    const byHand = await send({}, 'me')
    await stop(byHand.m)
    expect(checkMany({ ids: [byHand.m.contactId], channel: 'email', subject: 'News', body: 'x' }).ready).toHaveLength(1)
  })
  it('gives workflow emails a way out that mail apps show, and counts only when asked', async () => {
    const quiet = await send({ origin: { workflowId: 'w', stepId: 'x' } }, 'workflow')
    expect(quiet.header('List-Unsubscribe')).toContain('/u/')
    expect(quiet.html).toBe(`${HTML}<br><div>Robin<br>Acme</div>`)
    const counted = await send({ origin: { workflowId: 'w', stepId: 'x', tracksOpens: true } }, 'workflow')
    expect(counted.html).toContain('.gif')
    expect(counted.html).toContain('href="https://acme.com/a?x=1&amp;y=2"')
  })
  it('works without the public page: nothing to count, and unsubscribing goes by email', async () => {
    removeSetting('cloud')
    const { html, text, header, row } = await send({ origin: { workflowId: campaign({ optOut: 'link' }), stepId: 's1', tracksOpens: true, tracksClicks: true } })
    expect(html).not.toMatch(/workers\.dev|\.gif/)
    expect(header('List-Unsubscribe')).toBe(`<mailto:robin@gmail.com?subject=unsubscribe%20${row.token}>`)
    expect(header('List-Unsubscribe-Post')).toBeUndefined()
    expect(text).toContain('Just reply "stop"')
    // An email that could not be counted must not pull the open rate down.
    expect(row).toMatchObject({ tracksOpens: false, tracksClicks: false, links: [] })
  })
  it('sends plain text without a picture when the campaign wants that', async () => {
    const id = campaign({ textOnly: 'first' }), contactId = person(), origin = { workflowId: id, tracksOpens: true, tracksClicks: false }
    // The first one they get, whichever step it is.
    const first = await send({ contactId, origin: { ...origin, stepId: 's2' } }), second = await send({ contactId, origin: { ...origin, stepId: 's1' } })
    expect(first.html).toBeUndefined()
    expect(first.row.tracksOpens).toBe(false)
    expect(second.html).toContain('.gif')
    expect((await send({ origin: { ...origin, workflowId: campaign({ textOnly: 'all' }), stepId: 's2' } })).html).toBeUndefined()
  })
  it('says no to more emails the way the campaign asks', async () => {
    const as = (settings: Partial<EmailSettings>) => send({ origin: { workflowId: campaign(settings), stepId: 's1' } })
    const plain = await as({ optOut: 'link' })
    expect(plain.html).toContain(`<a href="${PAGE}/u/${plain.row.token}" style="color:#8a8a8a">Unsubscribe</a>`)
    expect(plain.text).toContain(`Unsubscribe: ${PAGE}/u/${plain.row.token}`)
    expect((await as({ optOut: 'link', optOutText: 'No more <emails>' })).html).toContain('>No more &lt;emails&gt;</a>')
    const none = await as({ optOut: 'none' })
    expect(none.text.trim().endsWith('Acme')).toBe(true)
    expect(none.header('List-Unsubscribe')).toContain('/u/')
    expect((await as({ optOut: 'line', optOutText: 'Tell me to go away.' })).text).toContain('Tell me to go away.')
  })
  it('makes links out of an email that is only text, without letting it be markup', async () => {
    const { html, row } = await send({ body: 'See https://acme.com/wiki_(x) (or https://acme.com/y).\n<b>no</b> https://a.co/?q="1', html: undefined, origin: { workflowId: 'w', stepId: 'x', tracksClicks: true } }, 'workflow')
    expect(row.links).toEqual(['https://acme.com/wiki_(x)', 'https://acme.com/y', 'https://a.co/?q='])
    expect(html).toContain('>https://acme.com/wiki_(x)</a> (or <a')
    expect(html).toContain('&lt;b&gt;no&lt;/b&gt;')
  })
})

describe('what the CRM shows', () => {
  it('takes our pixel and links out of an answer that quotes us', async () => {
    const { m, html, text, row } = await send({ origin: { workflowId: campaign(), stepId: 's1', tracksOpens: true, tracksClicks: true } })
    const quoted = `<p>Sounds good</p><blockquote>${html!.replace(`src="${PAGE}`, `src="https://ci3.googleusercontent.com/meips/abc=s0-d-e1-ft#${PAGE}`)}</blockquote><img src="https://their.com/logo.png">`
    const got = receiveMessage({ channel: 'email', from: m.toAddress!, provider: 'gmail', providerId: crypto.randomUUID(), subject: 'Re: Hello', html: quoted, body: `Sounds good\n> ${text}` })!
    const stored = db.select().from(messages).where(eq(messages.id, got.id)).get()!
    for (const shown of [stored.html!, stored.body]) expect(shown).not.toMatch(new RegExp(`/(c|o)/${row.token}`))
    expect(stored.html).toContain('<a href="https://acme.com/a?x=1&amp;y=2">our site</a>')
    expect(stored.html).toContain('https://their.com/logo.png')
    expect(stored.body).toContain('Hi our site (https://acme.com/a?x=1&y=2), see https://acme.com/b. Mail')
  })
  it('also when Outlook wrapped the link, or the page had another address', () => {
    const counted = link('abcdefghijklmnop', 3, 'https://acme.com/a?x=1&y=2')
    const wrapped = `https://nam02.safelinks.protection.outlook.com/?url=${encodeURIComponent(counted)}&data=05%7C02&reserved=0`
    expect(undress(`<a href="${wrapped.replace(/&/g, '&amp;')}">x</a>`, true)).toBe('<a href="https://acme.com/a?x=1&amp;y=2">x</a>')
    expect(undress(`see ${counted.replace('go.acme', 'page.old')} and`)).toBe('see https://acme.com/a?x=1&y=2 and')
  })
  it('never makes anything out of a link that was made up', () => {
    const sig = 'x'.repeat(43), bad = (u: string) => `<a href="https://evil.com/c/abcdefghijklmnop/0/${sig}?u=${u}">x</a>`
    expect(undress(bad(encodeURIComponent('https://a.com/"><script>alert(1)</script>')), true)).not.toContain('<script')
    for (const u of [encodeURIComponent('javascript:alert(1)'), '%E0%A4%A']) expect(undress(bad(u), true)).toBe(bad(u))
    expect(undress('<p>https://acme.com/c/1</p><img src="/o/x.gif">', true)).toBe('<p>https://acme.com/c/1</p><img src="/o/x.gif">')
  })
  it('stays quick with awkward input', () => {
    const started = performance.now()
    for (const s of ['http://'.repeat(150_000), '<img '.repeat(200_000), 'https://a.b/c/abcdefghijklmnop/0/'.repeat(30_000), `https://a.b/${'%2Fc%2F'.repeat(100_000)}`, `<img ${'/o/abcdefghijklmnop.gif'.repeat(40_000)}`]) { undress(s, true); undress(s) }
    expect(performance.now() - started).toBeLessThan(3_000)
  })
})

it('gives the same links when a failed email is tried again', async () => {
  const { m, row } = await send({ origin: { workflowId: campaign(), stepId: 's1', tracksOpens: true, tracksClicks: true } })
  expect(dress(getMessage(m.id)).html).toBe(dress(getMessage(m.id)).html)
  expect(db.select().from(emailSends).where(eq(emailSends.messageId, m.id)).get()!.links).toEqual(row.links)
})
