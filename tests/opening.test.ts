import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { CONNECTIONS } from '../shared/connections.ts'
import { COMPANIES } from '../shared/models.ts'
import { NEEDS, USES } from '../shared/needs.ts'
import { app } from '../server/app.ts'
import { seed } from '../server/db/seed.ts'
import { finishSetup } from '../server/services/setup.ts'
import { about, AI, sceneToOpen, changesTo, choicesOf, emailProblem, GOALS, LOOKS, needed, needOf, optionalNote, START, step, steps, websiteProblem, type Details } from '../web/src/features/opening/list.ts'
import { makeSound } from '../web/src/features/opening/sound.ts'

const root = path.resolve(import.meta.dirname, '..'), read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')

describe('the scenes of the opening', () => {
  it('asks one thing after the other and leaves out connections nobody needs, except the AI that writes what comes after it', () => {
    expect(steps(START)).toEqual(['name', 'email', 'business', 'website', 'look', 'pipeline', 'goals', 'host', 'connect:ai', 'about', 'people'])
    expect(steps({ ...START, goals: ['customers'] })).toEqual(steps(START))
  })
  it('offers what the goals need, AI first and nothing twice', () => {
    expect(needed({ goals: ['texts'], host: 'here' })).toEqual(['ai', 'phone'])
    expect(needed({ goals: ['cold', 'texts', 'email', 'agents'], host: 'here' })).toEqual(['ai', 'google', 'phone', 'cloud'])
    expect(needed({ goals: GOALS.map(g => g.key), host: 'here' })).toEqual(['ai', 'google', 'phone', 'cloud', 'supabase'])
  })
  it('offers what the place it should run at needs, and says what it is for there', () => {
    expect(needed({ goals: [], host: 'cloudflare' })).toEqual(['ai', 'cloud'])
    expect(needed({ goals: ['booking', 'computers'], host: 'cloudflare' })).toEqual(['ai', 'cloud'])
    expect(needed({ goals: ['agents'], host: 'vercel' })).toEqual(['ai', 'supabase', 'vercel'])
    expect(about('cloud', 'cloudflare').why).toBe('Your whole CRM moves to your own account there, right after this setup.')
    expect(about('supabase', 'vercel').why).toBe(USES.vercel_store.why)
    expect(about('cloud', 'vercel').why).toContain('also when the CRM runs at Vercel')
    expect(about('cloud').why).toBe(NEEDS.cloud.why)
    expect(optionalNote('here')).toMatch(/^All of it is optional/)
    expect(optionalNote('vercel')).toMatch(/^Connect Vercel and Supabase here/)
  })
  it('goes forward and back through the same scenes', () => {
    const s = { ...START, goals: ['texts', 'agents'] as const }, seen: string[] = []
    for (let at: string | null = s.at; at; at = step({ ...s, at, goals: [...s.goals] }, 1)) seen.push(at)
    expect(seen).toEqual(['name', 'email', 'business', 'website', 'look', 'pipeline', 'goals', 'host', 'connect:ai', 'connect:phone', 'about', 'people'])
    for (let at: string | null = seen.at(-1)!; at; at = step({ ...s, at, goals: [...s.goals] }, -1)) expect(at).toBe(seen.pop())
    expect(seen).toEqual([])
  })
  it('comes back to the whole list from any connection in it', () => {
    const s = { ...START, all: true }
    expect(step({ ...s, at: 'connect:github' }, 1)).toBe('all')
    expect(step({ ...s, at: 'connect:github' }, -1)).toBe('all')
    expect(step({ ...s, at: 'all' }, 1)).toBe('about')
    expect(step({ ...s, at: 'all' }, -1)).toBe('host')
  })
  it('finds its way when a connection is not needed any more', () => {
    expect(step({ ...START, at: 'connect:phone' }, 1)).toBe('goals')
  })
  it('can say something about every connection there is', () => {
    for (const key of CONNECTIONS) expect(about(needOf(key))).toMatchObject({ why: expect.stringMatching(/\.$/), takes: expect.any(String) })
    // In the words of shared/needs.ts, and honest about the days it takes until texts reach US phones.
    expect(about('google').why).toBe(NEEDS.google.why)
    expect(about('phone').note).toContain(NEEDS.us_texts.takes)
    expect(LOOKS.map(l => l.key)).toEqual(['dark', 'light', 'glass'])
  })
})

