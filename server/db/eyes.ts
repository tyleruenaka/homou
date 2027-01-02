import { NO_PROJECT } from '../../shared/projects.ts'
import type { Eyes } from '../../shared/team.ts'

/** Their contacts. Everything about a contact comes with it. */
const MINE = (e: Eyes) => `select id from main.contacts where assigned_id = '${e.id}'${e.sees === 'open' ? ' or assigned_id is null' : ''} union all select contact_id from main.contact_followers where member_id = '${e.id}'`
const nobodys = (e: Eyes, also = '') => (e.sees === 'open' ? ` or (assigned_id is null${also})` : '')
const FOLLOWED = (e: Eyes) => `select contact_id from main.contact_followers where member_id = '${e.id}'`
const CONTACT = (e: Eyes) => (e.sees === 'open' ? `assigned_id is null or assigned_id = '${e.id}' or id in (${FOLLOWED(e)})` : `id in (${MINE(e)})`)
/** Their own are few, so a list of them is quick. Together with everybody's nobody's that would be most of them, made anew for every table in a question: there each row is looked up instead, and only once the rest of the question fits. */
const theirs = (e: Eyes) => (e.sees === 'open' ? `(exists (select 1 from main.contacts of_them where of_them.id = contact_id and (of_them.assigned_id is null or of_them.assigned_id = '${e.id}')) or contact_id in (${FOLLOWED(e)}))` : `contact_id in (${MINE(e)})`)
/** Hardly any company is assigned, so an unassigned one only counts as nobody's while it has no contacts. Else it goes by them, and by a deal or task that is theirs. */
const COMPANY = (e: Eyes) => `assigned_id = '${e.id}' or id in (select company_id from main.contacts where ${CONTACT(e)}) or id in (select company_id from main.opportunities where assigned_id = '${e.id}') or id in (select company_id from main.tasks where assigned_id = '${e.id}')${nobodys(e, ' and id not in (select company_id from main.contacts where company_id is not null)')}`
/** Pipelines that are only for some of the team (`pipeline_people`, services/opportunities.ts) and not for them. An owner or admin has all of them. */
const SHUT = (e: Eyes) => `select shut.key from main.settings s, json_each(s.value) shut where s.key = 'pipeline_people' and not instr(shut.value, '${e.id}')`
const OPEN_PIPELINE = (e: Eyes) => `pipeline_id not in (${SHUT(e)})`
/** What is about a deal in one of those tells of it, whoever has the contact. */
const OPEN_DEAL = (e: Eyes) => `(opportunity_id is null or opportunity_id not in (select id from main.opportunities where pipeline_id in (${SHUT(e)})))`
const DEAL = (e: Eyes) => `(assigned_id = '${e.id}' or ${theirs(e)}${nobodys(e, ' and contact_id is null')})${e.admin ? '' : ` and ${OPEN_PIPELINE(e)}`}`
const onDeal = (e: Eyes) => `opportunity_id in (select id from main.opportunities where ${DEAL(e)})`
/** A note, a file or a line of the timeline: with its contact, or else with its deal, or else with its company, or their own. One about a deal does not come with the company, or that would tell of a colleague's deal. */
const linked = (e: Eyes) => `${theirs(e)} or (contact_id is null and (member_id = '${e.id}' or ${onDeal(e)} or (opportunity_id is null and company_id in (select id from main.companies where ${COMPANY(e)}))))`
/** A task or a meeting of nobody. One on a colleague's contact or deal is not free to take. */
const free = (e: Eyes) => nobodys(e, ` and contact_id is null and (opportunity_id is null or ${onDeal(e)})`)
/** Personal: also hidden from people who see everything, and from whoever looks at it as them. Rows from before there was a team are the first person's. */
const personal = (e: Eyes) => (e.guest ? '0' : `coalesce(member_id, 'owner') = '${e.id}'`)
const theirsOrShared = (e: Eyes) => (e.guest ? 'member_id is null' : `(member_id is null or member_id = '${e.id}')`)
/** A question to Ask AI, also one that was asked again and so left its chat, and what the CRM asked about a chat: its title, its summary. Those have no thread and no contact. */
const CHAT = "(kind = 'assistant' or (agent_id is null and contact_id is null and kind <> 'workflow'))"
/** What they asked AI themselves. About a contact only as long as they see that one, because an agent goes on after the contact was given away. Their own chat stays whole. */
const asked = (e: Eyes) => `member_id = '${e.id}' and (contact_id is null or kind = 'assistant')`
const limited = (rule: (e: Eyes) => string) => (e: Eyes) => (e.sees === 'all' ? null : rule(e))
/** Counts also for somebody who sees everybody's contacts, only not for admins. */
const and = (rule: (e: Eyes) => string | null, also: (e: Eyes) => string) => (e: Eyes) => { const r = rule(e); return e.admin ? r : r ? `(${r}) and ${also(e)}` : also(e) }
const both = (always: (e: Eyes) => string, rule: (e: Eyes) => string) => (e: Eyes) => `(${always(e)})${e.sees === 'all' ? '' : ` and (${rule(e)})`}`

