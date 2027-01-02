import { NO_VALUE_OPERATORS, OPERATOR_LABELS } from '@shared/conditions'
import type { FieldDef } from '@shared/fields'
import type { Give, Share, Who } from '@shared/team'
import type { Condition, ConditionGroup, DayKey, Schedule, WorkflowGraph, WorkflowStep, WorkflowTrigger } from '@shared/types'
import { ANY_VALUE, eachStep, emailSteps, questionOf, stepDef, threadOf, titleOfStep, triggerDef, type Duration, type ExtractField, type FieldValue } from '@shared/workflows'
import { firstOf } from './email-text'

/** Turns ids into the names people gave things. Undefined when something was deleted or has not loaded yet. */
export type Names = {
  of: (kind: 'tag' | 'pipeline' | 'stage' | 'calendar' | 'workflow' | 'agent' | 'smart_list' | 'custom_value' | 'call_result' | 'form' | 'form_end', id: unknown) => string | undefined
  field: (path: string) => FieldDef | undefined
  /** What to call a teammate. Only there with a team. */
  person?: (id: string) => string
}
export const NO_NAMES: Names = { of: () => undefined, field: () => undefined }
/** What became of an email of this automation, as a condition: "emails.<step id>.opened". */
const EMAILS = /^emails\.(.+)\.(opened|clicked|answered|sent)$/
const DID: Record<string, [yes: string, no: string]> = { opened: ['opened', 'open'], clicked: ['clicked a link in', 'click a link in'], answered: ['replied to', 'reply to'], sent: ['got', 'get'] }
/** The same names, plus the emails of this one automation. */
export function withEmails(names: Names, graph: WorkflowGraph): Names {
  const emails = new Map(emailSteps(graph).map(e => [e.step.id, e.name]))
  return { ...names, field: path => { const m = EMAILS.exec(path); return !m ? names.field(path) : emails.has(m[1]) ? { path, label: `They ${DID[m[2]][0]} ${emails.get(m[1])}`, kind: 'checkbox', filterOnly: true } : undefined } }
}