it('has the sound at the right where the menu is shown, because Settings stands in the corner at the left', () => {
  const [bar] = read('web/src/features/opening/opening.tsx').split("'Turn the sound off'")[0].split('<div ').slice(-1)
  expect(bar).toMatch(/className="absolute inset-x-0 bottom-0 [^"]*md:justify-end/)
  expect(bar).toMatch(/<Button [^>]*className="[^"]*md:order-last/)
})

describe('what has to be there', () => {
  it('is a real address, or a real website', () => {
    expect(['robin@example.com', ' robin@example.com ', "Robin.O'Reed+crm@mail.example.com"].map(emailProblem)).toEqual([null, null, null])
    for (const typed of ['robin', 'robin@', 'robin@example', 'robin reed@example.com', 'robin@example.com,', 'robin@example.com.', 'robin..reed@example.com', 'robin@example..com']) expect(emailProblem(typed)).toBe('That is not an email address')
    expect(emailProblem(' ')).toBe('Add your email to go on')
    expect(['example.com', 'https://www.example.com/shop'].map(websiteProblem)).toEqual([null, null])
    for (const typed of ['northwind', 'robin@example.com', 'my shop.com', 'https://']) expect(websiteProblem(typed)).toBe('That is not a web address')
  })
  it('is not saved while it is half typed, and everything else is', () => {
    const was: Details = { ownerName: '', ownerEmail: '', businessName: '', website: 'example.com', aboutBusiness: '', timezone: 'UTC', currency: 'USD' }
    expect(changesTo({ ...was, ownerName: 'Robin Reed ', ownerEmail: 'robin@', website: 'exam' }, was)).toEqual({ ownerName: 'Robin Reed' })
    expect(changesTo({ ...was, ownerEmail: ' robin@example.com', website: '' }, was)).toEqual({ ownerEmail: 'robin@example.com', website: '' })
  })
  it('is asked for before the setup can be skipped or finished', () => {
    for (const typed of ['', 'robin@']) expect(sceneToOpen('last', typed, false)).toBe('email')
    expect(sceneToOpen('last', 'robin@example.com', false)).toBe('last')
    expect(sceneToOpen('people', '', false)).toBe('people')
    expect(sceneToOpen('last', '', true)).toBe('last')
  })
})

it('never puts the steps of a connection, which are forms, into the form of the scene', () => {
  // The browser stops a form inside another one before the page hears of it, and loads the page anew.
  const [scene] = read('web/src/features/opening/scenes.tsx').split('data-panel')[0].split('<Scene ').slice(-1)
  expect(scene).toMatch(/^apart /)
})

