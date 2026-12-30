import { eq } from 'drizzle-orm'
import { z } from 'zod'
import type { Agent, AgentShare } from '../../shared/types.ts'
import { agents, db, files } from '../db/index.ts'
import { AppError } from '../lib/errors.ts'
import { findPage, hasRepo, hitText, listPages, searchKnowledge } from '../services/knowledge.ts'
import { add } from './registry.ts'
import { fence, inline } from './voice.ts'

/** What an agent, or Ask AI, can look up. An agent only ever sees its own sources and the company's. */
const READ = { group: 'Look up', risk: 'read' } as const
const query = z.string().min(2).max(300)

add({
  ...READ, name: 'search_knowledge', label: 'Look in the knowledge', description: 'Searches what the owner wrote down and their help pages: services, prices, policies, how things work. Ask with the words the answer would use, and try others before you give up.',
  input: z.object({ query }), title: a => `Look up "${a.query}"`,
  run: ({ query }, { agentId, companyOnly }) => searchKnowledge(query, { agentId, companyOnly, only: 'text' }).map(hitText).join('\n\n') || `Nothing in the knowledge fits "${query}". Try other words. If it is still not there, say that you do not know.`,
})
add({
  ...READ, name: 'read_knowledge_page', label: 'Read a whole page', description: 'The whole text of one page, file or note that search_knowledge found. Use it when the piece you got is cut off.',
  input: z.object({ page: z.string().min(1).max(2000).describe('Its address or its title, copied from the search result') }), title: a => `Read "${a.page}"`,
  run: ({ page }, { agentId, companyOnly }) => {
    const found = findPage(page, { agentId, companyOnly, only: 'text' })
    if (!found) throw new AppError(`There is no page called "${page}". Copy the address or the title from a search result.`)
    return found.source.kind === 'note' ? `## ${found.source.title}\n${found.text}` : fence(`${found.title} (${found.path})`, found.text, 30_000)
  },
})
const CODE = { ...READ, available: hasRepo }
add({
  ...CODE, name: 'search_code', label: 'Look in the code', description: 'Searches the code of the product, to find out how something really works, what a message on screen means or why something goes wrong. Use names that would be in the code, or words from the message people see. What you find is for you: explain it in plain words and never show or name it to a contact.',
  input: z.object({ query }), title: a => `Look in the code for "${a.query}"`,
  run: ({ query }, { agentId, companyOnly }) => searchKnowledge(query, { agentId, companyOnly, only: 'code' }).map(hitText).join('\n\n') || `Nothing in the code fits "${query}". Try a word from the screen, or a shorter one.`,
})
const MOST_LINES = 400
add({
  ...CODE, name: 'read_code', label: 'Read a code file', description: 'One file of the code, with line numbers. Give a folder to see which files are in it.',
  input: z.object({ path: z.string().min(1).max(1000).describe('As in the search result, such as src/billing/refund.ts'), from: z.number().int().min(1).optional().describe('First line. Leave out to start at the top') }), title: a => `Read ${a.path}`,
  run: ({ path, from = 1 }, { agentId, companyOnly }) => {
    const found = findPage(path, { agentId, companyOnly, only: 'code' })
    if (!found) {
      const inside = searchKnowledge(path.replace(/[/.]/g, ' '), { agentId, companyOnly, only: 'code', limit: 1 })[0], folder = `${path.replace(/^\/|\/$/g, '')}/`
      const files = inside ? listPages(inside.sourceId).filter(p => p.path.startsWith(folder)) : []
      if (files.length) return fence(`files in ${folder}`, files.slice(0, 200).map(f => f.path).join('\n'), 12_000)
      throw new AppError(`There is no file ${path}.${inside ? ` Did you mean ${inside.path}?` : ''}`)
    }
    const lines = found.text.split('\n'), part = lines.slice(from - 1, from - 1 + MOST_LINES), last = from - 1 + part.length
    return fence(`${found.path} in ${found.source.title}`, `${part.map((text, i) => `${from + i}: ${text}`).join('\n')}${last < lines.length ? `\n(goes on after line ${last})` : ''}`, 60_000)
  },
})

// ---- Sharing files and links ----

const sharesOf = (agentId: string | null | undefined) => (agentId ? db.select({ shares: agents.shares }).from(agents).where(eq(agents.id, agentId)).get()?.shares ?? [] : [])
const there = (s: AgentShare) => !!s.url || (!!s.fileId && !!db.select({ id: files.id }).from(files).where(eq(files.id, s.fileId)).get())
/** The files this agent may attach. Anything else it tries to attach is refused in the loop. */
export const shareableFiles = (agentId: string) => sharesOf(agentId).flatMap(s => s.fileId ?? [])
export function sharesText(agent: Pick<Agent, 'shares'>) {
  const list = agent.shares.filter(there)
  return list.length ? `What you may give to people, and when. Get it with the share tool first, then put it in your message:\n${list.map(s => `- "${inline(s.title)}" (${s.fileId ? 'a file' : 'a link'}): ${s.when.trim() || 'when it helps'}`).join('\n')}` : ''
}
add({
  name: 'share', label: 'Share a file or link', group: 'Reach people', risk: 'read', available: agentId => sharesOf(agentId).some(there), description: 'Gets a file or link you are allowed to give to people, ready to put in your next message.',
  input: z.object({ title: z.string().min(1).max(300).describe('Its name in the list of what you may give') }), title: a => `Get "${a.title}" to share`,
  run: ({ title }, { agentId }) => {
    const all = sharesOf(agentId).filter(there), found = all.find(s => s.title.toLowerCase() === title.trim().toLowerCase()) ?? all.find(s => s.title.toLowerCase().includes(title.trim().toLowerCase()))
    if (!found) throw new AppError(`"${title}" is not on the list. You may share: ${all.map(s => s.title).join(', ')}`)
    return found.fileId ? `To attach "${found.title}", add fileIds ["${found.fileId}"] to send_email. A text can only carry pictures.` : `The link to "${found.title}" is ${found.url}. Put it in your message as it is.`
  },
})
