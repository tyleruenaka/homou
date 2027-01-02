import { z } from 'zod'
import { conditionGroup } from '../../shared/inputs.ts'
import { briefs, type Tool } from './registry.ts'

/**
 * What goes along with every question costs time and money each time, also when the question is "hi". So tools are described in as
 * few words as they need, what several of them share is said once in the instructions, and Ask AI starts with the ones most
 * questions need. The rest come along when the question, the chat or the screen is about them, or when Claude asks for them.
 */

// ---- Filters, said once ----

briefs.set(conditionGroup, 'Filters')
export const FILTERS = `Where a tool takes filters, they look like {"match":"all","conditions":[{"field":"contact.city","op":"is","value":"Austin"}]}. match is all or any.
ops: is, is_not, contains, not_contains, starts_with, is_empty, is_not_empty, gt, gte, lt, lte, includes_any, includes_all, includes_none (value is a list), before, after (a day), in_last_days, not_in_last_days, in_next_days (a number), is_true, is_false.
Contact fields: contact.type (lead, customer, cold, other), contact.tag_ids (tag names work, with includes_any, includes_all or includes_none), contact.city, contact.state, contact.source, contact.company_name, contact.job_title, contact.created_at, contact.last_activity_at, contact.last_inbound_at, contact.last_outbound_at, contact.open_opportunities (number), contact.dnd_sms, contact.dnd_email, contact.text_consent (all, info, marketing, none; empty when never asked), contact.ai_call_consent (yes, none), and custom fields as contact.<key> from list_options. Cold leads are people an email campaign writes to who never replied. They are left out unless you filter on the type.`
/** With a team, contacts are somebody's. */
export const WHOSE = 'Contacts also have contact.assigned_id: who in the team has them. It takes ids from list_team, or "me", with includes_any and includes_none. is_empty is nobody.'
export const MINE = 'Contacts also have contact.assigned_id: "me" with includes_any is the owner\'s, is_empty is nobody\'s.'
export const GROUPS = 'Contacts also have contact.project_id and contact.segment_id. Names work, with includes_any and includes_none. is_empty is in none.'
const filtered = new WeakMap<Tool, boolean>()
export const takesFilters = (t: Tool) => { if (!filtered.has(t)) filtered.set(t, JSON.stringify(leanSchema(t.input)).includes('"Filters"')); return filtered.get(t)! }

// ---- Schemas without what only the check afterwards needs ----

type Json = Record<string, any>
/** Lengths, patterns and the like. Every call is checked against the whole schema anyway, and says what was wrong. */
const DROP = ['$schema', 'minLength', 'maxLength', 'minItems', 'maxItems', 'pattern', 'format', 'propertyNames', 'additionalProperties']
function strip(node: any): any {
  if (Array.isArray(node)) return node.map(strip)
  if (!node || typeof node !== 'object') return node
  const out: Json = {}
  for (const [k, v] of Object.entries(node as Json)) if (!DROP.includes(k)) out[k] = k === 'properties' ? Object.fromEntries(Object.entries(v as Json).map(([name, p]) => [name, strip(p)])) : k === 'enum' || k === 'required' ? v : strip(v)
  const [one, none] = out.anyOf ?? []
  if (out.anyOf?.length === 2 && none.type === 'null' && typeof one.type === 'string') { delete out.anyOf; Object.assign(out, one, { type: [one.type, 'null'] }) }
  return out
}
const made = new WeakMap<z.ZodType, Json>()
export function leanSchema(input: z.ZodType): Json {
  if (!made.has(input)) made.set(input, strip(z.toJSONSchema(input, { target: 'draft-7', io: 'input', override: ({ zodSchema, jsonSchema }) => {
    const brief = briefs.get(zodSchema as unknown as z.ZodType)
    if (brief) { const { type } = jsonSchema; for (const k of Object.keys(jsonSchema)) delete (jsonSchema as Json)[k]; Object.assign(jsonSchema, { type, description: brief }) }
  } })))
  return made.get(input)!
}

// ---- Which tools come along ----

