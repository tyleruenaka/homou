import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLAUDE_LOGIN, type CompanyState, type ModelsView } from '../shared/models.ts'

// The real way to Claude Code runs here, with a small program in its place. The Claude Code of this computer is never found: nothing outside `home` is there.
vi.mock('@anthropic-ai/claude-agent-sdk', async original => original())
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crm-claude-'))), before = { HOME: process.env.HOME, SHELL: process.env.SHELL }, bin = path.join(home, '.local/bin/claude'), shell = path.join(home, 'shell')
vi.hoisted(() => { process.env.CRM_APP = '1' })
Object.assign(process.env, { HOME: home, SHELL: shell })
const there = fs.existsSync
vi.spyOn(fs, 'existsSync').mockImplementation(file => !(/(^|\/)claude$/.test(String(file)) && !String(file).startsWith(home)) && there(file))

/** Answers who is signed in, and signs in the way the real one does: it opens a page, waits for a yes there, and ends. What it did stands in `log`. */
const PROGRAM = `#!${process.execPath}
const fs = require('node:fs'), at = name => ${JSON.stringify(home)} + '/' + name, read = name => fs.existsSync(at(name)) ? fs.readFileSync(at(name), 'utf8') : ''
if (process.argv[2] === 'auth') {
  const how = read('how')
  fs.appendFileSync(at('log'), JSON.stringify({ pid: process.pid, args: process.argv.slice(2), env: Object.keys(process.env), cwd: process.cwd() }) + '\\n')
  console.error('PELICAN on the side')
  if (how === 'no page') process.exit(1)
  if (how === 'stubborn') process.on('SIGTERM', () => {})
  if (how !== 'silent') process.stdout.write("Opening browser to sign in\u2026\\nIf the browser didn't open, visit: https://claude.com/cai/oauth/authorize?code=true&state=PELICAN\\nPaste code here if prompted > ")
  setInterval(() => {
    if (read('answer') === 'no') process.exit(1)
    if (read('answer') === 'yes') { if (how !== 'nobody') fs.writeFileSync(at('says'), 'in'); console.log('Login successful.'); process.exit(0) }
  }, 20)
} else {
  const said = read('says')
  if (said === 'broken') process.exit(1)
  require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
    const { type, request_id, request } = JSON.parse(line)
    if (type === 'control_request' && request.subtype === 'initialize') console.log(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id, response: { commands: [], models: [], account: said === 'in' ? { email: 'name@example.com' } : {} } } }))
  }).on('close', () => process.exit(0))
}
`
function install(file = bin) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, PROGRAM, { mode: 0o755 }) }
const say = (what: 'in' | 'out' | 'broken') => fs.writeFileSync(path.join(home, 'says'), what)
/** A shell that knows a folder only when it is opened for a person, as with nvm. */
const shellKnows = (file: string) => fs.writeFileSync(shell, `#!/bin/sh\ncase "$1" in *i*) echo "Welcome back"; echo "${file}";; esac\n`, { mode: 0o755 })

const { app } = await import('../server/app.ts'), { aiSettings, saveAiSettings, useFakeModel } = await import('../server/ai/client.ts'), { ClaudeProblem, viaSignin } = await import('../server/ai/models.ts'), { loginTimes, stopLogin } = await import('../server/ai/claude-login.ts')
const call = (method: string, url: string, headers: Record<string, string> = { 'x-crm': '1' }) => app.request(`http://localhost:4747/api${url}`, { method, headers: { host: 'localhost:4747', ...headers } }, { door: 'home' })
const req = async (method: string, url: string) => (await (await call(method, url)).json() as ModelsView).companies.find(c => c.key === 'claude')!
const again = async () => (await req('POST', '/ai/companies/claude/refresh')).signin
beforeEach(() => { fs.rmSync(path.join(home, '.local'), { recursive: true, force: true }); fs.rmSync(shell, { force: true }); saveAiSettings({ mode: null, problem: null }); for (const f of ['log', 'how', 'answer']) fs.rmSync(path.join(home, f), { force: true }) })
afterAll(() => { stopLogin(); vi.restoreAllMocks(); Object.assign(process.env, before); delete process.env.CRM_APP; fs.rmSync(home, { recursive: true, force: true }) })

describe.skipIf(process.platform === 'win32')('the Claude sign-in on this computer', () => {
  it('does not say anything about it before it has looked', async () => {
    install(); say('out')
    expect((await req('GET', '/ai/models')).signin).toBe('looking')
    await expect.poll(async () => (await req('GET', '/ai/models')).signin).toBe('out')
  })
  it('tells apart: not on this computer, nobody signed in, and signed in, and looks again at once', async () => {
    expect(await again()).toBe('missing')
    install(); say('out')
    expect(await again()).toBe('out')
    // Whoever signs in quickly must not hear the no from a moment ago.
    say('in')
    expect(await again()).toBe('here')
  })
  it('does not claim that it is missing when it does not answer', async () => {
    install(); say('broken')
    expect(await again()).toBe(null)
  })
  it('finds one that only the shell of a person knows', async () => {
    const elsewhere = path.join(home, 'node/bin/claude')
    install(elsewhere); say('in'); shellKnows(elsewhere)
    expect(await again()).toBe('here')
    fs.rmSync(elsewhere)
  })
  it('says what to do when it is gone from this computer', async () => {
    await expect(viaSignin({ system: '', prompt: 'hi', model: 'fast', effort: 'low', maxTurns: 1, signal: AbortSignal.timeout(20_000), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } })).rejects.toMatchObject({ code: 'signin', message: expect.stringContaining('Claude Code is not on this computer any more') })
  })
})