/** Who sees a row, as a condition on its own columns. `open`: the whole team. `closed`: nobody through a request, only the CRM itself. */
export type Rule = 'open' | 'closed' | ((e: Eyes) => string | null)
export const RULES: Record<string, Rule> = {
  contacts: limited(CONTACT), companies: limited(COMPANY), opportunities: and(limited(DEAL), OPEN_PIPELINE),
  tasks: and(limited(e => `assigned_id = '${e.id}' or member_id = '${e.id}' or ${theirs(e)}${free(e)}`), e => `(assigned_id = '${e.id}' or member_id = '${e.id}' or ${OPEN_DEAL(e)})`),
  appointments: limited(e => `assigned_id = '${e.id}' or member_id = '${e.id}' or ${theirs(e)} or exists (select 1 from json_each(with_ids) where value = '${e.id}')${free(e)}`),
  notes: and(limited(linked), OPEN_DEAL), activities: and(limited(linked), OPEN_DEAL),
  // What the others have read and put aside is theirs alone.
  conversation_marks: e => (e.guest ? '0' : `member_id = '${e.id}'${e.sees === 'all' ? '' : ` and conversation_id in (select id from main.conversations where ${theirs(e)})`}`),
  contact_tags: limited(theirs), contact_followers: limited(theirs), conversations: limited(theirs), messages: limited(theirs), message_facts: limited(theirs),
  // Also a call they picked up or made themselves, to write down how it went. Who it was with stays hidden.
  calls: limited(e => `${theirs(e)} or member_id = '${e.id}'`),
  workflow_people: limited(theirs), workflow_runs: limited(theirs), email_sends: limited(theirs), form_answers: limited(theirs),
  workflow_logs: limited(e => `run_id in (select id from main.workflow_runs where ${theirs(e)})`),
  email_events: limited(e => `message_id in (select message_id from main.email_sends where ${theirs(e)})`),
  // What somebody showed Ask AI is theirs. A file without a record is in the library, which is for the team. A list from a lead platform is not: it is full of people.
  files: and(both(e => `coalesce(folder, '') <> 'Ask AI' or ${personal(e)}`, e => `${linked(e)} or (contact_id is null and company_id is null and opportunity_id is null and message_id is null and coalesce(folder, '') not in ('Lead exports', 'Form answers'))`), OPEN_DEAL),
  ai_threads: personal, notifications: personal, ai_runs: both(e => `not ${CHAT} or ${personal(e)}`, e => `${theirs(e)} or (${asked(e)})`),
  approvals: both(e => `run_id is null or run_id not in (select id from main.ai_runs where ${CHAT} and not (${personal(e)}))`, e => `${theirs(e)} or asked_id = '${e.id}' or run_id in (select id from main.ai_runs where ${asked(e)})`),
  smart_lists: theirsOrShared, dashboards: theirsOrShared, templates: theirsOrShared,
  // Shown as "Busy" when the calendar is somebody else's, see look().
  google_events: 'open',
  settings: 'open', projects: 'open', segments: 'open', tags: 'open', custom_fields: 'open', custom_values: 'open', pipelines: e => (e.admin ? null : `id not in (${SHUT(e)})`), stages: e => (e.admin ? null : OPEN_PIPELINE(e)), calendars: 'open', google_calendars: 'open', workflows: 'open', workflow_versions: 'open',
  agents: 'open', knowledge: 'open', knowledge_chunks: 'open', mailboxes: 'open', blocklist: 'open', contact_locks: 'open', members: 'open', numbers: 'open', turns: 'open',
  sites: 'open', site_pages: 'open', site_files: 'open', site_versions: 'open', domains: 'open', forms: 'open',
  member_logins: 'closed', sessions: 'closed', api_tokens: 'closed', links: 'closed', sign_in_steps: 'closed', sign_in_tries: 'closed', audit: 'closed', assign_log: 'closed',
  // What was deleted: what they deleted themselves, and all of it for owners and admins. The door goes by this too, so nobody brings back or erases what is not theirs to.
  trash: e => (e.admin ? null : `coalesce(member_id, 'owner') = '${e.id}'`), silenced: 'closed',
  forgotten: 'closed', waiting_events: 'closed', sync_log: 'closed', sync_state: 'closed', sync_conflicts: 'closed', sync_files: 'closed',
}
const rule = (table: string, e: Eyes) => { const r = RULES[table]; return r === 'open' ? null : r === 'closed' ? '0' : r(e) }

