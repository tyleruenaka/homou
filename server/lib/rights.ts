import type { Context } from 'hono'
import { matchedRoutes } from 'hono/route'
import { FIRST_ID, LOOKING_RIGHTS, MEMBER_RIGHTS, MOST_WITHOUT_BULK as MANY, type MemberLite, type Right, type Role } from '../../shared/team.ts'
import { sqlite } from '../db/index.ts'

/**
 * Who may do what. The first line that fits wins, and no line means nobody. It goes by the address as the routes write it, so every new route
 * needs a line here. A * at the end is this address and everything below it, up to a slash. After a slash it is only what is below.
 *
 * open: without signing in. any: everybody in the team, within what they see. own: it is theirs. ours: it is the team's and not one person's, and they
 * are an admin. home: only at the computer itself. owner, admin: that role, and an owner is an admin too. Everything else is a right from shared/team.ts. a|b: one of them is enough.
 * look: it only reads. asks: AI reads for them, which costs money. raw: an upload, its body is not looked into. prove: they type their password again, because an
 * account is connected or disconnected here, or the whole CRM moves or is downloaded.
 */
const LINES = `
* /health open
* /in/* open
GET /google/callback open
GET /google/go open
GET /events/stream any
GET /events any
POST /tokens any prove
* /tokens* any
GET /locks* any
* /locks* write
GET /projects* any
* /projects* setup
GET /segments* any
* /segments* setup
POST /mcp any look
GET /mcp any
* /me* any
GET /team any
* /team* admin
GET /workspaces any
POST /workspaces owner prove
GET /workspaces/leaving owner
POST /workspaces/delete owner prove
POST /assign/check any look
* /assign* any
GET /contacts/:id/followers any
* /contacts/:id/followers* give
GET /speaker any
GET /account any
PATCH /account admin
* /account/* owner
* /backups* owner
GET /hold any
DELETE /hold owner
POST /supabase/connect owner prove
POST /supabase/token owner prove
POST /supabase/disconnect owner prove
* /supabase/* owner
GET /host/copy owner prove
POST /host/use-copy owner raw
POST /host/begin owner prove
POST /host/back owner prove
POST /host/give-up owner prove
POST /host/memory owner prove
* /host/vercel owner prove
* /host* owner
GET /cloud/status any
POST /cloud/connect owner prove
POST /cloud/disconnect owner prove
* /cloud/* owner
GET /setup* any
* /setup* owner
GET /connections any
GET /connections/needs any
* /connections/* owner
GET /google/status any
GET /google/open* any
POST /google/open any
POST /google/app owner prove
* /google/* owner
GET /phone/status any
GET /phone/bluebox any
* /phone/bluebox/calls/:sid calls
GET /phone/from any
GET /phone/recordings/* any
GET /phone/token calls
GET /phone/caller calls
GET /phone/blocked calls
PATCH /phone/lines/:sid own|admin
* /phone/greetings/:who own|admin
* /phone/handover* calls
GET /phone/registration/carriers any
POST /phone/dial calls
POST /phone/line calls
* /phone/calls* calls
POST /phone/list/check calls look
* /phone/list calls
GET /phone/results any
POST /phone/results calls
PATCH /phone/results setup
POST /phone/connect owner prove
POST /phone/disconnect owner prove
POST /phone/bluebox/connect owner prove
POST /phone/bluebox/disconnect owner prove
POST /phone/sync calls
* /phone/* owner
GET /mailboxes any
GET /mailboxes/* any
PATCH /mailboxes/protection admin
PUT /mailboxes/wanted admin
PATCH /mailboxes admin
POST /mailboxes/connect owner prove
PATCH /mailboxes/:id/credentials own|ours prove
DELETE /mailboxes/:id* own|ours prove
* /mailboxes/:id* own|ours
GET /leads/app home
GET /leads/app/sites home
POST /leads/app/open home
GET /leads/app/pages home
POST /leads/app/pages/:id home
* /leads/downloads* home
POST /leads/files leads raw
* /leads/* leads
GET /accounts automations
* /accounts* owner
POST /knowledge/github/connect owner prove
POST /knowledge/github/disconnect owner prove
POST /knowledge/search/connect owner prove
POST /knowledge/search/disconnect owner prove
* /knowledge/github* owner
GET /knowledge* any
* /knowledge* setup
* /widget/consent/* any
* /widget/ai-call-consent/* any
* /widget* setup
GET /sites* any
POST /sites/:id/embed any look
POST /sites/:id/preview any look
POST /sites/scan setup
POST /sites/write setup asks
POST /sites/:id/write setup asks
POST /sites/:id/upload setup raw
POST /sites/:id/import setup raw
* /sites* setup
GET /domains* any
POST /domains/buy owner
* /domains* admin
DELETE /forms/:id/answers/:answerId delete
GET /forms/:id/answers.csv export
GET /forms* any
POST /forms/write setup asks
* /forms* setup
GET /trash delete
POST /trash/back delete
POST /trash/erase admin
POST /contacts/query any look
POST /contacts/many/check any look
POST /companies/many/check any look
POST /opportunities/many/check any look
POST /contacts/pick any look
POST /contacts/message/check bulk look
* /contacts/message* bulk
POST /contacts/import-csv import raw
GET /contacts/export.csv export
POST /contacts/import import
POST /contacts/delete delete
POST /contacts/:id/merge delete
POST /contacts/duplicates/dismiss delete
DELETE /companies/:id delete
DELETE /opportunities/:id delete
POST /conversations/:id/not-a-contact delete
POST /companies/import-csv import raw
GET /companies/export.csv export
POST /companies/query any look
POST /opportunities/query any look
POST /opportunities/counts any look
POST /messages/fill any look
GET /tags any
POST /tags any
* /tags* setup
GET /fields any
* /fields* setup
GET /values any
* /values* setup
GET /pipelines any
GET /stages* any
* /pipelines* setup
GET /templates any
POST /templates any
* /templates/:id own|setup
GET /calendars* any
POST /calendars any
PATCH /calendars/:id own|setup
PATCH /calendars/:id/reminders own|setup
DELETE /calendars/:id own|setup
PATCH /calendars/google/:id own|ours
* /calendars* setup
GET /reports/today any
* /reports/* reports
POST /dashboards/run reports look
* /dashboards* reports
GET /workflows/contact/:contactId any
GET /workflows/source/:recordId any
GET /workflows automations|bulk
POST /workflows/:id/people bulk
POST /workflows/:id/people/update any
POST /workflows/:id/preview automations look
POST /workflows/write automations asks
* /workflows* automations
* /blocklist* automations
GET /ai/status any
POST /ai/connect owner prove
POST /ai/disconnect owner prove
PATCH /ai/settings owner
GET /ai/models any
PATCH /ai/models owner
DELETE /ai/companies/claude/signin owner
POST /ai/companies/:company/refresh owner
* /ai/companies* owner prove
POST /ai/agents/draft automations asks
* /ai/agents* automations
GET /ai/tools automations
POST /ai/workflow-draft automations asks
* /ai/approvals* any
POST /ai/action ai
POST /ai/runs/* ai
* /ai/threads* ai
POST /ai/* ai asks
GET /ai/* ai
* /contacts* any
* /companies* any
* /opportunities* any
* /tasks* any
PATCH /notes/:id own|admin
DELETE /notes/:id own|admin
* /notes* any
POST /files any raw
DELETE /files/:id own|admin
* /files* any
* /conversations* any
PATCH /messages/:id own
DELETE /messages/:id own|admin
* /messages* any
* /appointments* any
PATCH /lists/:id own|setup
DELETE /lists/:id own|setup
POST /lists/order setup
* /lists* any
GET /activities any
GET /search any
* /notifications* any
* /prefs* any`

