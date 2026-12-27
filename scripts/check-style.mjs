import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { parseSync } from 'vite'

const CODE = /\.[cm]?[jt]sx?$/, DOCS = /\.md$/
const GENERATED = ['package-lock.json', 'THIRD-PARTY-NOTICES.txt', 'server/db/migrations/meta', 'tests/versions']
const SWITCHED_OFF = /@ts-(?:ignore|expect-error|nocheck)|(?:eslint|oxlint)-disable|(?:biome|prettier)-ignore/
const ALLOWED = /^\/\s*<reference|[#@]__(?:PURE|NO_SIDE_EFFECTS)__|@vite-ignore|@vitest-environment|@jsx|sourceMappingURL|@license|SPDX-License|\bcopyright\b|https:\/\//i
const STOCK = /—|\b(?:in order to|additionally|crucial|delv(?:e|es|ing)|enduring|enhanc(?:e|es|ing)|foster(?:s|ing)?|garner|interplay|intricate|pivotal|showcas(?:e|es|ing)|tapestry|testament|vibrant|utili[sz](?:e|es|ing)|leverag(?:e|es|ing)|facilitat(?:e|es|ing))\b/gi
const HEADINGS = ['Why', 'What changed', 'Scope', 'Blast radius', 'Verification']
const BIG = 1000

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] })
const works = (...args) => { try { return git(...args).trim() } catch { return '' } }
const short = text => { const line = text.replace(/^\*+|\s+/g, ' ').trim(); return line.length > 80 ? `${line.slice(0, 77)}...` : line }

const comments = (file, text) => parseSync(file, text).comments.map(c => ({ value: c.value, line: text.slice(0, c.start).split('\n').length }))
const lines = (_, text) => text.split('\n').map((value, i) => ({ value, line: i + 1 }))

function added(read, { file, was }, base) {
  const before = was ? read(was, git('show', `${base}:${was}`)).map(p => p.value) : []
  return read(file, fs.readFileSync(file, 'utf8')).filter(p => {
    const i = before.indexOf(p.value)
    if (i >= 0) before.splice(i, 1)
    return i < 0
  })
}

function changedFiles(base) {
  const parts = git('diff', '--name-status', '-M', '-z', '--diff-filter=d', base).split('\0'), files = []
  while (parts.length > 1) {
    const status = parts.shift()[0], first = parts.shift()
    if (status === 'R' || status === 'C') files.push({ file: parts.shift(), was: first })
    else files.push({ file: first, was: status === 'A' ? null : first })
  }
  for (const file of git('ls-files', '-oz', '--exclude-standard').split('\0').filter(Boolean)) files.push({ file, was: null })
  return files.filter(({ file }) => !GENERATED.some(g => file === g || file.startsWith(`${g}/`)))
}

function* stockWords(where, items) {
  for (const { value, line } of items) for (const [word] of value.matchAll(STOCK)) yield { ...where, line, message: `Write it plainer, without "${word}"` }
}

function* codeProblems(files, base) {
  for (const f of files) if (CODE.test(f.file)) for (const { value, line } of added(comments, f, base)) {
    if (SWITCHED_OFF.test(value)) yield { file: f.file, line, fails: true, message: `Fix what the check found instead of switching it off: ${short(value)}` }
    else if (!ALLOWED.test(value)) yield { file: f.file, line, fails: true, message: `Remove this comment and let the names in the code say it: ${short(value)}` }
  }
  for (const f of files) if (DOCS.test(f.file)) yield* stockWords({ file: f.file }, added(lines, f, base))
}

function* textProblems(text) {
  const [, ...found] = text.split(/^#{1,2}[ \t]+(.+?)\s*$/m), parts = new Map()
  for (let i = 0; i < found.length; i += 2) parts.set(found[i].toLowerCase(), found[i + 1].replace(/<!--[\s\S]*?-->/g, '').trim())
  for (const name of HEADINGS) if (!parts.get(name.toLowerCase())) yield { fails: true, message: parts.has(name.toLowerCase()) ? `Nothing stands under "## ${name}"` : `Add the heading "## ${name}" and a line or two under it` }
  yield* stockWords({}, lines('', text))
}

const wanted = process.argv[2]
const start = [wanted, ...(wanted ? [] : ['origin/main', 'main'])].find(ref => works('rev-parse', '--verify', '--quiet', `${ref}^{commit}`))
if (!start) { console.error(`There is nothing to compare with${wanted ? ` under the name ${wanted}` : ''}. Name a branch: npm run check:style -- main`); process.exit(2) }
const base = git('merge-base', start, 'HEAD').trim(), files = changedFiles(base)
const problems = [...codeProblems(files, base), ...(process.env.PR_TEXT === undefined ? [] : textProblems(process.env.PR_TEXT))]
const size = git('diff', '--numstat', '-M', base, '--', '.', ...GENERATED.map(g => `:(exclude)${g}`)).split('\n').reduce((sum, row) => sum + row.split('\t', 2).reduce((n, v) => n + (Number(v) || 0), 0), 0)
if (size > BIG) problems.push({ message: `${size} changed lines are a lot to review at once. Smaller pull requests get a yes sooner` })

const safe = text => text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A').replace(/:/g, '%3A').replace(/,/g, '%2C')
for (const { file, line, fails, message } of problems) {
  console.log(`${fails ? 'Fix ' : 'Hint'}  ${file ? `${file}:${line}` : `Pull request${line ? `, line ${line} of its text` : ''}`}  ${message}`)
  if (process.env.GITHUB_ACTIONS === 'true') console.log(`::${fails ? 'error' : 'warning'} ${file ? `file=${safe(file)},line=${line},` : ''}title=House style::${message.replace(/%/g, '%25')}`)
}
const count = problems.filter(p => p.fails).length
if (count) { console.log(`\n${count} to fix. What is checked, and what may stay: CONTRIBUTING.md, "House style".`); process.exit(1) }
console.log('The style is fine.')
