// Installs the app that was built and uses it like a person: mouse, keys and pictures of the whole screen. For a computer that is thrown away
// afterwards, because it works where the app always works: .github/workflows/systems.yml.
// `node scripts/use-app.mjs <folder with the installer> <folder for the pictures> [folder with the next version]`
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright'

const [from, to, next] = process.argv.slice(2).map(p => path.resolve(p)), win = process.platform === 'win32', DEBUG = 9333, HOME = 'http://localhost:4747'
const { APPDATA = '', LOCALAPPDATA = '', XDG_CONFIG_HOME } = process.env, notes = win ? path.join(APPDATA, 'Homou') : path.join(XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'), 'Homou')
fs.mkdirSync(to, { recursive: true })

// ---- What went well and what did not ----

const wrong = []
const check = (what, ok, more = '') => { console.log(`${ok ? '  ok  ' : ' WRONG'}  ${what}${more === '' ? '' : `: ${typeof more === 'string' ? more : JSON.stringify(more)}`}`); if (!ok) wrong.push(what); return !!ok }
const until = async (fn, ms = 20_000) => { for (const end = Date.now() + ms; ;) { const got = await Promise.resolve().then(fn).catch(() => null); if (got) return got; if (Date.now() > end) return null; await sleep(200) } }
async function step(name, fn) {
  console.log(`\n${name}`)
  try { await fn() } catch (err) { check(name, false, String(err?.message ?? err).split('\n').slice(0, 4).join(' ')); await shot('wrong').catch(() => {}) }
}

// ---- The screen ----

const helper = win ? spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(import.meta.dirname, 'screen.ps1')], { stdio: ['pipe', 'pipe', 'inherit'] }) : null
const lines = helper && readline.createInterface({ input: helper.stdout })[Symbol.asyncIterator]()
const ask = async (...words) => { helper.stdin.write(`${words.join('\t')}\n`); const { value } = await lines.next(); if (/^error /.test(value)) throw new Error(value); return value }
const x = (...args) => execFileSync('xdotool', args.map(String), { encoding: 'utf8' }).trim()
let n = 0
async function shot(name) {
  const file = path.join(to, `${String(++n).padStart(2, '0')}-${name}.png`)
  if (win) await ask('shot', file); else execFileSync('import', ['-window', 'root', file])
}
const click = async (px, py) => { if (win) await ask('click', Math.round(px), Math.round(py)); else x('mousemove', Math.round(px), Math.round(py), 'sleep', 0.15, 'click', 1) }
/** "ctrl+k", "alt", "Enter" */
const NAMES = { ctrl: '^', alt: '%', shift: '+', Enter: '{ENTER}', Escape: '{ESC}', Up: '{UP}', Down: '{DOWN}' }
const keys = async what => { if (win) await ask('keys', what === 'alt' ? '%' : what.split('+').map(k => NAMES[k] ?? k).join('')); else x('key', what.replace('Enter', 'Return').replace('=', 'equal')) }
const type = async text => { if (win) await ask('keys', text.replace(/[+^%~(){}[\]]/g, '{$&}')); else x('type', '--delay', 25, text) }
/** The windows of the app that can be seen, the biggest first. */
async function windows() {
  if (win) return (await ask('list')).split('\u001e').map(l => l.split('\t')).filter(([name]) => name === 'Homou').map(([, kind, title, ...r]) => ({ kind, title, x: +r[0], y: +r[1], w: +r[2], h: +r[3], small: r[4] === '1', full: r[5] === '1', front: r[6] === '1' })).sort((a, b) => b.w * b.h - a.w * a.h)
  let ids = []
  try { ids = x('search', '--onlyvisible', '--class', 'homou').split('\n').filter(Boolean) } catch { return [] }
  return ids.map(id => { const g = Object.fromEntries(x('getwindowgeometry', '--shell', id).split('\n').map(l => l.split('='))); return { kind: '', title: x('getwindowname', id), x: +g.X, y: +g.Y, w: +g.WIDTH, h: +g.HEIGHT, small: false, full: +g.WIDTH >= 1900, front: x('getactivewindow') === id } }).filter(w => w.w > 50).sort((a, b) => b.w * b.h - a.w * a.h)
}
const front = async () => (await windows()).find(w => !w.small)