export type Rule = { method: string; path: string; rights: string[]; mark?: 'look' | 'asks' | 'raw' | 'prove'; fits: RegExp }
/** `:id` stands for whatever the route calls it. */
const pattern = (path: string) => new RegExp(`^${path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/:\w+/g, ':[^/]+').replace(/\/\*$/, '/.+').replace(/\*$/, '(/.*)?')}$`)
export const RULES: Rule[] = LINES.trim().split('\n').map(line => { const [method, path, rights, mark] = line.split(' '); return { method, path, rights: rights.split('|'), mark: mark as Rule['mark'], fits: pattern(path) } })
export const ruleOf = (method: string, path: string): Rule | null => RULES.find(r => (r.method === '*' || r.method === method) && r.fits.test(path)) ?? null

/** The route that will answer. Everything in front of it is there for every method. */
const routeOf = (c: Context) => matchedRoutes(c).find(r => r.method !== 'ALL')
export function ruleFor(c: Context): Rule | null {
  const route = routeOf(c)
  return route?.path.startsWith('/api/') ? ruleOf(route.method, route.path.slice(4)) : null
}

type Person = { id: string; role: Role; status: MemberLite['status']; rights: Partial<Record<Right, boolean>> }
const isAdmin = (who: Pick<Person, 'role'>) => who.role === 'owner' || who.role === 'admin'
const has = (who: Pick<Person, 'rights'>, right: Right) => (who.rights[right] ?? MEMBER_RIGHTS.includes(right)) === true
export const can = (who: Pick<Person, 'role' | 'rights'>, right: Right) => isAdmin(who) || (has(who, right) && (has(who, 'write') || LOOKING_RIGHTS.includes(right)))