const belongs = (p: string, on = '') => (p === NO_PROJECT ? `(${on}project_id is null or ${on}project_id not in (select id from main.projects where deleted_at is null))` : `${on}project_id = '${p}'`)
const personIn = (p: string) => `exists (select 1 from main.contacts of_it where of_it.id = contact_id and ${belongs(p, 'of_it.')})`
const ofPerson = (p: string) => `contact_id is null or ${personIn(p)}`
const dealIn = (p: string) => `(contact_id is null and ${belongs(p)}) or ${personIn(p)}`
const HERE = 'id not in (select id from main.trash)'
const companyIn = (p: string) => `id in (select company_id from main.contacts where ${belongs(p)} and ${HERE}) or (${belongs(p)}${p === NO_PROJECT ? ` and id not in (select company_id from main.contacts where company_id is not null and ${HERE})` : ''})`
const ofAnything = (p: string) => `${personIn(p)} or (contact_id is null and case when opportunity_id is not null then opportunity_id in (select id from main.opportunities where ${dealIn(p)}) when company_id is not null then company_id in (select id from main.companies where ${companyIn(p)}) else 1 end)`
const ofRun = (p: string) => `${personIn(p)} or (contact_id is null and (opportunity_id is null or opportunity_id in (select id from main.opportunities where ${dealIn(p)})))`
export const IN_PROJECT: Record<string, null | ((project: string) => string)> = {
  contacts: p => belongs(p), companies: companyIn, opportunities: dealIn,
  ...Object.fromEntries(['contact_tags', 'contact_followers', 'conversations', 'messages', 'message_facts', 'calls', 'appointments', 'workflow_people', 'email_sends', 'form_answers', 'ai_runs', 'approvals'].map(t => [t, ofPerson])),
  ...Object.fromEntries(['tasks', 'notes', 'activities', 'files'].map(t => [t, ofAnything])),
  workflow_runs: ofRun, workflow_logs: p => `run_id in (select id from main.workflow_runs where ${ofRun(p)})`, email_events: p => `message_id in (select message_id from main.email_sends where ${ofPerson(p)})`,
  ...Object.fromEntries(['conversation_marks', 'notifications', 'ai_threads', 'settings', 'projects', 'segments', 'tags', 'custom_fields', 'custom_values', 'pipelines', 'stages', 'calendars', 'google_calendars', 'google_events', 'workflows', 'workflow_versions', 'agents', 'knowledge', 'knowledge_chunks', 'mailboxes', 'blocklist', 'contact_locks',
    'members', 'numbers', 'turns', 'smart_lists', 'dashboards', 'templates', 'sites', 'site_pages', 'site_files', 'site_versions', 'domains', 'forms', 'member_logins', 'sessions', 'api_tokens', 'links', 'sign_in_steps', 'sign_in_tries', 'audit', 'assign_log', 'trash', 'silenced', 'forgotten', 'waiting_events', 'sync_log', 'sync_state', 'sync_conflicts', 'sync_files'].map(t => [t, null])),
}

// ---- What is deleted ----

const kept = (column: string) => `(${column} is null or ${column} not in (select id from main.trash))`
/** What a row belongs to by way of another one that has a contact. */
const throughContact = (from: string, on: string) => `not exists (select 1 from main.${from} x join main.trash d on d.id = x.contact_id where x.id = ${on})`
const dealKept = (column: string) => `(${column} is null or (${column} not in (select id from main.trash) and ${throughContact('opportunities', column)}))`
/** Goes with its contact, or else with its company, or else with its deal. With more than one of them it stays with what is left. */
const about = (t: string) => `${kept(`${t}.contact_id`)} and (${t}.contact_id is not null or (${kept(`${t}.company_id`)} and (${t}.company_id is not null or ${dealKept(`${t}.opportunity_id`)})))`
/** Automations that are about a deal, by what started them. */
export const ABOUT_DEALS = ['opportunity_created', 'stage_changed', 'status_changed', 'stale_opportunity']
/** Whom or which deal a line in the bell leads to. */
export const LEADS_TO = `case when link like '/contacts/%' then substr(link, 11, 36) when link like '/conversations/%' then (select contact_id from main.conversations where id = substr(link, 16, 36)) when link like '/calendar?appointment=%' then (select contact_id from main.appointments where id = substr(link, 23, 36))
  when link like '/tasks?open=%' then (select contact_id from main.tasks where id = substr(link, 13, 36)) when link like '/opportunities?deal=%' then (select d.id from main.opportunities x join main.trash d on d.id in (x.id, x.contact_id) where x.id = substr(link, 21, 36))
  when link like '/forms/%&answer=%' then (select contact_id from main.form_answers where id = substr(link, instr(link, '&answer=') + 8)) end`