describe.skipIf(process.platform === 'win32')('signing in to Claude from here', () => {
  const put = (name: 'how' | 'answer', what: string) => fs.writeFileSync(path.join(home, name), what)
  const log = () => there(path.join(home, 'log')) ? fs.readFileSync(path.join(home, 'log'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { pid: number; args: string[]; env: string[]; cwd: string }) : []
  const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
  const now = () => req('GET', '/ai/models'), start = () => call('POST', '/ai/companies/claude/signin'), TIMES = { ...loginTimes }
  let asked = 0
  beforeEach(() => { install(); say('out'); asked = 0; Object.assign(loginTimes, TIMES); useFakeModel(async () => { asked++; return { text: 'Ready' } }) })
  afterEach(() => { stopLogin(); useFakeModel(null) })

  it('has Claude Code open its page, and connects by itself after the yes', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-made-up'; process.env.CLAUDE_CONFIG_DIR = '/somewhere'
    const res = await start(); delete process.env.ANTHROPIC_API_KEY; delete process.env.CLAUDE_CONFIG_DIR
    expect([res.status, await res.json()]).toEqual([200, { url: null }])
    expect((await now()).login).toEqual({ state: 'open' })
    const [{ args, env, pid, cwd }] = log()
    expect(args).toEqual(['auth', 'login'])
    expect(env.filter(k => /^(ANTHROPIC|CLAUDECODE|CLAUDE_CONFIG)/.test(k))).toEqual([])
    expect(path.basename(cwd)).toBe('claude-empty')
    put('answer', 'yes')
    await expect.poll(now, { timeout: 20_000 }).toMatchObject({ connected: true, mode: 'signin', signin: 'here', login: null })
    expect([alive(pid), log().length, asked]).toEqual([false, 1, 1])
  })
  it('keeps nothing of what the program prints', async () => {
    const said: unknown[] = [], spies = (['log', 'warn', 'error', 'info'] as const).map(k => vi.spyOn(console, k).mockImplementation((...a) => { said.push(a) }))
    const res = await start(), words = JSON.stringify([await res.json(), await now(), aiSettings(), said])
    put('answer', 'no'); await expect.poll(async () => (await now()).login?.state).toBe('failed')
    for (const spy of spies) spy.mockRestore()
    expect(words + JSON.stringify([await now(), said])).not.toMatch(/PELICAN|authorize/)
  })
  it('starts over on a second click, with only one at a time', async () => {
    await start(); await start()
    const [first, second] = log()
    await expect.poll(() => [alive(first.pid), alive(second.pid)]).toEqual([false, true])
    expect((await now()).login).toEqual({ state: 'open' })
    put('answer', 'yes')
    await expect.poll(async () => (await now()).connected, { timeout: 20_000 }).toBe(true)
  })
  it('stops when it is cancelled, also one that does not want to', async () => {
    put('how', 'stubborn'); await start()
    expect((await req('DELETE', '/ai/companies/claude/signin')).login).toBe(null)
    await expect.poll(() => alive(log()[0].pid), { timeout: 5_000 }).toBe(false)
    expect((await now()).login).toBe(null)
  })
  it.each([
    ['no page', '', 'The page did not open.'], ['silent', '', 'The page did not open.'],
    ['', 'no', 'The sign-in was not finished.'], ['nobody', 'yes', 'Nobody is signed in to Claude Code on this computer yet.'], ['', '', 'Nobody said yes on the page for ten minutes.'],
  ])('says so when it does not work: %s, %s', async (how, answer, message) => {
    if (how === 'silent') loginTimes.start = 300
    if (!how && !answer) loginTimes.page = 1_500
    put('how', how); await start(); put('answer', answer)
    await expect.poll(async () => (await now()).login, { timeout: 20_000 }).toEqual({ state: 'failed', message })
    await expect.poll(() => alive(log()[0].pid)).toBe(false)
    expect((await now()).connected).toBe(false)
  })
  it('opens no page for somebody who signed in by hand meanwhile', async () => {
    await now(); say('in')
    expect((await start()).status).toBe(200)
    expect([log(), (await now()).mode, asked]).toEqual([[], 'signin', 1])
  })
  it('goes on by itself when it was done by hand while the page waits', async () => {
    await start(); say('in')
    expect(await req('POST', '/ai/companies/claude/refresh')).toMatchObject({ mode: 'signin', login: null })
    await expect.poll(() => alive(log()[0].pid)).toBe(false)
  })
  it('opens the page when the sign-in is there but has ended', async () => {
    say('in'); saveAiSettings({ mode: 'signin', problem: { code: 'signin', message: 'It has ended.', until: null } })
    useFakeModel(async () => { asked++; if (asked === 1) throw new ClaudeProblem('signin', 'It has ended.'); return { text: 'Ready' } })
    await start()
    expect((await now()).login).toEqual({ state: 'open' })
    put('answer', 'yes')
    await expect.poll(now, { timeout: 20_000 }).toMatchObject({ problem: null, login: null })
  })
  it('does not open a page when Claude answers but has no room left', async () => {
    say('in'); useFakeModel(async () => { throw new ClaudeProblem('plan_limit', 'You have reached the limit of your plan.') })
    expect([(await start()).status, log()]).toEqual([429, []])
  })
  it('is only for the screens of this CRM, and never for AI', async () => {
    for (const headers of [{}, { 'x-crm': '1', origin: 'https://example.com' }, { 'x-crm': '1', 'sec-fetch-site': 'cross-site' }]) expect((await call('POST', '/ai/companies/claude/signin', headers as Record<string, string>)).status).toBe(403)
    expect(log()).toEqual([])
    const files = fs.readdirSync(path.resolve(import.meta.dirname, '../server/ai')).filter(f => f.startsWith('tools') || f === 'all-tools.ts').map(f => fs.readFileSync(path.resolve(import.meta.dirname, '../server/ai', f), 'utf8')).join('')
    expect(files).not.toMatch(/signInToClaude|openLogin|claude-login/)
  })
  it('says what is needed when Claude Code is not there', async () => {
    fs.rmSync(bin)
    const res = await start()
    expect([res.status, (await res.json()).error ?? '', (await now()).signin]).toEqual([400, expect.anything(), 'missing'])
  })
  it('leaves nothing behind when the CRM closes', async () => {
    put('how', 'stubborn')
    const script = `import { openLogin } from ${JSON.stringify(path.resolve(import.meta.dirname, '../server/ai/claude-login.ts'))}; await openLogin(${JSON.stringify(bin)}, { cwd: ${JSON.stringify(home)}, env: process.env }, async () => {}); process.exit(0)`
    execFileSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, CRM_DATA_DIR: home } })
    await expect.poll(() => alive(log()[0].pid)).toBe(false)
  })
})

