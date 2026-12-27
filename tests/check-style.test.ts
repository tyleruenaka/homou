import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const SCRIPT = path.resolve(import.meta.dirname, '../scripts/check-style.mjs')
const GOOD_TEXT = ['Why', 'What changed', 'Scope', 'Blast radius', 'Verification'].map(name => `## ${name}\r\nA line about it.\r\n`).join('\r\n')
let folder: string
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Robin Example', '-c', 'user.email=robin@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: folder, stdio: 'pipe' })
const write = (file: string, text: string) => { fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true }); fs.writeFileSync(path.join(folder, file), text) }
const commit = () => { git('add', '-A'); git('commit', '-qm', 'Something') }
function check({ text, github = false, base = 'main' }: { text?: string; github?: boolean; base?: string } = {}) {
  const { PR_TEXT: _, ...env } = process.env
  const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT, base], { cwd: folder, encoding: 'utf8', env: { ...env, GITHUB_ACTIONS: String(github), ...(text !== undefined && { PR_TEXT: text }) } })
  return { status, out: stdout + stderr }
}

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'style-'))
  git('init', '-qb', 'main')
  write('old.ts', '// was here before\nexport const a = 1\n')
  write('docs/old.md', 'In order to start, run it.\n')
  commit()
  git('switch', '-qc', 'change')
})
afterEach(() => { fs.rmSync(folder, { recursive: true, force: true }) })

describe('comments', () => {
  it('names the file and the line of a new one, committed or not', () => {
    write('new.tsx', 'export const b = 2\nexport const C = () => <p>{/* says hello */}Hello</p>\n')
    expect(check()).toMatchObject({ status: 1, out: expect.stringContaining('new.tsx:2  Remove this comment') })
    commit()
    expect(check()).toMatchObject({ status: 1, out: expect.stringContaining('says hello') })
  })
  it('leaves the ones from before alone, also when the file changes or gets another name', () => {
    write('old.ts', 'export const first = 0\n// was here before\nexport const a = 1\n')
    commit()
    git('mv', 'old.ts', 'moved.ts')
    commit()
    expect(check()).toMatchObject({ status: 0 })
  })
  it('counts one that was copied', () => {
    write('old.ts', '// was here before\nexport const a = 1\n// was here before\nexport const b = 1\n')
    expect(check()).toMatchObject({ status: 1, out: expect.stringContaining('old.ts:3') })
  })
  it('does not take text for a comment', () => {
    write('new.tsx', 'export const link = "https://example.com" + `// no`\nexport const C = () => <p>// neither</p>\n')
    expect(check()).toMatchObject({ status: 0 })
  })
  it.each(['/// <reference types="node" />', '/* @vite-ignore */', '/*! @license MIT */', '// https://example.com/issues/1'])('lets %s stay', comment => {
    write('new.ts', `${comment}\nexport const b = 2\n`)
    expect(check()).toMatchObject({ status: 0 })
  })
  it.each(['// @ts-ignore', '// @ts-expect-error see https://example.com', '/* eslint-disable */'])('does not let %s switch a check off', comment => {
    write('new.ts', `${comment}\nexport const b = 2\n`)
    expect(check()).toMatchObject({ status: 1, out: expect.stringContaining('instead of switching it off') })
  })
})

describe('the text of a pull request', () => {
  it('needs every heading, with something under it', () => {
    expect(check({ text: GOOD_TEXT })).toMatchObject({ status: 0 })
    expect(check({ text: GOOD_TEXT.replace('## Scope', '## Other') })).toMatchObject({ status: 1, out: expect.stringContaining('Add the heading "## Scope"') })
    expect(check({ text: `${GOOD_TEXT.replace(/A line about it\.\s*$/, '')}<!-- how you tried it -->` })).toMatchObject({ status: 1, out: expect.stringContaining('Nothing stands under "## Verification"') })
    expect(check({ text: '' }).out.match(/Add the heading/g)).toHaveLength(5)
  })
  it('is not there yet while the template is as it was', () => {
    const template = fs.readFileSync(path.resolve(import.meta.dirname, '../.github/pull_request_template.md'), 'utf8')
    expect(check({ text: template }).out.match(/Nothing stands under/g)).toHaveLength(5)
  })
  it('is not asked for on your own computer', () => { expect(check()).toMatchObject({ status: 0 }) })
})

describe('hints', () => {
  it('point out stock words in what is new, and never fail', () => {
    write('docs/old.md', 'In order to start, run it.\nIt will leverage the cache.\n')
    const { status, out } = check({ text: `${GOOD_TEXT}\nA crucial change.` })
    expect(status).toBe(0)
    expect(out).toContain('docs/old.md:2  Write it plainer, without "leverage"')
    expect(out).toContain('without "crucial"')
    expect(out).not.toMatch(/in order to/i)
  })
  it('say when it is very big, not counting what is generated', () => {
    const many = 'export const x = 1\n'.repeat(1100)
    write('package-lock.json', many)
    commit()
    expect(check().out).not.toContain('changed lines')
    write('big.txt', many)
    commit()
    expect(check()).toMatchObject({ status: 0, out: expect.stringContaining('1100 changed lines') })
  })
})

it('marks the line on GitHub', () => {
  write('new.ts', '/** 100% sure */\nexport const b = 2\n')
  expect(check({ github: true }).out).toContain('::error file=new.ts,line=1,title=House style::Remove this comment and let the names in the code say it: 100%25 sure')
})
it('says so when there is nothing to compare with', () => { expect(check({ base: 'nowhere' })).toMatchObject({ status: 2, out: expect.stringContaining('under the name nowhere') }) })
