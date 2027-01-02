import { idsIn } from '../db/eyes.ts'
import { hiddenFrom, notInProject } from '../db/index.ts'
import { currentActor, runAs } from '../lib/bus.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { toolLacks } from '../lib/rights.ts'
import { memberOf, noRight } from '../services/members.ts'
import type { Args, Tool, ToolContext } from './registry.ts'

export function selectedFor(selected: string | null | undefined, args: Args): string | null {
  const named = args.projectId != null || args.filters?.conditions?.some((c: { field: string }) => c.field.endsWith('.project_id'))
  return selected && !named && !notInProject(idsIn(args), selected) ? selected : null
}
/** Throws unless whoever is behind it may use this tool, and sees everything it names. */
export function assertMay(t: Pick<Tool, 'name'>, args: Args) {
  const { eyes } = currentActor(), who = eyes && memberOf(eyes.id)
  if (!who) return
  if (who.status !== 'active') throw new AppError('This person is not in the team any more', { status: 403, code: 'no_right' })
  const missing = toolLacks(who, t.name, args)
  if (missing) throw noRight(missing)
  if (hiddenFrom(idsIn(args), eyes)) throw notFound('Record')
}
/**
 * Runs a tool for whoever is behind it. Every tool runs through here: in a chat, after a yes, and from a button. It is to tools what the door is to routes. An agent that
 * works by itself has nobody behind it, and so does everything while you work alone.
 */
export async function useAs(t: Tool, args: Args, ctx?: ToolContext): Promise<string> {
  const { eyes } = currentActor()
  if (!eyes) return runAs({ ...currentActor(), looks: t.risk === 'read' }, async () => t.run(args, ctx))
  assertMay(t, args)
  const said = await runAs({ ...currentActor(), looks: t.risk === 'read' }, async () => t.run(args, ctx)).catch((err: unknown) => {
    // Like at the door: the words of an error about a record they do not see can hold a name.
    throw err instanceof AppError && hiddenFrom(idsIn(err.data), eyes) ? new AppError('This belongs to somebody else in the team. Ask an admin.', { status: err.status, code: 'hidden' }) : err
  })
  return t.risk !== 'read' && hiddenFrom(idsIn(said.match(/[\w/-]+/g) ?? []), eyes) ? 'Done. They do not see that record.' : said
}