// ---- The app ----

let app, page, browser
const errors = []
const health = async () => { try { return await (await fetch(`${HOME}/api/health`)).json() } catch { return null } }
const read = async at => (await fetch(`${HOME}/api${at}`)).json()
const copies = () => { try { return (win ? execFileSync('tasklist', ['/FI', 'IMAGENAME eq Homou.exe', '/NH'], { encoding: 'utf8' }).match(/Homou\.exe/g) ?? [] : execFileSync('pgrep', ['-f', 'resources/app.asar|[Hh]omou.*--type=|AppImage'], { encoding: 'utf8' }).trim().split('\n')).length } catch { return 0 } }
const run = (args = [], env = {}) => { spawn(app, args, { env: { ...process.env, ...env }, detached: true, stdio: 'ignore' }).unref() }
async function start({ env, args = [], early } = {}) {
  const at = Date.now()
  run([`--remote-debugging-port=${DEBUG}`, ...args], env)
  // Nothing may flash before the app is there.
  if (early) { await until(front); for (let i = 0; i < 4; i++) { await shot(early); await sleep(150) } }
  browser = await until(() => chromium.connectOverCDP(`http://127.0.0.1:${DEBUG}`, { timeout: 5_000 }), 60_000)
  if (!browser) throw new Error('The app did not open')
  page = await until(() => browser.contexts()[0].pages().find(p => /^(file|http)/.test(p.url())), 20_000)
  // These machines stand still for a while now and then.
  page.setDefaultTimeout(30_000)
  // What a page says when the CRM behind it is closed is no error.
  page.on('console', m => m.type() === 'error' && !/INCOMPLETE_CHUNKED|CONNECTION_(REFUSED|RESET)/.test(m.text()) && errors.push(m.text().slice(0, 300)))
  page.on('pageerror', e => errors.push(String(e).slice(0, 300)))
  await page.waitForURL(/^http/, { timeout: 60_000 })
  return Date.now() - at
}
const stop = () => { try { execFileSync(...(win ? ['taskkill', ['/F', '/IM', 'Homou.exe']] : ['pkill', ['-9', '-f', '[Hh]omou.*(AppImage|--type=|remote-debugging)']]), { stdio: 'ignore' }) } catch { /* nothing was left */ } }
async function quit() {
  if (!await front()) { run(); await until(front); await sleep(700) }
  // Opened by a program instead of a person, the window may lie there without hearing the keys.
  const w = await front(); await click(w.x + w.w / 2, w.y + 24); await sleep(300)
  await keys('ctrl+q')
  const gone = await until(async () => !await health() && !copies(), 30_000)
  await browser?.close().catch(() => {})
  // What comes next has to meet its own copy and not this one.
  if (!gone) stop()
  return !!gone
}
const go = async (at, ms = 1200) => { await page.goto(`${HOME}${at}`); await sleep(ms) }
const button = name => page.getByRole('button', { name }).first()
/** The three buttons of the window, from the right: 0 closes, 1 makes it big, 2 puts it away. */
async function press(which) {
  const w = await front(), { inner, room, dpr } = await page.evaluate(() => ({ inner: innerWidth, room: innerWidth - navigator.windowControlsOverlay.getTitlebarAreaRect().right, dpr: devicePixelRatio })), edge = Math.max(0, (w.w - inner * dpr) / 2), one = room * dpr / 3
  await click(w.x + w.w - edge - one * (which + 0.5), w.y + (w.full && win ? edge : 0) + 21 * dpr)
  await sleep(900)
}
const wide = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)

// ---- Install ----