it('offers no link to another page while a number is bought in it, because Home has to stay underneath', () => {
  const [, order] = read('web/src/features/settings/registration/card.tsx').split('function BuyingOrder(')
  expect(order).toMatch(/film = useFilm\(\)/)
  expect(order.match(/<Link /g)).toHaveLength(1)
  expect(order).toMatch(/\(film \? ' That is for after this setup\.' : <> <Link /)
})

it('keeps the way on in view next to a list that is longer than the window', () => {
  const [scene] = read('web/src/features/opening/scenes.tsx').split('function Everything()')[1].split('\n}')
  expect(scene).toMatch(/data-foot[^>]*'fixed bottom-3 z-1'[^>]*><On \/>/)
  expect(read('web/src/features/opening/opening.css')).toContain('[data-stage]:has([data-panel], [data-foot]) ~ [data-row] { opacity: 0')
})
it('offers every company with AI models in one scene, however many there are', () => {
  expect(AI.slice(0, 3)).toEqual(['claude', 'openai', 'openrouter'])
  expect([...choicesOf('ai')].sort()).toEqual([...COMPANIES].sort())
  expect(CONNECTIONS.filter(c => needOf(c) === 'ai').sort()).toEqual([...COMPANIES].sort())
  expect(choicesOf('claude')).toEqual(['claude'])
  expect(choicesOf('phone')).toEqual(['phone'])
})

describe('the look that is chosen', () => {
  const kept: Record<string, string> = {}, told: { glass: boolean; theme: string; opening: boolean }[] = []
  /** The page as it opens, from what is kept. */
  function open(opening?: string) {
    const classes = new Set<string>(), html = { dataset: opening ? { opening } : {}, classList: { toggle: (name: string, on: boolean) => { if (on) classes.add(name); else classes.delete(name) } }, style: { setProperty: () => {} } }
    const window: Record<string, unknown> = { crmApp: { glass: true }, navigator: {}, document: { documentElement: html }, localStorage: { getItem: (k: string) => kept[k] ?? null }, matchMedia: () => ({ matches: false }) }
    vm.runInNewContext(read('web/public/theme.js'), Object.assign(window, { window }))
    return ['dark', 'glass'].filter(c => classes.has(c)).join(' ') || 'light'
  }
  async function page() {
    vi.resetModules()
    vi.useFakeTimers()
    for (const key of Object.keys(kept)) delete kept[key]
    told.length = 0
    const showLook = Object.assign((look: { glass?: boolean }, t: string | null) => (showLook.last = { glass: !!look.glass, desktop: !!look.glass, dark: t === 'dark' }), { last: { glass: false, desktop: false, dark: true } }), data: Record<string, string> = { opening: 'film' }
    vi.stubGlobal('window', { crmApp: { glass: true, listen: () => () => {}, send: async (c: any) => { if (c.do === 'look') told.push(c) } }, addEventListener: () => {}, removeEventListener: () => {}, showLook })
    vi.stubGlobal('navigator', {})
    vi.stubGlobal('matchMedia', () => ({ addEventListener: () => {} }))
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept[k] ?? null, setItem: (k: string, v: string) => { kept[k] = v } })
    vi.stubGlobal('document', { documentElement: { dataset: data }, startViewTransition: (fn: () => Promise<void>) => ({ ready: Promise.resolve(), finished: fn().then(() => new Promise(done => setTimeout(done, 450))) }) })
    return { ...await import('../web/src/lib/look.ts'), data }
  }
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

  it.each(LOOKS)('$label is what the page and the window are in, and what they open in the next time', async ({ key, theme, glass }) => {
    const { fade, tryLook, keepLook, showLook, data } = await page()
    // Whatever was looked at before, one right after the other, and the opening going back to dark.
    for (const l of [...LOOKS, ...LOOKS]) { void fade(() => tryLook({ theme: l.theme, glass: l.glass })); await vi.advanceTimersByTimeAsync(60) }
    tryLook({ theme: 'dark', glass: false })
    void fade(() => keepLook({ theme, glass }))
    await vi.advanceTimersByTimeAsync(700)
    delete data.opening
    showLook()
    await vi.advanceTimersByTimeAsync(700)
    expect(told.at(-1)).toEqual({ do: 'look', theme, glass, opening: false })
    expect(open()).toBe(key === 'glass' ? 'dark glass' : key)
  })
  it('is kept before the last light is on, and shows only then', async () => {
    const { rememberLook, keepLook } = await page()
    rememberLook({ theme: 'light', glass: true })
    await vi.advanceTimersByTimeAsync(700)
    expect(told).toEqual([])
    expect(open()).toBe('glass')
    keepLook({ theme: 'light', glass: true })
    await vi.advanceTimersByTimeAsync(700)
    expect(told.at(-1)).toMatchObject({ theme: 'light', glass: true })
  })
  it('is black with its light until the opening was seen to the end', () => { kept.theme = 'light'; expect(open('first')).toBe('dark') })
})

