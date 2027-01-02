import { TZDate } from '@date-fns/tz'
import { z } from 'zod'
import type { ToolInfo, ToolRisk } from '../../shared/ai.ts'
import { conditionGroup } from '../../shared/inputs.ts'
import type { ToolMode } from '../../shared/types.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { getAccount } from '../lib/settings.ts'

/**
 * The list of everything AI can do, and the pieces its tools share. It imports no services, because tools, agents and
 * workflows use each other, and this has to be ready before any of them.
 */
export type Args = Record<string, any>
/** Who is using the tool. Without an agent it is Ask AI, or the owner with a click. */
export type ToolContext = { agentId: string | null; runId?: string | null; companyOnly?: boolean }
const OWNER: ToolContext = { agentId: null }
export type Tool = {
  name: string
  label: string
  description: string
  group: string
  risk: ToolRisk
  /** What an agent starts with for this tool. */
  defaultMode: ToolMode
  input: z.ZodObject
  /** One line for the approval card. */
  title: (args: Args) => string
  /** Does it and says what happened, in as few words as Claude needs. */
  run: (args: Args, ctx?: ToolContext) => string | Promise<string>
  /** Left out where it has nothing to work with, such as code for an agent without a repository. */
  available?: (agentId: string | null) => boolean
  /** Shows other people's details, so an agent that answers strangers by itself does not get it. */
  wide?: boolean
  /** Only for Ask AI, where the owner is right there: it changes how the CRM itself is set up, or what the owner sees. No agent ever gets it. */
  ownerOnly?: boolean
  /** Asks first whatever the settings say. */
  careful?: (args: Args) => boolean
  /** Only adds something the owner sees straight away and can throw away again, so Ask AI just does it, however it was asked for. */
  light?: boolean
}
const tools: Tool[] = []
/** Adds one tool. Tools for one feature live in their own tools-<feature>.ts, loaded by all-tools.ts. */
export const add = <T extends z.ZodObject>(t: Omit<Tool, 'input' | 'title' | 'run' | 'careful' | 'defaultMode'> & { defaultMode?: ToolMode; input: T; title: (args: z.infer<T>) => string; run: (args: z.infer<T>, ctx: ToolContext) => string | Promise<string>; careful?: (args: z.infer<T>) => boolean }) => {
  tools.push({ defaultMode: t.risk === 'read' || t.risk === 'write' ? 'auto' : 'ask', ...t, run: (args: Args, ctx = OWNER) => t.run(args as z.infer<T>, ctx) } as unknown as Tool)
}
/** The same for Ask AI alone. */
export const own: typeof add = t => add({ ...t, ownerOnly: true })
export const TOOLS: readonly Tool[] = tools
export const findTool = (name: string) => tools.find(t => t.name === name)
export function getTool(name: string) { const t = findTool(name); if (!t) throw notFound('Tool'); return t }
export const toolInfo = (): ToolInfo[] => tools.filter(t => !t.ownerOnly).map(({ name, label, description, risk, group, defaultMode }) => ({ name, label, description, risk, group, defaultMode }))
export function parseArgs(t: Tool, args: unknown): Args {
  const parsed = t.input.safeParse(args)
  if (parsed.success) return parsed.data
  throw new AppError(parsed.error.issues.map(i => `${i.path.join('.') || t.label}: ${i.message}`).join('. '), { code: 'invalid' })
}

/** Parts of a schema that Claude is told about in other words, because they are the same in many tools. toolbox.ts writes them. */
export const briefs = new Map<z.ZodType, string>()

// ---- Pieces several tools use ----

export const id = z.string().min(1).max(64)
export const contactId = id.describe('From a /contacts/<id> link')
export const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
export function pick<T extends { id: string; name: string }>(rows: T[], value: string, what: string): T {
  const found = rows.find(r => r.id === value) ?? rows.find(r => same(r.name, value))
  if (!found) throw new AppError(`There is no ${what} called "${value}".${rows.length ? ` There is: ${rows.slice(0, 40).map(r => r.name).join(', ')}` : ''}`, { status: 404, code: 'not_found' })
  return found
}
/** Claude often knows the name and not the id. */
export const ref = (what: string) => z.string().min(1).max(200).describe(`${what} id or exact name`)
export const groupName = z.string().min(1).max(200)
export const groupInput = { projectId: groupName.nullish().describe('Id or name'), segmentId: groupName.nullish() }
/** Several people: by id, a saved list or a filter. */
export const who = { contactIds: z.array(id).max(2000).optional(), list: z.string().max(200).optional().describe('A saved contact list'), filters: conditionGroup.optional() }
export const RANGE_WORDS = 'today, week, 7d, 30d, 90d, 12m, month, last_month, quarter, last_quarter, year, last_year, all, or two days as 2026-01-01..2026-03-31'
export const limit = z.number().int().min(1).max(50).optional()
/** Claude reads and writes local times. Everything else in the CRM uses timestamps. */
export function toMs(text: string) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2})?)?$/.exec(text.trim())
  return m ? new TZDate(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), getAccount().timezone).getTime() : Date.parse(text)
}
/** A day without a time means that whole day, as it does when you add a task yourself. */
export const dueMs = (text: string) => toMs(/^\d{4}-\d{2}-\d{2}$/.test(text.trim()) ? `${text.trim()}T23:59` : text)
/** People say yes to offers and to everything else in two different boxes. */
export const isOffer = z.boolean().optional().describe('True for a text that offers or advertises something, such as a discount, a promotion or news. Leave it out for reminders and answers')
export const time = z.string().max(40).refine(v => !Number.isNaN(toMs(v)), 'Not a time').describe('Like 2026-03-04T15:30')
export const short = (text: string, max = 300) => { const flat = text.replace(/\s+/g, ' ').trim(); return flat.length > max ? `${flat.slice(0, max)}...` : flat }
export const usedBy = (names: string[]) => (names.length ? `, which ${[...new Set(names)].slice(0, 5).map(n => `"${n}"`).join(', ')} ${names.length === 1 ? 'uses' : 'use'}` : '')
export const lines = (rows: string[], none = 'Nothing found.', max = 50) => (rows.length ? rows.slice(0, max).map(r => `- ${r}`).join('\n') + (rows.length > max ? `\n(${rows.length - max} more)` : '') : none)