/** Most questions need nothing else. */
const CORE = [
  'search_crm', 'find_contacts', 'get_contact', 'find_conversations', 'find_opportunities', 'list_tasks', 'list_appointments', 'get_today', 'list_options', 'search_knowledge', 'open_screen',
  // With a team only.
  'list_team', 'assign', 'follow_contact',
  'create_contact', 'update_contact', 'add_tag', 'add_note', 'create_task', 'update_task', 'create_opportunity', 'update_opportunity', 'send_sms', 'send_email',
]
type Topic = { /** For Claude, so it knows when to ask for them. */ about: string; words: RegExp; paths?: RegExp; tools: string[] }
export const TOPICS: Record<string, Topic> = {
  projects: { about: 'projects and segments: make, change, fill, look at one', words: /\b(projects?|segments?)\b/i, paths: /^\/settings\/(projects|segments)/, tools: ['save_project', 'save_segment', 'switch_project', 'change_many'] },
  numbers: { about: 'exact counts, sums, rates and comparisons of anything', words: /\b(how (many|much|often|long|fast)|numbers?|reports?|stats?|statistics|totals?|sums?|averages?|median|rates?|percent\w*|share of|counts?|compar\w*|versus|vs|trends?|growth|best|worst|most|least|fewest|highest|lowest|biggest|per (day|week|month|quarter|year)|(this|last|past) (week|month|quarter|year)|revenue|forecast|perform\w*|results?)\b|%/i, paths: /^\/reports/, tools: ['list_metrics', 'run_report', 'get_report'] },
  dashboards: { about: 'build and change reporting pages', words: /\b(dashboards?|charts?|graphs?|widgets?|reporting page|report page|funnels?|donut)\b/i, paths: /^\/reports/, tools: ['list_metrics', 'run_report', 'list_dashboards', 'build_dashboard', 'update_dashboard'] },
  calendar: { about: 'open times, booking, moving and cancelling appointments, booking links, calendars, days off', words: /\b(book\w*|appointments?|meetings?|calendars?|free|available|availability|open times?|slots?|reschedul\w*|cancel\w*|demo|calls?|holidays?|days? off|vacation|hours|tomorrow|(mon|tues|wednes|thurs|fri|satur|sun)day)\b/i, paths: /^\/(calendar|settings\/calendars)/, tools: ['check_setup', 'free_times', 'book_appointment', 'update_appointment', 'list_booking_pages', 'get_booking_link', 'save_calendar', 'set_days_off'] },
  inbox: { about: 'older and planned messages, comments, close, star, snooze, unread, do not disturb, never-email list, how a call went', words: /\b((un)?block\w*|blacklist|never.email|unread|(called|call went|picked up|no answer|voicemail|wrong number)|messages?|conversations?|inbox|repl(y|ies|ied)|answers?|said|wrote|told|earlier|older|planned|scheduled?|snooze|star|unstar|close|reopen|comment|do not (contact|disturb|text|email|call)|stop (texting|emailing|calling)|leave .{0,20}alone)\b/i, paths: /^\/conversations/, tools: ['read_conversation', 'update_conversation', 'set_do_not_disturb', 'set_call_result', 'find_scheduled', 'cancel_scheduled', 'change_scheduled', 'never_email', 'add_comment'] },
  companies: { about: 'look up, add and change companies', words: /\b(compan(y|ies)|business(es)?|firms?|accounts?|organi[sz]ations?|agenc(y|ies)|clients?)\b/i, paths: /^\/companies/, tools: ['find_companies', 'create_company', 'update_company', 'change_many'] },
  many: { about: 'change, tag, text or email many at once, contact lists, duplicates, a second email or phone number', words: /\b((second|other|another|extra|additional) (email|phone|number|address)|every (contact|lead|customer|deal|opportunity)|all \d+|everyone|everybody|all (of )?(them|these|those|my|the|people|contacts|leads|customers)|these people|those people|people (in|on|with|from|who)|each of|bulk|mass|blast|lists?|segments?|duplicates?|merge|contacts (with|from|in|who))\b/i, tools: ['change_many', 'tag_people', 'message_people', 'save_list', 'find_duplicates', 'merge_contacts', 'save_addresses', 'add_people_to_workflow'] },
  automations: { about: 'automations and email campaigns: read, write, change, switch on, pause, their settings and numbers, who is in them, what replies mean', words: /\b(automat\w*|workflows?|triggers?|whenever|every time|drip|nurture|campaigns?|cold|outreach|sequences?|mailbox(es)?|follow.?ups?|wordings?|subject lines?|unsubscri\w*|bounce\w*|launch|prospects?|interested)\b|\bwhen (someone|somebody|a|an|people|they)\b/i, paths: /^\/(workflows|leads)/, tools: ['list_workflows', 'get_workflow', 'workflow_stats', 'draft_workflow', 'change_workflow', 'write_emails', 'set_workflow_settings', 'switch_workflow', 'add_to_workflow', 'add_people_to_workflow', 'remove_from_workflow', 'label_answer', 'never_email'] },
  agents: { about: 'read, make, change and start AI agents', words: /\b(agents?|bots?|assistants?|autopilot)\b/i, paths: /^\/(agents|review)/, tools: ['get_agents', 'create_agent', 'change_agent', 'run_agent'] },
  setup: { about: 'what is connected and what is missing, templates, tags, pipelines, fields, custom values, business details', words: /\b(templates?|tags?|untag|pipelines?|stages?|fields?|custom values?|signature|settings?|set up|setup|rename|about (my|our|the) business|website|address|voice|connect\w*|cloudflare|twilio|supabase|online|offline)\b/i, paths: /^\/settings/, tools: ['check_setup', 'save_template', 'save_tag', 'remove_tag', 'save_pipeline', 'save_field', 'set_custom_value', 'update_business'] },
  websites: { about: 'websites, landing pages, forms, surveys and quizzes: build, change, put online, visitors, domains, the website chat, the check for texting approval', words: /\b((website|web) chat|chat (widget|bubble)|web ?(sites?|pages?)|sites?|landing pages?|home ?page|domains?|forms?|surveys?|quiz(zes)?|visitors?|seo|a2p|10dlc)\b/i, paths: /^\/(sites|forms|settings\/widget)/, tools: ['list_sites', 'get_site', 'get_site_guide', 'read_site_file', 'create_site', 'write_site_page', 'change_site_file', 'add_site_section', 'change_site_look', 'site_stats', 'scan_website', 'publish_site', 'take_site_offline', 'list_forms', 'build_form', 'change_form', 'put_form_online', 'take_form_offline', 'change_website_chat'] },
  files: { about: 'files and company knowledge: find, read, change; code', words: /\b(files?|documents?|docs?|pdfs?|contracts?|spreadsheets?|csv|attachments?|proposals?|invoices?|uploads?|knowledge|pages?|code|repo(sitory)?|bugs?|github)\b/i, paths: /^\/(files|settings\/knowledge)/, tools: ['find_files', 'read_file', 'change_file', 'read_knowledge_page', 'save_knowledge', 'search_code', 'read_code'] },
  history: { about: 'what happened and who did it, notes, repeating tasks, notify the owner', words: /\b(happened|activity|history|log|who (did|changed|sent|moved|deleted)|notes?|timeline|repeat\w*|recurring|every (day|week|month|year|monday|tuesday|wednesday|thursday|friday)|weekly|monthly|daily|notify)\b/i, tools: ['get_activity', 'list_notes', 'change_note', 'repeat_task', 'notify_owner'] },
  delete: { about: 'delete anything, bring back what was deleted', words: /\b(bring .{1,40} back|bring back|restor\w*|undelet\w*|delet\w*|remov\w*|get rid of|erase|trash|throw away|clean up)\b/i, tools: ['delete_record', 'delete_setup', 'bring_back', 'remove_tag', 'remove_from_workflow', 'merge_contacts'] },
}
/** Past this many the question was about everything, and Claude can still ask for the rest. */
const MOST_TOPICS = 4
/** What a chat is about: the screen, the latest questions and what was done in it. The newest question counts most. */
export function topicsFor({ said, path, used }: { said: string[]; path?: string; used: string[] }): string[] {
  const score = ([name, t]: [string, Topic]) => said.reduce((n, text, i) => n + (t.words.test(text) ? (i ? 1 : 3) : 0), 0) + (path && t.paths?.test(path) ? 2 : 0) + (used.some(u => t.tools.includes(u) && !CORE.includes(u)) ? 1 : 0) + (name === 'delete' && t.words.test(said[0] ?? '') ? 1 : 0)
  return Object.entries(TOPICS).map(e => ({ name: e[0], n: score(e) })).filter(x => x.n > 0).sort((a, b) => b.n - a.n).slice(0, MOST_TOPICS).map(x => x.name)
}
export const inReach = (topics: string[]) => { const names = new Set([...CORE, ...topics.flatMap(t => TOPICS[t]?.tools ?? [])]); return (t: Pick<Tool, 'name'>) => names.has(t.name) }
/** For a test: every tool has a place, so none can go missing. */
export const placed = () => new Set([...CORE, ...Object.values(TOPICS).flatMap(t => t.tools)])

export const MORE = {
  name: 'more_tools', input: z.object({ topics: z.array(z.enum(Object.keys(TOPICS) as [string])).min(1).max(6) }),
  description: `You can do more than the tools you see. This tells you how, by topic. Look here before you say that something is not possible.\n${Object.entries(TOPICS).map(([name, t]) => `${name}: ${t.about}`).join('\n')}`,
}
export const USE = { name: 'use_tool', input: z.object({ name: z.string().max(60), input: z.record(z.string(), z.unknown()) }), description: 'Runs a tool that more_tools told you about.' }
/** What more_tools answers: how to call each of them. */
export const manual = (tools: readonly Tool[], topics: string[]) => { const names = new Set(topics.flatMap(t => TOPICS[t]?.tools ?? [])); return `Call these with use_tool, as {"name":...,"input":{...}}.\n\n${tools.filter(t => names.has(t.name)).map(t => `${t.name}: ${t.description}\ninput: ${JSON.stringify(leanSchema(t.input))}`).join('\n\n')}` }