/**
 * What is deleted stays in its table for 30 days and has a row in `trash` (services/trash.ts). Until it is brought back nobody sees it or what belongs
 * to it, the CRM itself included. This says for every table what a row goes with, the way the database would delete it. null: it stays.
 */
export const STAYS: Record<string, string | null> = {
  contacts: 'contacts.id not in (select id from main.trash)', companies: 'companies.id not in (select id from main.trash)', opportunities: `opportunities.id not in (select id from main.trash) and ${kept('opportunities.contact_id')}`,
  ...Object.fromEntries(['contact_tags', 'contact_followers', 'conversations', 'messages', 'message_facts', 'calls', 'appointments', 'workflow_people', 'ai_runs', 'form_answers'].map(t => [t, kept(`${t}.contact_id`)])),
  tasks: about('tasks'), notes: about('notes'), files: `${about('files')} and (files.message_id is null or ${throughContact('messages', 'files.message_id')})`,
  // The history of a deal is only shown with it.
  activities: `${about('activities')} and ${dealKept('activities.opportunity_id')}`,
  workflow_runs: `${kept('workflow_runs.contact_id')} and (${dealKept('workflow_runs.opportunity_id')} or json_extract(workflow_runs."trigger", '$.type') not in (${ABOUT_DEALS.map(t => `'${t}'`)}))`,
  workflow_logs: throughContact('workflow_runs', 'workflow_logs.run_id'), conversation_marks: throughContact('conversations', 'conversation_marks.conversation_id'),
  // What an automation about a deal asks is only known by that automation.
  approvals: `${kept('approvals.contact_id')} and (approvals.run_id is null or ${throughContact('ai_runs', 'approvals.run_id')}) and approvals.id not in (select coalesce(json_extract(x.vars, '$.state.approvalId'), '') from main.trash d join main.workflow_runs x on x.opportunity_id = d.opportunity_id where json_extract(x."trigger", '$.type') in (${ABOUT_DEALS.map(t => `'${t}'`)}))`,
  notifications: `(link is null or coalesce(${LEADS_TO}, '') not in (select id from main.trash))`,
  // What went out stays counted, so reports about it are still true. Who it went to is looked up in contacts, and not found there.
  email_sends: null, email_events: null,
  ...Object.fromEntries(['settings', 'projects', 'segments', 'tags', 'custom_fields', 'custom_values', 'pipelines', 'stages', 'calendars', 'google_calendars', 'google_events', 'workflows', 'workflow_versions', 'agents', 'ai_threads', 'knowledge', 'knowledge_chunks', 'mailboxes', 'blocklist', 'contact_locks',
    'members', 'numbers', 'turns', 'smart_lists', 'dashboards', 'templates', 'sites', 'site_pages', 'site_files', 'site_versions', 'domains', 'forms', 'member_logins', 'sessions', 'api_tokens', 'links', 'sign_in_steps', 'sign_in_tries', 'audit', 'assign_log', 'trash', 'silenced', 'forgotten', 'waiting_events', 'sync_log', 'sync_state', 'sync_conflicts', 'sync_files'].map(t => [t, null])),
}

/** No title, link or guests of an event in a colleague's calendar. Also for people who see everything. */
const EVENTS = (e: Eyes) => {
  const own = `exists (select 1 from main.google_calendars g join main.mailboxes m on m.id = g.account_id where g.id = coalesce(google_events.calendar_id, 'main/primary') and ${e.guest ? 'm.member_id is null' : `coalesce(m.member_id, '${e.id}') = '${e.id}'`})`
  return `select rowid, id, iif(${own}, title, 'Busy') title, start_at, end_at, all_day, busy, iif(${own}, link, null) link, iif(${own}, attendees, '[]') attendees, calendar_id from main.google_events`
}
const NAMES = new RegExp(`\\b(all_)?(${Object.keys(RULES).join('|')})\\b`, 'gi'), made = new Map<string, string>()
const checked = (e: Pick<Eyes, 'id'>) => { if (!/^[\w-]{1,64}$/.test(e.id)) throw new Error('Not the id of a person') }

/** Remarks in front of a question. With them in the way it would not look like one. */
const REMARKS = /^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)+/
/**
 * The same question, with the names of the tables meaning only what is there for this person. Anything that changes something stays as it is. No eyes: the CRM
 * itself, which sees everything but what is deleted. That is only there with `deleted`, or in a question that says all_messages instead of messages.
 */