const UNINSTALL = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall', RUN = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
const registry = (at, ...more) => { try { return execFileSync('reg', ['query', at, ...more], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return '' } }
const installed = () => { const said = registry(UNINSTALL, '/s'), one = said.split(/\r?\n(?=HKEY)/).find(k => /DisplayName\s+REG_SZ\s+Homou/.test(k)) ?? '', of = key => new RegExp(`${key}\\s+REG_SZ\\s+(.*)`).exec(one)?.[1].trim(); return { name: of('DisplayName'), version: of('DisplayVersion'), icon: of('DisplayIcon'), by: of('Publisher'), remove: of('QuietUninstallString') } }
const shortcuts = () => [path.join(APPDATA, 'Microsoft/Windows/Start Menu/Programs/Homou.lnk'), path.join(os.homedir(), 'Desktop/Homou.lnk')].filter(f => fs.existsSync(f)).map(f => path.basename(path.dirname(f)))
await step('Install', async () => {
  const file = fs.readdirSync(from).find(f => (win ? /\.exe$/ : /\.AppImage$/).test(f)), at = path.join(from, file)
  console.log(`  ${file}, ${Math.round(fs.statSync(at).size / 1e6)} MB, ${os.version()} ${os.release()}`)
  if (win) {
    console.log(`  screen ${await ask('size', 1920, 1080)}`)
    const since = Date.now()
    execFileSync(at, ['/S'])
    const { icon, ...more } = installed()
    app = path.join(LOCALAPPDATA, 'Programs/homou/Homou.exe')
    check('installed, without being an administrator', fs.existsSync(app), `${Math.round((Date.now() - since) / 1000)} seconds, ${JSON.stringify(more)}`)
    check('it can be found in the start menu and on the desktop', shortcuts().length === 2, shortcuts())
  } else { fs.chmodSync(at, 0o755); app = at }
})

// ---- The first start ----

await step('The opening, to its end', async () => {
  const ms = await start({ early: 'first-start' })
  await page.waitForSelector('[data-stage] input', { timeout: 30_000 }); await sleep(1500); await shot('opening-name')
  const w = await front(), inner = await page.evaluate(() => [innerWidth * devicePixelRatio, innerHeight * devicePixelRatio, devicePixelRatio])
  check('it opens', true, `${ms} ms`)
  check('the window has no title bar of its own', w.h - inner[1] <= 10, { window: [w.w, w.h], page: inner, title: w.title })
  const on = async (ms = 1900) => { await page.locator('[data-next]').first().click(); await sleep(ms) }, pick = name => page.getByRole('radio', { name }).click()
  await page.keyboard.type('Robin Example', { delay: 15 }); await on()
  await page.keyboard.type('robin@example.com', { delay: 15 }); await shot('opening-email'); await on()
  await page.keyboard.type('Example Studio', { delay: 15 }); await shot('opening-business'); await on()
  await shot('opening-website'); await button('I have no website').click(); await sleep(1900)
  for (const look of ['Light', 'Glass', 'Dark']) if (await page.getByRole('radio', { name: look }).count()) { await pick(look); await sleep(3000); await shot(`opening-${look.toLowerCase()}`) }
  await on(); await shot('opening-pipeline'); await on()
  for (const goal of ['Let AI agents work', 'Email and calendar', 'Texts and calls']) await page.getByRole('checkbox', { name: goal }).click()
  await sleep(500); await shot('opening-goals'); await on()
  await shot('opening-host'); await on()
  for (let i = 0; i < 8 && await page.getByRole('button', { name: 'Not now' }).count(); i++) { if (i < 2) await shot('opening-connect'); await page.getByRole('button', { name: 'Not now' }).first().click(); await sleep(1900) }
  await page.keyboard.type('We do the books for small restaurants.', { delay: 8 }); await shot('opening-about'); await on(2600)
  await shot('opening-people'); await on(1200); await shot('opening-last')
  check('it ends', await until(() => page.evaluate(() => document.documentElement.dataset.opening == null), 30_000))
  await sleep(1500); await shot('home')
  check('setup is done, with made-up people', !(await read('/setup')).pending && (await read('/contacts')).total > 5, (await read('/contacts')).total)
  check('nothing sticks out sideways', await wide() <= 0)
})

// ---- Everyday use ----

const PERSON = 'Marta Example'
await step('A contact', async () => {
  await page.getByRole('link', { name: 'Contacts' }).first().click(); await sleep(1200); await shot('contacts')
  await button('Add contact').click(); await sleep(700)
  const sheet = page.getByRole('dialog')
  await page.keyboard.type(PERSON); await sheet.getByLabel('Phone').first().fill('(212) 555-0147').catch(() => {}); await sheet.getByLabel('Email').first().fill('marta@example.com').catch(() => {})
  await shot('contact-new'); await sheet.getByRole('button', { name: 'Add contact' }).click(); await sleep(1200); await shot('contact-added')
  const found = await read(`/contacts?search=${encodeURIComponent(PERSON)}`)
  check('the contact is there', found.total === 1, found.items?.[0] && { name: found.items[0].name, phone: found.items[0].phone, email: found.items[0].email })
})
await step('An automation', async () => {
  await go('/workflows'); await shot('automations')
  await page.getByRole('link', { name: 'New automation' }).first().click(); await sleep(1000); await shot('automation-new')
  await page.getByRole('button', { name: /Something happens/ }).click(); await sleep(600); await page.getByText('Contact added', { exact: true }).last().click()
  await page.waitForURL(/\/workflows\/[\w-]{20,}/); await sleep(1500)
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Greet new people')
  await page.getByRole('button', { name: 'Add the first step' }).click(); await sleep(600); await shot('automation-step')
  await page.keyboard.type('note'); await sleep(400); await page.keyboard.press('Enter'); await sleep(1200); await shot('automation')
  check('the automation is kept', (await until(async () => (await read('/workflows')).find(w => w.name === 'Greet new people'), 8_000)))
})
await step('Search, with the keys', async () => {
  await go('/'); await keys('ctrl+k'); await sleep(700); await type('Marta'); await sleep(900); await shot('search')
  await keys('Enter'); await sleep(1200); await shot('search-opened')
  check('Ctrl+K finds the contact and opens it', await page.getByText(PERSON).first().isVisible())
  await page.keyboard.press('Escape')
})
await step('Other screens', async () => {
  for (const at of ['/conversations', '/opportunities', '/calendar', '/tasks', '/agents', '/reports', '/files', '/leads', '/chat']) { await go(at); await shot(at.slice(1)); if (await wide() > 0) check(`${at} fits`, false) }
})
await step('Settings', async () => {
  for (const at of ['business', 'connections', 'phone', 'data', 'appearance']) { await go(`/settings/${at}`); await shot(`settings-${at}`) }
})
await step('Light, dark and glass', async () => {
  const glass = () => page.getByRole('switch', { name: 'Glass' })
  await go('/settings/appearance')
  for (const [theme, on] of [['Light', false], ['Light', true], ['Dark', true]]) {
    await page.getByRole('radio', { name: theme, exact: true }).click(); await sleep(1200)
    if (await glass().count() && (await glass().getAttribute('aria-checked') === 'true') !== on) await glass().click()
    const name = `${theme.toLowerCase()}${on ? '-glass' : ''}`
    await sleep(1500); await shot(`${name}-settings`)
    await go('/conversations'); await shot(`${name}-conversations`); await go('/'); await shot(`${name}-home`)
    await go('/contacts'); await page.getByText(PERSON).first().click(); await sleep(900); await shot(`${name}-sheet`); await page.keyboard.press('Escape'); await sleep(500)
    await go('/settings/appearance')
  }
  // On Linux nothing shines through the window: the glass lies over a picture of its own.
  const { theme, glass: through } = JSON.parse(fs.readFileSync(path.join(notes, 'look.json'), 'utf8'))
  check('the look is written down', theme === 'dark' && through === win, { theme, through })
})

// ---- The window ----

await step('Size', async () => {
  await go('/')
  const before = await page.evaluate(() => innerWidth)
  await keys('ctrl+='); await keys('ctrl+='); await sleep(700); await shot('zoomed-in')
  check('Ctrl+= makes everything bigger', await page.evaluate(() => innerWidth) < before)
  await keys('ctrl+0'); await sleep(500)
  check('Ctrl+0 brings it back', await page.evaluate(() => innerWidth) === before)
})
await step('The buttons of the window', async () => {
  const was = await front()
  await press(1); await shot('big'); check('it fills the screen', (await front()).full, await front())
  await press(1); const back = await front(); check('it goes back to its size', back.w === was.w && back.h === was.h, back)
  await press(2); check('it is put away', !await front())
  run(); check('opening the app again brings it back', await until(front, 8_000)); await sleep(700)
  await press(0); const says = await until(async () => (await windows()).find(w => (win ? w.kind === '#32770' : w.w < 900)), 15_000); await sleep(500); await shot('closed-says')
  check('it says that it keeps running, and waits for an answer', says && await front()); if (win) await keys('Enter'); else { await keys('Tab'); await keys('Enter') } await sleep(900)
  await shot('closed'); check('the window is gone and the CRM still runs', !await front() && (await health())?.ok)
  // Its icon next to the clock, which Windows keeps behind the small arrow.
  if (win) { await click(1700, 1055); await sleep(1200); await shot('tray'); await keys('Escape'); await sleep(400) }
  const pid = (await health()).pid
  run(); check('a second start shows the same one', await until(front, 8_000) && (await health()).pid === pid); await sleep(700); await shot('second-start')
})
await step('Closing and opening again', async () => {
  await go('/contacts')
  const was = await front()
  check('Ctrl+Q ends all of it', await quit(), { left: copies() })
  const ms = await start({ early: 'again-start' }); await page.waitForSelector('[data-sidebar] a'); await sleep(1500); await shot('again')
  const now = await front(), kept = await read(`/contacts?search=${encodeURIComponent(PERSON)}`)
  check('it opens again without the opening', !(await read('/setup')).pending, `${ms} ms`)
  check('the contact and the automation are still there', kept.total === 1 && (await read('/workflows')).some(w => w.name === 'Greet new people'))
  check('the window is where it was', ['x', 'y', 'w', 'h'].every(k => Math.abs(now[k] - was[k]) <= 2), { was, now })
  check('the look stayed', await page.evaluate(() => document.documentElement.classList.contains('glass')) || !JSON.parse(fs.readFileSync(path.join(notes, 'look.json'), 'utf8')).glass)
})
await step('It is cut off in the middle', async () => {
  stop()
  await until(async () => !await health(), 10_000); await sleep(1000)
  await start(); await page.waitForSelector('[data-sidebar] a')
  check('it opens again with everything in it', (await read(`/contacts?search=${encodeURIComponent(PERSON)}`)).total === 1)
  await go('/settings/data'); await page.getByRole('switch', { name: /computer/i }).first().click(); await sleep(800); await shot('opens-with-computer')
  check('it opens with the computer when told to', win ? /homou/i.test(registry(RUN)) : fs.existsSync(path.join(path.dirname(notes), 'autostart/homou.desktop')), win ? registry(RUN).trim() : '')
})
await step('Going back to a backup', async () => {
  const people = async name => (await read(`/contacts?search=${encodeURIComponent(name)}`)).total, add = name => page.evaluate(name => fetch('/api/contacts', { method: 'POST', headers: { 'x-crm': '1', 'content-type': 'application/json' }, body: JSON.stringify({ name }) }).then(r => r.ok), name)
  await go('/settings/data'); await button('Back up now').click(); await until(() => page.getByText('Backup saved').isVisible())
  check('somebody comes after the backup', await add('Later Example') && await people('Later Example') === 1)
  const { pid } = await health()
  await button('Go back').click(); await sleep(500); await shot('backup-asks'); await page.getByRole('alertdialog').getByRole('button', { name: 'Go back' }).click()
  check('the CRM starts again by itself', await until(async () => { const h = await health(); return h?.ok && h.pid !== pid }, 60_000)); await sleep(2500); await shot('backup-done')
  check('everything is as it was at the backup', await people('Later Example') === 0 && await people(PERSON) === 1)
})
await step('Another copy, with the setup skipped, on a finer screen', async () => {
  await quit()
  const env = { CRM_APP_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'homou-skip-')) }
  await start({ env, args: ['--force-device-scale-factor=1.5'] }); await page.waitForSelector('[data-stage] input'); await sleep(900); await shot('skip-before')
  const skip = () => page.getByRole('button', { name: /^Skip/ }).click()
  await skip(); await sleep(1900); await page.keyboard.type('robin@example.com', { delay: 15 }); await shot('skip-email'); await skip()
  check('the opening ends', await until(() => page.evaluate(() => document.documentElement.dataset.opening == null), 30_000)); await sleep(1500); await shot('skip-home')
  check('it is empty', !(await read('/setup')).pending && (await read('/contacts')).total === 0)
  await go('/contacts'); await shot('skip-contacts')
  check('it quits', await quit())
})