const DAY_ORDER: DayKey[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
export const DAY_NAMES: Record<DayKey, string> = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' }
export const DAYS = DAY_ORDER

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`
const either = (list: string[]) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} or ${list.at(-1)}`)
const both = (list: string[]) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`)
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const any = (v: unknown) => v == null || v === '' || v === ANY_VALUE

export const durationText = (d: Duration | undefined) => (d?.amount ? plural(Number(d.amount), d.unit.slice(0, -1)) : 'some time')
/** "9:00 AM" from "09:00" */
export function clockText(time: string | undefined) {
  const [h, m] = (time ?? '').split(':').map(Number)
  return Number.isNaN(h) || m == null ? 'a set time' : `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h % 24 < 12 ? 'AM' : 'PM'}`
}
export function daysText(days: DayKey[] | undefined) {
  const on = DAY_ORDER.filter(d => days?.includes(d))
  if (!on.length || on.length === 7) return 'any day'
  if (on.join() === 'mon,tue,wed,thu,fri') return 'Mon to Fri'
  if (on.join() === 'sat,sun') return 'weekends'
  return both(on.map(d => DAY_NAMES[d].slice(0, 3)))
}
export function scheduleText(s: Schedule | undefined) {
  if (!s) return 'On a schedule'
  if (s.every === 'hour') return 'Every hour'
  const at = ` at ${clockText(s.time ?? '09:00')}`
  if (s.every === 'day') return (s.weekdaysOnly ? 'Every weekday' : 'Every day') + at
  if (s.every === 'week') return `Every ${DAY_NAMES[s.day ?? 'mon']}${at}`
  return `Every month on day ${s.dayOfMonth ?? 1}${at}`
}

// ---- Merge tags ----

export type Part = { text: string; tag?: boolean }
const TAG = /\{\{\s*([\w.-]+)\s*(?:\|[^}]*)?\}\}/g
/** Splits a message so that its merge tags can be shown by name: "Hi [First name]". */
export function tagParts(text: string, graph: WorkflowGraph | null, names: Names): Part[] {
  const out: Part[] = []
  let at = 0
  for (const m of text.matchAll(TAG)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index) })
    out.push({ text: tagLabel(m[1], graph, names), tag: true })
    at = m.index + m[0].length
  }
  if (at < text.length) out.push({ text: text.slice(at) })
  return out
}
export function tagLabel(path: string, graph: WorkflowGraph | null, names: Names) {
  const [kind, id, key] = path.split('.')
  if (kind !== 'steps' || !graph) return names.field(path)?.label ?? upper((path.split('.').at(-1) ?? path).replaceAll('_', ' '))
  let label: string | undefined
  eachStep(graph.steps, s => { if (s.id === id) label = s.type === 'ai_extract' ? (s.config.fields as ExtractField[] | undefined)?.find(f => f.key === key)?.label : stepDef(s.type)?.outputs?.find(o => o.key === key)?.label })
  return label ?? 'Result of a deleted step'
}
const flat = (parts: Part[]) => parts.map(p => (p.tag ? `[${p.text}]` : p.text)).join('')
const oneLine = (s: unknown) => String(s ?? '').replace(/<\/(p|div|li|h\d)>|<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()

// ---- Conditions ----

const WORDS: Partial<Record<Condition['op'], string>> = { includes_any: 'is', includes_none: 'is not', includes_all: 'has all of', in_last_days: 'in the last', not_in_last_days: 'not in the last', in_next_days: 'in the next' }
export function conditionText(c: Condition, names: Names): string {
  const field = names.field(c.field), label = field?.label ?? 'A deleted field'
  const email = EMAILS.exec(c.field)
  if (email) return field ? (c.op === 'is_false' ? label.replace(`They ${DID[email[2]][0]}`, `They did not ${DID[email[2]][1]}`) : label) : 'Something about a deleted email'
  const tags = c.field === 'contact.tag_ids'
  const op = tags ? ({ includes_any: 'include', includes_all: 'include all of', includes_none: 'do not include', is_empty: 'are empty', is_not_empty: 'are not empty' } as Record<string, string>)[c.op] ?? OPERATOR_LABELS[c.op] : WORDS[c.op] ?? OPERATOR_LABELS[c.op]
  if (NO_VALUE_OPERATORS.includes(c.op)) return `${label} ${op}`
  if (field?.kind === 'time') { const { start, end } = (c.value ?? {}) as { start?: string; end?: string }; return `${label} ${op} ${clockText(start)} ${c.op === 'between' ? 'and' : 'to'} ${clockText(end)}` }
  if (c.op.endsWith('_days')) return `${label} ${op} ${plural(Number(c.value) || 0, 'day')}`
  const said = [c.value].flat().filter(v => v != null && v !== '').map(v => field?.options?.find(o => o.value === v)?.label ?? (field?.kind === 'date' && typeof v === 'number' ? new Date(v).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : String(v)))
  return `${label} ${op} ${either(said) || '...'}`
}
export const filterText = (group: ConditionGroup | undefined, names: Names) => (group?.conditions ?? []).map((c, i) => (i ? conditionText(c, names).replace(/^[A-Z](?=[a-z ])/, x => x.toLowerCase()) : conditionText(c, names))).join(group?.match === 'any' ? ' or ' : ' and ')

/** "Kim 50%, Lee 30%, Jo 20%", "Kim, Lee and Jo in turn", "8 teammates in turn". */
function shareText(people: 'everyone' | Share[], name: (id: string) => string) {
  if (people === 'everyone') return 'Everybody in the team, in turn'
  const set = people.some(p => p.share !== 1)
  return people.length > 3 ? `${people.length} teammates ${set ? 'by shares' : 'in turn'}` : set ? people.map(p => `${name(p.id)} ${p.share}%`).join(', ') : `${both(people.map(p => name(p.id)))}${people.length > 1 ? ' in turn' : ''}`
}

// ---- Triggers ----

/** What sets it off, as a sentence: "Someone texts you and says price". */
export function triggerText(t: WorkflowTrigger, names: Names): string {
  const c = t.config, said = (ids: unknown, kind: 'tag') => either(((ids as string[]) ?? []).map(id => names.of(kind, id) ?? 'a deleted tag'))
  const channel = c.channel === 'sms' ? 'text' : c.channel === 'email' ? 'email' : null
  const place = () => (any(c.stageId) ? (any(c.pipelineId) ? '' : ` in ${names.of('pipeline', c.pipelineId) ?? 'a deleted pipeline'}`) : ` to ${names.of('stage', c.stageId) ?? 'a deleted stage'}`)
  const calendar = any(c.calendarId) ? '' : ` on ${names.of('calendar', c.calendarId) ?? 'a deleted calendar'}`
  const people = (ids: unknown) => either(((ids as string[]) ?? []).map(id => names.person?.(id) || 'somebody who left')), staff = `${c.whose?.length ? ` with ${people(c.whose)}` : ''}${c.by?.length ? ` by ${people(c.by)}` : ''}`
  switch (t.type) {
    case 'contact_created': return 'A contact is added'
    case 'contact_changed': return c.fields?.length ? `${either(c.fields.map((f: string) => names.field(f)?.label ?? 'A deleted field'))} changes on a contact` : 'Anything about a contact changes'
    case 'tag_added': return `Someone gets ${c.tagIds?.length ? `the tag ${said(c.tagIds, 'tag')}` : 'any tag'}`
    case 'tag_removed': return `Someone loses ${c.tagIds?.length ? `the tag ${said(c.tagIds, 'tag')}` : 'any tag'}`
    case 'dnd_changed': return 'Someone opts out of messages, or back in'
    case 'birthday': return `${Number(c.daysBefore) ? `${plural(Number(c.daysBefore), 'day')} before a birthday` : 'It is someone\'s birthday'}, at ${clockText(c.time)}`
    case 'date_reminder': { const n = Number(c.offsetDays) || 0, field = c.field ? names.field(c.field)?.label ?? 'a deleted field' : 'a date you choose'; return `${n ? `${plural(Math.abs(n), 'day')} ${n < 0 ? 'before' : 'after'} ${field}` : `On the day of ${field}`}, at ${clockText(c.time)}` }
    case 'note_added': return 'A note is added to a contact'
    case 'task_completed': return `A task ${c.whose?.length ? `of ${people(c.whose)} ` : ''}for a contact is done${c.by?.length ? ` by ${people(c.by)}` : ''}`
    case 'assigned_changed': return c.to === 'nobody' ? 'A contact has nobody any more' : c.to === 'somebody' ? `A contact is given to ${people(c.people) || 'somebody'}` : 'A contact is given to somebody, or to nobody'
    case 'teammate_answered': { const words = String(c.contains ?? '').split(',').map(w => w.trim()).filter(Boolean), who = people(c.people); return `${upper(who || 'a teammate')} ${channel ? (who === 'you' ? channel : `${channel}s`) : who === 'you' ? 'answer' : 'answers'} a contact${words.length ? ` and ${who === 'you' ? 'say' : 'says'} ${either(words.map(w => `"${w}"`))}` : ''}` }
    case 'file_added': return 'A file is added to a contact'
    case 'customer_replied': { const words = String(c.contains ?? '').split(',').map(w => w.trim()).filter(Boolean); return `Someone ${channel ? `${channel}s` : 'texts or emails'} you${words.length ? ` and says ${either(words.map(w => `"${w}"`))}` : ''}` }
    case 'call_ended': {
      const status = any(c.status) ? '' : c.status as string
      if (status === 'picked') { const said = either(((c.results as string[]) ?? []).map(id => `"${names.of('call_result', id) ?? 'a removed result'}"`)); return `${c.direction === 'in' ? 'A call to you' : c.direction === 'out' ? 'A call you made' : 'A call'} ends with ${said || 'a result you choose'}` }
      if (status === 'voicemail') return 'Someone leaves a voicemail'
      if (status === 'missed') return 'You miss a call'
      if (status === 'no_answer') return 'They do not pick up your call'
      if (status === 'completed') return c.direction === 'in' ? 'You finish a call they made' : c.direction === 'out' ? 'You finish a call you made' : 'You finish talking on a call'
      return c.direction === 'in' ? 'Any call to you ends' : c.direction === 'out' ? 'Any call you make ends' : 'Any call ends'
    }
    case 'message_failed': return `${channel ? upper(channel === 'email' ? 'an email' : 'a text') : 'A text or email'} could not be delivered`
    case 'opportunity_created': return `An opportunity is added${place()}`
    case 'stage_changed': return `An opportunity moves ${any(c.stageId) ? 'to another stage' : `to ${names.of('stage', c.stageId) ?? 'a deleted stage'}`}${any(c.fromStageId) ? '' : ` from ${names.of('stage', c.fromStageId) ?? 'a deleted stage'}`}${any(c.stageId) && !any(c.pipelineId) ? ` in ${names.of('pipeline', c.pipelineId) ?? 'a deleted pipeline'}` : ''}`
    case 'status_changed': return `An opportunity is ${any(c.status) ? 'won, lost or reopened' : c.status === 'open' ? 'reopened' : c.status}${any(c.pipelineId) ? '' : ` in ${names.of('pipeline', c.pipelineId) ?? 'a deleted pipeline'}`}`
    case 'stale_opportunity': return `An opportunity sits ${any(c.stageId) ? 'in one stage' : `in ${names.of('stage', c.stageId) ?? 'a deleted stage'}`} for ${plural(Number(c.days) || 0, 'day')}`
    case 'form_submitted': {
      const [from, to] = [c.scoreFrom, c.scoreTo].map(n => (n == null || n === '' ? null : Number(n))), score = from !== null && to !== null ? ` and scores ${from} to ${to}` : from !== null ? ` and scores ${from} or more` : to !== null ? ` and scores ${to} or less` : ''
      return `Someone fills in ${any(c.formId) ? 'one of your forms' : `"${names.of('form', c.formId) ?? 'a deleted form'}"`}${any(c.endId) ? '' : ` with the result "${names.of('form_end', c.endId) ?? 'one that was deleted'}"`}${score}`
    }
    case 'appointment_booked': return `An appointment is booked${calendar}${staff}`
    case 'appointment_status': return `${any(c.status) ? 'An appointment\'s status changes' : { confirmed: 'An appointment is confirmed', showed: 'Someone shows up to an appointment', no_show: 'Someone misses an appointment', cancelled: 'An appointment is cancelled' }[c.status as string]}${calendar}${staff}`
    case 'appointment_moved': return `An appointment is moved${calendar}${staff}`
    case 'schedule': return `${scheduleText(c.schedule)}${any(c.smartListId) ? '' : `, for everyone in ${names.of('smart_list', c.smartListId) ?? 'a deleted list'}`}`
    case 'manual': return 'You add someone by hand'
    case 'automation_event': {
      const what = { started: 'gets the first email', opened: 'opens an email', clicked: `clicks a link${c.contains ? ` with "${c.contains}"` : ''}`, replied: 'replies', interested: 'is interested', not_interested: 'is not interested', bounced: 'cannot be reached', unsubscribed: 'unsubscribes', finished: 'got every email and did not reply' }[c.what as string] ?? 'does something'
      return `Someone in ${any(c.workflowId) ? (['opened', 'clicked'].includes(c.what) && !c.lists ? 'any automation without a list' : 'any automation') : (name => (name ? `"${name}"` : 'a deleted automation'))(names.of('workflow', c.workflowId))} ${what}`
    }
    default: return triggerDef(t.type)?.label ?? t.type
  }
}

/** "When a contact is added", for a line of text. A schedule already says when. */
export const whenText = (t: WorkflowTrigger, names: Names) => triggerText(t, names).replace(/^(?!Every |On |\d)(.)(?=[a-z ])/, (_, c: string) => `When ${c.toLowerCase()}`)

// ---- Steps ----

const pick = (step: WorkflowStep, key: string) => stepDef(step.type)?.config.find(f => f.key === key)?.options?.find(o => o.value === step.config[key])?.label
/** One plain line about what a step does. `todo` is set when it cannot do it yet. */
export function stepText(s: WorkflowStep, graph: WorkflowGraph, names: Names): { parts: Part[]; todo?: boolean } {
  const c = s.config
  const say = (text: string) => ({ parts: [{ text }] }), todo = (text: string) => ({ parts: [{ text }], todo: true })
  const quote = (value: unknown, blank: string) => { const text = firstOf(oneLine(value)); return text ? { parts: tagParts(text, graph, names) } : todo(blank) }
  const tags = () => ((c.tagIds as string[]) ?? []).map(id => names.of('tag', id) ?? 'a deleted tag')
  const named = (kind: Parameters<Names['of']>[0], id: unknown, blank: string, before = '') => (id ? say(before + (names.of(kind, id) ?? 'Something that was deleted')) : todo(blank))
  const person = (id: string) => names.person?.(id) || 'somebody who left'
  const whom = (who: Who | undefined): { parts: Part[]; todo?: boolean } => (!who || who.kind === 'assigned' ? say('The assigned person') : who.kind === 'members' ? (who.ids.length ? say(who.ids.length > 3 ? `${who.ids.length} teammates` : upper(both(who.ids.map(person)))) : todo('Choose who')) : who.kind === 'field' ? say(names.field(who.path)?.label ?? 'A deleted field') : say({ deal: 'The person of the opportunity', host: 'The person of the meeting', followers: 'Followers', admins: 'Admins', everyone: 'Everybody in the team' }[who.kind]))
  const give = (to: Give | undefined): { parts: Part[]; todo?: boolean } => (!to ? todo('Choose who gets it') : to.kind === 'nobody' ? say('Nobody any more') : to.kind === 'member' ? (to.id ? say(upper(person(to.id))) : todo('Choose a teammate')) : to.kind === 'field' ? say(to.path === 'call.answered_by' ? 'Whoever took the call' : names.field(to.path)?.label ?? 'A deleted field') : to.people !== 'everyone' && !to.people.length ? todo('Choose who gets it') : say(upper(shareText(to.people, person))))
  switch (s.type) {
    case 'send_sms': return quote(c.body, 'Write the text')
    case 'ai_call': return quote(c.prompt, 'Say what the call is about')
    case 'send_email': {
      if (threadOf(graph, s) !== 'reply') return quote(c.subject || c.html, 'Write the email')
      const said = quote(c.html, 'Same thread, still empty')
      return 'todo' in said ? said : { parts: [{ text: 'Same thread, ' }, ...said.parts] }
    }
    case 'notify_me': {
      const by = ({ email: 'Email', sms: 'SMS' } as Record<string, string>)[c.type], said = quote({ email: c.subject, sms: c.message }[c.type as string] ?? c.title, by ? 'Write the message' : 'Write the alert'), custom = c.type === 'email' ? c.address : c.phone
      if ('todo' in said) return said
      if (!by) return c.to ? whom(c.to) : said
      if (c.custom && !custom) return todo(c.type === 'email' ? 'Add the email address' : 'Add the phone number')
      const to: ReturnType<typeof whom> = c.custom ? say(custom) : c.to ? whom(c.to) : say('You')
      return to.todo ? to : { parts: [{ text: `${by}: ` }, ...to.parts] }
    }
    case 'assign': return give(c.to)
    case 'followers': { const said = whom(c.who); return said.todo ? said : say(`${c.action === 'remove' ? 'Take away' : 'Add'} ${flat(said.parts).replace(/^(The|You|Everybody|Admins|Followers)\b/, x => x.toLowerCase())}`) }
    case 'add_comment': return quote(c.body, 'Write the comment')
    case 'add_note': return quote(c.body, 'Write the note')
    case 'create_task': return quote(c.title, 'Name the task')
    case 'ai_write': case 'ai_decide': case 'ai_research': return quote(c.prompt, { ai_write: 'Say what to write', ai_decide: 'Say what to decide', ai_research: 'Say what to find out' }[s.type])
    case 'ai_extract': return c.fields?.length ? say(`Finds ${both((c.fields as ExtractField[]).map(f => f.label || f.key || 'a detail'))}`) : todo('Choose what to find')
    case 'ai_agent': return named('agent', c.agentId, 'Choose an agent')
    case 'update_conversation': return say(pick(s, 'action') ?? '')
    case 'add_tag': case 'remove_tag': return tags().length ? say(tags().join(', ').replace(/^a deleted tag/, 'A deleted tag')) : todo('Choose a tag')
    case 'update_fields': return c.values?.length ? say((c.values[0].value ? 'Set ' : '') + upper(both((c.values as FieldValue[]).map(v => (v.value === '' || v.value == null ? `clear ${names.field(v.field)?.label ?? 'a field'}` : `${names.field(v.field)?.label ?? 'A deleted field'} to ${names.field(v.field)?.options?.find(o => o.value === v.value)?.label ?? flat(tagParts(String(v.value), graph, names))}`))))) : todo('Choose what to change')
    case 'create_contact': return quote([c.email, c.phone, c.name].filter(Boolean).join(', '), 'Say who to look for')
    case 'set_dnd': return say(`${c.on === false ? 'Allow' : 'Stop'} ${({ all: 'everything', sms: 'texts', email: 'emails', call: 'calls' } as Record<string, string>)[c.channel] ?? 'everything'}`)
    case 'delete_contact': return say('For good, with everything about them')
    case 'create_opportunity': case 'move_opportunity': return c.stageId ? say(`${names.of('pipeline', c.pipelineId) ?? 'A deleted pipeline'}: ${names.of('stage', c.stageId) ?? 'a deleted stage'}`) : todo('Choose a stage')
    case 'opportunity_status': return say(`Mark as ${(pick(s, 'status') ?? 'won').toLowerCase()}`)
    case 'book_appointment': return named('calendar', c.calendarId, 'Choose a calendar', 'Next open time on ')
    case 'appointment_status_set': return say(`Mark as ${(pick(s, 'status') ?? '').toLowerCase()}`)
    case 'wait': {
      if (c.mode === 'time') return say(`Until ${clockText(c.time)}, ${daysText(c.days)}`)
      if (c.mode === 'duration') return say(durationText(c.duration))
      const what = c.mode === 'appointment' ? 'the appointment' : c.field ? names.field(c.field)?.label ?? 'a deleted field' : null
      return what ? say(`Until ${durationText(c.offset)} ${c.direction === 'after' ? 'after' : 'before'} ${what}`) : todo('Choose a date')
    }
    case 'wait_reply': return say(c.from === 'teammate' ? `An answer, or ${durationText(c.timeout)}` : `Up to ${durationText(c.timeout)}`)
    case 'wait_call': return say(`Up to ${durationText(c.timeout)}`)
    case 'wait_until': return c.filters?.conditions?.length ? say(filterText(c.filters, names)) : todo('Say what to wait for')
    case 'if_else': return say('Takes the first path that fits')
    case 'split': return c.turns ? say('One after the other') : say((s.branches ?? []).map(b => `${b.percent ?? 0}%`).join(' / '))
    case 'goal': return c.event === 'tag' ? (tags().length ? say(`When they get the tag ${either(tags())}`) : todo('Choose a tag')) : c.event === 'stage' ? named('stage', c.stageId, 'Choose a stage', 'When an opportunity reaches ') : c.event === 'answered' ? say('When a teammate answers') : say(`When ${(pick(s, 'event') ?? '').replace(/^\w/, x => x.toLowerCase())}`)
    case 'drip': return say(`${plural(Number(c.batch) || 0, 'person', 'people')} every ${durationText(c.every).replace(/^1 /, '')}`)
    case 'go_to': { let to: string | undefined; eachStep(graph.steps, x => { if (x.id === c.stepId) to = x.name || stepDef(x.type)?.label }); return c.stepId ? (to ? say(`Back to "${to}"`.replace('Back to', isBefore(graph, c.stepId, s.id) ? 'Back to' : 'Ahead to')) : todo('That step was deleted')) : todo('Choose a step') }
    case 'add_to_workflow': return named('workflow', c.workflowId, 'Choose an automation')
    case 'remove_from_workflow': return c.scope === 'others' ? say('All others') : c.scope === 'campaigns' ? say('All email campaigns') : named('workflow', c.workflowId, 'Choose an automation')
    case 'end': return say('Nothing below runs')
    case 'set_value': return c.input ? { parts: [{ text: `${pick(s, 'operation')}: ` }, ...tagParts(oneLine(c.input), graph, names)] } : todo('Choose a value')
    case 'update_custom_value': return c.key ? say(names.of('custom_value', c.key) ?? 'Something that was deleted') : todo('Choose a value')
    case 'webhook': return c.url ? quote(`${c.method} ${String(c.url).replace(/^https?:\/\//, '')}`, '') : todo('Add the address')
    default: return say(stepDef(s.type)?.description ?? '')
  }
}
function isBefore(graph: WorkflowGraph, a: string, b: string) {
  let first: string | undefined
  eachStep(graph.steps, s => { if (!first && (s.id === a || s.id === b)) first = s.id })
  return first === a
}
/** What a step is called on its card. `graph` is only looked at for the numbers of the emails. */
export function stepTitle(s: WorkflowStep, graph: WorkflowGraph, names: Names): string {
  if (s.type === 'wait' && !s.name) { const { parts, todo } = stepText(s, graph, names); return todo ? 'Wait' : `Wait ${flat(parts).replace(/^U/, 'u')}` }
  return titleOfStep(s, emailSteps(graph))
}
/** The same by id, for a list of what happened. Undefined once the step was deleted. */
export function titleOf(id: string, graph: WorkflowGraph, names: Names) { let found: WorkflowStep | undefined; eachStep(graph.steps, s => { if (s.id === id) found = s }); return found && stepTitle(found, graph, names) }
/** The title of a card and the line below it. A wait, a question and a yes or no say everything in the title. */
export function cardText(s: WorkflowStep, graph: WorkflowGraph, names: Names): { title: string; parts: Part[]; todo?: boolean } {
  const { parts, todo } = stepText(s, graph, names), title = stepTitle(s, graph, names)
  return { title, parts: !todo && ((s.type === 'wait' && !s.name) || (s.type === 'if_else' && (s.branches?.length ?? 0) < 3) || questionOf(s, emailSteps(graph))) ? [] : parts, todo }
}
export const stepLine = (s: WorkflowStep, graph: WorkflowGraph, names: Names) => flat(stepText(s, graph, names).parts)
