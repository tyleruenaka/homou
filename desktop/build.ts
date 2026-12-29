import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { packager } from '@electron/packager'

/**
 * Makes Homou.app for this computer: `npm run app`. It holds only the window. The CRM itself stays in this folder and runs from
 * here, so an update needs no new app. `node desktop/build.ts <folder>` puts it somewhere else.
 */
if (process.platform !== 'darwin') { console.log('Homou.app is for Mac. On this computer, use "npm start" and your browser.'); process.exit(0) }
const root = path.resolve(import.meta.dirname, '..'), to = path.join(path.resolve(process.argv[2] ?? root), 'Homou.app')
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-app-')), inside = path.join(work, 'app'), icons = path.join(work, 'icon.iconset')
/** The node from Terminal. `process.execPath` is where it really lies, which moves with every update. */
const node = (process.env.PATH ?? '').split(':').map(dir => path.join(dir, 'node')).find(file => path.isAbsolute(file) && !file.includes('node_modules') && fs.existsSync(file)) ?? process.execPath
try {
  console.log('Making Homou.app. This takes a moment.')
  fs.mkdirSync(inside)
  for (const file of ['main.ts', 'home.ts', 'server.ts', 'sites.ts', 'pages.ts', 'preload.cjs', 'quiet.cjs', 'start.html', 'start.js', 'icon.png', 'mark.svg']) fs.copyFileSync(path.join(import.meta.dirname, file), path.join(inside, file))
  fs.writeFileSync(path.join(inside, 'package.json'), JSON.stringify({ name: 'homou', productName: 'Homou', version: '1.0.0', type: 'module', main: 'main.ts' }))
  fs.writeFileSync(path.join(inside, 'made.json'), JSON.stringify({ root, node }))
  fs.mkdirSync(icons)
  for (const size of [16, 32, 128, 256, 512]) for (const twice of [1, 2]) execFileSync('/usr/bin/sips', ['-z', String(size * twice), String(size * twice), path.join(import.meta.dirname, 'icon.png'), '--out', path.join(icons, `icon_${size}x${size}${twice > 1 ? '@2x' : ''}.png`)], { stdio: 'ignore' })
  execFileSync('/usr/bin/iconutil', ['-c', 'icns', icons, '-o', path.join(work, 'icon.icns')])
  const [made] = await packager({
    dir: inside, out: path.join(work, 'out'), name: 'Homou', platform: 'darwin', arch: process.arch as 'arm64' | 'x64', asar: false, prune: false, quiet: true,
    electronVersion: (JSON.parse(fs.readFileSync(path.join(root, 'node_modules/electron/package.json'), 'utf8')) as { version: string }).version,
    icon: path.join(work, 'icon.icns'), appBundleId: 'local.homou.app', appCategoryType: 'public.app-category.business',
    extendInfo: {
      NSMicrophoneUsageDescription: 'So the people you call can hear you, and what you dictate is written down.',
      NSDocumentsFolderUsageDescription: 'The CRM and everything in it is kept in a folder there.',
      NSDesktopFolderUsageDescription: 'The CRM and everything in it is kept in a folder there.',
      NSDownloadsFolderUsageDescription: 'To save files there, and to bring in lists of people when you turn that on.',
    },
  })
  const app = path.join(made, 'Homou.app')
  // A Mac only opens what is signed. This signature is made here, and is worth something only on this Mac.
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'pipe' })
  fs.rmSync(to, { recursive: true, force: true })
  fs.cpSync(app, to, { recursive: true, verbatimSymlinks: true })
  // The one from before it was called Homou. Two that do the same only confuse. Somebody else's app may have that name too.
  const before = path.join(path.dirname(to), 'CRM.app')
  if (fs.existsSync(path.join(before, 'Contents/Info.plist')) && fs.readFileSync(path.join(before, 'Contents/Info.plist'), 'utf8').includes('local.crm.app')) fs.rmSync(before, { recursive: true, force: true })
  console.log(`Done: ${to}\nOpen it from there, or drag it to your Dock. If it was open, quit it first and open it again.`)
} catch (err) {
  console.error(`Homou.app could not be made. ${err instanceof Error ? err.message : err}`)
  process.exitCode = 1
} finally { fs.rmSync(work, { recursive: true, force: true }) }