// ---- The next version ----

if (win && next) await step('A new version', async () => {
  const feed = path.join(path.dirname(app), 'resources/app-update.yml')
  console.log(`  it would look at: ${fs.readFileSync(feed, 'utf8').trim().replace(/\r?\n/g, ', ')}`)
  const asked = [], server = http.createServer((req, res) => {
    const file = path.join(next, path.basename(decodeURIComponent(new URL(req.url, HOME).pathname)))
    asked.push(`${req.method} ${path.basename(file)}${req.headers.range ? ` ${req.headers.range.slice(0, 40)}` : ''}`)
    if (!fs.existsSync(file)) return void res.writeHead(404).end()
    res.writeHead(200, { 'content-length': fs.statSync(file).size }); fs.createReadStream(file).pipe(res)
  }).listen(4998, '127.0.0.1')
  fs.writeFileSync(feed, 'provider: generic\nurl: http://127.0.0.1:4998\nupdaterCacheDirName: homou-updater\n')
  const old = installed().version, people = async () => (await read('/contacts')).total
  await start(); await page.waitForSelector('[data-sidebar] a'); await go('/settings/data')
  const had = await people(), { pid } = await health(), about = () => page.evaluate(() => window.crmApp.send({ do: 'about' }))
  if (!check('it finds and gets the new one', await until(async () => ['ready', 'failed'].includes((await about()).update.state), 120_000) && (await about()).update.state === 'ready', await about())) console.log(fs.readFileSync(path.join(notes, 'updates.log'), 'utf8').slice(0, 3000))
  await sleep(500); await shot('update-ready')
  await page.getByRole('button', { name: /^(Update|Restart)/ }).first().click()
  for (let i = 0; i < 6; i++) { await sleep(1500); await shot('update-running') }
  await browser.close().catch(() => {})
  check('it opens again by itself', await until(async () => { const h = await health(); return h?.ok && h.pid !== pid }, 90_000)); await until(front); await sleep(3000); await shot('update-done')
  check('it is the new version', installed().version !== old, `${old} -> ${installed().version}`)
  check('the data is still there', await people() === had && (await read(`/contacts?search=${encodeURIComponent(PERSON)}`)).total === 1, had)
  check('it still opens with the computer', /homou/i.test(registry(RUN)))
  check('the shortcuts are still there', shortcuts().length === 2, shortcuts())
  check('it quits', await quit()); await start(); await page.waitForSelector('[data-sidebar] a')
  check('it knows its version', (await about()).version === installed().version, await about()); await go('/settings/data'); await shot('update-after')
  console.log(`  asked for: ${asked.join(', ')}`); server.close(); await quit()
})