const ONLY_THEIRS = `select case json_array_length(team, '$.people') when 1 then json_extract(team, '$.people[0].id') end from calendars where id = ?`
/** Whose it is, for every line that says `own` or `ours`. A calendar for several people is nobody's own, and what was written before there was a team is the first person's. */
const WHOSE: Record<string, string> = {
  '/mailboxes/:id/credentials': 'select member_id from mailboxes where id = ?',
  '/mailboxes/:id*': 'select member_id from mailboxes where id = ?', '/phone/lines/:sid': 'select member_id from numbers where number = ?',
  '/phone/greetings/:who': 'with asked(who) as (select ?) select coalesce((select member_id from numbers, asked where number = who), (select id from members, asked where id = who)) from asked',
  '/templates/:id': 'select member_id from templates where id = ?', '/lists/:id': 'select member_id from smart_lists where id = ?',
  '/notes/:id': `select coalesce(member_id, '${FIRST_ID}') from notes where id = ?`, '/files/:id': `select coalesce(member_id, '${FIRST_ID}') from files where id = ?`,
  // Only a comment is anybody's to change. What went out is not.
  '/messages/:id': `select iif(source = 'me', coalesce(member_id, '${FIRST_ID}'), member_id) from messages where id = ? and channel = 'comment'`,
  '/calendars/google/:id': 'select m.member_id from google_calendars g join mailboxes m on m.id = g.account_id where g.id = ?',
  '/calendars/:id': ONLY_THEIRS, '/calendars/:id/reminders': ONLY_THEIRS,
}
const idIn = (c: Context) => { try { return decodeURIComponent(c.req.path.split('/')[routeOf(c)!.path.split('/').findIndex(p => p.startsWith(':'))]) } catch { return '' } }
/** The id of whom it belongs to. Null: the team. Undefined: there is no such thing. */
function belongsTo(rule: Rule, c: Context): string | null | undefined {
  try { return sqlite.prepare(WHOSE[rule.path]).pluck().get(idIn(c)) as string | null | undefined } catch { return undefined }
}
export const owns = (who: Pick<Person, 'id'>, rule: Rule, c: Context): boolean => belongsTo(rule, c) === who.id

/** Whether this person may use the route at all. What they see of it is decided in db/eyes.ts. */
export const may = (who: Person, rule: Rule, way: 'home' | 'team', c: Context): boolean => who.status === 'active' && rule.rights.some(r =>
  r === 'any' || r === 'open' || (r === 'home' ? way === 'home' : r === 'owner' ? who.role === 'owner' : r === 'admin' ? isAdmin(who) : r === 'own' ? owns(who, rule, c) : r === 'ours' ? isAdmin(who) && belongsTo(rule, c) == null : can(who, r as Right)))

// ---- Finer than a route, because one route does several things ----