export function look(sql: string, e: Eyes | null, deleted = false, project: string | null = null): string {
  const text = sql.replace(REMARKS, '')
  if (!/^(select|with)\b/i.test(text)) return sql
  if (e) checked(e)
  if (project) checked({ id: project })
  const key = `${project ?? ''} ${e ? `${e.id} ${e.sees} ${!!e.guest} ${!!e.admin}` : ''} ${deleted} ${sql}`, known = made.get(key)
  if (known) return known
  const parts = new Map<string, string>(), whole = new Set<string>()
  for (const name of new Set(text.match(NAMES)?.map(t => t.toLowerCase()))) {
    const all = name.startsWith('all_'), t = all ? name.slice(4) : name, temp = t === 'message_facts'
    if (e && t === 'google_events') { parts.set(name, EVENTS(e)); continue }
    const only = [e && rule(t, e), project && IN_PROJECT[t]?.(project), !all && !deleted && STAYS[t]].filter(Boolean)
    if (only.length) parts.set(name, `select ${temp ? '*' : 'rowid, *'} from ${temp ? 'temp' : 'main'}.${t} where ${only.map(o => `(${o})`).join(' and ')}`)
    else if (all) whole.add(name)
  }
  // Only a real table has an index to name.
  const plain = !parts.size && !whole.size ? text : text.replace(/\b(\w+)(\s+\w+)?\s+indexed by \w+/gi, (said, first: string, second = '') => ([second.trim() || first, first].some(name => parts.has(name.toLowerCase())) ? first + second : said)).replace(NAMES, name => (whole.has(name.toLowerCase()) ? `${/_facts$/i.test(name) ? 'temp' : 'main'}.${name.slice(4)}` : name))
  const only = [...parts].map(([name, rows]) => `"${name}" as not materialized (${rows})`).join(', ')
  const out = !only ? plain : /^with\b/i.test(plain) ? plain.replace(/^with(\s+recursive\b)?/i, start => `${start} ${only}, `) : `with ${only} ${plain}`
  if (made.size > 2000) made.clear()
  made.set(key, out)
  return out
}

const NO_ID = ['contact_tags', 'contact_followers', 'conversation_marks', 'email_sends', 'message_facts']
/** Tables with an id of their own whose rows can go along with something deleted. */
export const GOES_ALONG = Object.keys(STAYS).filter(t => STAYS[t] && !NO_ID.includes(t))
/** Where an id can stand for a row. A chat is known by the thread its questions share: most have no row in ai_threads. A deleted one keeps its id behind a word and the time until Undo is over (ai/chat.ts). */
const KEYED: [table: string, column: string][] = [...Object.keys(RULES).filter(t => typeof RULES[t] === 'function' && !NO_ID.includes(t)).map((t): [string, string] => [t, 'id']), ['ai_runs', "iif(thread_id like 'deleted:%', substr(thread_id, 23), thread_id)"]]
/** Every id in a request or an answer, whatever it is called. An address like /contacts/<id>?tab=files counts, and so does a list like a,b,c. A sentence does not. */
export function idsIn(value: unknown): string[] {
  const out = new Set<string>()
  JSON.stringify(value, (key, v) => {
    if (/^[\w-]{1,64}$/.test(key) && key.length > 20) out.add(key)
    if (typeof v === 'string' && v.length < 4000 && /^\s*([\w-]+\s*(,\s*[\w-]+\s*)*$|https?:\/\/|\/)/.test(v)) for (const part of v.split(/[^\w-]+/)) if (part.length <= 64 && part) out.add(part)
    return v
  })
  return [...out]
}
/** The first of these that exists and that this person does not see. Null: nothing wrong. `ask` is the database without filters. */
export const hidden = (ids: string[], e: Eyes, ask: Ask) => { checked(e); return outside(ids, t => rule(t, e), ask) }
export const elsewhere = (ids: string[], project: string, ask: Ask) => { checked({ id: project }); return outside(ids, t => IN_PROJECT[t]?.(project) ?? null, ask) }
type Ask = (sql: string, list: string) => unknown
function outside(ids: string[], ruleOf: (table: string) => string | null, ask: Ask): string | null {
  if (!ids.length) return null
  const list = JSON.stringify(ids)
  for (const [t, col] of KEYED) { const only = ruleOf(t); if (only !== null && ask(`select 1 from main.${t} where ${col} in (select value from json_each(?)) and not coalesce((${only}), 0) limit 1`, list)) return t }
  return null
}
