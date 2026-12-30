// Puts the whole CRM into a few files that Cloudflare can run, in host/cloudflare/out. `npm run build` first, for the screens.
// The app that people download contains the result, so nobody needs any of this to put their CRM online.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const ROOT = path.resolve(import.meta.dirname, '..'), HERE = path.join(ROOT, 'host/cloudflare')
/** Cloudflare keeps the program running the way it did on this day. */
export const COMPATIBLE = '2026-12-17'
/** Without the second one it does not get to the booking page: that is another Worker at the same address, and Cloudflare answers "error 1042". */
const FLAGS = ['nodejs_compat', 'global_fetch_strictly_public']
const own = name => path.join(HERE, name), ts = file => path.join(ROOT, file)
/** What a computer has and Cloudflare has not, and what stands in for it. */
export const PACKAGES = { 'better-sqlite3': 'sqlite.ts', 'node:fs': 'disk.ts', 'node:child_process': 'nothing.ts', '@anthropic-ai/claude-agent-sdk': 'nothing.ts', '@hono/node-server/serve-static': 'nothing.ts', 'node:worker_threads': 'worker-threads.ts', jsdom: 'jsdom.ts', 'node:http': 'http.ts', 'node:https': 'http.ts', canvas: '../../node_modules/linkedom/commonjs/canvas-shim.cjs' }
export const FILES = { 'server/db/update.ts': 'update.ts', 'server/host/shelf.ts': 'shelf.ts', 'server/host/usage.ts': 'usage.ts', 'server/lib/backup.ts': 'backup.ts', 'server/lib/ticker.ts': 'ticker.ts' }
const READER = { 'node:worker_threads': 'reader-port.ts', jsdom: 'jsdom.ts' }

export const swap = (packages, files) => ({ name: 'stand-ins', setup(b) {
  b.onResolve({ filter: /.*/ }, a => {
    if (packages[a.path]) return { path: own(packages[a.path]) }
    if (!a.path.startsWith('.')) return
    const full = path.resolve(a.resolveDir, a.path), name = files[path.relative(ROOT, full).replaceAll(path.sep, '/')]
    // Only the stand-in itself gets to see the real one.
    if (name && a.importer !== own(name)) return { path: own(name) }
  })
  // The page for bookings is made ready here, because there are no files to make it of where the program runs.
  b.onLoad({ filter: /[\\/]cloud[\\/]build\.ts$/ }, async a => {
    const { buildPage, COMPATIBLE } = await import(String(pathToFileURL(a.path)))
    return { loader: 'js', contents: `export const COMPATIBLE = ${JSON.stringify(COMPATIBLE)}, buildPage = entry => (entry ? ${JSON.stringify(buildPage(ts('cloud/site.ts')))} : ${JSON.stringify(buildPage())})` }
  })
  // Every file keeps the place it has in this folder, as if the folder were called /app.
  b.onLoad({ filter: /[\\/](server|shared|cloud)[\\/].*\.ts$/ }, a => {
    const text = fs.readFileSync(a.path, 'utf8'), at = `/app/${path.relative(ROOT, a.path).replaceAll(path.sep, '/')}`
    return { loader: 'ts', contents: text.replaceAll('import.meta.dirname', JSON.stringify(path.posix.dirname(at))).replaceAll('import.meta.url', JSON.stringify(`file://${at}`)) }
  })
} })
export const common = { bundle: true, platform: 'node', target: 'es2024', logLevel: 'warning', keepNames: true, write: false, metafile: true, absWorkingDir: ROOT, conditions: ['workerd', 'worker', 'node'] }