/** Every value a body has under this name, however deep. */
export function under(name: string, value: unknown): unknown[] {
  if (Array.isArray(value)) return value.flatMap(v => under(name, v))
  if (!value || typeof value !== 'object') return []
  return Object.entries(value).flatMap(([k, v]) => (k === name ? [v] : under(name, v)))
}
const accountOf = (googleCalendar: string) => googleCalendar.split('/')[0]
/** Whether these Google calendars are their own or the team's. */
const mayUse = (who: Pick<Person, 'id' | 'role'>, calendars: unknown[]) => isAdmin(who) || calendars.filter(c => typeof c === 'string').every(c => { const whose = sqlite.prepare('select member_id from mailboxes where id = ?').pluck().get(accountOf(c)); return whose === null || whose === who.id })
/** Their profile, their bell, what a screen remembers for them, and their chats with AI. What such a chat changes goes by its tools. */
const THEIR_OWN = /^\/(me|prefs|notifications|tokens|ai\/threads|ai\/runs)(\/|$)/
export const TEAM_PREFS = new Map<string, Right | 'owner'>([['file_folders', 'write'], ['automation_folders', 'automations'], ['contact_folders', 'setup'], ['company_folders', 'setup'], ['opportunity_folders', 'setup'], ['setup_dismissed', 'owner']])
/** Whether it changes something of the CRM, and not only of whoever does it: having read a conversation or putting it aside, a picture of themselves, a file they show to AI. */
function changes(method: string, path: string, rule: Rule, c: Context, json: Record<string, any>): boolean {
  if (method === 'GET' || rule.mark === 'look' || rule.mark === 'asks' || THEIR_OWN.test(path)) return false
  if (path === '/files' && ['Ask AI', 'Profile pictures'].includes(c.req.query('folder') ?? '')) return ['contactId', 'companyId', 'opportunityId'].some(k => c.req.query(k))
  return path !== '/conversations/:id' || Object.keys(json).some(k => k !== 'unread' && k !== 'snoozedUntil')
}
/**
 * What this request needs on top of the right to its route, and they do not have. Null: nothing. It looks at the request the way it came in, so a service that forgets
 * to ask opens nothing.
 */
export function lacks(who: Person, rule: Rule, c: Context, body: unknown): Right | 'admin' | 'owner' | 'ours' | null {
  const method = routeOf(c)!.method, path = routeOf(c)!.path.slice(4), has = (name: string) => under(name, body), json = (body ?? {}) as Record<string, any>
  if (!can(who, 'write') && changes(method, path, rule, c, json)) return 'write'
  const choice = path === '/prefs/:key' && TEAM_PREFS.get(c.req.path.split('/').pop()!)
  if (choice && !(choice === 'owner' ? who.role === 'owner' : can(who, choice))) return choice
  // Giving something to anybody but yourself, or to nobody.
  if (has('assignedId').some(id => id !== who.id) && !can(who, 'give')) return 'give'
  // What nobody has, anybody may take. The service looks at who had it.
  if (path === '/assign' && !(json.to?.kind === 'member' && json.to.id === who.id) && !can(who, 'give')) return 'give'
  if (/^\/mailboxes\/:id$/.test(path)) {
    if (method === 'DELETE' && c.req.query('deleteMail') === 'true' && !can(who, 'delete')) return 'delete'
    if (json.main !== undefined && !isAdmin(who)) return 'admin'
    // Their own may become the team's. Nobody gets somebody else's that way.
    if (json.memberId && json.memberId !== who.id && !isAdmin(who)) return 'admin'
  }
  // Who rings on their own number and what callers hear is theirs to say. Whose it is, is not.
  if (path === '/phone/lines/:sid' && !isAdmin(who) && Object.keys(json).some(k => !['greeting', 'toVoicemail', 'ring'].includes(k))) return 'admin'
  if (path.startsWith('/pipelines') && json.people !== undefined && !isAdmin(who)) return 'admin'
  // Several at once are no way around whose each of them is.
  if (path === '/mailboxes' && Array.isArray(json.ids) && !json.ids.every(id => isOwnBox(who, id))) return 'ours'
  if (path.startsWith('/calendars') && !isAdmin(who)) {
    const people = json.team?.people
    // Everybody may have a booking page of their own. Any other type of appointment is part of the setup.
    if (method === 'POST' && path === '/calendars' && !can(who, 'setup') && !(json.team?.mode === 'one' && Array.isArray(people) && people.length === 1)) return 'setup'
    // Its past appointments go with it.
    if (method === 'DELETE' && !can(who, 'setup') && !can(who, 'delete')) return 'delete'
    if (people === 'everyone' || (Array.isArray(people) && people.some(p => p?.id !== who.id))) return 'admin'
    if (!mayUse(who, [json.googleCalendarId, ...(Array.isArray(json.conflictIds) ? json.conflictIds : [])])) return 'admin'
  }
  if (/^\/(contacts\/(tags|type)|(contacts|companies|opportunities)\/many)$/.test(path) && [json.ids, json.changes].some(l => Array.isArray(l) && l.length > MANY) && !can(who, 'bulk')) return 'bulk'
  // What an answer meant is for whoever sees that person to say. Pausing, going on and taking out belong to the automation.
  if (path === '/workflows/:id/people/update' && !can(who, 'automations') && (Object.keys(json).some(k => k !== 'ids' && k !== 'interest') || (Array.isArray(json.ids) && json.ids.length > MANY))) return 'automations'
  // From then on the agent does it without asking, for everybody.
  if (path === '/ai/approvals/:id/approve' && json.always && !can(who, 'automations')) return 'automations'
  if (path === '/google/open' && c.req.query('account') && !isOwnBox(who, c.req.query('account')!)) return 'admin'
  return null
}
/** Signing in again is for whoever it belongs to, and for the team's own ones an admin. */
const isOwnBox = (who: Pick<Person, 'id' | 'role'>, id: string) => { const whose = sqlite.prepare('select member_id from mailboxes where id = ?').pluck().get(id); return whose === who.id || (whose === null && isAdmin(who)) }

