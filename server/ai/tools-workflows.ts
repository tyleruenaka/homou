import { and, desc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { EMAIL_STATUS_LABELS, INTEREST_LABELS, INTERESTS, ONLY_INTERESTED, blockedName, boxesOf, type AutomationStats, type EmailReport, type EmailStats, type PeopleStats, type PersonView } from '../../shared/campaigns.ts'
import { settingsPatchInput } from '../../shared/inputs.ts'
import { ALL_TIME, isRange, resolveRange } from '../../shared/metrics.ts'
import type { SettingsPatch, Workflow, WorkflowGraph, WorkflowSettings, WorkflowStep } from '../../shared/types.ts'
import type { WorkflowSummary } from '../../shared/views.ts'
import { durationMs, eachStep, emailFields, emailSteps, fromEmails, newStep, stepDef, threadOf, triggerDef, visible, wordingLetter, wordingsOf, withWordings, type ConfigField, type Problem } from '../../shared/workflows.ts'
import { db, workflowPeople } from '../db/index.ts'
import { asSeen } from '../lib/bus.ts'
import { AppError } from '../lib/errors.ts'
import { getAccount } from '../lib/settings.ts'
import { listAccounts } from '../services/accounts.ts'
import { automationStats } from '../services/automation-stats.ts'
import { findContact, listContacts } from '../services/contacts.ts'
import { reportAll } from '../services/email-report.ts'
import { toPlain } from '../services/email-text.ts'
import { listForms } from '../services/forms.ts'
import { listMailboxes } from '../services/mailboxes.ts'
import { todayIn } from '../services/metrics.ts'
import { listBlocked } from '../services/never-email.ts'
import { canSendNow } from '../services/protection.ts'
import { listTags } from '../services/tags.ts'
import { listSmartLists } from '../services/lists.ts'
import { labelPeople } from '../workflows/answers.ts'
import { checkWorkflow } from '../workflows/check.ts'
import { addPeople, listActivity, listPeople, updatePeople } from '../workflows/people.ts'
import { getRun, getWorkflow, listRuns, logsOf, stepName } from '../workflows/runs.ts'
import { counts, createWorkflow, listSummaries, pauseWorkflow, publish, saveWorkflow, summaryOf, unpublish } from '../workflows/store.ts'
import { listAgents } from './agents.ts'
import { contactLink, money } from './context.ts'
import { asHtml, wordingId } from './email-write.ts'
import { add, briefs, contactId, lines, own, pick, RANGE_WORDS, ref, short, time, toMs, who } from './registry.ts'
import { clip, describe } from './screen.ts'
import { filterText, sources } from './screens.ts'
import { flow, link, people } from './tools-setup.ts'
import { fence, inline, when } from './voice.ts'
import { draftWorkflow } from './workflow-draft.ts'

/** Automations for AI: what it can read about them, make and change, and what it is told about their screens. */
const group = 'Automations'
const automation = ref('Automation')
const many = (n: number, one = 'person', more = one === 'person' ? 'people' : `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : more}`
/** In a short time more can answer than were written to, and then a share would make no sense. */
const share = (n: number, of: number) => (of && n <= of ? ` (${Math.round((n / of) * 1000) / 10}%)` : '')
const to = (w: Pick<Workflow, 'id' | 'name'>) => link(w.name, `/workflows/${w.id}`)
const says = (problems: Problem[]) => problems.map(p => p.message).join('. ')

// ---- In words ----

const state = (w: WorkflowSummary) => [
  w.status === 'draft' ? (w.versionId ? 'off' : 'a draft') : w.status === 'paused' ? `paused${w.pausedReason ? `: ${w.pausedReason}` : ''}` : w.practice ? 'on in practice, nothing is really sent' : w.finishedAt ? 'on, and everyone is through' : 'on',
  w.hasUnpublishedChanges && 'with changes that are not live yet',
].filter(Boolean).join(', ')
const starts = (w: Workflow, list = !!w.settings.sending) => [...(list ? ['A list of people'] : []), ...w.draft.triggers.map(t => triggerDef(t.type)?.label ?? t.type)].join(', ') || 'People added by hand'
const crowdOf = ({ people: p }: WorkflowSummary) => (p.total ? `${many(p.total)}: ${p.waiting} waiting, ${p.going} in it now, ${p.over} through` : 'Nobody in it yet')
const line = (all: WorkflowSummary) => lineOf({ ...all, ...all.shown }), lineOf = (w: WorkflowSummary) => `${to(w)} (workflowId ${w.id}), ${state(w)}. Starts with: ${starts(w)}. ${crowdOf(w)}${w.opened != null ? `, ${Math.round(w.opened * 100)}% opened` : ''}${w.answered != null ? `, ${Math.round(w.answered * 100)}% replied` : ''}${w.failedRuns ? `, ${w.failedRuns} failed` : ''}.${w.holdUp ? ` ${w.holdUp.text}` : w.nextSendAt ? ` Next email ${when(w.nextSendAt)}.` : ''}`

const outcomes = (s: Pick<PeopleStats, 'opportunities' | 'opportunityCents' | 'meetings' | 'won' | 'wonCents'>) => `${many(s.meetings, 'meeting')}, ${many(s.opportunities, 'opportunity', 'opportunities')} worth ${money(s.opportunityCents)}, ${s.won} won worth ${money(s.wonCents)}`
/** A rate nobody can measure must not read as zero. */
const emailNumbers = (s: EmailStats) => [
  `${many(s.contacted)} written to`, `${many(s.sent, 'email')} sent`, s.openable ? `${s.opened} opened${share(s.opened, s.openable)}` : 'opens are not tracked', s.clickable ? `${s.clicked} clicked${share(s.clicked, s.clickable)}` : 'clicks are not tracked',
  `${s.replied} replied${share(s.replied, s.contacted)}`, `${s.positive} interested`, `${s.autoReplied} automatic replies`, `${s.bounced} bounced${share(s.bounced, s.sent)}`, `${s.unsubscribed} unsubscribed`, outcomes(s),
].join(', ')
const got = (s: EmailStats) => `${s.contacted} got it, ${s.openable ? `${s.opened} opened${share(s.opened, s.openable)}` : 'opens not tracked'}, ${s.replied} replied${share(s.replied, s.contacted)}, ${s.positive} interested`
const byEmail = (r: Pick<EmailReport, 'steps'>) => lines(r.steps.filter(s => s.sent).flatMap(s => [`${s.name}${s.removed ? ' (deleted since)' : ''}: ${got(s)}`, ...(s.variants.length > 1 ? s.variants.map(v => `  Wording ${v.letter}${v.subject ? ` "${inline(v.subject, 80)}"` : ''}${v.off ? ' (off)' : ''}: ${got(v)}`) : [])]), 'No email was sent yet.')
const byMailbox = (r: EmailReport) => lines(r.mailboxes.map(m => `${m.email}: ${many(m.sent, 'email')}, ${m.contacted} people, ${m.replied} replied${share(m.replied, m.contacted)}, ${m.bounced} bounced`), 'Nothing was sent.')
const byDay = (r: EmailReport) => r.byDay.filter(d => d.sent || d.replied).slice(-31).map(d => `${d.day}: ${d.sent}, ${d.replied}`).join('\n')
const peopleNumbers = (p: PeopleStats, all: boolean) => `${many(p.people)} started, ${p.answered} replied${all ? share(p.answered, p.reached) : ''}, ${p.interested} interested, ${outcomes(p)}`
function statsText(s: AutomationStats, ranged: boolean) {
  const kind = (title: string, rows: string[]) => rows.length > 0 && `${title}:\n${lines(rows)}`, labels = s.email?.interests.map(i => `${i.interest ? INTEREST_LABELS[i.interest] : 'No label'}: ${i.count}`) ?? [], name = (x: { name: string; removed?: boolean }) => `${inline(x.name, 80)}${x.removed ? ' (deleted since)' : ''}`
  return [
    s.practice && 'It is in practice, so these numbers were only played.', `People: ${peopleNumbers(s.people, !ranged)}.${s.previous ? ` The same stretch before: ${peopleNumbers(s.previous, false)}.` : ''}`, `Right now: ${s.now.waiting} waiting, ${s.now.going} in it, ${s.now.over - s.now.leftOut} through${s.now.leftOut ? `, ${s.now.leftOut} left out before they started` : ''}${s.now.failed ? `, ${s.now.failed} stopped because a step failed` : ''}.`,
    s.email && `Only the emails: ${emailNumbers(s.email.totals)}.\nBy email:\n${byEmail(s.email)}`, labels.length && `What replies meant: ${labels.join(', ')}.`,
    kind('Texts', s.texts.map(t => `${name(t)}: ${t.sent} sent to ${many(t.people)}, ${t.delivered} delivered, ${t.failed} failed, ${t.answered} replied${share(t.answered, t.people)}, ${t.stopped} said stop, ${t.meetings} meetings, ${t.won} won`)),
    kind('Calls', s.calls.map(c => `${name(c)}: ${c.tasks} to call, ${c.done} done, ${c.open} open, ${c.late} late, ${c.called} called, ${c.reached} reached, ${c.meetings} meetings, ${c.won} won`)),
    kind('Tasks', s.tasks.map(t => `${name(t)}: ${t.added} added, ${t.done} done, ${t.open} open, ${t.late} late`)),
    kind('Other steps', s.other.map(o => `${name(o)}: ${o.done} done${o.skipped ? `, ${o.skipped} skipped` : ''}${o.failed ? `, ${o.failed} failed` : ''}${o.here ? `, ${o.here} there now` : ''}${o.paths.length ? `. Paths: ${o.paths.map(p => `${inline(p.name, 60)} ${p.runs}`).join(', ')}` : ''}`)),
    s.since && s.now.over > 0 && `Texts, calls and tasks are counted per step since ${when(s.since)}.`,
  ].filter(Boolean).join('\n\n')
}

const hours = (w: { days: string[]; start: string; end: string }) => `${w.days.join(', ') || 'no day'} ${w.start} to ${w.end}`
const boxName = (id: string) => listMailboxes().find(m => m.id === id)?.email ?? 'a removed mailbox'
const yes = (on: string, off: string) => (v: boolean) => (v ? on : off)
/** What each setting means, in the words of the settings screen. */
const SAYS: Record<string, (v: any) => string> = {
  stopOnResponse: yes('it stops for whoever replies', 'it carries on when they reply'), allowReentry: yes('people can go through it more than once', 'people go through it once'), window: v => (v ? `texts and emails only ${hours(v)}` : 'texts and emails at any time'),
  'email.mailboxes': v => (v.length ? `emails go out from ${v.map(boxName).join(', ')}` : 'emails go out from the main mailbox'), 'email.mailboxTags': v => (v.length ? `emails go out from every mailbox tagged ${v.join(', ')}` : 'no mailboxes by tag'), 'email.shares': v => (v ? `shared as ${Object.entries(v).map(([id, n]) => `${boxName(id)} ${n}%`).join(', ')}` : 'the mailboxes take turns'),
  'email.trackOpens': yes('opens are tracked', 'opens are not tracked'), 'email.trackClicks': yes('clicks are tracked', 'clicks are not tracked'), 'email.textOnly': v => ({ off: 'emails with formatting', first: 'the first email is plain text', all: 'every email is plain text' })[v as 'off'],
  'email.cc': v => (v.length ? `Cc ${v.join(', ')}` : 'no Cc'), 'email.bcc': v => (v.length ? `Bcc ${v.join(', ')}` : 'no Bcc'), 'email.optOut': v => ({ line: 'a line at the end says how to say no', link: 'an unsubscribe link at the end', none: 'nothing at the end about unsubscribing' })[v as 'line'], 'email.optOutText': v => `that line is "${short(v, 200)}"`,
  'email.optOutHeader': yes('mail apps show an unsubscribe button', 'no unsubscribe button in mail apps'), 'email.autoPick': v => (v ? `the wording with the most ${v} wins by itself` : 'no wording is dropped by itself'),
  'sending.windows': v => `sends ${v.map(hours).join(' and ')}`, 'sending.timezone': v => `in the timezone ${v}`, 'sending.startDate': v => (v ? `from ${v}` : 'no first day'), 'sending.endDate': v => (v ? `until ${v}` : 'no last day'),
  'sending.dailyLimit': v => `at most ${many(v, 'email')} a day`, 'sending.newPerDay': v => (v ? `at most ${v} new people a day` : 'no limit of its own for new people'), 'sending.followUpsFirst': yes('follow-ups before new people', 'new people before follow-ups'), 'sending.gapMin': v => (v ? `at least ${v} minutes between two emails of a mailbox` : 'the gap of the mailbox'), 'sending.gapRandom': v => (v ? `plus up to ${v} minutes at random` : 'no random extra of its own'),
  'sending.perCompanyDay': v => (v ? `at most ${many(v)} per company a day` : v === 0 ? 'no limit per company' : 'the general limit per company'), 'sending.stopOnAutoReply': yes('stops on automatic replies too', 'goes on after an automatic reply'), 'sending.stopForCompany': yes('one reply stops the whole company', 'a reply only stops that person'), 'sending.pauseOnBounces': yes('pauses when too many bounce', 'does not pause on bounces'), 'sending.bounceLimit': v => (v ? `pauses when more than ${v}% bounce` : 'the general bounce limit'),
  'sending.onInterested': v => (v ? `adds an opportunity in "${sources().pipelines.flatMap(p => p.stages).find(s => s.id === v.stageId)?.name ?? 'a deleted stage'}" when someone is interested` : 'adds no opportunity by itself'),
  'sending.includeCustomers': yes('customers are not left out', 'customers are left out'), 'sending.includeBusy': yes('also people in the middle of another email campaign', 'nobody who is in the middle of another email campaign'), 'sending.sharedAddresses': yes('also addresses like info@', 'no addresses like info@'),
}
const flat = ({ email, sending, ...own }: SettingsPatch): [string, unknown][] => [...Object.entries(own), ...Object.entries(email ?? {}).map(([k, v]): [string, unknown] => [`email.${k}`, v]), ...Object.entries(sending ?? {}).map(([k, v]): [string, unknown] => [`sending.${k}`, v])]
const settingsSaid = (patch: SettingsPatch) => [...flat(patch).flatMap(([k, v]) => (v === undefined || !SAYS[k] ? [] : SAYS[k](v))), ...(patch.sending === null ? ['everything goes out right away, also to people you add'] : [])]
/** Only what applies: no mailboxes without an email, no hours for a list. */
function settingsText({ settings: s, draft }: Pick<Workflow, 'settings' | 'draft'>) {
  const mails = emailSteps(draft).length > 0, { email, sending, window, ...own } = s as WorkflowSettings, boxes = boxesOf(email, listMailboxes())
  const plain: SettingsPatch = { ...own, ...(!sending && { window: window ?? null }), ...(mails && { email: { ...email, ...(boxes.length < 2 && { shares: undefined }), ...(email?.mailboxTags?.length && !email.mailboxes?.length && { mailboxes: undefined }) } }), ...(sending && { sending }) }
  return `${settingsSaid(plain).filter(x => !/^no |^the general|^the gap|of its own/.test(x)).join('; ')}.`
}

/** The words of an email with its paragraphs, because Claude gives them back the way it read them. */
const textOf = (html: string, max: number) => { const all = toPlain(html).trim().replace(/\n{3,}/g, '\n\n'); return all.length > max ? `${all.slice(0, max)}...` : all }
const sameText = (a: string, b: string) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim()
/** The steps in words, emails with their texts. Ids of other things say nothing to anyone, and passwords in headers are nobody's business. `words`: how much of every email. */
export function graphText(graph: WorkflowGraph, { words = 900, off = [], list = false }: { words?: number; off?: string[]; list?: boolean } = {}) {
  const all = sources(), names = new Map<string, string>([...all.tags, ...all.pipelines, ...all.pipelines.flatMap(p => p.stages), ...all.calendars, ...listForms(), ...listForms().flatMap(f => (f.ends ?? []).map(e => ({ id: e.id, name: e.title }))), ...listSummaries(), ...listAgents(), ...listSmartLists(), ...listAccounts()].map(x => [x.id, x.name])), emails = new Map(emailSteps(graph).map(e => [e.step.id, e.number]))
  const say = (f: ConfigField, v: any): string => (f.input === 'key_values' ? 'set' : f.input === 'duration' ? `${v.amount} ${v.amount === 1 ? String(v.unit).replace(/s$/, '') : v.unit}` : typeof v === 'string' ? inline(names.get(v) ?? f.options?.find(o => o.value === v)?.label ?? v, 400) : Array.isArray(v) ? v.map(x => (typeof x === 'string' ? names.get(x) ?? x : JSON.stringify(x))).join(', ').slice(0, 300) : typeof v === 'object' ? JSON.stringify(v).slice(0, 300) : String(v))
  const settings = (fields: ConfigField[], config: Record<string, any>) => fields.filter(f => visible(f, config) && config[f.key] != null && config[f.key] !== '' && config[f.key] !== false && !['html', 'wordings', 'conditions'].includes(f.input)).map(f => `${f.label}: ${say(f, config[f.key])}`).join('; ')
  const only = (s: WorkflowStep, g: Parameters<typeof filterText>[0]) => filterText(g, 'contact', emailFields(graph, s.id))
  const email = (s: WorkflowStep, pad: string) => { const w = wordingsOf(s), reply = threadOf(graph, s) === 'reply'; return w.map((x, i) => `${pad}${w.length > 1 ? `Wording ${wordingLetter(i)}${off.includes(`${s.id}/${x.id}`) ? ', switched off' : ''}. ` : ''}${reply ? 'A reply in the same thread, without a subject' : `Subject: ${inline(x.subject) || 'none yet'}`}\n${pad}${textOf(x.html, words).replace(/\n/g, `\n${pad}`) || 'No text yet'}`) }
  const steps = (rows: WorkflowStep[], depth: number): string[] => rows.flatMap((s, i) => {
    const pad = '  '.repeat(depth), mail = s.type === 'send_email', { subject: _s, thread: _t, ...rest } = s.config
    return [
      `${pad}${i + 1}. ${inline(stepName(s))}${mail && !s.name ? `, Email ${emails.get(s.id)}` : ''} (${s.id})${s.disabled ? ', skipped' : ''}. ${settings(stepDef(s.type)?.config ?? [], mail ? rest : s.config)}${s.config.filters?.conditions?.length ? ` Until ${only(s, s.config.filters)}` : ''}`.trimEnd(), ...(mail ? email(s, `${pad}   `) : []),
      ...(s.branches ?? []).flatMap(b => [`${pad}  Path "${inline(b.name)}"${b.percent ? ` ${b.percent}%` : ''}${b.filters?.conditions.length ? `, if ${only(s, b.filters)}` : b.description ? `, when ${inline(b.description, 200)}` : ''}:`, ...(b.steps.length ? steps(b.steps, depth + 2) : [`${pad}    nothing`])]),
    ]
  })
  const begins = [...(list ? ['A list of people that the owner adds'] : []), ...graph.triggers.map(t => [triggerDef(t.type)?.label ?? t.type, settings(triggerDef(t.type)?.config ?? [], t.config), t.filters?.conditions.length && `Only if ${filterText(t.filters, 'contact')}`].filter(Boolean).join('. '))]
  return `Starts with:\n${lines(begins, 'Nothing by itself. People are added by hand, which works at any time.')}\n\nSteps:\n${steps(graph.steps, 0).join('\n') || 'None yet.'}`
}
const personLine = (p: PersonView) => `${contactLink(p.contact)}${p.contact.companyName ? `, ${inline(p.contact.companyName, 60)}` : ''}: ${inline(p.where, 120)}${p.note ? ` (${inline(p.note, 160)})` : ''}${p.interest ? `, ${INTEREST_LABELS[p.interest].toLowerCase()}` : ''}${p.opens ? `, opened ${p.opens}` : ''}`

/** What the people tab can be narrowed to. */
const SHOWS = [...INTERESTS, ONLY_INTERESTED, 'answered', 'waiting', 'active', 'paused', 'replied', 'done', 'bounced', 'unsubscribed', 'stopped', 'failed']
/** The parts of one automation in words. Each only when it is asked for, because the numbers take a while to count. */
function parts(id: string) {
  const w = getWorkflow(id), s = summaryOf(id)
  return {
    head: () => `The automation ${line(s)}${w.description ? ` ${inline(w.description, 400)}` : ''}`,
    missing: () => { const c = checkWorkflow(id, w.practice), tryout = c.problems.length && !w.practice && !s.totalRuns ? checkWorkflow(id, true).problems : null; return [c.problems.length && `Missing before it can be on: ${says(c.problems)}.${tryout ? ` To try it in practice, ${tryout.length ? `only this is missing: ${says(tryout)}` : 'nothing is missing'}.` : ''}`, c.warnings.length && `Worth knowing: ${says(c.warnings)}.`].filter(Boolean).join('\n') },
    settings: () => `Settings: ${settingsText(w)}`,
    steps: (words?: number) => graphText(w.draft, { words, off: w.wordingsOff, list: !!w.settings.sending }),
    ran: () => { const names = new Map<string, string>(); eachStep(w.draft.steps, x => { names.set(x.id, stepName(x)) }); const rows = Object.entries(counts(id)).filter(([x]) => names.has(x)).map(([x, n]) => `${names.get(x)} (${x}): ${n.done} done${n.waiting ? `, ${n.waiting} there now` : ''}${n.failed ? `, ${n.failed} failed` : ''}`); return rows.length ? `How often each step ran:\n${lines(rows, '', 30)}` : '' },
    failed: () => { const rows = listRuns(id, 'failed').slice(0, 5); return rows.length ? `What went wrong lately:\n${lines(rows.map(r => `${inline(r.contactName, 60) || 'Someone'} at "${inline(r.stepName, 80)}", ${when(r.finishedAt ?? r.createdAt)}: ${inline(r.reason, 300)}`))}` : '' },
    stats: () => `Numbers, all time:\n${statsText(automationStats(id), false)}`,
    answers: () => { const rows = listActivity(id, { type: 'reply', limit: 8 }); return rows.length ? `Latest replies:\n${rows.map(a => `${when(a.at)}, ${a.contactId ? contactLink({ id: a.contactId, name: a.name }) : 'a deleted contact'}:\n${fence(a.name, a.detail ?? '', 300)}`).join('\n')}` : '' },
    answered: () => { const { rows, total } = listPeople(id, { show: 'answered,interested', limit: 20 }); return total ? `Who replied or is interested: ${total}.\n${lines(rows.map(personLine))}${total > rows.length ? `\n(${total - rows.length} more)` : ''}` : '' },
    /** Narrowed and sorted like the tab itself, by what is in its address. */
    people: (query = new URLSearchParams()) => {
      const show = SHOWS.find(x => x === query.get('show')), search = query.get('q') ?? '', [sort, dir] = query.get('sort')?.split(':') ?? []
      const { rows, total } = listPeople(id, { show, search, at: query.get('at') ?? undefined, ...(sort && { sort, dir: dir === 'desc' ? 'desc' : 'asc' }), limit: 25 })
      return `People in it${show ? `, only the ones marked "${show === ONLY_INTERESTED ? INTEREST_LABELS.interested : INTEREST_LABELS[show as keyof typeof INTEREST_LABELS] ?? show}"` : ''}${query.get('at') ? ', only the ones at one step' : ''}${search ? `, searching for "${inline(search)}"` : ''}: ${total}${total > rows.length ? `, the first ${rows.length} are` : ''}.\n${lines(rows.map(personLine), 'Nobody.')}`
    },
  }
}
const text = (found: (string | false | null | undefined)[]) => found.filter(Boolean).join('\n\n')

// ---- Reading ----

add({
  name: 'list_workflows', label: 'List automations', group, risk: 'read', wide: true, description: 'All automations, email campaigns included: whether they are on, how many people are in them, how many opened and replied, and what holds them up.', input: z.object({}), title: () => 'List automations',
  run: () => lines(listSummaries().map(line), 'No automations yet.'),
})
add({
  name: 'get_workflow', label: 'Read an automation', group, risk: 'read', wide: true, description: 'One automation or email campaign: what starts it, every step and email, settings, numbers, what is missing, who replied and what it meant.', input: z.object({ workflowId: automation }), title: a => `Read the automation "${flow(a.workflowId).name}"`,
  run: a => { const p = parts(flow(a.workflowId).id); return text([p.head(), p.missing(), p.settings(), p.steps(), p.stats(), p.ran(), p.failed(), p.answered(), p.answers()]) },
})
add({
  name: 'workflow_stats', label: 'Read the numbers of automations', group, risk: 'read', wide: true, description: 'Numbers of one automation (people, emails by wording, texts, calls, tasks), or of all emails together, for a period and the one before it.',
  input: z.object({ workflowId: automation.optional().describe('Leave out for the emails of all of them'), kind: z.enum(['campaigns', 'all']).optional().describe('Without workflowId. campaigns: emails to lists of people, which it is when left out. all: every automation'), range: z.string().max(40).optional().describe(`${RANGE_WORDS}. Left out: all time`) }),
  title: a => `Read the numbers of ${a.workflowId ? `"${flow(a.workflowId).name}"` : a.kind === 'all' ? 'all automations' : 'all email campaigns'}`,
  run: ({ workflowId, kind = 'campaigns', range: dates }) => {
    if (dates && !isRange(dates)) throw new AppError(`"${dates}" is not a range. Use ${RANGE_WORDS}`, { code: 'invalid' })
    const range = resolveRange(dates ?? ALL_TIME, todayIn(getAccount().timezone)), span = range ? `${range.from} to ${range.to}` : 'all time'
    if (workflowId) { const w = flow(workflowId), s = automationStats(w.id, range ?? {}); return text([`${to(w)}, ${span}:`, statsText(s, !!range), s.email && `By mailbox:\n${byMailbox(s.email)}`, s.email && byDay(s.email) && `Emails by day (sent, replied):\n${byDay(s.email)}`]) }
    const r = reportAll(range ?? {}, kind), all = listSummaries().filter(w => !w.practice && w.people.total && (kind === 'all' || w.campaign))
    return text([`${kind === 'all' ? 'The emails of all automations' : 'All email campaigns'}, ${span}: ${emailNumbers(r.totals)}.`, range && `Before that, ${range.before.from} to ${range.before.to}: ${emailNumbers(r.previous)}.`, `By mailbox:\n${byMailbox(r)}`, byDay(r) && `By day (sent, replied):\n${byDay(r)}`, `One by one, all time:\n${lines(all.map(line), 'None.')}`])
  },
})

// ---- Making and changing ----

add({
  name: 'draft_workflow', label: 'Write an automation', group, risk: 'write', defaultMode: 'ask', description: 'Builds an automation or email campaign from a description and saves it switched off. Pass on everything that was asked for: who it is for or what starts it, steps, waits, wording. For emails you wrote yourself use write_emails. Takes up to a minute.',
  input: z.object({ description: z.string().min(5).max(5000) }), title: a => `Write an automation: ${short(a.description, 120)}`,
  run: async a => { const { name, graph, notes, list, settings } = await draftWorkflow({ prompt: a.description }), w = createWorkflow({ name, graph, settings, ...(list && { list }) }); return `Made the automation ${to(w)} (workflowId ${w.id}). It is switched off.${list ? ' It is for a list of people. They can be added now, and start once it is on.' : ''} ${notes}\n\n${graphText(graph, { list, words: 300 })}`.trim() },
})
own({
  name: 'change_workflow', label: 'Change an automation', group, risk: 'write', description: 'Changes the steps, waits, wording or triggers from a description, or the name. Pass on everything that was asked for. One that is on keeps running the old steps until switch_workflow makes the change live. Takes up to a minute.',
  input: z.object({ workflowId: automation, change: z.string().min(3).max(5000).optional(), name: z.string().min(1).max(200).optional() }),
  title: a => `Change the automation "${flow(a.workflowId).name}": ${[a.name && `call it "${a.name}"`, a.change && short(a.change, 200)].filter(Boolean).join(', ') || 'nothing'}`,
  run: async a => {
    const w = flow(a.workflowId), list = !!w.settings.sending, made = a.change ? await draftWorkflow({ prompt: a.change, graph: w.draft, list }) : null, off = w.status === 'draft'
    // Settings count at once, so on one that is running they are only passed on.
    saveWorkflow(w.id, { ...(a.name ? { name: a.name } : {}), ...(made ? { graph: made.graph, ...(off && made.settings && { settings: made.settings }) } : {}) })
    return `Changed ${to({ id: w.id, name: a.name ?? w.name })}. ${!off && made ? NOT_LIVE : ''}${!off && made?.settings ? `It also needs these settings, which set_workflow_settings changes: ${settingsSaid(made.settings).join('; ')}. ` : ''}${made ? `${made.notes} It now reads:\n${graphText(made.graph, { list })}` : ''}`.trim()
  },
})
const NOT_LIVE = 'People still go through the old steps until the change is made live with switch_workflow. '

const email = z.object({
  waitDays: z.number().int().min(0).max(60).optional().describe('Days after the email before it. 0 for the first'), thread: z.enum(['reply', 'new']).optional().describe('reply: in the same thread, without a subject. new: with one of its own. Later emails are replies when left out'),
  wordings: z.array(z.object({ subject: z.string().max(300).optional(), body: z.string().min(1).max(10_000).describe('Plain text, blank line between paragraphs, no signature') })).min(1).max(5).describe('More than one is an A/B test'),
})
type Written = z.infer<typeof email>
const emails = z.array(email).min(1).max(10)
briefs.set(emails, 'Each like {"waitDays":3,"thread":"reply","wordings":[{"body":"Hi"}]}. waitDays: days after the email before it. thread: "reply" stays in the same thread and has no subject, "new" needs a "subject" next to "body". Later emails are replies when it is left out. Several wordings are an A/B test. body is plain text with a blank line between paragraphs and no signature')
const isReply = (e: Written) => e.wordings.every(w => !w.subject?.trim() || /^\s*re\s*:/i.test(w.subject))
/** The nth email keeps its ids, so nobody gets it twice and its numbers go on. One that says the same as before also keeps its formatting. */
function putInto(before: WorkflowGraph, given: Written[]): { graph: WorkflowGraph; left: number } {
  const graph = structuredClone(before), old = emailSteps(graph).map(e => e.step), at = (id: string) => { let found: { list: WorkflowStep[]; i: number } | undefined; eachStep(graph.steps, (s, list, i) => { if (s.id === id) found = { list, i } }); return found! }
  const waitOf = (id: string) => { const { list, i } = at(id), s = list[i - 1]; return s?.type === 'wait' && (s.config.mode ?? 'duration') === 'duration' ? s : undefined }
  let straight = true; eachStep(graph.steps, s => { if (s.branches) straight = false })
  const wait = (days: number) => { const s = newStep(graph, 'wait'); s.config.duration = { amount: days, unit: 'days' }; return s }
  given.forEach((e, i) => {
    const s = old[i]
    if (!s) {
      // Below everything else, but above an end that stands there.
      const thread = i && (e.thread === 'reply' || (!e.thread && isReply(e))) ? 'reply' : 'new'
      const [made] = fromEmails([{ waitDays: 0, thread, wordings: e.wordings.map(w => ({ subject: thread === 'new' ? w.subject?.trim() ?? '' : '', html: asHtml(w.body) })) }]), end = graph.steps.at(-1)?.type === 'end' ? graph.steps.length - 1 : graph.steps.length
      const next = i && e.waitDays !== 0 ? [wait(e.waitDays ?? 3)] : []
      graph.steps.splice(end, 0, ...next)
      return void graph.steps.splice(end + next.length, 0, { ...made, id: newStep(graph, 'send_email').id })
    }
    const had = wordingsOf(s), thread = e.thread ?? s.config.thread ?? 'new'
    const words = e.wordings.map((w, n) => ({ id: had[n]?.id ?? wordingId(), subject: thread === 'reply' ? had[n]?.subject ?? '' : w.subject?.trim() ?? had[n]?.subject ?? '', html: had[n] && sameText(toPlain(had[n].html), w.body) ? had[n].html : asHtml(w.body) }))
    const { list, i: place } = at(s.id), before = waitOf(s.id)
    list[place] = withWordings({ ...s, config: { ...s.config, thread } }, words)
    if (!i || e.waitDays === undefined) return
    if (before) { if (e.waitDays && durationMs(before.config.duration) !== e.waitDays * 86_400_000) before.config.duration = { amount: e.waitDays, unit: 'days' } }
    else if (e.waitDays && straight) list.splice(place, 0, wait(e.waitDays))
  })
  const extra = old.slice(given.length)
  if (!straight) return { graph, left: extra.length }
  for (const s of extra) { const gone = [s, waitOf(s.id)]; graph.steps = graph.steps.filter(x => !gone.includes(x)) }
  return { graph, left: 0 }
}
const running = (value: string | undefined) => { try { return !!value && flow(value).status === 'published' } catch { return false } }
add({
  name: 'write_emails', label: 'Write the emails of an automation', group, risk: 'write',
  description: `Saves emails word for word. Without workflowId it makes a new email campaign, switched off, that the owner adds people to. With it, the emails of that automation are replaced in order: read it first and give every one back. Write short, plain emails in the owner's voice: 50 to 100 words, no hype, one easy question. Three or four, a few days apart, suit most cold email. Tags: {{contact.first_name | there}}, {{contact.company_name | your team}}, {{lead.<column>}} for extra columns of a file, {{RANDOM | Hi | Hey}}. Put what only the owner knows in [square brackets].`,
  input: z.object({ workflowId: automation.optional(), name: z.string().trim().min(1).max(200).optional(), emails }), careful: a => running(a.workflowId),
  title: a => (a.workflowId ? `Change the emails of "${flow(a.workflowId).name}"${a.name ? ` and call it "${a.name}"` : ''}: ${many(a.emails.length, 'email')}` : `Make the email campaign "${a.name ?? 'New email campaign'}" with ${many(a.emails.length, 'email')}`),
  run: ({ workflowId, name, emails }) => {
    if (!workflowId) {
      const w = createWorkflow({ name: name ?? 'New email campaign', list: true, graph: putInto({ triggers: [], steps: [] }, emails).graph }), missing = checkWorkflow(w.id).problems
      return `Saved ${to(w)} (workflowId ${w.id}), switched off. ${missing.length ? `Before it can be on: ${says(missing)}.` : 'Add people, then switch it on.'}`
    }
    const w = flow(workflowId), { graph, left } = putInto(w.draft, emails)
    saveWorkflow(w.id, { graph, ...(name && { name }) })
    return `Changed the emails of ${to({ id: w.id, name: name ?? w.name })}. ${left ? `It has paths, so ${left === 1 ? 'the email that was not given is' : `the ${left} emails that were not given are`} still there. ` : ''}${w.status === 'draft' ? '' : NOT_LIVE}`.trim()
  },
})

// Mailboxes by address, because that is how the owner talks about them.
const settingsInput = settingsPatchInput.extend({ email: settingsPatchInput.shape.email.unwrap().extend({ mailboxes: z.array(z.string().max(320)).max(200).optional(), shares: z.record(z.string().max(320), z.number()).nullable().optional() }).optional() })
briefs.set(settingsInput, `Only what changes. {"stopOnResponse":true,"allowReentry":false,"window":{"days":["mon"],"start":"09:00","end":"17:00"} or null (when texts and emails may reach people who are not from a list. A new one starts with 08:00 to 20:00 every day, null is at any hour),
"email":{"mailboxes":["a@example.com"],"mailboxTags":[],"shares":{"a@example.com":60,"b@example.com":40} (whole percents of exactly the chosen mailboxes, adding up to 100) or null (they take turns),"trackOpens":true,"trackClicks":true,"textOnly":"off|first|all" (plain text lands in the inbox more often and cannot track opens),"cc":[],"bcc":[],"optOut":"line|link|none","optOutText":"","optOutHeader":true,"autoPick":"replies|opens|clicks" or null},
"sending":{"windows":[{"days":["mon"],"start":"09:00","end":"17:00"}],"timezone":"America/New_York","startDate":"2026-03-04" or null,"endDate":null,"dailyLimit":100,"newPerDay":20 or null,"followUpsFirst":true,"gapMin":10 or null,"gapRandom":5 or null,"perCompanyDay":2 (0: no limit) or null,"stopOnAutoReply":false,"stopForCompany":true,"pauseOnBounces":true,"bounceLimit":5 or null,"onInterested":{"pipelineId":"","stageId":""} or null,"includeCustomers":false,"includeBusy":false,"sharedAddresses":false} (only for people who were added, null means everything goes out right away)}`)
type GivenSettings = z.infer<typeof settingsInput>
/** Addresses become ids, and shares that do not add up are said before anyone is asked. */
function settingsOf(w: Workflow, { email: given, ...rest }: GivenSettings): SettingsPatch {
  if (!given) return rest as SettingsPatch
  const { mailboxes, shares, ...email } = given, all = listMailboxes(), box = (v: string) => pick(all.map(m => ({ id: m.id, name: m.email })), v, 'mailbox').id, ids = mailboxes?.map(box)
  const split = shares && Object.fromEntries(Object.entries(shares).map(([k, v]) => [box(k), v]))
  if (split) {
    const sum = Object.values(split).reduce((n, v) => n + v, 0), chosen = boxesOf({ ...w.settings.email, ...email, ...(ids && { mailboxes: ids }) }, all), off = [...chosen.filter(id => !(id in split)), ...Object.keys(split).filter(id => !chosen.includes(id))]
    if (sum !== 100) throw new AppError(`The shares add up to ${sum}, not 100.`)
    if (off.length) throw new AppError(`The shares have to name exactly the mailboxes it sends from. Look at ${off.map(boxName).join(', ')}.`)
  }
  return { ...rest, email: { ...email, ...(ids && { mailboxes: ids }), ...(split !== undefined && { shares: split }) } } as SettingsPatch
}
own({
  name: 'set_workflow_settings', label: 'Change the settings of an automation', group, risk: 'write', description: 'Which mailboxes an automation sends from and in which shares, hours and days, limits per day, tracking opens, when it stops, how people can say no. Counts at once, also for people in it.',
  input: z.object({ workflowId: automation, settings: settingsInput }), careful: a => running(a.workflowId),
  title: a => { const w = flow(a.workflowId); return `Change the settings of "${w.name}": ${settingsSaid(settingsOf(w, a.settings)).join('; ') || 'nothing'}` },
  run: a => { const w = flow(a.workflowId), patch = settingsOf(w, a.settings); saveWorkflow(w.id, { settings: patch }); return `Saved for ${to(w)}: ${settingsSaid(patch).join('; ') || 'nothing changed'}.` },
})
own({
  name: 'switch_workflow', label: 'Switch an automation on, off or pause it', group, risk: 'write', description: 'on: starts it, carries on after a pause, or makes changes to one that is on live. pause: everybody stays where they are and nobody new starts. off: nobody new starts, and people in the middle finish unless stopPeople is true. Always asks the owner before it goes on.',
  input: z.object({ workflowId: automation, to: z.enum(['on', 'pause', 'off']), practice: z.boolean().optional().describe('With on: play it, and send nothing'), people: z.enum(['move', 'stay']).optional().describe('With on, when there are changes: move also gives them to the people in it'), stopPeople: z.boolean().optional().describe('With off') }),
  careful: a => a.to === 'on' || !!a.stopPeople,
  title: a => {
    const w = summaryOf(flow(a.workflowId).id), { waiting, going } = w.people, practice = a.practice ?? w.practice
    if (a.to === 'pause') return `Pause "${w.name}"`
    if (a.to === 'off') return `Switch off "${w.name}"${a.stopPeople ? ` and take ${going ? many(going) : 'everyone'} out of it` : ''}`
    const check = checkWorkflow(w.id, practice), n = emailSteps(w.draft).filter(e => !e.step.disabled).length, held = check.people || waiting + (w.status === 'paused' ? going : 0)
    // Said before the owner is asked, so nobody says yes to something that cannot work.
    if (check.problems.length) throw new AppError(`"${w.name}" cannot be on yet${practice ? ', not even in practice' : ''}. ${says(check.problems)}`)
    const what = w.status === 'published' && w.practice === practice ? `Make the changes to "${w.name}" live${a.people === 'move' && going ? `, also for the ${many(going)} in it` : ''}` : practice ? `Try "${w.name}" in practice` : w.status === 'paused' ? `Carry on with "${w.name}"` : `Turn on "${w.name}"`
    const due = [check.due.texts && many(check.due.texts, 'text'), check.due.tasks && many(check.due.tasks, 'task')].filter(Boolean).join(' and ')
    return `${what}${held ? `: ${n ? `${many(n, 'email')} to ${many(held)}` : many(held)}` : ''}${practice ? ', nothing is really sent' : due ? `. ${due} that waited go out at once` : ''}`
  },
  run: a => {
    const w = flow(a.workflowId)
    if (a.to === 'off') { unpublish(w.id, !!a.stopPeople); return `${to(w)} is off` }
    if (a.to === 'pause') { if (w.status !== 'published') return `${to(w)} was not on`; pauseWorkflow(w.id); return `${to(w)} is paused. Everybody stays where they are` }
    try { publish(w.id, { practice: a.practice ?? w.practice, people: a.people }) } catch (err) { throw err instanceof AppError && err.code === 'problems' ? new AppError(`${err.message}: ${says((err.data as { problems: Problem[] }).problems)}`) : err }
    return line(summaryOf(w.id))
  },
})

// ---- People ----

const leftOut = (skipped: { reason: string; count: number }[]) => (skipped.length ? ` Left out: ${skipped.map(s => `${s.count} ${s.reason.charAt(0).toLowerCase()}${s.reason.slice(1)}`).join(', ')}.` : '')
const next = (w: Workflow) => (w.status === 'published' ? '' : w.status === 'paused' ? ' It is paused, so they start when it carries on.' : ' It is off, so they start when it is switched on.')
add({
  // An automation can text and email by itself, so starting one counts as reaching the person.
  name: 'add_to_workflow', label: 'Add a contact to an automation', group, risk: 'outbound', description: 'Puts a contact into an automation or email campaign, which may message them. When it is off or paused, they start once it is on.', input: z.object({ contactId, workflowId: automation }),
  title: a => `Add ${findContact(a.contactId)?.name ?? 'someone'} to the automation "${flow(a.workflowId).name}"`,
  run: async a => { const w = flow(a.workflowId), { added, skipped } = await addPeople(w.id, { contactIds: [a.contactId], spread: false, unsure: 'add' }); return added ? `Added to ${to(w)}.${next(w)}` : `Not added: ${skipped[0]?.reason ?? 'they are already in it'}` },
})
const crowdIn = { ...who, tag: z.string().max(200).optional().describe('Everyone with this tag') }
type Crowd = z.infer<z.ZodObject<typeof crowdIn>>
/** Everyone who was named, in any of these ways, and how to say who that is. Cold leads with the tag count too: whoever tagged them wants to write to them. */
const named = ({ contactIds, tag, list, filters }: Crowd) => asSeen(() => {
  if (filters?.conditions.length && (contactIds?.length || tag || list)) throw new AppError('Give filters alone. A tag can be one of them, as contact.tag_ids')
  const count = (ids: string[]) => ids.length.toLocaleString('en-US'), names = (ids: string[]) => (ids.length > 3 ? [many(ids.length)] : ids.map(i => findContact(i)!.name)), byId = contactIds?.length ? people({ contactIds }) : [], byFilter = filters?.conditions.length ? people({ filters }) : []
  const tagged = tag ? listContacts({ cold: 'last', limit: 0, filters: { match: 'all', conditions: [{ field: 'contact.tag_ids', op: 'includes_any', value: [pick(listTags(), tag, 'tag').id] }] } }).ids : [], listed = list ? people({ list }) : []
  const ids = [...new Set([...byId, ...tagged, ...listed, ...byFilter])]
  if (!ids.length) throw new AppError(contactIds?.length || tag || list || filters?.conditions.length ? 'Nobody fits that' : 'Say who to add: contactIds, a tag, a list or filters')
  return { ids, said: new Intl.ListFormat('en-US').format([...names(byId), ...(tag ? [`everyone tagged "${tag}" (${count(tagged)})`] : []), ...(list ? [`everyone on "${list}" (${count(listed)})`] : []), ...names(byFilter)]) }
})
own({
  name: 'add_people_to_workflow', label: 'Add many people to an automation', group, risk: 'outbound', description: 'Puts many contacts into an automation or email campaign, by id, tag, saved list or filters. When it is off or paused, they start once it is on. Says who was left out and why.',
  input: z.object({
    ...crowdIn, workflowId: automation, start: z.object({ at: time.optional(), size: z.number().int().min(1).max(100_000).optional(), every: z.object({ amount: z.number().positive().max(10_000), unit: z.enum(['minutes', 'hours', 'days', 'weeks']) }).optional() }).optional().describe('Later, or a few at a time: {"at":"2026-03-04T09:00","size":50,"every":{"amount":1,"unit":"days"}}'),
    unsure: z.enum(['add', 'leave_out']).optional().describe('What the owner wants with addresses nobody could check. Only after this tool asked'),
  }),
  title: a => { const w = flow(a.workflowId); return `Add ${named(a).said} to the automation "${w.name}"${w.status === 'published' ? ', which is on' : ''}` },
  run: async ({ workflowId, start, unsure, ...a }) => {
    const w = flow(workflowId), r = await addPeople(w.id, { contactIds: named(a).ids, source: a.tag ?? a.list, unsure, ...(start && { start: { ...start, at: start.at ? toMs(start.at) : undefined } }) })
    if (r.ask?.length) return `Nobody was added yet. ${r.ask.map(q => `${q.count}: ${EMAIL_STATUS_LABELS[q.status].toLowerCase()}`).join('. ')}. Some of those may bounce. Ask the owner whether they should be in, then call this again with "unsure".`
    return `${many(r.added)} added to ${to(w)}.${leftOut(r.skipped)}${r.added ? `${r.spread ? ' Their emails go out a little each day.' : ''}${next(w)}` : ''}`
  },
})
const rowOf = (contact: string, workflowId?: string) => db.select().from(workflowPeople).where(and(eq(workflowPeople.contactId, contact), workflowId ? eq(workflowPeople.workflowId, workflowId) : undefined)).orderBy(desc(workflowPeople.lastAnswerAt), desc(workflowPeople.createdAt)).limit(1).get()
add({
  name: 'remove_from_workflow', label: 'Stop an automation for a contact', group, risk: 'write', description: 'Stops an automation for one contact. They get nothing more from it.', input: z.object({ contactId, workflowId: automation }),
  title: a => `Take ${findContact(a.contactId)?.name ?? 'someone'} out of "${flow(a.workflowId).name}"`,
  run: a => { const w = flow(a.workflowId), row = rowOf(a.contactId, w.id); return row && updatePeople(w.id, { ids: [row.id], action: 'stop' }) ? 'Removed' : 'They were not in it' },
})
add({
  name: 'label_answer', label: 'Label a reply', group, risk: 'write', description: 'Says what someone\'s reply to an email campaign means. Good ones may add an opportunity, if it is set up that way.',
  input: z.object({ contactId, interest: z.enum(INTERESTS).nullable().describe('null takes the label off'), workflowId: automation.optional().describe('Leave out for the one they replied to last') }), title: a => `Mark ${findContact(a.contactId)?.name ?? 'someone'} as "${a.interest ? INTEREST_LABELS[a.interest].toLowerCase() : 'no label'}"`,
  run: a => { const row = rowOf(a.contactId, a.workflowId && flow(a.workflowId).id); if (!row) throw new AppError('They are not in an automation'); return labelPeople(row.workflowId, [row.id], a.interest) ? 'Labelled' : 'It already had that label' },
})

// ---- Screens ----

const MAX = 6000
const TABS: Record<string, () => { label: string; text: string; ideas?: string[] }> = {
  mailboxes: () => ({ label: 'Mailboxes', ideas: ['Which mailbox gets the most replies?', 'Is anything wrong with my mailboxes?'], text: `Mailboxes that automations send from:\n${lines(listMailboxes().map(m => `${m.email}: ${m.pausedReason ?? (canSendNow(m).why || 'can send now')}. ${m.sentToday} of ${m.limitToday} sent today. Last 30 days: ${m.stats30d.sent} sent, ${m.stats30d.replied} people replied, ${m.stats30d.bounced} bounced.${m.healthNote ? ` ${m.healthNote}` : ''}`), 'None connected yet.')}` }),
  'never-email': () => { const all = listBlocked(); return { label: 'Never email', text: `The never-email list: ${all.length} addresses and domains that no automation and no agent may write to.\n${lines(all.slice(0, 30).map(b => `${inline(blockedName(b))}, ${{ manual: 'added by the owner', unsubscribed: 'unsubscribed', bounced: 'bounced', competitor_conflict: 'competitor conflict' }[b.reason]}`), 'Empty.')}` } },
  'email-stats': () => ({ label: 'Email stats', ideas: ['Which email campaign gets the most replies?', 'How is this month compared with last month?'], text: `The numbers of all email campaigns, all time: ${emailNumbers(reportAll().totals)}.\n\nOne by one:\n${lines(listSummaries().filter(w => w.campaign && w.people.total).map(line), 'None yet.', 25)}` }),
}
describe('/workflows', (_, query) => {
  const tab = TABS[query.get('tab') ?? '']?.()
  if (tab) return { ...tab, text: clip(tab.text, MAX) }
  const words = query.get('q')?.toLowerCase(), show = query.get('show'), folder = query.get('folder'), rows = listSummaries().filter(w => (!folder || w.folder === folder) && (!words || w.name.toLowerCase().includes(words)) && (!show || w.campaign === (show === 'campaigns')))
  return {
    label: 'Automations', text: clip(`Automations${folder ? ` in the folder "${inline(folder)}"` : ''}${show === 'campaigns' ? ', only email campaigns' : show ? ', without email campaigns' : ''}: ${rows.length}.\n${lines(rows.map(line), 'None yet.', 30)}`, MAX),
    ideas: rows.some(w => w.people.total) ? ['Which automation gets the most replies?', 'Who replied this week?', 'Which ones had problems lately?'] : ['Write a cold email campaign for me', 'Text every new lead within a minute', 'What should I automate first?'],
  }
})
describe('/workflows/new', () => ({ label: 'New automation', text: 'The page where a new automation is made: describe it in a sentence, begin with a list of people (an email campaign), begin with something that happens, or start from a ready-made one.', ideas: ['Email 400 startup founders, call the ones who open it', 'Text new leads and follow up twice', 'What should I automate first?'] }))
describe('/workflows/:id', ({ id }, query) => {
  const p = parts(id), w = getWorkflow(id), tab = query.get('tab') ?? '', step = query.get('step'), run = getRun(query.get('run') ?? ''), one = query.get('person')
  const way = (runId: string) => lines(logsOf(runId).map(l => `${inline(l.name, 80)}: ${l.status}${l.detail ? `, ${inline(l.detail, 200)}` : ''}`), 'Nothing happened yet.', 20)
  const person = () => { const x = listPeople(id, { ids: [one!] }).rows[0]; return x && `Open: ${personLine(x)}.${x.runId ? `\n${way(x.runId)}` : ''}` }
  const open = run ? `Open: one person's way through it, ${run.status}${run.reason ? `, ${inline(run.reason, 300)}` : ''}.\n${way(run.id)}` : one ? person() : step ? `The step ${inline(step)} is open.` : ''
  const n = emailSteps(w.draft).length, words = Math.max(120, Math.min(600, Math.floor(2400 / Math.max(1, n))))
  const seen = tab === 'people' ? [p.people(query), !query.get('show') && p.answered(), p.failed(), p.steps(80)] : tab === 'stats' ? [p.stats(), p.answered(), p.steps(80)] : tab === 'settings' ? [p.settings(), p.missing(), p.steps(80)] : [p.missing(), p.steps(words), p.settings(), p.ran(), p.failed()]
  const some = summaryOf(id)
  return {
    label: w.name, contactId: run?.contactId, text: clip(text([`The page of one automation${tab ? `, on its tab "${inline(tab, 20)}"` : ''}. ${p.head()}`, open, ...seen]), MAX),
    ideas: !w.draft.steps.length ? ['Build this one: welcome new leads and follow up twice', 'What should this one do?'] : some.answered ? ['Which step gets the most replies?', 'Who is interested?', 'How can the messages get better?'] : some.people.total ? ['How is it going?', 'What could go wrong here?', 'Explain what this does'] : ['Explain what this does', 'What is missing before I turn it on?', n ? 'Make the first email shorter' : 'Add a wait of two days before the last step'],
  }
})