/** What every table looked like after each change of the data. There, no second database can be made to find out. */
async function shapes() {
  const { default: Database } = await import('better-sqlite3'), { STEPS, take } = await import('../server/db/update.ts'), db = new Database(':memory:'), out = {}
  for (const step of STEPS) {
    take(db, [step])
    out[step.when] = Object.fromEntries(db.prepare(`select name from pragma_table_list where schema = 'main' and type = 'table' and name not glob '[_]*' and name not glob 'sqlite[_]*'`).pluck().all().map(t => [t, db.pragma(`table_info("${t}")`)]))
  }
  db.close()
  return JSON.stringify(out)
}
/** Everything the program reads from its own folder. */
export async function brought() {
  const files = {}, add = file => { files[`/app/${file}`] = fs.readFileSync(ts(file), 'utf8') }
  for (const f of fs.readdirSync(ts('server/db/migrations'))) if (f.endsWith('.sql')) add(`server/db/migrations/${f}`)
  for (const f of ['server/db/migrations/meta/_journal.json', 'server/sync/setup.sql']) add(f)
  if (fs.existsSync(ts('dist/index.html'))) add('dist/index.html')
  files['/app/shapes.json'] = await shapes()
  files['/app/package.json'] = JSON.stringify({ version: JSON.parse(fs.readFileSync(ts('package.json'), 'utf8')).version })
  return files
}
/** A function that makes the program anew each time, so that an object that starts where another one ran finds nothing of it. */
const again = text => {
  const names = [...new Set([...text.matchAll(/\brequire\("([^"]+)"\)/g)].map(m => m[1]))]
  return `${names.map((n, i) => `import * as m${i} from ${JSON.stringify(n.startsWith('node:') ? n : `node:${n}`)}`).join('\n')}
const known = { ${names.map((n, i) => `${JSON.stringify(n)}: m${i}.default ?? m${i}`).join(', ')} }
const require = name => { if (!(name in known)) throw new Error('There is no ' + name + ' here'); return known[name] }
const __envOf = given => Object.fromEntries(Object.entries({ ...globalThis.process.env, ...given }).filter(([, value]) => typeof value === 'string'))
export default function program(__place) { const module = { exports: {} }, process = Object.create(globalThis.process, { env: { value: __envOf(__place.env) } }); let exports = module.exports
${text}
return module.exports }`
}
/** `entry` and `worker`: the tests bring their own. */
export async function make({ entry = own('program.ts'), worker = own('worker.ts'), minify = true, plugins = [], files = {} } = {}) {
  const [program, reader, object] = await Promise.all([
    build({ ...common, minify, format: 'cjs', entryPoints: [entry], inject: [own('globals.ts')], plugins: [...plugins, swap(PACKAGES, FILES)] }),
    build({ ...common, minify, format: 'esm', entryPoints: [own('reader.ts')], plugins: [swap(READER, {})], banner: { js: "import { createRequire as __make } from 'node:module'; const require = __make('/app/x.js');" } }),
    build({ ...common, minify, format: 'esm', entryPoints: [worker], external: ['cloudflare:workers', 'crm:*'] }),
  ])
  const text = result => result.outputFiles[0].text
  const modules = [
    { name: 'worker.js', code: ['program', 'files', 'reader'].reduce((code, n) => code.replaceAll(`"crm:${n}"`, `"./${n}.js"`), text(object)) },
    { name: 'program.js', code: again(text(program)) }, { name: 'reader.js', code: text(reader) }, { name: 'files.js', code: `export default ${JSON.stringify({ ...await brought(), ...files })}` },
  ]
  return { main: 'worker.js', compatible: COMPATIBLE, flags: FLAGS, modules, hash: createHash('sha256').update(JSON.stringify([COMPATIBLE, FLAGS, modules])).digest('hex').slice(0, 12), meta: program.metafile }
}

if (process.argv[1] === import.meta.filename) {
  // Nothing of the real data is looked at, and no folder is made for it.
  process.env.CRM_DATA_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), 'crm-build-'))
  const { meta: _, ...made } = await make(), out = own('out'), zlib = await import('node:zlib')
  fs.rmSync(out, { recursive: true, force: true })
  fs.mkdirSync(out, { recursive: true })
  for (const m of made.modules) fs.writeFileSync(path.join(out, m.name), m.code)
  fs.writeFileSync(path.join(out, 'made.json'), JSON.stringify({ ...made, modules: made.modules.map(m => m.name) }))
  const mb = n => `${(n / 1e6).toFixed(2)} MB`
  for (const m of made.modules) console.log(m.name.padEnd(12), mb(m.code.length), 'zipped', mb(zlib.gzipSync(m.code).length))
  console.log(`host/cloudflare/out is ready, ${mb(made.modules.reduce((n, m) => n + m.code.length, 0))}, ${made.hash}`)
}