const linesOf = (text: string) => text.trim().split('\n').flatMap(line => { const [method, ...paths] = line.split(' '); return paths.map(path => ({ method, fits: pattern(path) })) })
const ONLY_BY_HAND = linesOf(`
GET /phone/token /google/open*
POST /google/open /phone/dial /phone/buy /phone/lines/:sid/give-back /phone/registration/* /domains/buy /supabase/projects/new
PATCH /domains/:id
DELETE /domains/:id
CHANGE /me* /team* /tokens* /workspaces* /host* /backups*`)
const WITHOUT_ASKING = linesOf(`
POST /contacts /contacts/tags /contacts/type /contacts/many /contacts/import
POST /companies /companies/many /companies/import-csv /opportunities /opportunities/many /tasks /tasks/many /notes
PATCH /contacts/:id /companies/:id /opportunities/:id /tasks/:id /notes/:id
POST /projects /segments /segments/:id/status /locks/acquire /locks/renew /locks/release /blocklist
PATCH /projects/:id /segments/:id
POST /workflows /messages /ai/approvals
PATCH /workflows/:id`)
const NOT_ON = `select 1 from workflows w where id = ? and status = 'draft' and not exists (select 1 from workflow_runs r where r.workflow_id = w.id and r.status in ('active', 'waiting'))`
function loosens(json: Record<string, any>, id: string): boolean {
  if (json.dnd === undefined && json.aiMode === undefined) return false
  const was = sqlite.prepare('select dnd, ai_mode from contacts where id = ?').get(id) as { dnd: string; ai_mode: string } | undefined
  return !was || (json.dnd !== undefined && Object.entries(JSON.parse(was.dnd) as Record<string, boolean>).some(([way, off]) => off && !json.dnd?.[way])) || (json.aiMode !== undefined && json.aiMode !== 'off' && was.ai_mode === 'off')
}
const STILL_ASKS: Record<string, (json: Record<string, any>, id: string) => boolean> = {
  '/messages': json => json.channel !== 'comment',
  '/workflows/:id': (_, id) => !sqlite.prepare(NOT_ON).get(id),
  '/contacts/:id': (json, id) => loosens(json, id),
  '/contacts/import': json => ['dnd', 'aiMode', 'texts'].some(name => under(name, json).length > 0),
}
export function tokenLacks(asks: boolean, rule: Rule, c: Context, body: unknown): 'hand' | 'yes' | null {
  const method = routeOf(c)!.method, path = routeOf(c)!.path.slice(4), on = (list: typeof ONLY_BY_HAND) => list.some(l => (l.method === method || (l.method === 'CHANGE' && method !== 'GET')) && l.fits.test(path))
  if (rule.mark === 'prove' || on(ONLY_BY_HAND)) return 'hand'
  if (!asks || method === 'GET' || rule.mark === 'look') return null
  return on(WITHOUT_ASKING) && !STILL_ASKS[path]?.((body ?? {}) as Record<string, any>, idIn(c)) ? null : 'yes'
}

