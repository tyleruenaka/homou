import { createHmac } from 'node:crypto'
import Sqlite from 'better-sqlite3'
import { eq } from 'drizzle-orm'
import { JSDOM } from 'jsdom'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { sealOf, TABLES as BOOKING_TABLES } from '../cloud/booking.ts'
import { formHtmlPage } from '../cloud/form-page.ts'
import { FORM_TABLES } from '../cloud/forms.ts'
import { siteText, TABLES, type Env } from '../cloud/store.ts'
import page from '../cloud/worker.ts'
import { app } from '../server/app.ts'
import { activities, db, files as fileRows, members, notifications } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { eventsSettled, onEvent, type CrmEvent } from '../server/lib/bus.ts'
import { removeSetting, setAccount, setSecret, setSetting } from '../server/lib/settings.ts'
import { stopAll } from '../server/lib/ticker.ts'
import * as cloud from '../server/providers/cloud.ts'
import { timing, useFakeCloudflare } from '../server/providers/cloud-setup.ts'
import { pointAtFakeGoogle } from '../server/providers/google-auth.ts'
import { consentFor } from '../server/services/consent.ts'
import { createContact, findByAddress, getContact } from '../server/services/contacts.ts'
import { listFields } from '../server/services/fields.ts'
import { readFile } from '../server/services/files.ts'
import { answersCsv, copyForm, deleteForm, draftDoc, formDoc, formStats, getForm, listAnswers, listForms, makeForm, publishForm, sealFor, startForms, takeForm, TEMPLATES, updateForm } from '../server/services/forms.ts'
import { problemsOf, toContent } from '../server/services/form-writer.ts'
import { listOpportunities, listPipelines } from '../server/services/opportunities.ts'
import { resolveTag } from '../server/services/tags.ts'
import { deleteContacts } from '../server/services/trash.ts'
import { sendNotices } from '../server/services/notices.ts'
import { START } from '../shared/form-kit/templates.ts'
import { FORM_SCRIPT, formScript } from '../shared/form-kit/script.ts'
import { formHtml } from '../shared/form-kit/render.ts'
import { checkAnswers, endFor, fits, formProblems, sayAnswer, scoreOf, screensOf, wayOf, withTexts } from '../shared/form-kit/rules.ts'
import type { FormContent, FormDoc, FormEvent, FormField } from '../shared/forms.ts'
import { FIRST_ID } from '../shared/team.ts'
import { consentTexts } from '../shared/widget.ts'
import { fakeD1, FakeCloudflare } from './cloud-fake.ts'
import { FakeGoogle } from './google-fake.ts'

const LOOK: FormContent['look'] = { color: '#2563eb', corners: 'soft', theme: 'auto', labels: 'above' }
const f = (id: string, type: FormField['type'], more: Partial<FormField> = {}): FormField => ({ id, type, label: `Label ${id}`, ...more })
const options = (...points: number[]) => points.map((n, i) => ({ id: `o${i + 1}`, label: `Choice ${i + 1}`, points: n }))
const content = (steps: FormContent['steps'], more: Partial<FormContent> = {}): FormContent => ({ steps, one: false, button: 'Send', ends: [{ id: 'thanks', title: 'Thank you', text: 'We got it.' }], look: LOOK, progress: true, showScore: false, ...more })
const texts = consentTexts({ legal: 'Acme LLC', topics: '', offers: '', extra: '' }), ORIGIN = 'https://acme.test'
const docOf = (c: FormContent, more: Partial<FormDoc> = {}): FormDoc => ({ id: 'form-1', name: 'Quote', kind: 'form', content: withTexts(c, true), business: 'Acme', legal: 'Acme LLC', texts, privacyUrl: `${ORIGIN}/privacy`, termsUrl: `${ORIGIN}/terms`, closed: '', closedText: 'We are full.', rev: 'r1', ...more })
const CONTACT = content([{ id: 's1', fields: [f('name', 'name', { required: true }), f('email', 'email', { required: true }), f('phone', 'phone'), f('message', 'longtext')] }])

