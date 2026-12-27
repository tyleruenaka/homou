import fs from 'node:fs'
import path from 'node:path'
import { parseAst } from 'vite'
import { expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '..')
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8')

type Node = { type: string; start: number; [key: string]: unknown }
const isNode = (v: unknown): v is Node => !!v && typeof v === 'object' && typeof (v as Node).type === 'string'
const SQL = /^[^A-Z]*(?:\b(select|join|iif|coalesce|update|delete from|cast)\b[\s\S]*[_=(]|\w\.\w+_id\b)/

/** What somebody can read: text between tags, and quoted text that is a sentence or starts with a capital. */
function textsOf(file: string) {
  const code = read(file), found: { line: number; text: string }[] = []
  const add = (node: Node, text: string, always = false) => {
    if (!always && (SQL.test(text) || !/\s/.test(text.trim()) && !/^[A-Z]/.test(text))) return
    found.push({ line: code.slice(0, node.start).split('\n').length, text: text.replace(/\s+/g, ' ').trim() })
  }
  const visit = (node: Node) => {
    if (/^(Import|ExportNamed|ExportAll)/.test(node.type) && node.source || node.type === 'TSLiteralType') return
    if (node.type === 'TaggedTemplateExpression' && /sql/i.test(code.slice(node.start, (node.quasi as Node).start))) return
    if (node.type === 'JSXText') add(node, node.value as string, true)
    if (node.type === 'Literal' && typeof node.value === 'string') add(node, node.value)
    // What is filled in is left as a gap, so `${n} people` counts as a sentence.
    if (node.type === 'TemplateLiteral') add(node, (node.quasis as { value: { cooked: string } }[]).map(q => q.value.cooked).join('…'))
    for (const value of Object.values(node)) for (const child of Array.isArray(value) ? value : [value]) if (isNode(child)) visit(child)
  }
  visit(parseAst(code, { lang: file.endsWith('x') ? 'tsx' : 'ts' }) as unknown as Node)
  return found
}
const filesIn = (dir: string) => fs.readdirSync(path.join(ROOT, dir), { recursive: true }).map(f => path.join(dir, String(f)).replaceAll('\\', '/')).filter(f => /\.tsx?$/.test(f) && !f.endsWith('.d.ts'))

/** An automation that emails a list is still called an email campaign where that kind is meant, and only here. */
const KIND = [
  // The badge, the filter and what they lead to.
  'Email campaign', 'Email campaigns', 'email campaign', 'No email campaigns', 'No email campaigns yet', 'All email campaigns', 'Your email campaign. Import a CSV or pick contacts. Sends a little each day from your mailboxes.',
  'Also write to people in another email campaign', 'Answer campaign replies',
  'Only replies to email campaigns', 'No replies to email campaigns', 'From any email campaign', 'People from your email campaigns who wrote back.', 'Leaves people from your email campaigns to other agents.',
  'When someone replies to one of your email campaigns', 'When someone who replies to an email campaign is interested', 'When someone got every email of an email campaign and never replied', 'Answers campaign replies', 'what people write back to your email campaigns',
  // Found by the old words in the search, never shown.
  'workflows campaigns outreach', 'create make workflow email campaign', 'blocklist unsubscribed',
  // Runs from before the change have this sentence saved.
  'A workflow started you.',
  // Read by AI and by the log, where the code's own names are meant.
  'Without workflowId. campaigns: emails to lists of people, which it is when left out. all: every automation', 'workflow clock', 'workflow is an automation',
]
/** Twilio calls a registration for texts a campaign, and people have to find that word on its site. No other old word is fine there. */
const TWILIO = /^(web\/src\/features\/settings\/registration\/.+|shared\/registration\.ts|server\/services\/registration(-checks|-texts)?\.ts)$/
/** Who may see and do what, in the names of the tables and the addresses. Nobody reads it. */
const CODE = ['server/db/eyes.ts', 'server/lib/rights.ts']
const ADDRESS = /\/(?:workflows|blocklist)[\w/?=&…-]*/g
const OLD = /\b(?:workflow|campaign|blocklist|enroll|enrolled|unpublish)s?\b/i

it('calls everything an automation, on every screen and in every message', () => {
  const wrong = ['web/src', 'shared', 'server'].flatMap(filesIn).filter(f => !CODE.includes(f)).flatMap(file => textsOf(file)
    .filter(({ text }) => !KIND.includes(text) && OLD.test((TWILIO.test(file) ? text.replace(/campaigns?/gi, '') : file.startsWith('server/') ? text.replace(/email campaigns?/gi, '') : text).replace(ADDRESS, '')))
    .map(({ line, text }) => `${file}:${line} ${text.slice(0, 200)}`))
  expect(wrong).toEqual([])
})

it('does so in the guides too', () => {
  const wrong = ['README.md', 'CONTRIBUTING.md', 'docs/SETUP.md'].flatMap(file => read(file).split('\n').flatMap((text, i) => OLD.test(text.replace(/email campaigns?|`[^`]+`|\]\([^)]+\)|src="[^"]+"/gi, '')) ? [`${file}:${i + 1} ${text.slice(0, 200)}`] : []))
  expect(wrong).toEqual([])
})