describe('what the opening hands over to', () => {
  it('is still marked in the app', () => {
    const shell = read('web/src/components/app/shell.tsx'), home = read('web/src/pages/home.tsx')
    for (const part of ['mark', 'name']) expect(shell).toContain(`data-film="${part}"`)
    for (const part of ['home', 'hello']) expect(home).toContain(`data-film="${part}"`)
    expect(home).toContain('aria-label="Get set up"')
    // Its lists light up row by row (opening.css).
    expect(home).toMatch(/<section[\s\S]*<ul[\s\S]*<li/)
    expect(read('web/src/features/ai/assistant-panel.tsx')).toContain('data-ask-button')
  })
  it('has the same first picture in the app as in the page, so nothing jumps between them', () => {
    const light = (file: string) => [...read(file).matchAll(/radial-gradient\([^;]*\)(?=[; ]*\})/g)].map(m => m[0].replace(/\b0\./g, '.'))
    expect(light('web/index.html')).toHaveLength(2)
    expect(light('desktop/start.html')).toEqual(light('web/index.html'))
  })
})

describe('the sound', () => {
  /** Stands in for the browser's: every knob can be turned, and it says whether it was closed. */
  function listen() {
    const node = (): any => ({ connect: () => {}, start: () => {}, stop: () => {}, ...Object.fromEntries(['gain', 'frequency', 'detune', 'Q'].map(k => [k, { value: 0, ...Object.fromEntries(['cancelScheduledValues', 'setValueAtTime', 'linearRampToValueAtTime', 'setTargetAtTime'].map(f => [f, () => {}])) }])) })
    const heard = { made: 0, closed: 0 }
    vi.useFakeTimers()
    vi.stubGlobal('AudioContext', class {
      state = 'running'; currentTime = 0; sampleRate = 100; destination = node()
      constructor() { heard.made++ }
      createGain = node; createOscillator = node; createBiquadFilter = node; createConvolver = node
      createBuffer = (_: number, length: number) => ({ getChannelData: () => new Float32Array(length) })
      async close() { if (this.state === 'closed') throw new Error('Cannot close a closed AudioContext'); this.state = 'closed'; heard.closed++ }
    })
    return heard
  }
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })
  it('rings out after the lights are on, also when the opening is over by then', async () => {
    const heard = listen(), sound = makeSound()
    sound.start(); sound.start(); sound.answer(); sound.open(); sound.end()
    expect(heard).toEqual({ made: 1, closed: 0 })
    await vi.advanceTimersByTimeAsync(10_000)
    sound.end()
    expect(heard.closed).toBe(1)
  })
  it('stops at once when somebody leaves in the middle, and is never made for nobody', () => {
    const heard = listen(), quiet = makeSound()
    quiet.answer(); quiet.set(false); quiet.end()
    expect(heard.made).toBe(0)
    const sound = makeSound()
    sound.start(); sound.end(); sound.end()
    expect(heard).toEqual({ made: 1, closed: 1 })
  })
})

/** The page is made by the build. */
describe.skipIf(!fs.existsSync(path.join(root, 'dist/index.html')))('the page of a new copy', () => {
  const page = async (at: string) => (await app.request(`http://localhost:4747${at}`, { headers: { host: 'localhost:4747' } }, { door: 'home' })).text()
  beforeAll(() => seed())
  it('starts black at the front door only, until setup is over', async () => {
    expect(await page('/')).toContain('<html data-opening="first"')
    expect(await page('/settings')).not.toContain('data-opening="first" lang')
    finishSetup()
    expect(await page('/')).not.toContain('<html data-opening')
  })
})
