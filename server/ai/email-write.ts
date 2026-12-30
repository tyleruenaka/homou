import { z } from 'zod'
import type { Wording } from '../../shared/campaigns.ts'
import type { ModelChoice } from '../../shared/models.ts'
import { emailsAList, emailsBefore, emailSteps, threadOf, triggerDef, wordingLetter, wordingsOf } from '../../shared/workflows.ts'
import { AppError } from '../lib/errors.ts'
import { getWorkflow } from '../workflows/runs.ts'
import { toPlain } from '../services/email-text.ts'
import { askJson } from './client.ts'

/** For emails to people who do not know the owner. Also given to whoever writes a whole automation. */
export const COLD = `They go to people who do not know the owner yet. Each one is written by a person to one person.
- Plain words, short sentences, no hype, no flattery, no buzzwords. Nothing like "I hope this finds you well", "just circling back", "game-changing" or "quick question".
- The first email: 50 to 100 words. Start with them and not with the business. One reason to care, one easy question at the end that can be answered in a few words.
- Follow-ups: 25 to 60 words, each with something new such as another angle, an example or an easier question. The last one lets them off kindly.
- Subject of a new email: 2 to 5 words, all lower case or like a normal sentence, no tricks and no "Re:".
- No signature and no sign-off name, no unsubscribe line, no links unless the owner gives one, no bold, no lists. Those are added or left out elsewhere.
- Never invent customers, numbers, results or facts about the person who gets it. Where only the owner can know something, write it in square brackets, like [a customer in the same line of work].`
const WARM = `They go to people the owner already deals with, by themselves, when something happened.
- Plain words, short sentences, no hype. Say why you write in the first line, and at most one question or one next step.
- No signature and no sign-off name, no unsubscribe line. Those are added elsewhere.
- Never invent prices, links, results or promises. Where only the owner can know something, write it in square brackets, like [your link].`
export const TAGS = `Tags are filled in for each person: {{contact.first_name | there}}, {{contact.company_name | your team}}, {{contact.job_title}}, {{contact.city}}, {{contact.website}}, {{user.first_name}}. Give a tag a fallback after "|" unless the sentence is pointless without it.`
const ROTATE = 'Words can rotate so that not every email is the same: {{RANDOM | Hi | Hey | Hello}} {{contact.first_name | there}},'

const answer = z.object({ wordings: z.array(z.object({ subject: z.string().describe('Blank for a reply'), body: z.string().describe('Plain text, with a blank line between paragraphs') })).describe('One, or two or three really different ones when a test was asked for') })
const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
export const asHtml = (text: string) => text.trim().split(/\n\s*\n/).map(p => `<p>${escape(p.trim()).replace(/\n/g, '<br>')}</p>`).join('')
export const wordingId = () => `w_${crypto.randomUUID().slice(0, 8)}`

/** Wordings for one email of an automation, from a sentence. A reply gets no subject. Nothing is saved. */
export async function writeEmail({ workflowId, stepId, prompt, model }: { workflowId: string; stepId: string; prompt: string; model?: ModelChoice }): Promise<{ wordings: Wording[] }> {
  const w = getWorkflow(workflowId), emails = emailSteps(w.draft), here = emails.find(e => e.step.id === stepId)
  if (!here) throw new AppError('That email was deleted')
  const { ids } = emailsBefore(w.draft, stepId), earlier = emails.filter(e => ids.includes(e.step.id)), now = wordingsOf(here.step), reply = threadOf(w.draft, here.step) === 'reply', list = emailsAList(w)
  const shown = (words: Wording[], thread?: string) => words.filter(x => toPlain(x.html).trim()).map((x, i) => `${words.length > 1 ? `Wording ${wordingLetter(i)}\n` : ''}${thread === 'reply' ? '(a reply in the same thread)' : `Subject: ${x.subject}`}\n${toPlain(x.html).trim()}`).join('\n\n')
  const starts = w.draft.triggers.map(t => triggerDef(t.type)?.description).filter(Boolean), before = earlier.map(e => ({ name: e.name, text: shown(wordingsOf(e.step), threadOf(w.draft, e.step)) })).filter(e => e.text), current = shown(now, reply ? 'reply' : 'new')
  const { data } = await askJson({
    kind: 'other', title: 'Write an email', schema: answer, effort: 'medium', model, knowledge: [prompt],
    system: ['You write one email of an automation for the owner.', list ? COLD : WARM, `${TAGS}${list ? ` ${ROTATE}` : ''}`].join('\n\n'),
    prompt: [
      `The automation "${w.name}"${list ? ' writes to a list of people' : starts.length ? ` starts by itself: ${starts.join(', or ')}` : ' is for people the owner adds'}. This is email ${here.number} of ${emails.length}.`,
      before.length && `What they got before it:\n\n${before.map(e => `${e.name}\n${e.text}`).join('\n\n---\n\n')}`,
      reply ? `It goes out as a reply in the same thread and answers ${!earlier.length ? 'the email they wrote, which started this' : earlier.length === 1 ? earlier[0].name : `the last one they got, which is ${earlier.map(e => e.name).join(' or ')}`}. So leave the subject blank, and do not say again what is already there.` : 'It starts a thread of its own, so it needs a subject.',
      current && `What it says now:\n\n${current}`, `Give one wording, unless more were asked for. The owner says:\n${prompt}`,
    ].filter(Boolean).join('\n\n'),
  })
  const written = data.wordings.filter(x => x.body.trim()).slice(0, 5)
  if (!written.length) throw new AppError('AI did not write anything. Try saying it another way.', { status: 502, code: 'ai_failed' })
  // What stays in its place keeps its id, so its numbers go on. A reply keeps the subject it had, for whoever switches back.
  return { wordings: written.map((x, i) => ({ id: now[i]?.id ?? wordingId(), subject: reply ? now[i]?.subject ?? '' : x.subject.trim(), html: asHtml(x.body) })) }
}
