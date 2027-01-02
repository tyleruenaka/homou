import type { WorkflowDraft } from '../../shared/ai.ts'
import { appointmentFields, companyFields, contactFields, formFields, messageFields, nowFields, OPERATORS, opportunityFields, type FieldDef } from '../../shared/fields.ts'
import { settingsPatchInput } from '../../shared/inputs.ts'
import { isModelChoice, type ModelChoice } from '../../shared/models.ts'
import type { Condition, ConditionGroup, SettingsPatch, WorkflowBranch, WorkflowGraph, WorkflowStep, WorkflowTrigger } from '../../shared/types.ts'
import { branchId, byResult, conditionsOf, eachStep, emailFields, emailSteps, fieldsOf, findProblems, newStep, newTrigger, STEPS, TEAM_FIELDS, stepDef, teamSteps, teamTriggers, threadOf, TRIGGERS, triggerDef, waitForTeammate, wordingsOf, type ConfigField, type KeyValue } from '../../shared/workflows.ts'
import { agents, db } from '../db/index.ts'
import { AppError } from '../lib/errors.ts'
import { formatPhone } from '../lib/phone.ts'
import { myNumbers } from '../providers/index.ts'
import { listAccounts } from '../services/accounts.ts'
import { listResults } from '../services/call-results.ts'
import { listCalendars } from '../services/calendars.ts'
import { listFields, listValues } from '../services/fields.ts'
import { listFiles } from '../services/files.ts'
import { listForms } from '../services/forms.ts'
import { listKnowledge } from '../services/knowledge.ts'
import { listSmartLists } from '../services/lists.ts'
import { FIRST_ID } from '../../shared/team.ts'
import { alone, isHere, team } from '../services/members.ts'
import { listPipelines } from '../services/opportunities.ts'
import { listTags, resolveTag } from '../services/tags.ts'
import { listWorkflows } from '../workflows/index.ts'
import { askText } from './client.ts'
import { COLD, TAGS, wordingId } from './email-write.ts'
import { parseJson } from './models.ts'
import { inline } from './voice.ts'

/** What exists in this account, read once per draft. */
function account() {
  const sources = { customFields: listFields(), tags: listTags(), pipelines: listPipelines(), calendars: listCalendars() }, teammates = team().filter(isHere).map(p => ({ id: p.id, name: p.name }))
  return {
    ...sources, team: teammates, together: !alone(), workflows: listWorkflows(), agents: db.select({ id: agents.id, name: agents.name, description: agents.description }).from(agents).all(), lists: listSmartLists('contact'), numbers: myNumbers().map(n => ({ id: n.number, name: n.label ?? formatPhone(n.number) })), values: listValues(), knowledge: listKnowledge().filter(k => k.enabled && !k.agentIds), files: listFiles(), results: listResults().filter(r => !r.gone), accounts: listAccounts(), forms: listForms(),
    fields: [...contactFields(sources), ...companyFields(sources), ...opportunityFields(sources), ...appointmentFields(sources), ...messageFields, ...formFields, ...nowFields],
  }
}
type Account = ReturnType<typeof account>

// ---- What Claude is told ----