const BY_PROJECT = new Set(`
/activities /ai/agents /ai/agents/:id /ai/agents/:id/report /ai/approvals /ai/approvals/count /ai/runs /ai/screen /appointments
/companies /companies/:id /companies/export.csv /companies/query /contacts /contacts/:id /contacts/cold /contacts/export.csv /contacts/query
/conversations /conversations/:id /conversations/counts /conversations/unread /dashboards/:id/data /dashboards/run /dashboards/work
/files /forms /forms/:id/answers /forms/:id/answers.csv /forms/:id/stats /lists /messages /messages/scheduled /notes
/opportunities /opportunities/:id /opportunities/counts /opportunities/query /phone/calls /phone/list /reports/overview /reports/today /search /tasks
/workflows /workflows/:id /workflows/:id/activity /workflows/:id/counts /workflows/:id/people /workflows/:id/runs /workflows/:id/stats /workflows/email-stats`.trim().split(/\s+/))
export const goesByProject = (method: string, path: string) => BY_PROJECT.has(path) && (method === 'GET' || ruleOf(method, path)?.mark === 'look')
export const showsOneProject = (c: Context) => { const route = routeOf(c); return !!route && goesByProject(route.method, route.path.slice(4)) }

// ---- AI tools ----

/** What somebody needs for each AI tool, by the same words as the routes. `look`: it only reads. A tool that is not here is refused, and a test fails. Ask AI is only ever told about the ones they may use. */
const TOOL_LINES = `
search_knowledge read_knowledge_page search_code read_code share: any look
search_crm find_contacts get_contact read_conversation find_conversations find_companies find_opportunities list_tasks list_appointments free_times list_options get_today list_notes find_files read_file get_activity find_scheduled find_duplicates list_booking_pages get_booking_link open_screen check_setup list_team: any look
get_report list_metrics run_report list_dashboards: reports look
build_dashboard update_dashboard: reports
create_contact update_contact add_tag remove_tag set_do_not_disturb create_company update_company add_note create_task update_task repeat_task create_opportunity update_opportunity book_appointment update_appointment update_conversation add_comment cancel_scheduled change_scheduled change_note change_file save_addresses switch_project notify_owner send_sms send_email save_template save_list: any
set_call_result: calls
assign follow_contact: give
tag_people change_many message_people add_people_to_workflow add_to_workflow: bulk
delete_record merge_contacts bring_back: delete
set_custom_value save_tag save_project save_segment save_knowledge change_website_chat save_pipeline save_field save_calendar set_days_off delete_setup: setup
update_business: admin
list_sites get_site read_site_file get_site_guide site_stats list_forms: any look
scan_website: setup look
create_site write_site_page change_site_file add_site_section change_site_look publish_site take_site_offline build_form change_form put_form_online take_form_offline: setup
get_agents list_workflows get_workflow workflow_stats: automations look
create_agent change_agent run_agent draft_workflow change_workflow write_emails set_workflow_settings switch_workflow remove_from_workflow label_answer never_email: automations`
export const TOOL_RIGHTS: Record<string, Right | 'admin' | 'any'> = Object.fromEntries(TOOL_LINES.trim().split('\n').flatMap(line => { const [names, right] = line.split(': '); return names.split(' ').map(n => [n, right.split(' ')[0] as Right]) }))
/** The ones that only read. For everything else somebody needs the right to change things. */
export const TOOLS_THAT_LOOK = new Set(TOOL_LINES.trim().split('\n').filter(line => line.endsWith(' look')).flatMap(line => line.split(': ')[0].split(' ')))
/** The two tools that delete take many kinds of things. For these it needs the same as the button on the screen. */
const TO_DELETE: Record<string, Right | '/notes/:id' | '/files/:id'> = { tag: 'setup', workflow: 'automations', agent: 'automations', dashboard: 'reports', note: '/notes/:id', file: '/files/:id' }
/** What they lack to use this tool. Null: they may. */
export function toolLacks(who: Person, tool: string, args: unknown): Right | 'admin' | null {
  const right = TOOL_RIGHTS[tool] ?? 'admin'
  if (!TOOLS_THAT_LOOK.has(tool) && !can(who, 'write')) return 'write'
  if (right === 'admin' ? !isAdmin(who) : right !== 'any' && !can(who, right)) return right as Right | 'admin'
  const { type, noteId, id = noteId } = (args ?? {}) as { type?: string; id?: string; noteId?: string }, more = noteId ? '/notes/:id' : tool === 'delete_record' || tool === 'delete_setup' ? TO_DELETE[type ?? ''] : undefined
  if (more === '/notes/:id' || more === '/files/:id') { if (!isAdmin(who) && sqlite.prepare(WHOSE[more]).pluck().get(id) !== who.id) return 'admin' } else if (more && !can(who, more)) return more
  return under('assignedId', args).some(id => id !== who.id) && !can(who, 'give') ? 'give' : null
}
