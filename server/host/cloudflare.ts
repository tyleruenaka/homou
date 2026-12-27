import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { AppError } from '../lib/errors.ts'
import { ROOT } from '../lib/paths.ts'
import { cloudflare as ask, CloudflareError, orNull, subdomain, TOKEN_URL } from '../providers/cloud-setup.ts'
import { whenFree } from '../../shared/host.ts'
import type { Domain, Host, Made, Plan } from './types.ts'

/**
 * The CRM as one object at Cloudflare, with its database and its files inside (host/cloudflare/worker.ts). This side puts it there: one program, its screens, and nothing
 * else. No database to make, no storage to order, no card to give. The booking page (providers/cloud-setup.ts) is another program in the same account.
 */

/** On everything this makes. Nothing without it is touched. */
const TAG = 'homou-crm'
/** Which CRM it is. Another one of the same person, put there from another computer, is not ours either. */
const markOf = (hostKey: string) => `homou-${createHash('sha256').update(hostKey).digest('hex').slice(0, 16)}`
/** Tests: where the CRM answers. */
export const where = { site: (worker: string, account: string) => `https://${worker}.${account}.workers.dev`, answers: (name: string) => answers(name) }

// ---- What goes up ----

type Program = { main: string; compatible: string; flags: string[]; modules: { name: string; code: string }[]; hash: string }
const OUT = path.join(ROOT, 'host/cloudflare/out')
/** The app that people download contains it. From source it is made on the spot, by the tools that are there anyway. */
async function program(): Promise<Program> {
  if (!process.env.CRM_APP || !fs.existsSync(path.join(OUT, 'made.json'))) try { return await (await import(/* @vite-ignore */ pathToFileURL(path.join(ROOT, 'scripts/build-cloudflare.mjs')).href)).make() } catch (err) {
    console.error('[cloudflare]', err)
    throw new AppError(process.env.CRM_APP ? 'A part of this app is missing. Download Homou again and install it over this one, then try again.' : 'A part this needs is missing. Close the CRM, run "npm install" in its folder, start it again, then try again.')
  }
  const made = JSON.parse(fs.readFileSync(path.join(OUT, 'made.json'), 'utf8')) as Omit<Program, 'modules'> & { modules: string[] }
  return { ...made, modules: made.modules.map(name => ({ name, code: fs.readFileSync(path.join(OUT, name), 'utf8') })) }
}
const TYPES: Record<string, string> = { js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', ico: 'image/x-icon', woff2: 'font/woff2', json: 'application/json', txt: 'text/plain', wasm: 'application/wasm', mp3: 'audio/mpeg', map: 'application/json' }
type Screen = { path: string; hash: string; type: string; body: Buffer }
/** Everything the browser loads besides the page itself, which the CRM hands out because it says who may come in. */
function screens(): Screen[] {
  const dist = path.join(ROOT, 'dist'), names = fs.readdirSync(dist, { recursive: true, encoding: 'utf8' }).filter(name => name !== 'index.html' && fs.statSync(path.join(dist, name)).isFile())
  return names.map(name => {
    const body = fs.readFileSync(path.join(dist, name)), end = path.extname(name).slice(1)
    return { path: `/${name.replaceAll(path.sep, '/')}`, hash: createHash('sha256').update(body).update(end).digest('hex').slice(0, 32), type: TYPES[end] ?? 'application/octet-stream', body }
  })
}
const HEADERS = `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Cross-Origin-Resource-Policy: same-origin
  Strict-Transport-Security: max-age=31536000
/assets/*
  Cache-Control: public, max-age=31536000, immutable
`
/** Cloudflare says which files it does not have yet, and in which groups it wants them. */
async function sendScreens(token: string, script: string): Promise<string> {
  const all = screens(), byHash = new Map(all.map(s => [s.hash, s]))
  const { jwt, buckets } = await ask<{ jwt: string; buckets?: string[][] }>(token, 'POST', `${script}/assets-upload-session`, { manifest: Object.fromEntries(all.map(s => [s.path, { hash: s.hash, size: s.body.length }])) })
  let done = jwt
  for (const group of buckets ?? []) {
    const form = new FormData()
    for (const hash of group) { const s = byHash.get(hash)!; form.append(hash, new File([s.body.toString('base64')], hash, { type: s.type }), hash) }
    done = (await ask<{ jwt?: string } | null>(jwt, 'POST', `${script.split('/scripts/')[0]}/assets/upload?base64=true`, form))?.jwt ?? done
  }
  return done
}

// ---- The program ----

type Worker = { id: string; name: string; tags?: string[] }
const workers = (account: string) => `/accounts/${account}/workers`
const find = (token: string, account: string, name: string) => orNull(ask<Worker>(token, 'GET', `${workers(account)}/workers/${name}`))
/** Our program is in it. */
const isOurs = (w: Worker | null, mark: string) => !!w?.tags?.includes(mark)
/** This made it. Cloudflare makes an empty Worker as soon as the screens are sent, also when it then refuses the program, and labels can get lost there. Its id stays the same. */
const isMine = (w: Worker | null, parts: Record<string, string>) => !!w && (isOurs(w, parts.mark) || w.id === parts.id)
/** Ours, by its id first, because somebody may have given it another name there. Null: it is gone. */
async function itself(token: string, account: string, parts: Record<string, string>): Promise<Worker | null> {
  for (const by of [parts.id, parts.worker]) { const there = by ? await find(token, account, by) : null; if (isMine(there, parts)) return there }
  return null
}
const versionIn = (w: Worker | null) => w?.tags?.find(t => t.startsWith('version-'))?.slice(8)

async function send(plan: Plan, name: string, isNew: boolean, more: Record<string, unknown>, there: () => Promise<void>) {
  const { main, compatible, flags, modules, hash } = await program(), script = `${workers(plan.account)}/scripts/${name}`, jwt = await sendScreens(plan.token, script), form = new FormData()
  await there()
  form.append('metadata', new Blob([JSON.stringify({
    main_module: main, compatibility_date: compatible, compatibility_flags: flags,
    bindings: [
      { type: 'durable_object_namespace', name: 'CRM', class_name: 'Crm' }, { type: 'durable_object_namespace', name: 'READER', class_name: 'Reader' },
      { type: 'plain_text', name: 'CRM_HOST', text: 'cloudflare' }, { type: 'plain_text', name: 'CRM_DOORS', text: 'team' }, { type: 'plain_text', name: 'CRM_CLIENT_IP', text: 'x-homou-from' }, { type: 'plain_text', name: 'CRM_MAX_FILE_MB', text: '40' }, { type: 'plain_text', name: 'CRM_PLAN', text: more.limits ? 'paid' : 'free' },
      { type: 'secret_text', name: 'CRM_HOST_KEY', text: plan.hostKey }, { type: 'secret_text', name: 'CRM_MASTER_KEY', text: plan.masterKey },
    ],
    // Only the first time. Said again, it is refused, because these are there already with everything in them.
    ...(isNew && { migrations: { new_tag: 'v1', new_sqlite_classes: ['Crm', 'Reader'] } }),
    assets: { jwt, config: { html_handling: 'none', not_found_handling: 'none', _headers: HEADERS } },
    tags: [TAG, markOf(plan.hostKey), `version-${plan.version}`], annotations: { 'workers/tag': hash, 'workers/message': `Homou ${plan.version}` },
    // Otherwise a CRM that is awake goes on with the old program for five more minutes. It was stopped for this, so nothing is cut off.
    code_update_strategy: { mode: 'immediate' },
    // Logs would keep the addresses of everybody who opens it.
    observability: { enabled: false }, ...more,
  })], { type: 'application/json' }), 'metadata.json')
  for (const m of modules) form.append(m.name, new File([m.code], m.name, { type: 'application/javascript+module' }), m.name)
  await ask(plan.token, 'PUT', script, form)
}
/** Rows the free plan takes in a day, with some room for what else happens on that day. */
const FREE_DAY = 90_000
const FREE_SPACE = 950_000_000
/** Why it does not fit into the free plan on the day of the move. A row counts once, and once more for each index it is in. */
async function tooMuchForFree(): Promise<string | null> {
  const { sqlite } = await import('../db/index.ts'), { aboutOf } = await import('./pack.ts'), about = aboutOf(sqlite), bytes = about.bytes + (sqlite.prepare('select page_count * page_size from pragma_page_count(), pragma_page_size()').pluck().get() as number)
  const count = (from: string) => sqlite.prepare(`select count(*) from ${from}`).pluck().get() as number
  // One that is only about some of the rows says so at its end.
  const inIndex = (t: string, n: number) => (sqlite.prepare(`select sql from sqlite_master where type = 'index' and tbl_name = ?`).pluck().all(t) as (string | null)[]).reduce((sum, made) => { const some = /\swhere\s([\s\S]+)$/i.exec(made ?? '')?.[1]; return sum + (some ? count(`main."${t}" where ${some}`) : n) }, 0)
  const rows = Object.entries(about.tables).reduce((sum, [t, n]) => sum + n + (n && inIndex(t, n)), 0) + about.files * 2 + Math.ceil(about.bytes / 1_000_000)
  if (bytes > FREE_SPACE) return `The free plan has room for 1 GB, and your CRM is ${(bytes / 1e9).toFixed(1)} GB.`
  return rows > FREE_DAY ? `The free plan takes 100,000 rows a day, and bringing your CRM there takes about ${(Math.ceil(rows / 1_000) * 1_000).toLocaleString('en-US')}.` : null
}

// ---- An address of their own ----

type Zone = { id: string; name: string }
/** The domains in this account. Null when the token may not look, because it was made before the CRM asked for that. */
const zones = (token: string, account: string) => ask<Zone[]>(token, 'GET', `/zones?account.id=${account}&status=active&per_page=50`).then(z => z ?? [], err => { if (err instanceof CloudflareError && ['permission', 'token'].includes(err.kind)) return null; throw err })
/** Leads there already, with a certificate. Asked with a key that is none: only the CRM itself says no to it like this. */
const answers = (name: string) => fetch(`https://${name}/api/host/state`, { headers: { authorization: 'Bearer nobody' }, redirect: 'manual', signal: AbortSignal.timeout(10_000) }).then(async r => r.status === 401 && (await r.json() as { code?: string }).code === 'locked', () => false)
const wrong = (problem: string): Domain => ({ works: false, records: [], problem })
async function domain({ token, account, parts }: Made, name: string): Promise<Domain> {
  const all = await zones(token, account), zone = all?.filter(z => name === z.name || name.endsWith(`.${z.name}`)).sort((a, b) => b.name.length - a.name.length)[0]
  if (all && !zone) return wrong(`${name} belongs to a domain that is not in your Cloudflare account. Cloudflare has to look after its DNS for this. Add the domain there first, which is free, then try again.`)
  try {
    await ask(token, 'PUT', `${workers(account)}/domains`, { hostname: name, service: parts.worker, ...(zone && { zone_id: zone.id, zone_name: zone.name }) })
  } catch (err) {
    if (!(err instanceof CloudflareError) || err.kind !== 'refused') throw err
    return wrong(err.number === 100116 ? `${name} leads to something else in your Cloudflare account already. Take it away there first, or choose another name.` : /dns|record/i.test(err.said) ? `There is a DNS record for ${name} at Cloudflare already. Delete it there first, or choose another name.` : err.message)
  }
  // Cloudflare enters the record and gets the certificate by itself. That takes a few minutes.
  return { works: await where.answers(name), records: [] }
}
const taken = (made: Made, query: string) => ask<{ id: string; hostname: string; service: string }[]>(made.token, 'GET', `${workers(made.account)}/domains?${query}`).then(d => (d ?? []).filter(x => x.service === made.parts.worker))
async function letGo(made: Made, query: string) { for (const { id } of await taken(made, query)) await orNull(ask(made.token, 'DELETE', `${workers(made.account)}/domains/${id}`)) }

export const cloudflare: Host = {
  key: 'cloudflare',
  card: {
    key: 'cloudflare', name: 'Cloudflare', price: 'Free for a small company, $5 a month above that',
    mark: 'Recommended',
    // Measured on 25 December 2026 with the runtime's own count, see docs/SERVICES.md. The limits and the price are from Cloudflare's pages of that day.
    get facts() { return [
      'Free for about three people with 2,000 contacts and 3,000 messages. Whether yours fits is checked before anything moves.',
      `The free plan has daily limits, and a new day starts ${whenFree().replace('tomorrow ', '')}. When one is used up, your CRM stops until then. On the plan for $5 a month it does not.`,
      'Everything is in your own Cloudflare account. Whoever can open it can read it.',
      'For a business, Cloudflare advises a domain of your own. You can add one afterwards.',
      'Files can be up to 40 MB there.',
    ] },
    tokenUrl: TOKEN_URL,
    tokenSteps: ['Sign in at Cloudflare, or make a free account there', 'Everything on the page is filled in already. Press "Continue to summary", then "Create Token"', 'Copy the token and paste it here'],
    tokenHint: 'cfut_…',
  },
  async check(token) {
    try {
      const accounts = (await ask<{ id: string; name: string }[]>(token, 'GET', '/accounts?per_page=50') ?? []).map(({ id, name }) => ({ id, name }))
      if (!accounts.length) return { accounts, problem: 'This token cannot see an account. Make a new one from the link, and leave the permissions the way they are.' }
      // The address of the account. It tells whether the token may do anything here at all, and nothing about what else is there.
      if (accounts.length === 1) await ask(token, 'GET', `${workers(accounts[0].id)}/subdomain`).catch(err => { if (!(err instanceof CloudflareError) || !['gone', 'refused'].includes(err.kind)) throw err })
      return { accounts }
    } catch (err) {
      if (err instanceof CloudflareError) return { accounts: [], problem: err.message }
      throw err
    }
  },
  async put(plan, say, keep) {
    const { token, account } = plan, mark = markOf(plan.hostKey), parts: Record<string, string> = { ...plan.parts, mark }
    const { name: home } = await subdomain(token, account, plan.name.replace(/-crm$/, ''))
    const last = parts.worker && ((await itself(token, account, parts))?.name ?? parts.worker)
    let there: Worker | null = null
    for (const name of new Set([...(last ? [last] : []), plan.name, ...Array.from({ length: 8 }, (_, i) => `${plan.name}-${i + 2}`)])) {
      there = await find(token, account, name)
      // Something else of theirs has that name, also when it only got it after the last try.
      if (there && !isMine(there, parts)) { delete parts.worker; delete parts.id; continue }
      parts.worker = name
      break
    }
    // The one with everything in it is not there under its name any more. A new one would be empty.
    if (last && parts.worker !== last && parts.plan) throw new AppError(`The Worker "${last}" in your Cloudflare account is not your CRM any more. Look there who changed it.`, { status: 409, code: 'name_taken' })
    if (!parts.worker) throw new AppError(`Your Cloudflare account already has several Workers called ${plan.name}. Delete one you do not need there, then try again.`, { status: 409, code: 'name_taken' })
    keep(parts)
    if (!there) delete parts.id
    // An empty one still needs its objects. `plan` is only known once the program was in there.
    const isNew = !there || (!isOurs(there, mark) && !parts.plan), noted = async () => { parts.id ??= (await find(token, account, parts.worker))?.id ?? ''; keep(parts) }
    say(isNew ? 'Sending the CRM to your account' : 'Sending the new version')
    // Only a paid plan may ask for more computing at a time, so the answer also tells which one it is.
    const paid = await send(plan, parts.worker, isNew, { limits: { cpu_ms: 300_000 } }, noted).then(() => true, async err => {
      if (!(err instanceof CloudflareError) || err.kind !== 'refused' || !/limit|plan|cpu/i.test(err.said)) throw err
      await send(plan, parts.worker, isNew && !isOurs(await find(token, account, parts.worker), mark), {}, noted)
      return false
    })
    parts.plan = paid ? 'paid' : 'free'
    keep(parts)
    await ask(token, 'POST', `${workers(account)}/scripts/${parts.worker}/subdomain`, { enabled: true, previews_enabled: false })
    // So it also comes back by itself when nobody opens it (worker.ts). An account may have a few of these at most, and without one it still runs.
    await ask(token, 'PUT', `${workers(account)}/scripts/${parts.worker}/schedules`, [{ cron: '*/15 * * * *' }]).catch(err => { if (!(err instanceof CloudflareError) || err.kind !== 'refused') throw err })
    // Asked while nothing has moved yet, so it can still stay where it is.
    const why = paid || parts.moved ? null : await tooMuchForFree()
    if (why) throw new AppError(`${why} Choose the plan "Workers Paid" at Cloudflare, which is $5 a month, then try again. Until then everything stays as it is.`, { status: 409, code: 'free_plan' })
    parts.moved = 'yes'
    keep(parts)
    return { address: where.site(parts.worker, home), parts }
  },
  async status({ token, account, parts }: Made) {
    const there = await itself(token, account, parts)
    return there ? { up: true, version: versionIn(there) } : { up: false, note: 'It is not in your Cloudflare account any more.' }
  },
  domain,
  noDomain: (made, name) => letGo(made, `hostname=${encodeURIComponent(name)}`),
  domains: async ({ token, account }) => (await zones(token, account) ?? []).map(z => z.name),
  async remove(made) {
    const { token, account, parts } = made
    const there = await itself(token, account, parts)
    if (!there) return
    await letGo(made, `service=${there.name}`)
    // Its data goes with it.
    await orNull(ask(token, 'DELETE', `${workers(account)}/scripts/${there.name}?force=true`))
  },
  // One row holds at most 8 MB there, and one object 10 GB. The free plan has room for 1 GB.
  limits: { row: 7_500_000, total: 10_000_000_000 },
}