const SHAPES: Partial<Record<ConfigField['input'], string>> = {
  duration: '{"amount": 2, "unit": "minutes|hours|days|weeks"}', tags: '["tag name"]', stage: 'stage id', pipeline: 'pipeline id', calendar: 'calendar id', workflow: 'automation id', agent: 'agent id', phone_numbers: '["phone number id"], only when the owner names one', smart_list: 'list id', step: 'step id',
  people: '["teammate id"]', person: '{"kind": "assigned"} for whoever has the contact, or {"kind": "members", "ids": ["teammate id"]}', who: '{"kind": "assigned|deal|host|followers|admins|everyone"} or {"kind": "members", "ids": ["teammate id"]}. "deal" is whoever has the opportunity, "host" whoever has the appointment',
  notify_to: '{"kind": "assigned|deal|host|followers|admins|everyone"} or {"kind": "members", "ids": ["teammate id"]}. Leave it out when the owner works alone',
  give: '{"kind": "member", "id": "teammate id"} or {"kind": "shared", "people": "everyone" or [{"id": "teammate id", "share": 1}], "skipAway": true} or {"kind": "nobody"} or {"kind": "field", "path": "call.answered_by"} for whoever took the call. Shares are 1 each, or percent that add up to 100', send_as: '{"kind": "usual"} or {"kind": "assigned", "otherwise": "usual|skip"} or {"kind": "member", "id": "teammate id", "otherwise": "usual|skip"}',
  html: 'simple HTML, <p> and <a> only', toggle: 'true|false', number: 'number', time: '"HH:MM"', days: '["mon","tue"]', schedule: '{"every": "hour|day|week|month", "time": "HH:MM", "day": "mon", "dayOfMonth": 1, "weekdaysOnly": false}', conditions: 'a filter group',
  fields: '["contact.city"]', date_field: '"contact.date_of_birth"', field_values: '[{"field": "contact.city", "value": "..."}]', extract_fields: '[{"key": "budget", "label": "Budget", "hint": "...", "kind": "text|number|date|checkbox", "saveTo": "contact.<key> (optional)"}]', key_values: '[{"key": "...", "value": "..."}]', custom_value: 'custom value key', files: 'leave out, only the owner can attach files', wordings: '[{"subject": "...", "html": "..."}], only when a test of several wordings is asked for', call_results: '["call result id"]', form: 'form id', form_end: 'id of one of its results', form_score: 'number, only for a quiz', accounts: '["account name"], only when the owner names a site where they are signed in',
}
const configText = (fields: ConfigField[]) => fields.map(f => `${f.key}${f.required ? ' (required)' : ''}: ${f.options ? f.options.map(o => o.value).join('|') : SHAPES[f.input] ?? 'text'}${f.merge ? ', merge tags allowed' : ''}${f.default !== undefined ? `, default ${JSON.stringify(f.default)}` : ''}${conditionsOf(f).map((w, i) => `${i ? ' and' : ', only when'} ${w.key} is ${w.is === 'some' ? 'not empty' : w.is.filter(Boolean).join(' or ')}`).join('')}${f.help ? `. ${f.help}` : ''}`).join('; ')
/** Only a team hears of what is for one. */
const catalog = (team: boolean) => `TRIGGERS
${[...TRIGGERS.filter(t => !t.hidden), ...teamTriggers(team)].map(t => `- ${t.type}: ${t.description}.${fieldsOf(t, team).length ? ` Config: { ${configText(fieldsOf(t, team))} }` : ''}`).join('\n')}

STEPS
${[...STEPS, ...teamSteps(team)].map(s => `- ${s.type}: ${s.description}.${s.needs?.length ? ` Needs a ${s.needs.join(' and ')}.` : ''}${fieldsOf(s, team).length ? ` Config: { ${configText(fieldsOf(s, team))} }` : ''}${s.outputs?.length ? ` Outputs: ${s.outputs.map(x => `{{steps.<id>.${x.key}}}`).join(', ')}` : ''}${s.branching ? ` Branches: ${{ filters: 'any number, each with "name" and "filters", first match wins, then a last one with id "none" for everyone else', results: 'any number, each with "name" and "results": ["call result id"], then a last one with id "none" for every other result and for nobody called in time. "No answer" waits for the next try unless a branch names it', described: 'any number, each with "name" and "description" telling AI when to pick it, then a last one with id "none"', percent: 'two or more, each with "name" and "percent", adding up to 100', fixed: `exactly ${s.fixedBranches?.map(b => `"${b.id}" (${b.name})`).join(' and ')}` }[s.branching]}.` : ''}`).join('\n')}${team ? `

THE TEAM
- "assign" gives the contact to a teammate or shares contacts out. Several who take turns is {"kind": "shared"}.
- wait_reply with "from": "teammate" in its config waits until a teammate answers them. Its branches are the same two.
- Without a person, a message goes out the usual way and a task goes to whoever has the contact. Name a teammate only when the owner does.` : `

"assign" makes the contact the owner's, whose teammate id is "${FIRST_ID}", or nobody's.`}`