// ---- Remove ----

if (win) await step('Remove', async () => {
  const { remove } = installed(), [, file, args] = /^"([^"]+)"\s*(.*)$/.exec(remove)
  execFileSync(file, args.split(' '))
  check('the program is gone', await until(() => !fs.existsSync(app), 30_000), fs.existsSync(path.dirname(app)) ? fs.readdirSync(path.dirname(app)) : '')
  await sleep(1500); await shot('removed')
  check('nothing of it is left in the menu, on the desktop or in the list of programs', !shortcuts().length && !installed().name)
  check('it does not try to open with the computer any more', !/homou/i.test(registry(RUN)), registry(RUN).trim())
  check('the data stays', fs.existsSync(path.join(notes, 'data/crm.db')), fs.readdirSync(notes))
})

const log = path.join(notes, 'server.log')
console.log(`\nWhat the server said last:\n${fs.existsSync(log) ? fs.readFileSync(log, 'utf8').slice(-3000) : 'nothing'}`)
check('no errors on any screen', !errors.length, [...new Set(errors)].slice(0, 12))
console.log(wrong.length ? `\n${wrong.length} wrong:\n- ${wrong.join('\n- ')}` : '\nAll fine.')
helper?.stdin.end()
process.exit(wrong.length ? 1 : 0)