describe('the rules', () => {
  const is = (field: string, op: 'is' | 'is_not' | 'has' | 'filled' | 'empty' | 'more' | 'less', value = '') => ({ match: 'all' as const, when: [{ field, op, value }] })
  it('compare what people wrote the way they would expect', () => {
    const a = { city: ' Reno ', many: ['o1', 'other:Tiles'], n: '1,200', day: '2026-05-01', none: '' }
    const yes: [string, Parameters<typeof is>[1], string][] = [['city', 'is', 'reno'], ['city', 'has', 'en'], ['many', 'has', 'o1'], ['many', 'has', 'other'], ['many', 'is_not', 'o2'], ['n', 'more', '900'], ['n', 'less', '1300'], ['day', 'more', '2026-04-30'], ['none', 'empty', ''], ['city', 'filled', ''], ['none', 'is_not', 'x']]
    const no: typeof yes = [['many', 'has', 'o'], ['none', 'more', '0'], ['none', 'less', '5'], ['n', 'more', ''], ['city', 'is', 'Ren'], ['none', 'filled', '']]
    for (const [field, op, value] of yes) expect(fits(is(field, op, value), a), `${field} ${op} ${value}`).toBe(true)
    for (const [field, op, value] of no) expect(fits(is(field, op, value), a), `${field} ${op} ${value}`).toBe(false)
    expect(fits({ match: 'any', when: [...is('city', 'is', 'x').when, ...is('n', 'more', '1').when] }, a)).toBe(true)
    expect([fits(null, a), fits({ match: 'all', when: [] }, a)]).toEqual([true, true])
  })
  const c = content([
    { id: 's1', fields: [f('kind', 'choice', { options: options(1, 2, 3), required: true }), f('why', 'text', { required: true, showIf: is('kind', 'is', 'o2') }), f('deep', 'text', { required: true, showIf: is('why', 'filled') })], jumps: [{ rule: is('kind', 'is', 'o3'), to: 's3' }, { rule: is('kind', 'is', 'o1'), to: 'no' }] },
    { id: 's2', fields: [f('two', 'text', { required: true })] }, { id: 's3', fields: [f('first', 'first_name', { half: true }), f('last', 'last_name', { half: true }), f('phone', 'phone'), f('texts', 'consent'), f('note', 'words'), f('end', 'text', { required: true })] },
  ], { ends: [{ id: 'thanks', title: 'Yes', text: '' }, { id: 'no', title: 'No', text: '', notFit: true }] })
  it('leave out what is not asked, and forget what was written there before', () => {
    const steps = (a: Record<string, string>) => wayOf(c, a).steps.map(s => `${s.step.id}:${s.fields.map(x => x.id)}`)
    expect(steps({ kind: 'o2', why: 'x' })).toEqual(['s1:kind,why,deep', 's2:two', 's3:first,last,phone,texts,note,end'])
    expect(steps({ kind: 'o3', why: 'x', deep: 'y' })).toEqual(['s1:kind', 's3:first,last,phone,texts,note,end'])
    const jumped = checkAnswers(c, { kind: 'o3', why: 'x', deep: 'y', two: 'z', end: 'done', extra: 'no such question' })
    expect(jumped).toMatchObject({ values: { kind: 'o3', end: 'done' }, errors: {}, end: 'thanks' })
    expect(checkAnswers(c, { kind: 'o1', end: 'done' })).toMatchObject({ values: { kind: 'o1' }, errors: {}, end: 'no' })
    expect(Object.keys(checkAnswers(c, { kind: 'o2' }).errors)).toEqual(['why', 'two', 'end'])
  })
  it('put one question on a screen, with what belongs to it', () => {
    expect(screensOf(wayOf(c, { kind: 'o3' }), true).map(s => s.fields.map(x => x.id))).toEqual([['kind'], ['first', 'last'], ['phone', 'texts'], ['note', 'end']])
    expect(screensOf(wayOf(c, { kind: 'o3' }), false)).toHaveLength(2)
  })
  it('add up points and find the result', () => {
    const quiz = content([{ id: 's', fields: [f('a', 'choice', { options: options(1, 5) }), f('b', 'choices', { options: options(2, 3, -1), max: 2 }), f('c', 'scale', { min: 1, max: 5 }), f('d', 'text')] }], { ends: [{ id: 'low', title: '', text: '', from: 0, to: 6 }, { id: 'high', title: '', text: '', from: 7 }] })
    expect(scoreOf(quiz, { a: 'o2', b: ['o1', 'o3'], c: '4', d: '100' })).toEqual({ score: 10, most: 15 })
    expect([endFor(quiz, { a: 'o1' })!.id, endFor(quiz, { a: 'o2', c: '5' })!.id]).toEqual(['low', 'high'])
  })
  it('find the result also between two whole numbers', () => {
    const result = (id: string, from: number, to?: number) => ({ id, title: id, text: '', from, to }), quiz = content([{ id: 's', fields: [f('a', 'choice', { options: options(6.5, 9.5, 0.1, -3) }), f('b', 'choice', { options: options(0.2, 0) })] }], { ends: [result('low', 0, 3), result('mid', 4, 6), result('high', 7, 9), result('top', 10)] })
    expect(['o1', 'o2', 'o3', 'o4'].map(a => endFor(quiz, { a, b: 'o2' })!.id)).toEqual(['mid', 'high', 'low', 'low'])
    expect(scoreOf(quiz, { a: 'o3', b: 'o1' }).score).toBe(0.3)
  })
  it('find the result picked most often, when answers belong to results', () => {
    const cakes = ['chocolate', 'lemon', 'vanilla'].map(id => ({ id, title: id, text: '' })), pick = (...to: (string | undefined)[]) => to.map((end, i) => ({ id: `o${i + 1}`, label: `Choice ${i + 1}`, points: 9 - i, end }))
    const quiz = content([{ id: 's', fields: [f('a', 'choice', { options: pick('chocolate', 'lemon', 'vanilla') }), f('b', 'choice', { options: pick('vanilla', 'lemon', undefined) }), f('c', 'choices', { options: pick('lemon', 'vanilla') }), f('d', 'yesno', { options: [{ id: 'yes', label: 'Yes', end: 'vanilla' }] })] }], { by: 'picks', ends: [{ id: 'no', title: 'No', text: '', notFit: true }, ...cakes] })
    const got = (a: Record<string, string | string[]>) => endFor(quiz, a)!.id
    expect([got({ a: 'o2', b: 'o2', c: ['o1', 'o2'] }), got({ a: 'o1', b: 'o3', c: ['o2'], d: 'yes' }), got({ a: 'o3', b: 'o2' }), got({})]).toEqual(['lemon', 'vanilla', 'lemon', 'chocolate'])
    expect(formProblems(quiz, 'quiz')).toEqual([])
    expect(formProblems({ ...quiz, ends: [...quiz.ends, { id: 'carrot', title: 'Carrot', text: '' }] }, 'quiz')).toMatchObject([{ text: 'No answer belongs to "Carrot" yet, so nobody gets it', end: 'carrot', unfilled: 'warn' }])
    const none = formProblems({ ...quiz, steps: [{ id: 's', fields: [f('a', 'choice', { options: options(1, 2) })] }] }, 'quiz')
    expect(none).toMatchObject([{ text: 'No answer belongs to a result yet, so everybody gets the same one', field: 'a' }])
    expect(none[0].unfilled).toBeUndefined()
  })
  it('say a day the way people do', () => {
    expect(['2027-01-15', 'soon'].map(value => sayAnswer({ type: 'date', value }))).toEqual(['Fri, Jan 15, 2027', 'soon'])
  })
  it('say in plain words what is wrong, and tidy up the rest', () => {
    const all = content([{ id: 's', fields: [f('n', 'name'), f('e', 'email'), f('p', 'phone'), f('w', 'website'), f('num', 'number', { min: 2, max: 9 }), f('d', 'date'), f('sel', 'select', { options: options(0, 0), other: true }), f('m', 'choices', { options: options(0, 0, 0), min: 2 }), f('s', 'scale', { min: 1, max: 5 }), f('a', 'accept', { required: true }), f('ad', 'address', { required: true })] }])
    expect(checkAnswers(all, { n: 'see www.spam.test', e: 'x@y', p: '555', w: 'nothing', num: '12', d: '2026-02-99', sel: 'other:', m: ['o1'], s: '9', ad: ['', 'Reno', '', ''] }).errors).toEqual({
      n: 'Only the name, without links', e: 'This does not look like an email address', p: 'Add the area code, or start with + and the country code', w: 'This does not look like a web address', num: 'At most 9', d: 'Pick a day', m: 'Pick at least 2', a: 'Tick this to go on', ad: 'Fill in the street',
    })
    expect(checkAnswers(all, { n: ' Anna\u200b  Lee ', e: 'Anna@Client.TEST', p: '(415) 555-0123', w: 'client.test', num: '$2,5', sel: 'other: Tiles', m: ['o1', 'o2', 'o1', 'x'], a: 'yes', ad: ['1 Main St', 'Reno', 'NV', '89501'] }).values).toEqual({ n: 'Anna Lee', e: 'anna@client.test', p: '(415) 555-0123', w: 'https://client.test', sel: 'other: Tiles', m: ['o1', 'o2'], a: 'yes', ad: ['1 Main St', 'Reno', 'NV', '89501'], num: '2.5' })
    expect(checkAnswers(withTexts(CONTACT, true), { name: 'A', email: 'a@b.test' }, true).errors).toEqual({ phone: 'Add your phone number to get texts' })
  })
  it('count a tick about texts only where it was asked, next to a number', () => {
    const c = withTexts(content([{ id: 's', fields: [f('call', 'yesno'), f('phone', 'phone', { required: true, showIf: is('call', 'is', 'yes') })] }]), true), tel = '(415) 555-0123'
    expect(checkAnswers(c, { call: 'yes', phone: tel }, true)).toMatchObject({ errors: {}, texts: true })
    expect(checkAnswers(c, { call: 'no', phone: tel }, true)).toMatchObject({ values: { call: 'no' }, errors: {}, texts: false })
    expect(checkAnswers(content([{ id: 's', fields: [f('mail', 'email'), f('t', 'consent')] }]), { mail: 'a@b.test' }, true)).toMatchObject({ errors: {}, texts: false })
  })
  it('leave out a screen on which nothing would stand', () => {
    const pets = content([{ id: 's1', fields: [f('any', 'yesno')] }, { id: 's2', title: 'Your pets', fields: [f('which', 'text', { showIf: is('any', 'is', 'yes') })] }, { id: 's3', title: 'Nearly there', fields: [] }, { id: 's4', fields: [] }, { id: 's5', fields: [f('mail', 'email')] }])
    for (const one of [false, true]) {
      expect(screensOf(wayOf(pets, { any: 'no' }), one).map(s => s.step.id)).toEqual(['s1', 's3', 's5'])
      expect(screensOf(wayOf(pets, { any: 'yes' }), one).map(s => s.step.id)).toEqual(['s1', 's2', 's3', 's5'])
    }
    expect(screensOf(wayOf(content([{ id: 'only', fields: [f('a', 'text', { showIf: is('b', 'filled') })] }]), {}), false)).toHaveLength(1)
  })
  it('know what is still missing before a form can go online', () => {
    expect(formProblems(content([{ id: 's', fields: [] }]), 'form').map(p => p.text)).toEqual(['Add at least one question'])
    expect(formProblems(content([{ id: 's', fields: [f('a', 'choice', { options: options(1) }), f('b', 'text', { label: ' ', showIf: is('gone', 'filled') })], jumps: [{ rule: is('a', 'filled'), to: 'gone' }] }]), 'form').map(p => p.field ?? p.step)).toEqual(['a', 'b', 'b', 's'])
    for (const t of TEMPLATES) expect(formProblems(t.content, t.kind, t.name), t.name).toEqual([])
    expect(formProblems(content([{ id: 's', fields: [f('m', 'email'), f('t', 'consent')] }]), 'form')).toMatchObject([{ field: 't', text: expect.stringContaining('need a phone number') }])
  })
  it('notice the words a new form starts with: results of a quiz have to be written, the rest is only pointed out', () => {
    const left = (c: FormContent, kind: 'form' | 'survey' | 'quiz', name = 'Mine') => formProblems(c, kind, name).map(p => [p.field ?? p.end ?? 'name', p.unfilled])
    expect(left(START.quiz, 'quiz', 'New quiz 2')).toEqual([['q1', 'warn'], ['low', 'stop'], ['high', 'stop'], ['name', 'warn']])
    expect(left({ ...START.quiz, steps: [{ id: 's', fields: [f('a', 'choice', { options: options(1, 2) })] }], ends: [{ id: 'low', title: 'Chocolate', text: 'Say what it means, and what to do next.', from: 0, to: 1 }, { id: 'high', title: 'Lemon', text: 'Bake one.', from: 2 }] }, 'quiz')).toEqual([['low', 'stop']])
    expect([left(START.form, 'form'), left(START.survey, 'survey', 'New survey')]).toEqual([[], [['name', 'warn']]])
  })
  it('lead to every ending of every quiz that ships', () => {
    for (const t of TEMPLATES.filter(t => t.kind === 'quiz')) {
      const { most } = scoreOf(t.content, {}), low = t.content.ends[0].from!
      expect([low, t.content.ends.at(-1)!.from! <= most], t.key).toEqual([t.content.steps[0].fields.length, true])
      t.content.ends.reduce((last, e) => { expect(e.from, t.key).toBe(last + 1); return e.to ?? most }, low - 1)
    }
  })
})