const system = (team: boolean) => `You build automations for this CRM. You turn what the owner asks for into one that runs.

Answer with one JSON object and nothing else:
{"name": "short name", "notes": "", "list": false, "settings": {}, "triggers": [{"type": "...", "config": {}, "filters": <filter group, optional>}], "steps": [{"id": "send_sms_1", "type": "send_sms", "name": "optional label", "config": {}, "branches": [{"id": "...", "name": "...", "steps": []}]}]}

Rules
- Steps run top to bottom. After a branch ends, the run carries on with the step below the branching step. Use "end" to stop inside a branch.
- Step ids are the type, an underscore and a number: ai_write_1. Later steps use their outputs as {{steps.ai_write_1.text}}. An output only exists after its step has run.
- A filter group is {"match": "all|any", "conditions": [{"field": "contact.type", "op": "includes_any", "value": ["lead"]}]}. Use only the fields and operators listed for the account. Tags: field contact.tag_ids with tag names. Use the tags this account has, and a new one only when the owner names it.
- ${TAGS} They work wherever it says merge tags allowed, next to the other fields of the account.
- Do only what was asked, with as few steps as it takes. A wait always comes before a follow-up. Use wait_reply when the next message depends on whether they replied.
- Two ways to begin. Something happens: a trigger, "list": false, and it runs right away for that one person. Or the owner adds a list of people, such as leads from a file or everyone with a tag: no trigger and "list": true. Its emails then go out a few at a time, and it stops for whoever replies. No trigger with "list": false is for people who are added by hand now and then. The steps are the same either way, so a list can also get texts, calls and paths.
- An email after the first one is "thread": "reply" without a subject, so that it stays in the conversation, unless it is about something new. To answer an email that someone wrote to the owner, start with the trigger for it (customer_replied with channel email, or automation_event with replied). Then the first email is "thread": "reply" without a subject too.
- What became of an earlier email can be a condition: emails.<step id>.opened, .clicked, .answered or .sent, with is_true or is_false. Put a wait of a day or more before it, because nobody opens an email right away.
- To call someone, add a task of the type "call". It puts them on the owner's list of calls. Use wait_call after it when the next step depends on how the call went. To start when the owner says how any call went, use call_ended with status "picked" and "results".
- "settings" is for what the owner says about the whole automation, and otherwise stays empty: {"stopOnResponse": true (it ends for whoever replies), "allowReentry": false (each person only once), "window": {"start": "09:00", "end": "18:00", "days": ["mon"]} (hours for texts and emails, without a list. Left out, it is 08:00 to 20:00 every day and messages at night wait for the morning. null means at any hour: when the owner asks for that, and always when messages are timed to an appointment), "sending": {"dailyLimit": 50, "newPerDay": 20, "windows": [{"days": ["mon"], "start": "09:00", "end": "11:00"}], "startDate": "2026-03-04"} (only with a list)}.
- Write the messages yourself, in the owner's voice, short and ready to send. When a message has to answer what someone wrote, use ai_write first and send its text.
- When something the owner has to choose is missing, such as an agent, a link or a price, leave that field out and say so in "notes" in one plain sentence. Leave "notes" blank when nothing is open. It is off until the owner turns it on, so do not say that.

Emails to a list of people
${COLD}

${catalog(team)}`

function accountText(a: Account) {
  const list = (title: string, rows: string[]) => `${title}: ${rows.join('; ') || 'none'}`
  const known = new Map(a.fields.map(f => [f.path, f]))
  return [
    list('Tags', a.tags.map(t => t.name)), list('Pipelines', a.pipelines.map(p => `${p.name} (id ${p.id}), stages ${p.stages.map(s => `${s.name} (id ${s.id})`).join(', ')}`)), list('Calendars', a.calendars.map(c => `${c.name} (id ${c.id})`)),
    list('Automations', a.workflows.map(w => `${w.name} (id ${w.id})`)), list('AI agents', a.agents.map(x => `${x.name} (id ${x.id}): ${x.description ?? ''}`)), list('Contact lists', a.lists.map(l => `${l.name} (id ${l.id})`)), list('Call results', a.results.map(r => `${r.name} (id ${r.id})`)), list('Forms', a.forms.map(f => `${f.name} (${f.kind}, id ${f.id})${f.ends && f.ends.length > 1 ? `, results ${f.ends.map(e => `${e.title} (id ${e.id})`).join(', ')}` : ''}`)), list('Accounts AI research can use', a.accounts.map(x => x.name)), list('Your phone numbers', a.numbers.map(n => `${n.name} (id ${n.id})`)), list('Custom values, used as {{custom_values.<key>}}', a.values.map(v => v.key)), list('Company knowledge. AI steps know what fits by themselves. To point one at a source, put its tag in the prompt. The tags work in no other step', a.knowledge.map(k => `${inline(k.title)} {{knowledge.${k.tagKeys.at(-1)}}}`)), ...(a.together ? [list('Teammates', a.team.map(p => `${p.name} (id ${p.id})`))] : []),
    `Fields: ${[...known.values()].filter(f => !f.path.endsWith('_id') || f.filterOnly).map(f => `${f.path} (${f.kind}${f.options && f.options.length <= 12 && !['contact.tag_ids', 'opportunity.stage_id', 'opportunity.pipeline_id', 'appointment.calendar_id'].includes(f.path) ? `: ${f.options.map(o => o.value).join('|')}` : ''}${f.mergeOnly ? ', merge tag only' : f.filterOnly ? ', filter only' : ''})`).join('; ')}; emails.<step id>.opened, .clicked, .answered, .sent (checkbox, filter only)`,
    `Operators by kind: ${Object.entries(OPERATORS).map(([k, ops]) => `${k}: ${ops.join(', ')}`).join('; ')}. The dates "in_last_days", "not_in_last_days" and "in_next_days" take a number. "between" and "not_between" take {"start": "HH:MM", "end": "HH:MM"}, so after hours is right_now.clock not_between the working hours.`,
  ].join('\n')
}