describe('the words on the card', async () => {
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
  const { queryClient } = await import('../web/src/lib/queries'), { MODELS_KEY } = await import('../web/src/features/models/data'), { AiCompany } = await import('../web/src/features/settings/ai-models')
  const card = (more: Partial<CompanyState>) => {
    queryClient.setQueryData(MODELS_KEY, { companies: [{ key: 'claude', connected: false, mode: null, keyHint: null, signin: null, address: null, problem: null, spentThisMonthUsd: 0, listedAt: null, ...more }], models: [], uses: { smart: null, fast: null, best: null }, chosen: { smart: null, fast: null }, listens: null } satisfies ModelsView)
    return renderToStaticMarkup(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, null, createElement(AiCompany, { company: 'claude' })))).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
  }
  const NOT_THERE = 'This needs Claude Code'
  it('offers the one click that fits', () => {
    const offers = (more: Partial<CompanyState>) => ['Use my Claude sign-in', 'Sign in to Claude', 'Check again'].filter(b => card(more).includes(b))
    expect([offers({ signin: 'here' }), offers({ signin: 'out' }), offers({ signin: 'missing' }), offers({ signin: null })]).toEqual([['Use my Claude sign-in'], ['Sign in to Claude'], ['Check again'], ['Check again']])
  })
  it('says what is missing', () => {
    const out = card({ signin: 'out' }), missing = card({ signin: 'missing' })
    expect(out).toContain('Nobody is signed in to Claude Code on this computer.'); expect(out).not.toContain(NOT_THERE)
    expect(missing).toContain('The Claude app or claude.ai alone is not enough'); expect(missing).toContain(NOT_THERE)
  })
  it('keeps the way by hand in view while the page waits, and after it failed', () => {
    for (const login of [{ state: 'open' }, { state: 'failed', message: 'The page did not open.' }] as const) expect(card({ signin: 'out', login })).toContain(CLAUDE_LOGIN)
    expect(card({ signin: 'out', login: { state: 'open' } })).toContain('A page has opened')
    // It is signed in already then, and only being tried out.
    expect(card({ signin: 'here', login: { state: 'trying' } })).not.toContain('Use my Claude sign-in')
  })
  it('claims nothing while it looks or when nothing answered', () => {
    for (const signin of ['looking', null] as const) { const words = card({ signin }); expect(words).not.toContain(NOT_THERE); expect(words).not.toContain('Nobody is signed in') }
  })
  it('reconnects with one click when the sign-in ended', () => {
    const ended = { connected: true, mode: 'signin', signin: 'here', problem: { code: 'signin', message: 'It has ended.', until: null } } as const
    expect(card(ended)).toMatch(/It has ended\. Reconnect/)
    expect(card({ ...ended, login: { state: 'open' } })).toContain('A page has opened')
  })
})