function site(...docs: FormDoc[]) {
  const d1 = fakeD1(new Sqlite(':memory:'))
  for (const sql of [...TABLES, ...BOOKING_TABLES, ...FORM_TABLES]) d1.sqlite.exec(sql)
  for (const doc of docs) d1.sqlite.prepare('insert into docs values (?, ?)').run(`form:${doc.id}`, JSON.stringify(doc))
  const env = { DB: d1, SYNC_KEY: 'sync', SIGN_KEY: 'sign' } as Env
  const visit = (path: string, init: { body?: BodyInit; headers?: Record<string, string>; ip?: string } = {}) => page.fetch(new Request(`${ORIGIN}${path}`, { method: init.body === undefined ? 'GET' : 'POST', headers: { 'cf-connecting-ip': init.ip ?? `10.1.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Mobile Safari/604.1', ...(typeof init.body === 'string' && { 'content-type': 'text/plain' }), ...init.headers }, body: init.body }), env, { waitUntil() {} })
  const ticket = async (id = 'form-1') => ((await (await visit(`/f/${id}/start`)).json()) as { ticket: string }).ticket
  const seal = () => sealOf(env, texts, { privacy: `${ORIGIN}/privacy`, terms: `${ORIGIN}/terms` })
  const send = async (answers: Record<string, unknown>, more: Record<string, unknown> = {}, init: { ip?: string; wait?: number; id?: string } = {}) => {
    const t = await ticket(init.id)
    vi.setSystemTime(Date.now() + (init.wait ?? 5_000))
    const res = await visit(`/f/${init.id ?? 'form-1'}`, { ip: init.ip, body: JSON.stringify({ id: crypto.randomUUID(), ticket: t, extra: '', answers, info: false, marketing: false, seal: await seal(), said: JSON.stringify([texts, { privacy: `${ORIGIN}/privacy`, terms: `${ORIGIN}/terms` }]), timezone: 'Europe/Berlin', seconds: 42, visit: { page: 'https://shop.test/quote?email=x@y.test', source: 'ig', medium: 'paid' }, ...more }) })
    return { status: res.status, ...await res.json() as any }
  }
  const events = () => d1.sqlite.prepare("select data from events where kind = 'form' order by n").all().map((r: any) => JSON.parse(r.data) as FormEvent)
  return { d1, visit, send, events, ticket }
}
const ANNA = { name: 'Anna Lee', email: 'anna@client.test', phone: '(415) 555-0123', message: 'What does it cost?' }
const clock = () => { beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-24T15:00:00Z') }) }); afterEach(() => { vi.useRealTimers() }) }

describe('on the internet', () => {
  clock()
  it('a form can be read, framed anywhere and runs nothing but its own script', async () => {
    const s = site(docOf(CONTACT)), res = await s.visit('/f/form-1'), html = await res.text(), csp = res.headers.get('content-security-policy')!
    expect([res.status, res.headers.get('x-robots-tag')]).toEqual([200, 'noindex'])
    expect(csp).toContain('frame-ancestors *')
    const nonce = /script-src 'nonce-(\w+)'/.exec(csp)![1], tags = [...html.matchAll(/<script[^>]*>/g)].map(m => m[0])
    expect(tags).toEqual([`<script nonce="${nonce}">`])
    const { document } = new JSDOM(html).window, boxes = [...document.querySelectorAll<HTMLInputElement>('.hf-texts input')]
    expect([...document.querySelectorAll('*')].flatMap(e => e.getAttributeNames()).filter(n => n === 'style' || n.startsWith('on'))).toEqual([])
    expect(boxes.map(b => [b.name, b.checked, b.required])).toEqual([['info', false, false], ['marketing', false, false]])
    expect([...document.querySelectorAll('.hf-texts .hf-box')].map(b => b.textContent)).toEqual([texts.info, texts.marketing].map(t => t.replace(/[[\]]/g, '')))
    expect([...document.querySelectorAll('.hf-texts a')].map(a => a.getAttribute('href'))).toEqual([`${ORIGIN}/privacy`, `${ORIGIN}/terms`, `${ORIGIN}/privacy`, `${ORIGIN}/terms`])
    expect((await s.visit('/f/gone')).status).toBe(404)
    const popup = await (await s.visit('/f/form-1/popup.js')).text(), outside = new JSDOM('<a href="x" data-form="form-1">Quote</a><a class="mine" href="x" data-form="form-1">Quote</a>', { runScripts: 'outside-only' })
    outside.window.eval(popup)
    expect([...outside.window.document.querySelectorAll('a')].map(a => a.style.background)).toEqual(['rgb(37, 99, 235)', ''])
    for (const path of ['embed.js', 'popup.js']) { const js = await (await s.visit(`/f/form-1/${path}`)).text(); expect(js).toContain(`${ORIGIN}/f/form-1?embed=auto`); expect(() => new Function(js)).not.toThrow() }
  })
  it('an answer waits for the CRM with where it came from and what was agreed to', async () => {
    const s = site(docOf(CONTACT)), res = await s.send({ ...ANNA, hacked: 'x' }, { info: true })
    expect(res).toEqual({ status: 200, ok: true, end: 'thanks', score: 0, most: 0 })
    const [e] = s.events()
    expect(e).toMatchObject({ formId: 'form-1', answers: ANNA, files: [], score: null, end: 'thanks', timezone: 'Europe/Berlin', visit: { page: 'https://shop.test/quote', source: 'Instagram ads', device: 'Phone', seconds: 42 }, agreed: { info: true, marketing: false, texts } })
    expect(e.agreed!.ip).toMatch(/^10\./)
    expect(JSON.stringify(e)).not.toContain('hacked')
  })
  it('takes an answer whose question about texts was hidden again, and agrees to nothing', async () => {
    const s = site(docOf(content([{ id: 's1', fields: [f('email', 'email'), f('call', 'yesno'), f('phone', 'phone', { required: true, showIf: { match: 'all', when: [{ field: 'call', op: 'is', value: 'yes' }] } })] }])))
    expect((await s.send({ email: 'anna@client.test', call: 'no', phone: ANNA.phone }, { info: true, marketing: true })).status).toBe(200)
    expect((await s.send({ email: 'anna@client.test', call: 'yes', phone: ANNA.phone }, { info: true })).status).toBe(200)
    expect(s.events().map(e => [e.answers.phone, e.agreed?.info])).toEqual([[undefined, undefined], [ANNA.phone, true]])
  })
  it('turns away machines, strangers’ words and what does not fit', async () => {
    const s = site(docOf(CONTACT))
    expect(await s.send(ANNA, { extra: 'x' })).toMatchObject({ status: 400 })
    expect(await s.send(ANNA, {}, { wait: 500 })).toMatchObject({ status: 409, code: 'stale' })
    expect(await s.send(ANNA, { ticket: 'made.up' })).toMatchObject({ status: 409, code: 'stale', ticket: expect.any(String) })
    expect(await s.send(ANNA, { id: 'short' })).toMatchObject({ status: 400 })
    expect(await s.send(ANNA, { info: true, said: JSON.stringify([{ info: 'Send me everything', marketing: '' }, { privacy: '', terms: '' }]) })).toMatchObject({ status: 400 })
    expect(await s.send({ name: '', email: 'x' })).toMatchObject({ status: 422, errors: { name: 'Fill in your name', email: 'This does not look like an email address' } })
    expect(await s.send({ ...ANNA, phone: '' }, { marketing: true })).toMatchObject({ status: 422, errors: { phone: 'Add your phone number to get texts' } })
    expect(s.events()).toEqual([])
    const id = crypto.randomUUID()
    expect([(await s.send(ANNA, { id })).status, (await s.send(ANNA, { id })).status, s.events().length]).toEqual([200, 200, 1])
    let last = 200
    for (let i = 0; i < 45 && last === 200; i++) { vi.setSystemTime(Date.now() + 61_000); last = (await s.send(ANNA, {}, { ip: '10.9.9.9' })).status }
    expect(last).toBe(429)
  })
  it('closes at its time, when it is full, and for whoever was here', async () => {
    const s = site(docOf(CONTACT, { closesAt: Date.parse('2026-12-24T15:01:00Z') }), docOf(CONTACT, { id: 'few', limit: 3, taken: 1 }), docOf(CONTACT, { id: 'once', once: true }))
    expect((await s.send(ANNA)).status).toBe(200)
    const t = await s.ticket()
    vi.setSystemTime(Date.parse('2026-12-24T15:02:00Z'))
    expect(await s.send(ANNA, { ticket: t })).toMatchObject({ status: 410, error: 'We are full.' })
    expect((await s.visit('/f/form-1/start')).status).toBe(410)
    expect(await (await s.visit('/f/form-1')).text()).toContain('We are full.')
    for (const status of [200, 200, 410]) expect((await s.send(ANNA, {}, { id: 'few' })).status).toBe(status)
    expect([(await s.send(ANNA, {}, { id: 'once' })).status, await s.send(ANNA, {}, { id: 'once' }), (await s.send({ ...ANNA, email: 'else@client.test' }, {}, { id: 'once' })).status]).toMatchObject([200, { status: 409, code: 'once' }, 200])
  })
  it('keeps the address of the website it is on, and trusts only our own websites about visitors', async () => {
    const s = site(docOf(CONTACT)), key = createHmac('sha256', 'sign').update(siteText('s1')).digest('base64url'), on = { 'x-homou-site': 's1', 'x-homou-key': key }
    expect(await (await s.visit('/f/form-1', { headers: on })).text()).toContain('action="/_homou/f/form-1"')
    expect(await (await s.visit('/f/form-1/embed.js', { headers: on })).text()).toContain(`${ORIGIN}/_homou/f/form-1?embed=auto`)
    expect(await (await s.visit('/f/form-1', { headers: { ...on, 'x-homou-key': 'made-up' } })).text()).toContain('action="/f/form-1"')
  })
  it('works where no script runs: what was typed stays, and mistakes stand next to the field', async () => {
    const s = site(docOf(content([{ id: 's1', fields: [...CONTACT.steps[0].fields, f('pick', 'choices', { options: options(0, 0), other: true }), f('at', 'address'), f('doc', 'file', { required: true })] }])))
    const post = async (more: Record<string, string | File>, from?: string) => {
      const form = new FormData()
      const inputs = from ? [...new JSDOM(from).window.document.querySelectorAll<HTMLInputElement>('input,textarea')].filter(i => i.type !== 'file' && (i.type !== 'checkbox' || i.checked)) : []
      for (const i of inputs) if (!(i.name in more)) form.append(i.name, i.value)
      for (const [k, v] of Object.entries(more)) form.append(k, v)
      const res = await s.visit('/f/form-1', { body: form, headers: { referer: 'https://shop.test/contact' } })
      return { status: res.status, html: await res.text() }
    }
    const first = await post({ a_name: 'Anna "Lee"', a_email: 'anna@client.test', a_pick: 'other', a_pick_other: 'Tiles', info: 'yes', a_doc: new File(['hello'], 'plan.pdf', { type: 'application/pdf' }) })
    expect(first.status).toBe(409)
    expect(first.html).toContain('Almost there')
    expect(first.html).toContain('value="Anna &quot;Lee&quot;"')
    expect(first.html).toContain('plan.pdf')
    vi.setSystemTime(Date.now() + 5_000)
    const second = await post({}, first.html)
    expect(second.status).toBe(422)
    expect(new JSDOM(second.html).window.document.querySelector('[data-field=phone] .hf-bad')!.textContent).toBe('Add your phone number to get texts')
    const third = await post({ a_phone: '4155550123' }, second.html)
    expect([third.status, third.html.includes('We got it.')]).toEqual([200, true])
    expect(s.events()).toMatchObject([{ answers: { name: 'Anna "Lee"', pick: ['other:Tiles'], phone: '4155550123' }, files: [{ field: 'doc', name: 'plan.pdf', size: 5 }], agreed: { info: true }, visit: { page: 'https://shop.test/contact' } }])
  })
  it('takes files in pieces, only for a form that asks, and only whole', async () => {
    const s = site(docOf(content([{ id: 's1', fields: [f('email', 'email'), f('pics', 'file', { many: true })] }]))), id = crypto.randomUUID(), t = await s.ticket()
    const piece = (n: number, more = {}, data = 'A'.repeat(n ? 100_952 : 699_052)) => s.visit('/f/form-1/file', { body: `${JSON.stringify({ id, field: 'pics', name: 'a.jpg', mime: 'image/jpeg', size: 600_000, n, of: 2, ticket: t, ...more })}\n${data}` }).then(r => r.status)
    expect([await piece(0, { ticket: 'x' }), await piece(0, { field: 'email' }), await piece(0, { size: 20_000_000 }), await piece(0, { of: 99 }), await piece(1), await piece(0)]).toEqual([409, 400, 400, 400, 400, 200])
    expect(await s.send({ pics: [id] })).toMatchObject({ status: 422, errors: { pics: 'This file did not arrive. Add it again' } })
    expect(await piece(1)).toBe(200)
    expect((await s.send({ pics: [id] })).status).toBe(200)
    expect((await s.send({ pics: [id] })).status).toBe(422)
    const key = { authorization: 'Bearer sync' }
    expect((await s.visit(`/sync/form-file?id=${id}&n=0`)).status).toBe(401)
    expect(await (await s.visit(`/sync/form-file?id=${id}&n=1`, { headers: key })).json()).toEqual({ data: 'A'.repeat(100_952), pieces: 2 })
    await s.visit('/sync/form-file', { headers: key, body: JSON.stringify({ done: [id] }) })
    expect([(await s.visit(`/sync/form-file?id=${id}&n=0`, { headers: key })).status, s.d1.sqlite.prepare('select count(*) n from form_pieces').get()]).toEqual([404, { n: 0 }])
  })
})

const open: JSDOM[] = []
function play(doc: FormDoc, answer: (path: string, body: string) => { status?: number; [key: string]: unknown } = () => ({ ok: true, end: 'thanks' }), mode: 'page' | 'preview' = 'page') {
  const asked: { path: string; body: string }[] = [], errors: unknown[] = []
  const dom = new JSDOM(formHtmlPage(doc, { api: '', nonce: 'n', id: crypto.randomUUID(), ticket: 't', preview: mode === 'preview' }), { runScripts: 'dangerously', url: `${ORIGIN}/f/form-1?utm_source=google&ref=card`, beforeParse(w) {
    Object.assign(w, { matchMedia: () => ({ matches: false }), ResizeObserver: class { observe() {} }, setTimeout: (go: () => void) => setTimeout(go), fetch: async (path: string, init: { body: string } = { body: '' }) => { asked.push({ path, body: init.body }); const { status = 200, ...said } = answer(path, init.body); return { ok: status < 400, status, json: async () => said } } })
    w.Element.prototype.scrollIntoView = () => {}
    w.addEventListener('error', e => errors.push(e.error))
  } })
  open.push(dom)
  const { document } = dom.window, wait = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setTimeout(r)) }
  const box = (id: string) => document.querySelector<HTMLElement>(`[data-field="${id}"]`)!, shown = () => [...document.querySelectorAll<HTMLElement>('.hf-field')].filter(e => !e.closest('[hidden]')).map(e => e.dataset.field)
  const type = (id: string, value: string) => { const el = box(id).querySelector<HTMLInputElement>('input,textarea,select')!; el.value = value; el.dispatchEvent(new dom.window.Event('input', { bubbles: true })) }
  const pick = async (id: string, value: string, by = 'mouse') => { const el = box(id).querySelector<HTMLInputElement>(`input[value="${value}"]`)!; if (by === 'mouse') el.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true })); el.click(); await wait() }
  const go = async () => { document.querySelector<HTMLElement>('.hf-send')!.click(); await wait() }
  return { document, box, shown, type, pick, go, asked, errors, bad: (id: string) => box(id).querySelector('.hf-bad')!.textContent, button: () => document.querySelector('.hf-send')!.textContent }
}
afterEach(() => { for (const d of open.splice(0)) d.window.close() })

describe('in the browser', () => {
  const rule = (field: string, op: 'is' | 'filled', value = '') => ({ match: 'all' as const, when: [{ field, op, value }] })
  const steps = content([{ id: 's1', title: 'First', fields: [f('kind', 'choice', { options: options(1, 2), required: true })], jumps: [{ rule: rule('kind', 'is', 'o2'), to: 'no' }] }, { id: 's2', fields: [f('yes', 'yesno', { required: true }), f('who', 'text', { required: true, showIf: rule('yes', 'is', 'yes') })] }, { id: 's3', fields: CONTACT.steps[0].fields }], { ends: [{ id: 'thanks', title: 'Thank you', text: '' }, { id: 'no', title: 'Not this time', text: 'Sorry.', notFit: true }], button: 'Ask us' })
  it('goes step by step, on by itself after a click, and back again', async () => {
    const p = play(docOf(steps))
    expect([p.shown(), p.button()]).toEqual([['kind'], 'Next'])
    await p.go()
    expect([p.shown(), p.bad('kind')]).toEqual([['kind'], 'Pick one'])
    await p.pick('kind', 'o1', 'keyboard')
    expect(p.shown()).toEqual(['kind'])
    await p.pick('kind', 'o2')
    expect([p.shown(), p.button()]).toEqual([['kind'], 'Next'])
    await p.pick('kind', 'o1')
    expect(p.shown()).toEqual(['yes'])
    await p.pick('yes', 'yes')
    expect(p.shown()).toEqual(['yes', 'who'])
    await p.go()
    expect(p.bad('who')).toBe('Fill this in')
    p.type('who', 'Bo')
    expect(p.bad('who')).toBe('')
    await p.go()
    expect([p.shown(), p.button(), p.document.querySelector('.hf-progress')!.getAttribute('aria-valuetext')]).toEqual([['name', 'email', 'phone', 'texts', 'message'], 'Ask us', '3 of 3'])
    p.document.querySelector<HTMLElement>('.hf-back')!.click()
    expect(p.shown()).toEqual(['yes', 'who'])
    expect(p.errors).toEqual([])
  })
  it('sends what was asked, and shows the ending the server names', async () => {
    const p = play(docOf(CONTACT), path => (path === '/f/form-1' ? { ok: true, end: 'thanks' } : {})), told: any[] = []
    p.document.addEventListener('homou', e => told.push((e as CustomEvent).detail))
    p.type('name', 'Anna Lee'); p.type('email', 'anna@client.test'); p.type('phone', '415 555 0123')
    p.box('texts').querySelector('input')!.click()
    await p.go()
    await vi.waitFor(() => expect(p.document.querySelector('.hf-end')?.textContent).toContain('Thank you'), 4_000)
    const sent = JSON.parse(p.asked.find(a => a.path === '/f/form-1')!.body)
    expect(sent).toMatchObject({ ticket: 't', extra: '', answers: { name: 'Anna Lee', email: 'anna@client.test', phone: '415 555 0123' }, info: true, marketing: false, visit: { page: `${ORIGIN}/f/form-1`, source: 'google' } })
    expect(JSON.parse(sent.said)[0]).toEqual(texts)
    expect(told).toMatchObject([{ form: 'form-1', what: 'sent' }])
    const goals = p.asked.filter(a => a.path === '/v').map(a => JSON.parse(a.body))
    expect(goals.map(g => [g.f, g.g[0]])).toEqual([['form-1', 'view'], ['form-1', 'start'], ['form-1', 'sent']])
  })
  it('puts what the server refuses next to the field, and says when nothing went through', async () => {
    let said: { status: number; [k: string]: unknown } = { status: 422, errors: { email: 'We know this one' } }
    const p = play(docOf(CONTACT), path => (path === '/f/form-1' ? said : {}))
    p.type('name', 'Anna'); p.type('email', 'anna@client.test')
    await p.go()
    await vi.waitFor(() => expect(p.bad('email')).toBe('We know this one'), 4_000)
    said = { status: 503, error: 'We cannot take answers here right now.' }
    await vi.waitFor(() => expect(p.button()).toBe('Send'))
    await p.go()
    await vi.waitFor(() => expect(p.document.querySelector('.hf-alert')!.textContent).toBe('We cannot take answers here right now.'), 4_000)
    said = { status: 422, errors: { brand_new: 'Fill this in' } }
    await vi.waitFor(() => expect(p.button()).toBe('Send'))
    await p.go()
    await vi.waitFor(() => expect(p.document.querySelector('.hf-alert')!.textContent).toContain('has changed since you opened it'), 4_000)
  })
  it('sends nothing in a preview, and shows the score of a quiz', async () => {
    const quiz = content([{ id: 's', fields: [f('a', 'choice', { options: options(1, 5), required: true }), f('b', 'scale', { min: 1, max: 5, required: true })] }], { one: true, showScore: true, button: 'See it', ends: [{ id: 'low', title: 'Low', text: '', from: 0, to: 5 }, { id: 'high', title: 'High', text: '', from: 6 }] })
    const p = play(docOf(quiz, { kind: 'quiz', texts: null }), undefined, 'preview')
    await p.pick('a', 'o2')
    expect(p.shown()).toEqual(['b'])
    await p.pick('b', '4')
    await p.go()
    const text = p.document.querySelector('.hf-end')!.textContent!
    expect(text).toContain('9 of 10')
    expect(text).toContain('High')
    expect(text).toContain('nothing was sent')
    expect(p.asked).toEqual([])
  })
  it('can stand on a page twice: the words lead to their own boxes, and each has its own steps', () => {
    const doc = docOf(CONTACT), dom = new JSDOM([1, 2].map(n => formHtml(doc, { api: '', mode: 'inline', n })).join(''), { url: ORIGIN }).window.document, ids = [...dom.querySelectorAll('[id]')].map(e => e.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const form of dom.querySelectorAll('form')) for (const l of form.querySelectorAll('label[for]')) expect(form.contains(dom.getElementById(l.getAttribute('for')!))).toBe(true)
    expect(formHtml(doc, { api: '', mode: 'inline', n: 1 })).toBe(formHtml(doc, { api: '', mode: 'inline' }))
  })
  it('says its name in a popup and on its own page, and only to screen readers inside another one', () => {
    const title = (d: FormDoc, more: object) => new JSDOM(formHtmlPage(d, { api: '', nonce: 'n', ...more })).window.document.querySelector('h1')
    const one = content([{ id: 's', title: 'First', fields: [f('a', 'text')] }], { one: true })
    expect([title(docOf(one), {}), title(docOf(CONTACT), { embed: 'light' })].map(h => h && [h.textContent, h.className])).toEqual([['Quote', 'name'], ['Quote', 'sr']])
    expect([formHtml(docOf(one), { api: '', mode: 'popup' }), formHtml(docOf(one, { closed: 'Full.' }), { api: '', mode: 'popup' }), formHtml(docOf(one), { api: '', mode: 'preview', popup: true })].every(html => html.startsWith('<h2 class="hf-name">Quote</h2>'))).toBe(true)
    expect(formHtml(docOf(one), { api: '', mode: 'inline' })).not.toContain('hf-name')
  })
  it('sends no yes to texts for a number that was taken back', async () => {
    const p = play(docOf(content([{ id: 's', fields: [f('call', 'yesno'), f('phone', 'phone', { required: true, showIf: rule('call', 'is', 'yes') })] }])), path => (path === '/f/form-1' ? { ok: true, end: 'thanks' } : {}))
    await p.pick('call', 'yes'); p.type('phone', ANNA.phone); p.box('texts').querySelector('input')!.click()
    await p.pick('call', 'no'); await p.go()
    await vi.waitFor(() => expect(p.document.querySelector('.hf-end')).toBeTruthy(), 4_000)
    expect(JSON.parse(p.asked.find(a => a.path === '/f/form-1')!.body)).toMatchObject({ answers: { call: 'no' }, info: false, marketing: false })
  })
  it('never shows a step on which every question is hidden', async () => {
    const p = play(docOf(content([{ id: 's1', fields: [f('pets', 'yesno')] }, { id: 's2', title: 'Your pets', fields: [f('which', 'text', { showIf: rule('pets', 'is', 'yes') })] }, { id: 's3', fields: [f('mail', 'email')] }])))
    await p.pick('pets', 'no')
    expect([p.shown(), p.button()]).toEqual([['mail'], 'Send'])
  })
  it('leaves the button alone while somebody presses it, or Safari forgets the click', async () => {
    const p = play(docOf(content([{ id: 's1', fields: [f('name', 'text')] }]))), word = p.document.querySelector('.hf-send')!.firstChild
    p.type('name', 'Mia')
    p.box('name').querySelector('input')!.dispatchEvent(new p.document.defaultView!.Event('change', { bubbles: true }))
    expect(p.document.querySelector('.hf-send')!.firstChild).toBe(word)
  })
  it('counts as a new answer when somebody comes back from the thank-you page and sends it again', async () => {
    const one = content([{ id: 's1', fields: [f('name', 'text')] }]), p = play(docOf({ ...one, ends: [{ ...one.ends[0], id: 'thanks', redirect: '#thanks' }] })), ids = () => p.asked.filter(a => a.path === '/f/form-1').map(a => JSON.parse(a.body).id)
    p.type('name', 'Mia')
    await p.go()
    p.document.defaultView!.dispatchEvent(new p.document.defaultView!.Event('pageshow'))
    p.type('name', 'Leo')
    await p.go()
    expect(new Set(ids()).size).toBe(2)
  })
  it('stays closed for somebody who comes back to a form that takes one answer from each person', async () => {
    const one = content([{ id: 's1', fields: [f('name', 'text')] }]), p = play({ ...docOf({ ...one, ends: [{ ...one.ends[0], id: 'thanks', redirect: '#thanks' }] }), once: true })
    p.type('name', 'Mia')
    await p.go()
    p.document.defaultView!.dispatchEvent(new p.document.defaultView!.Event('pageshow'))
    expect(p.document.body.textContent).toContain('You have sent this already')
  })
  it('is one piece of code that can be put anywhere', () => {
    expect(String(formScript)).toBe(FORM_SCRIPT)
    expect(() => new Function(`return (${FORM_SCRIPT})`)()).not.toThrow()
    const tricky = formHtml(docOf(content([{ id: 's', title: '</form><script>', fields: [f('a', 'text', { label: `"><img src=x onerror=1> 'x'`, help: '[ok](https://a.test) [no](javascript:alert)' })] }])), { api: '', mode: 'inline' }), dom = new JSDOM(tricky).window.document
    expect([dom.querySelectorAll('script,img').length, dom.querySelectorAll('.hf-help a').length, dom.querySelector('.hf-label')!.textContent]).toEqual([0, 1, `"><img src=x onerror=1> 'x' (optional)`])
    expect(JSON.parse(dom.querySelector<HTMLElement>('form')!.dataset.doc!).steps[0].id).toBe('s')
  })
})

const req = async (method: string, path: string, body?: unknown) => { const r = await app.request(`http://localhost:4747/api/forms${path}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }, { door: 'home' }); return { status: r.status, headers: r.headers, text: await r.clone().text(), body: await r.json().catch(() => null) as any } }
const heard: CrmEvent[] = []
let fake: FakeCloudflare
beforeAll(async () => {
  seed()
  setAccount({ businessName: 'Acme LLC', ownerName: 'Kim Berg', ownerEmail: 'hello@acme.test', timezone: 'America/New_York' })
  onEvent(e => { heard.push(e) })
  startForms()
  fake = await new FakeCloudflare().start()
  useFakeCloudflare(fake.url)
  Object.assign(timing, { look: 1, looks: 3 })
})
beforeEach(() => { heard.length = 0 })
afterAll(async () => { stopAll(); await fake.stop() })

describe('in the CRM', () => {
  let made = 0
  const event = (form: { id: string; content: FormContent }, answers: FormEvent['answers'], more: Partial<FormEvent> = {}): FormEvent => ({ id: crypto.randomUUID(), formId: form.id, answers, files: [], score: null, end: form.content.ends[0].id, agreed: null, timezone: 'Europe/Berlin', visit: { page: 'https://www.shop.test/quote', landing: '/', referrer: '', source: 'Instagram ads', medium: 'paid', tag: '', term: '', content: '', click: '', country: 'US', city: 'Reno', device: 'Phone', pages: 2, seconds: 30 }, ...more })
  const agreed = (info: boolean) => ({ info, marketing: false, texts, links: { privacy: `${ORIGIN}/privacy`, terms: `${ORIGIN}/terms` }, ...(info && { ip: '198.51.100.7', browser: 'Browser/1.0' }) })
  const mail = () => `anna${++made}@client.test`, phone = () => `+1415555${String(2000 + ++made)}`

  it('makes them from every template, and only takes what makes sense', async () => {
    const all = await req('GET', '/templates')
    expect(all.body).toHaveLength(TEMPLATES.length)
    for (const t of TEMPLATES) { const res = await req('POST', '', { kind: t.kind, template: t.key }); expect([res.status, res.body.live, res.body.url], t.key).toEqual([201, null, null]); expect(formProblems(res.body.content, t.kind)).toEqual([]) }
    const form = (await req('POST', '', { kind: 'form', name: 'Mine' })).body
    expect((await req('PATCH', `/${form.id}`, { content: { ...form.content, steps: [...form.content.steps, form.content.steps[0]] } })).status).toBe(400)
    const evil = { ...form.content, ends: [{ ...form.content.ends[0], redirect: 'javascript:alert(1)' }] }
    expect((await req('PATCH', `/${form.id}`, { content: evil })).status).toBe(400)
    expect((await req('PATCH', `/${form.id}`, { content: { ...form.content, ends: [{ ...form.content.ends[0], redirect: 'shop.test/thanks' }] } })).body.content.ends[0].redirect).toBe('https://shop.test/thanks')
    expect((await req('POST', `/${form.id}/publish`)).body).toMatchObject({ code: 'not_connected' })
    expect((await req('POST', `/${form.id}/copy`)).body.name).toBe('Mine copy')
    await req('DELETE', `/${form.id}`)
    expect((await req('GET', `/${form.id}`)).status).toBe(404)
    expect((await req('POST', `/${form.id}/back`)).body.name).toBe('Mine')
  })
  it('makes a field for a question once, however often it is saved', () => {
    const form = makeForm({ kind: 'form', content: content([{ id: 's', fields: [f('b', 'select', { label: 'Budget?', options: options(0, 0), saveTo: 'new' })] }]) })
    expect(form.content.steps[0].fields[0].saveTo).toBe('contact.budget')
    updateForm(form.id, { content: { ...form.content, steps: [{ id: 's', fields: [{ ...form.content.steps[0].fields[0], saveTo: 'new' }] }] } })
    expect(listFields('contact').filter(x => x.name === 'Budget')).toMatchObject([{ key: 'budget', type: 'select', options: ['Choice 1', 'Choice 2'] }])
  })
  it('turns an answer into a contact with everything that belongs to it', async () => {
    const stage = listPipelines()[0], tag = resolveTag('Quote')
    const form = makeForm({ kind: 'form', content: content([{ id: 's', fields: [f('first', 'first_name'), f('last', 'last_name'), f('mail', 'email'), f('tel', 'phone'), f('co', 'company'), f('at', 'address'), f('job', 'text', { saveTo: 'contact.job_title' }), f('size', 'choices', { label: 'Size', options: options(0, 0), other: true, saveTo: 'new' }), f('msg', 'longtext', { label: 'Message' })] }], { ends: [{ id: 'e1', title: 'Thanks', text: '' }, { id: 'e2', title: 'Too small', text: '', notFit: true }] }) })
    updateForm(form.id, { settings: { tagIds: [tag.id, 'gone'], newDeal: { pipelineId: stage.id, stageId: stage.stages[0].id } } })
    const email = mail(), tel = phone(), e = event(form, { first: 'Anna', last: 'Lee', mail: email, tel, co: 'Lee Tiles', at: ['1 Main St', 'Reno', 'NV', '89501'], job: 'Owner', size: ['o1', 'other:Huge'], msg: 'Hello\nthere' }, { agreed: agreed(true) })
    await takeForm(e, Date.now()); await takeForm(e, Date.now()); await eventsSettled()
    const c = findByAddress({ email })!
    expect(c).toMatchObject({ name: 'Anna Lee', phone: tel, companyName: 'Lee Tiles', address1: '1 Main St', city: 'Reno', state: 'NV', postalCode: '89501', jobTitle: 'Owner', source: 'Instagram ads', type: 'lead', timezone: 'Europe/Berlin', custom: { size: ['Choice 1'] } })
    expect(c.tags.map(t => t.name)).toEqual(['Quote'])
    expect(listOpportunities({ contactId: c.id })).toMatchObject([{ stageId: stage.stages[0].id, source: form.name }])
    expect(consentFor(c.id, tel)).toMatchObject({ state: 'yes', info: true, marketing: false, how: 'form', page: 'https://www.shop.test/quote' })
    const lines = db.select().from(activities).all().filter(a => a.contactId === c.id)
    expect(lines.find(a => a.type === 'text_consent')).toMatchObject({ title: 'Agreed to texts in a form on shop.test', meta: { ip: '198.51.100.7', texts: { info: expect.stringContaining(`${ORIGIN}/privacy`) } } })
    expect(lines.find(a => a.type === 'form_answer')).toMatchObject({ title: `Filled in "${form.name}" on shop.test/quote`, meta: { answerId: e.id, answers: expect.arrayContaining([{ label: 'Size', value: 'Choice 1, Huge' }, { label: 'Message', value: 'Hello\nthere' }]) } })
    expect(db.select().from(notifications).all().filter(x => x.title === `Anna Lee filled in "${form.name}"`)).toMatchObject([{ body: 'Thanks. Message: Hello there. Label at: 1 Main St, Reno, NV, 89501. Label job: Owner', link: `/forms/${form.id}?tab=answers&answer=${e.id}` }])
    expect(heard.filter(x => x.type === 'form.submitted')).toMatchObject([{ contactId: c.id, actor: 'contact', data: { formId: form.id, answerId: e.id, result: 'Thanks', page: 'https://www.shop.test/quote' } }])
    expect(listAnswers(form.id)).toMatchObject({ total: 1, rows: [{ id: e.id, contactName: 'Anna Lee', result: 'Thanks', answers: expect.arrayContaining([{ field: 'at', label: 'Label at', type: 'address', value: '1 Main St, Reno, NV, 89501' }, { field: 'texts', label: 'May text', type: 'consent', value: 'Yes, answers and reminders' }]) }] })
    expect(lines.find(a => a.type === 'form_answer')!.meta.answers).not.toContainEqual(expect.objectContaining({ label: 'May text' }))
  })
  it('keeps which answer belongs to which result: written by AI, changed by it, and in a copy', () => {
    const question = (label: string, ...to: string[]) => ({ type: 'choice' as const, label, options: to.map((result, i) => ({ label: `${label} ${i}`, result })) }), plan = { steps: [{ questions: [question('One', 'lemon ', 'Chocolate'), question('Two', 'Chocolate', 'Lemon')] }], ends: [{ title: 'Chocolate', text: 'a' }, { title: 'Lemon', text: 'b' }] }
    const led = (c: FormContent) => c.steps[0].fields.map(q => q.options!.map(o => c.ends.find(e => e.id === o.end)?.title)), right = [['Lemon', 'Chocolate'], ['Chocolate', 'Lemon']], made = toContent(plan, 'quiz')
    expect([made.by, made.ends[0].from, led(made), problemsOf(made, 'quiz')]).toEqual(['picks', undefined, right, []])
    const later = toContent({ steps: [{ id: made.steps[0].id, questions: made.steps[0].fields.map(q => ({ id: q.id, type: 'choice', label: q.label, options: q.options!.map(o => ({ label: o.label })) })) }], ends: made.ends.map(e => ({ id: e.id, title: e.title, text: e.text })) }, 'quiz', made)
    expect([later.by, led(later)]).toEqual(['picks', right])
    const first = makeForm({ kind: 'quiz', content: made }), copy = copyForm(first.id).content
    expect([copy.by, led(copy), copy.ends[0].id === first.content.ends[0].id]).toEqual(['picks', right, false])
  })
  it('says days in words, and puts one stop after a sentence', async () => {
    const form = makeForm({ kind: 'form', content: content([{ id: 's', fields: [f('n', 'name'), f('m', 'email'), f('what', 'longtext', { label: 'What?' }), f('day', 'date', { label: 'For when?' })] }]) }), email = mail()
    await takeForm(event(form, { n: 'Anna', m: email, what: 'A cake, please.', day: '2027-01-15' }), Date.now())
    expect(db.select().from(notifications).all().find(x => x.title === `Anna filled in "${form.name}"`)!.body).toBe('What: A cake, please. For when: Fri, Jan 15, 2027')
    expect(answersCsv(form.id).text).toContain(',2027-01-15,')
  })
  it('emails each answer to the owner once a mailbox is connected, and to nobody else', async () => {
    const google = await new FakeGoogle('hello@acme.test').start(), quote = (name: string, email?: boolean) => { const form = makeForm({ kind: 'form', name, content: CONTACT }); if (email !== undefined) updateForm(form.id, { settings: { email } }); return form }
    const sent = () => [...google.mail.values()].map(m => Object.fromEntries(m.payload.headers!.map(h => [h.name.toLowerCase(), h.value.replace(/=\?UTF-8\?Q\?(.*?)\?=/g, (_, t: string) => decodeURIComponent(t.replaceAll('_', ' ').replaceAll('=', '%')))]))), send = (form: ReturnType<typeof quote>, name: string) => takeForm(event(form, { name, email: mail(), message: 'Hello <b>there</b>' }), Date.now())
    try {
      const [normal, never, always] = [quote('Cake'), quote('Quiet', false), quote('Loud', true)]
      await send(normal, 'Early'); await send(always, 'Kept'); await sendNotices()
      expect(sent()).toEqual([])
      pointAtFakeGoogle(google.url, { retryMs: 2, requestMs: 3000, sendMs: 3000, lookupMs: 2, paceMs: 0 })
      await google.setUp(app); expect(await google.signIn(app)).toMatchObject({ state: 'connected' }); stopAll()
      google.mail.clear()
      await sendNotices()
      expect(sent()).toMatchObject([{ to: 'hello@acme.test', subject: 'Kept filled in "Loud"' }])
      await send(normal, 'Anna'); await send(never, 'Bo'); await sendNotices(); await sendNotices()
      expect(sent().slice(1)).toMatchObject([{ to: 'hello@acme.test', subject: 'Anna filled in "Cake"' }])
      const read = (p: any): string => (p.body?.data ? Buffer.from(p.body.data, 'base64url').toString() : '') + (p.parts ?? []).map(read).join('\n'), text = read([...google.mail.values()].at(-1)!.payload)
      expect(text).toContain('Label message: Hello &lt;b&gt;there&lt;/b&gt;')
      db.insert(members).values({ id: 'kim', name: 'Kim', email: 'kim@client.test', role: 'admin', sees: 'all', status: 'active', short: '9' }).run()
      db.update(notifications).set({ readAt: Date.now() }).run()
      await send(quote('Team'), 'Cora')
      expect(db.select().from(notifications).all().filter(n => n.title === 'Cora filled in "Team"').map(n => [n.memberId, n.mail]).sort()).toEqual([['kim', 'due'], [FIRST_ID, null]])
      await sendNotices()
      expect(sent().filter(m => m.to === 'hello@acme.test')).toHaveLength(3)
      db.delete(members).where(eq(members.id, 'kim')).run()
    } finally { for (const key of ['google', 'google_tokens']) removeSetting(key); google.stop() }
  })
  it('fills in what was blank and overwrites nothing about somebody it knows', async () => {
    const email = mail(), tel = phone(), known = createContact({ name: 'Anna Lee', email, type: 'cold', city: 'Oslo' }), other = createContact({ name: 'Bo Lind', phone: tel })
    const form = makeForm({ kind: 'form', content: content([{ id: 's', fields: [f('n', 'name'), f('m', 'email'), f('p', 'phone'), f('c', 'text', { saveTo: 'contact.city' }), f('w', 'website'), f('color', 'text', { label: 'Color', saveTo: 'new' })] }]) })
    await takeForm(event(form, { n: 'Mallory', m: email, p: tel, c: 'Reno', w: 'https://lee.test', color: 'Red' }, { agreed: agreed(false) }), Date.now())
    expect(getContact(known.id)).toMatchObject({ name: 'Anna Lee', type: 'lead', city: 'Oslo', website: 'https://lee.test', phone: null, custom: { color: 'Red' } })
    expect(getContact(other.id)).toMatchObject({ name: 'Bo Lind', phone: tel })
    expect(consentFor(other.id, tel)).toBeNull()
    await takeForm(event(form, { n: 'Anna', m: email, color: 'Blue' }), Date.now())
    expect(getContact(known.id).custom.color).toBe('Blue')
    deleteContacts([known.id])
    await takeForm(event(form, { n: 'Anna', m: email }), Date.now())
    expect(findByAddress({ email })?.id).toBe(known.id)
  })
  it('keeps answers from nobody in particular, and starts no deal for whoever does not fit', async () => {
    const survey = makeForm({ kind: 'survey', template: 'nps' }), people = db.select().from(activities).all().length
    await takeForm(event(survey, { nps: '9', high: 'Fast' }), Date.now())
    expect(listAnswers(survey.id).rows).toMatchObject([{ contactId: null, contactName: null, answers: [{ label: 'How likely are you to recommend us to a friend?', value: '9' }, { value: 'Fast' }] }])
    expect(db.select().from(activities).all()).toHaveLength(people)
    const lead = makeForm({ kind: 'form', template: 'lead' }), stage = listPipelines()[0], email = mail(), no = lead.content.ends[1]
    updateForm(lead.id, { settings: { newDeal: { pipelineId: stage.id, stageId: stage.stages[0].id }, notify: false } })
    await takeForm(event(lead, { budget: 'o1', email }, { end: no.id }), Date.now())
    expect([listOpportunities({ contactId: findByAddress({ email })!.id }), listAnswers(lead.id).rows[0].result, db.select().from(notifications).all().some(x => x.title.includes(lead.name))]).toEqual([[], no.title, false])
  })
  it('counts, finds and exports them', async () => {
    const form = makeForm({ kind: 'quiz', content: content([{ id: 's', fields: [f('who', 'name', { label: 'Who' }), f('a', 'choice', { label: 'Pick', options: options(1, 5) }), f('r', 'rating', { label: 'Stars' })] }], { ends: [{ id: 'l', title: 'Low', text: '', to: 5 }, { id: 'h', title: 'High', text: '', from: 6 }] }) })
    await takeForm(event(form, { who: '=1+1', a: 'o1', r: '2' }, { score: 3, end: 'l' }), Date.now()); await takeForm(event(form, { who: 'Bo, "B"', a: 'o2', r: '5' }, { score: 10, end: 'h' }), Date.now())
    const stats = await formStats(form.id, 'all')
    expect(stats).toMatchObject({ answers: 2, starts: 2, views: 2, seconds: 30, days: [{ answers: 2 }] })
    expect(stats.questions[1]).toEqual({ id: 'a', label: 'Pick', type: 'choice', total: 2, values: [{ label: 'Choice 1', count: 1 }, { label: 'Choice 2', count: 1 }], average: null })
    expect(stats.questions[2]).toMatchObject({ average: 3.5, values: [{ label: '1', count: 0 }, { label: '2', count: 1 }, { count: 0 }, { count: 0 }, { label: '5', count: 1 }] })
    expect(listAnswers(form.id, { search: 'high' }).total).toBe(1)
    const csv = await req('GET', `/${form.id}/answers.csv`)
    expect(csv.headers.get('content-disposition')).toContain('.csv')
    expect(answersCsv(form.id).text.split('\r\n').slice(0, 1)).toEqual(['\uFEFFDate,Contact,Who,Pick,Stars,Score,Result,Page,Came from'])
    expect(csv.text).toContain(`,'=1+1,Choice 1,2,3,Low,https://www.shop.test/quote,Instagram ads`)
    expect(csv.text).toContain('"Bo, ""B"""')
    const [row] = listAnswers(form.id).rows
    expect((await req('DELETE', `/${form.id}/answers/${row.id}`)).status).toBe(200)
    expect(getForm(form.id).answers).toBe(1)
  })
  it('previews the draft, and lets it do nothing outside its frame', async () => {
    const form = makeForm({ kind: 'form', template: 'contact' }), res = await req('GET', `/${form.id}/preview?theme=dark`)
    expect(res.headers.get('content-security-policy')).toMatch(/^sandbox allow-scripts allow-popups allow-forms; default-src 'none'/)
    expect(res.text).toContain('color-scheme:dark')
    expect(res.text).toContain('&quot;mode&quot;:&quot;preview&quot;'.replaceAll('&quot;', '"'))
  })
  it('asks about texts by itself next to a phone number, in the sentences of the chat', () => {
    const form = makeForm({ kind: 'form', template: 'callback' }), types = () => draftDoc(form.id)!.content.steps[0].fields.map(x => x.type)
    expect(types()).toEqual(['name', 'phone', 'choice', 'text'])
    setSecret('phone', { accountSid: 'fake', lines: [{ sid: 'fake', number: '+14155550100' }], readyAt: Date.now() })
    expect([types(), draftDoc(form.id)!.texts?.info]).toEqual([['name', 'phone', 'consent', 'choice', 'text'], expect.stringContaining('from Acme LLC')])
    expect(getForm(form.id).content.steps[0].fields).toHaveLength(4)
    removeSetting('phone')
    expect(draftDoc(form.id)!.texts).toBeNull()
    updateForm(form.id, { content: { ...form.content, steps: [{ ...form.content.steps[0], fields: [...form.content.steps[0].fields, f('c', 'consent')] }] } })
    expect([types().at(-1), draftDoc(form.id)!.texts]).toEqual(['consent', consentTexts({ legal: 'Acme LLC', topics: 'answers to my questions, appointment reminders and updates about my orders', offers: 'offers, promotions and news', extra: '' })])
  })
  it('goes the whole way: online, filled in, with a file, and into the CRM', async () => {
    const status = await cloud.connectCloud(fake.addToken([fake.addAccount()])), url = status.url!
    const form = makeForm({ kind: 'form', content: content([{ id: 's', fields: [f('n', 'name'), f('m', 'email', { required: true }), f('p', 'phone'), f('c', 'consent'), f('pic', 'file', { label: 'Photo' })] }]) })
    expect(formDoc(form.id)).toBeNull()
    const live = publishForm(form.id)
    expect(live).toMatchObject({ url: `${url}/f/${form.id}`, changed: false, embed: `<script src="${url}/f/${form.id}/embed.js" async></script>` })
    await cloud.checkCloud()
    const doc = formDoc(form.id)!, signKey = cloud.signKey()!
    expect(doc.seal).toBe(await sealOf({ SIGN_KEY: signKey } as Env, doc.texts!, { privacy: doc.privacyUrl, terms: doc.termsUrl }))
    expect(formDoc(form.id, { privacy: 'https://a.test/privacy', terms: 'https://a.test/terms' })).toMatchObject({ privacyUrl: 'https://a.test/privacy', seal: sealFor(doc.texts!, { privacy: 'https://a.test/privacy', terms: 'https://a.test/terms' }) })
    expect((await fake.visit(`${url}/privacy`)).status).toBe(200)
    const html = await (await fake.visit(live.url!)).text()
    expect(html).toContain('By checking this box')
    const { ticket } = await (await fake.visit(`${live.url}/start`)).json() as { ticket: string }, bytes = Buffer.from(Array.from({ length: 700_000 }, (_, i) => i % 251)), file = crypto.randomUUID(), email = mail(), tel = phone()
    for (const n of [0, 1]) expect((await fake.visit(`${live.url}/file`, { method: 'POST', body: `${JSON.stringify({ id: file, field: 'pic', name: 'roof.jpg', mime: 'image/jpeg', size: bytes.length, n, of: 2, ticket })}\n${bytes.subarray(n * 524_288, (n + 1) * 524_288).toString('base64')}` })).status).toBe(200)
    await new Promise(r => setTimeout(r, 2_050))
    const sent = await fake.visit(live.url!, { method: 'POST', body: JSON.stringify({ id: crypto.randomUUID(), ticket, extra: '', answers: { n: 'Mia Fox', m: email, p: tel, pic: [file] }, info: true, marketing: true, seal: doc.seal, said: JSON.stringify([doc.texts, { privacy: doc.privacyUrl, terms: doc.termsUrl }]), visit: { page: 'https://shop.test/' } }) })
    expect(await sent.json()).toMatchObject({ ok: true })
    await cloud.checkCloud()
    const mia = findByAddress({ email })!, saved = db.select().from(fileRows).all().filter(x => x.contactId === mia.id)
    expect(saved).toMatchObject([{ name: 'roof.jpg', mime: 'image/jpeg', size: bytes.length }])
    expect(readFile(saved[0]).equals(bytes)).toBe(true)
    expect(consentFor(mia.id, tel)).toMatchObject({ state: 'yes', info: true, marketing: true })
    expect(listAnswers(form.id).rows[0].answers.map(a => a.value)).toContain('Yes, answers, reminders and offers')
    expect(listAnswers(form.id).rows[0].answers.at(-1)).toMatchObject({ label: 'Photo', files: [{ id: saved[0].id, name: 'roof.jpg' }] })
    expect((await fake.visit(`${url}/sync/form-file?id=${file}&n=0`, { headers: { authorization: `Bearer ${(await import('../server/lib/settings.ts')).getSetting<{ syncKey: string }>('cloud')!.syncKey}` } })).status).toBe(404)
    updateForm(form.id, { settings: { limit: 1 } })
    await cloud.checkCloud()
    expect(await (await fake.visit(live.url!)).text()).toContain('This form is closed.')
    deleteForm(form.id)
    await cloud.checkCloud()
    expect((await fake.visit(live.url!)).status).toBe(404)
    expect(listForms().some(x => x.id === form.id)).toBe(false)
    setSetting('practice_mode', true)
  })
})