// ---- Turning the answer into a graph that runs ----

const same = (a: unknown, b: string) => String(a).trim().toLowerCase() === b.toLowerCase()
const TEAM_INPUTS: ConfigField['input'][] = ['give', 'who', 'person', 'send_as', 'people', 'notify_to']
const EMAIL_FIELD = /^emails\.(\w+)\.(opened|clicked|answered|sent)$/
/** Checks everything Claude wrote against the catalog and the account. Names become ids, and whatever does not exist is dropped and listed. `before` is what it was asked to change. */
function build(raw: any, a: Account, before?: WorkflowGraph) {
  const inTeam = a.together, lost: string[] = [], old = new Map<string, WorkflowStep>()
  if (before) eachStep(before.steps, s => { old.set(s.id, s) })
  const pick = (value: unknown, from: { id: string; name: string }[], what: string) => {
    if (value == null || value === '') return undefined
    const found = from.find(x => x.id === value) ?? from.find(x => same(value, x.name))
    if (!found) lost.push(`There is no ${what} called "${value}"`)
    return found?.id
  }
  // A tag the owner asked for by name is made right away, the same as when they type a new one themselves.
  const tagsOf = (value: unknown) => [value].flat().filter(v => typeof v === 'string' && v.trim()).map(v => a.tags.find(t => t.id === v)?.id ?? resolveTag(v as string).id)
  const allStages = a.pipelines.flatMap(p => p.stages)
  const field = (path: unknown): FieldDef | undefined => a.fields.find(f => f.path === path) ?? (EMAIL_FIELD.test(String(path)) ? { path: String(path), label: String(path), kind: 'checkbox', filterOnly: true } : undefined)

  /** Whom something is for. A name becomes the id. Nothing that makes sense: undefined, and the step says itself who is still to choose. */
  function people(input: ConfigField['input'], v: any): unknown {
    const ids = (x: unknown) => [...new Set([x ?? []].flat().flatMap(p => pick((p as any)?.id ?? p, a.team, 'teammate') ?? []))], kind = v?.kind
    if (input === 'people') return ids(v)
    if (kind === 'member' && !ids(v.id).length) return undefined
    if (input === 'send_as') {
      const other = kind === 'assigned' && v.otherwise?.id ? ids(v.otherwise.id)[0] : undefined, otherwise = other ? { id: other } : v.otherwise === 'skip' ? 'skip' : 'usual'
      return kind === 'usual' ? { kind } : kind === 'assigned' ? { kind, otherwise } : kind === 'member' ? { kind, id: ids(v.id)[0], otherwise } : undefined
    }
    if (kind === 'member') return input === 'give' ? { kind, id: ids(v.id)[0] } : { kind: 'members', ids: ids(v.id) }
    if (kind === 'field') return v.path === 'call.answered_by' || field(v.path) ? { kind, path: v.path } : undefined
    if (input === 'give') {
      const share = new Map([v?.people ?? []].flat().map((p: any) => [pick(p?.id ?? p, a.team, 'teammate'), Number(p?.share) || 1]))
      share.delete(undefined)
      return kind === 'nobody' ? { kind } : kind === 'shared' && (v.people === 'everyone' || share.size) ? { kind, people: v.people === 'everyone' ? 'everyone' : [...share].map(([id, share]) => ({ id, share })), skipAway: v.skipAway !== false } : undefined
    }
    return kind === 'members' ? { kind, ids: input === 'person' ? ids(v.ids).slice(0, 1) : ids(v.ids) } : ['assigned', 'deal', 'host', ...(input === 'person' ? [] : ['followers', 'admins', 'everyone'])].includes(kind) ? { kind } : undefined
  }
  function filters(group: any): ConditionGroup | undefined {
    const conditions = (Array.isArray(group?.conditions) ? group.conditions : []).flatMap((c: Condition): Condition[] => {
      const f = field(c?.field)
      if (!f || f.mergeOnly) { lost.push(`"${c?.field}" is not a field you can filter on`); return [] }
      const single = c.op === 'is' || c.op === 'is_not', op = OPERATORS[f.kind].includes(c.op) ? c.op : f.options && single ? (c.op === 'is' ? 'includes_any' : 'includes_none') : null
      if (!op) { lost.push(`${f.path} cannot use "${c.op}". It can use ${OPERATORS[f.kind].join(', ')}`); return [] }
      const value = f.path === 'contact.tag_ids' ? tagsOf(c.value) : f.options && op.startsWith('includes') ? [c.value].flat().flatMap(v => f.options!.find(x => x.value === v || same(v, x.label) || same(v, x.label.split(': ').at(-1)!))?.value ?? []) : c.value
      if (f.kind === 'time' && !['start', 'end'].every(k => /^\d\d:\d\d$/.test((value as any)?.[k]))) { lost.push(`${f.path} needs {"start": "HH:MM", "end": "HH:MM"}`); return [] }
      if (Array.isArray(value) && !value.length) { lost.push(`${f.path} needs one of its own values`); return [] }
      return [{ field: f.path, op, ...(value === undefined ? {} : { value }) }]
    })
    return conditions.length ? { match: group.match === 'any' ? 'any' : 'all', conditions } : undefined
  }
  function config(given: any, fields: ConfigField[], start: Record<string, any>) {
    const out = { ...start }
    for (const f of fields) {
      const v = given?.[f.key]
      if (v === undefined || v === null) continue
      const value = TEAM_INPUTS.includes(f.input) ? people(f.input, v) : f.input === 'tags' ? tagsOf(v) : f.input === 'tag' ? tagsOf(v)[0] : f.input === 'pipeline' ? pick(v, a.pipelines, 'pipeline') : f.input === 'calendar' ? pick(v, a.calendars, 'calendar') : f.input === 'form' ? pick(v, a.forms, 'form') : f.input === 'form_end' ? pick(v, a.forms.flatMap(x => x.ends ?? []).map(e => ({ id: e.id, name: e.title })), 'result') : f.input === 'workflow' ? pick(v, a.workflows, 'workflow')
        : f.input === 'agent' ? pick(v, a.agents, 'agent') : f.input === 'smart_list' ? pick(v, a.lists, 'contact list') : f.input === 'phone_numbers' ? [v].flat().flatMap(x => pick(x, a.numbers, 'phone number') ?? []) : f.input === 'call_results' ? [v].flat().flatMap(x => pick(x, a.results, 'call result') ?? []) : f.input === 'accounts' ? [v].flat().flatMap(x => pick(x, a.accounts, 'account') ?? []) : f.input === 'stage' ? pick(v, a.pipelines.find(p => p.id === given.pipelineId || same(given.pipelineId, p.name))?.stages ?? allStages, 'stage')
          : f.input === 'conditions' ? filters(v) : (f.input === 'select' && !f.options!.some(o => o.value === v)) || (f.input === 'model' && !isModelChoice(v)) ? undefined
            : f.input === 'field_values' ? [v].flat().filter(x => field(x?.field) || (lost.push(`"${x?.field}" is not a field`), false)) : f.input === 'fields' ? [v].flat().filter(x => field(x))
              : f.input === 'date_field' ? (field(v)?.kind === 'date' ? v : undefined) : f.input === 'extract_fields' ? [v].flat().filter(x => x?.key).map(x => ({ ...x, label: x.label || x.key, ...(x.saveTo && !field(x.saveTo) ? { saveTo: undefined } : {}) })) : f.input === 'files' ? [v].flat().filter(x => a.files.some(file => file.id === x)) : f.input === 'wordings' ? [v].flat().filter(x => String(x?.html ?? '').trim()).map(x => ({ id: String(x.id || wordingId()), subject: String(x.subject ?? ''), html: String(x.html) })) : f.input === 'number' || f.input === 'form_score' ? Number(v) : v
      if (value !== undefined) out[f.key] = value
    }
    // A stage belongs to one pipeline, so naming the stage is enough.
    if (out.stageId && fields.some(f => f.input === 'pipeline')) out.pipelineId = a.pipelines.find(p => p.stages.some(s => s.id === out.stageId))?.id
    return out
  }

  const graph: WorkflowGraph = { triggers: [], steps: [] }
  graph.triggers = [raw.triggers ?? []].flat().flatMap((t: any): WorkflowTrigger[] => {
    const def = triggerDef(t?.type)
    if (!def) { lost.push(`There is no trigger "${t?.type}"`); return [] }
    const fresh = newTrigger(def.type), group = filters(t.filters)
    return [{ ...fresh, id: typeof t.id === 'string' && /^t_\w+$/.test(t.id) ? t.id : fresh.id, config: config(t.config, fieldsOf(def, inTeam), fresh.config), ...(group ? { filters: group } : {}) }]
  })
  const renamed = new Map<string, string>(), taken = new Set<string>()
  function steps(list: any, into: WorkflowStep[]) {
    for (const s of [list ?? []].flat()) {
      const def = stepDef(s?.type)
      if (!def) { lost.push(`There is no step "${s?.type}"`); continue }
      const fresh = inTeam && def.type === 'wait_reply' && s.config?.from === 'teammate' ? waitForTeammate(graph) : newStep(graph, def.type, inTeam), fields = fieldsOf(def, inTeam)
      let id = String(s.id ?? '')
      if (!new RegExp(`^${def.type}_\\d+$`).test(id) || taken.has(id)) { id = fresh.id; while (taken.has(id)) id = `${def.type}_${Number(id.split('_').at(-1)) + 1}`; if (s.id) renamed.set(String(s.id), id) }
      taken.add(id)
      const step: WorkflowStep = { id, type: def.type, ...(s.name ? { name: String(s.name) } : {}), ...(s.disabled ? { disabled: true } : {}), config: config(s.config, fields, fresh.config) }
      const was = old.get(id)
      if (was?.type === def.type) {
        // What is not in the catalog, such as the id of the first wording, is not Claude's to change. An email from before there were threads keeps going out the way it did.
        for (const [k, v] of Object.entries(was.config)) if (!fields.some(f => f.key === k)) step.config[k] = v
        // The same for whom it is for: what nobody asked to change stays, also when that was never set.
        for (const { key } of fields) if (s.config?.[key] == null && TEAM_FIELDS[def.type]?.some(f => f.key === key)) { if (key in was.config) step.config[key] = was.config[key]; else delete step.config[key] }
        if (def.type === 'send_email' && !was.config.thread && !s.config?.thread) delete step.config.thread
      }
      if (def.type === 'send_email') {
        // The subject of their own email puts the answer into that conversation. A choice of thread would start a new one.
        if (/^\s*(re:\s*)?\{\{\s*message\.subject/i.test(step.config.subject ?? '')) delete step.config.thread
        // Wording A is known by its text when the others moved up, and no two of them share an id.
        const first = was && wordingsOf(was).find(w => w.html === step.config.html)
        if (first?.id === 'a') delete step.config.wordingId; else if (first) step.config.wordingId = first.id
        const ids = new Set([step.config.wordingId ?? 'a'])
        for (const w of step.config.others ?? []) { if (ids.has(w.id)) w.id = wordingId(); ids.add(w.id) }
        if (!step.config.others?.length) delete step.config.others
      }
      into.push(step)
      if (!def.branching) continue
      const given: any[] = Array.isArray(s.branches) ? s.branches : []
      const branch = (b: any, values: Partial<WorkflowBranch>): WorkflowBranch => { const inner: WorkflowStep[] = []; steps(b?.steps, inner); return { id: typeof b?.id === 'string' && /^b_\w+$/.test(b.id) ? b.id : branchId(), name: String(b?.name || 'Path'), ...values, steps: inner } }
      if (def.branching === 'fixed') step.branches = def.fixedBranches!.map((f, i) => branch(given.find(b => b?.id === f.id || same(b?.name, f.name)) ?? given[i], f))
      else if (def.branching === 'percent') {
        const total = given.reduce((n, b) => n + (Number(b?.percent) || 0), 0)
        let left = 100
        step.branches = given.map((b, i) => { const percent = i === given.length - 1 ? left : total ? Math.round((Number(b?.percent) || 0) / total * 100) : Math.floor(100 / given.length); left -= percent; return branch(b, { percent }) })
      } else {
        const none = given.find(b => b?.id === 'none') ?? (def.branching === 'filters' ? given.find(b => !b?.filters) : undefined)
        // An automation that is changed comes back with its conditions, a new one with the names of the results.
        const byName = (b: any) => byResult([b?.results ?? b?.filters?.conditions?.[0]?.value ?? []].flat().flatMap(x => pick(x, a.results, 'call result') ?? []))
        step.branches = [
          ...given.filter(b => b !== none).map(b => branch(b, def.branching === 'results' ? { filters: byName(b) } : def.branching === 'filters' ? { filters: filters(b?.filters) ?? { match: 'all', conditions: [] } } : { description: String(b?.description ?? '') })),
          branch(none, { id: 'none', name: String(none?.name || (def.branching === 'filters' ? 'Everyone else' : def.branching === 'results' ? 'Not reached' : 'Not sure')) }),
        ]
      }
    }
  }
  steps(raw.steps, graph.steps)
  // Steps that got a new id are still called by their old one in merge tags, conditions and jumps.
  let text = JSON.stringify(graph)
  for (const [from, to] of renamed) text = text.replaceAll(`{{steps.${from}.`, `{{steps.${to}.`).replaceAll(`"emails.${from}.`, `"emails.${to}.`)
  const fixed = JSON.parse(text) as WorkflowGraph
  eachStep(fixed.steps, s => { if (s.type === 'go_to' && renamed.has(s.config.stepId)) s.config.stepId = renamed.get(s.config.stepId) })
  // Nobody can answer an email that never came.
  for (const { step } of emailSteps(fixed)) if (step.config.thread && threadOf(fixed, step) === 'new') step.config.thread = 'new'
  return { graph: fixed, lost }
}
const WAITS = ['wait', 'wait_reply', 'wait_call', 'wait_until', 'drip']
/** Conditions about an email that is not there, or that nobody can have opened yet. `drop` takes the first kind out. */
function emailConditions(graph: WorkflowGraph, drop = false): string[] {
  const out: string[] = [], order: WorkflowStep[] = []
  eachStep(graph.steps, s => { order.push(s) })
  for (const s of order) {
    const known = new Set(emailFields(graph, s.id).map(f => f.path)), from = new Set<string>()
    for (const g of [s.config.filters as ConditionGroup | undefined, ...(s.branches ?? []).map(b => b.filters)]) if (g) g.conditions = g.conditions.filter(c => {
      const email = EMAIL_FIELD.exec(c.field)
      if (!email) return true
      if (!known.has(c.field)) { out.push(`${s.id}: no email with the id ${email[1]} comes before it`); return !drop }
      if (email[2] !== 'sent' && s.type !== 'wait_until') from.add(email[1])
      return true
    })
    for (const id of from) if (!order.slice(order.findIndex(x => x.id === id), order.indexOf(s)).some(x => WAITS.includes(x.type))) out.push(`${s.id}: put a wait between ${id} and this step, or nobody can have done that yet`)
  }
  return out
}
/** What the owner said about all of it, as far as it makes sense. Opens and clicks are counted as soon as a path depends on them, which plain text cannot do. */
function settingsFrom(raw: any, graph: WorkflowGraph, list: boolean, before?: WorkflowGraph): SettingsPatch | undefined {
  const { sending, email: _email, ...own } = settingsPatchInput.safeParse(raw.settings ?? {}).data as SettingsPatch | undefined ?? {}, uses = (g: WorkflowGraph | undefined, what: string) => new RegExp(`"emails\\.\\w+\\.${what}"`).test(JSON.stringify(g ?? ''))
  const opens = uses(graph, 'opened') && !uses(before, 'opened'), clicks = uses(graph, 'clicked') && !uses(before, 'clicked')
  const patch: SettingsPatch = { ...own, ...(list && sending && { sending }), ...((opens || clicks) && { email: { textOnly: 'off', ...(opens && { trackOpens: true }), ...(clicks && { trackClicks: true }) } }) }
  return Object.keys(patch).length ? patch : undefined
}
/** Merge tags that point at a step that is not there would come out blank in a real message. */
function deadTags(graph: WorkflowGraph) {
  const ids = new Set<string>(), used = new Set([...JSON.stringify(graph).matchAll(/\{\{\s*steps\.(\w+)\./g)].map(m => m[1]))
  eachStep(graph.steps, s => { ids.add(s.id) })
  return [...used].filter(id => !ids.has(id)).map(id => `{{steps.${id}...}} is used, but there is no step ${id}`)
}

function eachHeader(graph: WorkflowGraph, change: (h: KeyValue, stepId: string, i: number) => string) {
  eachStep(graph.steps, s => { if (s.type === 'webhook' && Array.isArray(s.config?.headers)) s.config.headers = s.config.headers.map((h: KeyValue, i: number) => ({ ...h, value: change(h, s.id, i) })) })
}
/** Webhook headers hold passwords. Claude sees a numbered stand-in, and the real value goes back to the same step, also when the header was renamed. */
function hideHeaders(graph: WorkflowGraph) {
  const shown = structuredClone(graph), real = new Map<string, string>()
  eachHeader(shown, (h, stepId, i) => { real.set(`${stepId} ${i + 1}`, h.value); return `(kept private ${i + 1})` })
  /** Returns what is left to solve, for a stand-in that turned up in another step. */
  const putBack = (g: WorkflowGraph) => {
    const lost: string[] = []
    eachHeader(g, (h, stepId) => {
      // Now and then Claude writes something around it, like "Bearer (kept private 1)".
      const n = /\(kept private (\d+)\)/.exec(h?.value)?.[1], value = real.get(`${stepId} ${n}`)
      if (n && value === undefined) lost.push(`Only the owner can fill in the header "${h.key}" of ${stepId}`)
      return n ? value ?? '' : h?.value
    })
    return lost
  }
  return { shown, putBack }
}

/** Writes an automation from a sentence, or changes the one it is given. Always comes back as something the builder can open. `list`: the one it changes is for a list of people. */
export async function draftWorkflow({ prompt, graph, list: forList, model }: { prompt: string; graph?: WorkflowGraph; list?: boolean; model?: ModelChoice }): Promise<WorkflowDraft> {
  const a = account(), hidden = graph && hideHeaders(graph)
  const task = `This account has:\n${accountText(a)}\n\n${hidden ? `The automation as it is now${forList ? ', for a list of people' : ''}:\n${JSON.stringify(hidden.shown)}\n\nA value like "(kept private 1)" stands for one you do not get to see. Leave it as it is.\n\nChange it like this, and keep everything else exactly the same, ids included:\n${prompt}` : `Build this automation:\n${prompt}`}`
  const ask = async (text: string) => {
    const reply = await askText({ kind: 'other', title: graph ? 'Change an automation' : 'Write an automation', system: system(a.together), prompt: text, model, knowledge: [prompt] })
    const raw = parseJson(reply.text.slice(reply.text.indexOf('{'), reply.text.lastIndexOf('}') + 1))
    if (!raw || typeof raw !== 'object') return { said: reply.text, raw: null, problems: ['The answer was not one valid JSON object'], graph: null, lost: [] }
    const built = build(raw, a, graph)
    built.lost.push(...hidden?.putBack(built.graph) ?? [], ...settingsPatchInput.safeParse(raw.settings ?? {}).error?.issues.map(i => `settings.${i.path.join('.')}: ${i.message}`) ?? [])
    return { said: reply.text, raw, ...built, problems: [...built.lost, ...deadTags(built.graph), ...emailConditions(built.graph), ...findProblems(built.graph).map(p => `${p.stepId ? `${p.stepId}: ` : ''}${p.message}`)] }
  }
  let best = await ask(task)
  if (best.problems.length) {
    const again = await ask(`${task}\n\nYour first answer was:\n${best.said}\n\nIt had these problems:\n${best.problems.map(p => `- ${p}`).join('\n')}\n\nAnswer again with the whole JSON object, fixed. If a problem can only be solved by the owner, leave that field out and say so in "notes".`)
    if (again.graph && (!best.graph || again.problems.length <= best.problems.length)) best = again
  }
  if (!best.graph?.steps.length) throw new AppError('AI could not turn that into an automation. Try saying it another way.', { status: 502, code: 'ai_failed' })
  emailConditions(best.graph, true)
  const open = findProblems(best.graph).map(p => p.message), list = graph ? !!forList : best.raw.list === true && !!emailSteps(best.graph).length, settings = settingsFrom(best.raw, best.graph, list, graph)
  const notes = String(best.raw.notes ?? '').trim()
  return { name: String(best.raw.name || 'New automation').slice(0, 200), graph: best.graph, list, ...(settings && { settings }), notes: notes || (open.length ? `Still to fill in: ${open.join('. ')}` : '') }
}
