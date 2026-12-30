import fs from 'node:fs'
import path from 'node:path'
import { app } from '../server/app.ts'
import { RULES } from '../server/db/eyes.ts'
import { hiddenFrom, sqlite } from '../server/db/index.ts'
import { FILES_DIR } from '../server/lib/paths.ts'
import { setSecret, setSetting } from '../server/lib/settings.ts'
import { eyesOf, memberOf } from '../server/services/members.ts'
import { newSession } from '../server/services/sign-in.ts'
import { DEFAULT_FORM_SETTINGS } from '../shared/forms.ts'
import { START } from '../shared/form-kit/templates.ts'
import { DEFAULT_THEME } from '../shared/site-kit/theme.ts'
import { DEFAULT_PAGE_SETTINGS, DEFAULT_SITE_SETTINGS } from '../shared/sites.ts'
import { FIRST_ID, RIGHTS, type Eyes, type Sees } from '../shared/team.ts'

/**
 * A team with everything there can be in it: the owner, Ada who is an admin, and two teammates, Kim and Sam. Kim, Sam and nobody each have a full set of records, and
 * a word that stands in all of theirs and nowhere else. Whatever Kim gets to see, Sam's word may not be in it (tests/net.test.ts).
 */
type Row = Record<string, unknown>
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
export const ADA = uuid(1), KIM = uuid(2), SAM = uuid(3)
export type Owner = 'kim' | 'sam' | 'nobody'
/** Written the way it would be in a name, a subject and an address. */
export const WORD: Record<Owner, string> = { kim: 'Kimmarker', sam: 'Sammarker', nobody: 'Freemarker' }
const WHO: Record<Owner, string | null> = { kim: KIM, sam: SAM, nobody: null }
const PHONE: Record<Owner, string> = { kim: '+14155550110', sam: '+14155550120', nobody: '+14155550130' }
export const NOW = Date.now(), HOUR = 3_600_000, DAY = 86_400_000
/** Where it is the middle of the day right now, so they may be called whenever the tests run. */
export const NOON = `Etc/GMT${((n: number) => (n < 0 ? n : `+${n}`))(new Date(NOW).getUTCHours() - 12)}`

const columns = new Map<string, { name: string; type: string; notnull: number; dflt_value: string | null }[]>()
const columnsOf = (t: string) => columns.get(t) ?? columns.set(t, sqlite.pragma(`table_info(${t})`) as { name: string; type: string; notnull: number; dflt_value: string | null }[]).get(t)!
/** Straight into the table, so nothing starts because of it. What a row must have and nobody asked for is filled in. */
export function put(t: string, row: Row): string {
  const must = columnsOf(t).filter(c => c.notnull && c.dflt_value === null && !(c.name in row)).map(c => [c.name, /int|real/i.test(c.type) ? NOW : ''])
  const full = { ...Object.fromEntries(must), ...row }, names = Object.keys(full)
  sqlite.prepare(`insert into ${t} (${names.map(n => `"${n}"`)}) values (${names.map(n => `@${n}`)})`).run(Object.fromEntries(Object.entries(full).map(([k, v]) => [k, typeof v === 'boolean' ? Number(v) : v && typeof v === 'object' ? JSON.stringify(v) : v])))
  return String(full.id ?? '')
}

/** What everybody has together. */
export const SHARED = { pipeline: uuid(100), stage: uuid(101), later: uuid(102), calendar: uuid(103), workflow: uuid(104), version: uuid(105), agent: uuid(106), tag: uuid(107), otherTag: uuid(111), field: uuid(108), value: uuid(109), knowledge: uuid(110), site: uuid(112), home: uuid(113), page: uuid(114), siteFile: uuid(115), siteVersion: uuid(116), domain: uuid(117), form: uuid(118), box: 'main', step: 'email', wait: 'wait' }
/** The ids of one full set, by what they are. */
export type Set = Record<'contact' | 'company' | 'deal' | 'task' | 'loose' | 'meeting' | 'conversation' | 'text' | 'email' | 'planned' | 'call' | 'note' | 'file' | 'export' | 'shown' | 'run' | 'person' | 'thread' | 'chat' | 'brief' | 'agentRun' | 'question' | 'notice' | 'list' | 'dashboard' | 'template' | 'box' | 'googleCalendar' | 'answer' | 'deleted' | 'member', string>
export const SETS = {} as Record<Owner, Set>

const GRAPH = { triggers: [], steps: [{ id: 'email', type: 'send_email', config: { thread: 'new', subject: 'Hello {{contact.first_name}}', html: '<p>Hello {{contact.name}}</p>', wordingId: 'a' } }, { id: 'wait', type: 'wait', config: { mode: 'duration', duration: { amount: 1, unit: 'days' } } }] }

const answered = (id: string, word: string, contact: string | null) => put('form_answers', { id, form_id: SHARED.form, contact_id: contact, answers: [{ field: 'name', label: 'Your name', type: 'name', value: `${word} Person` }, { field: 'message', label: 'How can we help?', type: 'longtext', value: `${word} needs a roof` }], score: 7, result: `${word} result`, visit: { page: `https://example.com/${word}`, source: `${word} ad`, seconds: 40 }, created_at: NOW - HOUR })

function fillFor(who: Owner, at: number): Set {
  const word = WORD[who], member = WHO[who], mail = `${word.toLowerCase()}@example.com`, meets = { kim: 2, sam: 8, nobody: 12 }[who] * HOUR, id = (n: number) => uuid(at + n)
  const s: Set = {
    contact: id(1), company: id(2), deal: id(3), task: id(4), loose: id(5), meeting: id(6), conversation: id(7), text: id(8), email: id(9), planned: id(10), call: id(11), note: id(12), file: id(13), export: id(14), shown: id(15), run: id(16), person: id(17),
    thread: id(18), chat: id(19), brief: id(20), agentRun: id(21), question: id(22), notice: id(23), list: id(24), dashboard: id(25), template: id(26), box: who === 'nobody' ? 'main' : id(27), googleCalendar: `${who === 'nobody' ? 'main' : id(27)}/primary`, answer: id(29), deleted: id(28), member: member ?? FIRST_ID,
  }
  // Theirs alone, also for whoever sees everything.
  const secret = `${word}private`
  const about = { contact_id: s.contact }, c = { ...about, conversation_id: s.conversation }
  put('companies', { id: s.company, name: `${word} Works`, website: `https://${word.toLowerCase()}.example.com`, assigned_id: member })
  put('contacts', { id: s.contact, first_name: word, last_name: 'Person', email: mail, phone: PHONE[who], company_id: s.company, assigned_id: member, source: `${word} source`, custom: { budget: `${word} budget` }, brief: { text: `${word} brief`, createdAt: NOW }, date_of_birth: '1990-01-01', timezone: NOON, last_activity_at: NOW })
  put('contact_tags', { contact_id: s.contact, tag_id: SHARED.tag })
  put('opportunities', { id: s.deal, name: `${word} deal`, contact_id: s.contact, pipeline_id: SHARED.pipeline, stage_id: SHARED.stage, value_cents: 12_300, assigned_id: member, source: `${word} source`, created_at: NOW - 20 * DAY, stage_changed_at: NOW - 20 * DAY })
  put('opportunities', { id: id(30), name: `${word} lost deal`, contact_id: s.contact, pipeline_id: SHARED.pipeline, stage_id: SHARED.stage, status: 'lost', lost_reason: `${word} reason`, closed_at: NOW - HOUR, assigned_id: member })
  put('tasks', { id: s.task, title: `${word} call them`, description: `${word} words`, type: 'call', contact_id: s.contact, assigned_id: member, member_id: member, due_at: NOW - HOUR })
  put('tasks', { id: s.loose, title: `${word} loose task`, assigned_id: member, member_id: member, due_at: NOW + HOUR })
  put('tasks', { id: id(31), title: `${word} done task`, contact_id: s.contact, assigned_id: member, member_id: member, completed_at: NOW - HOUR })
  put('appointments', { id: s.meeting, calendar_id: SHARED.calendar, contact_id: s.contact, title: `${word} meeting`, notes: `${word} notes`, start_at: NOW + meets, end_at: NOW + meets + HOUR, assigned_id: member, member_id: member, manage_token: `${word}-token` })
  put('conversations', { id: s.conversation, ...about, unread: 1, last_message_at: NOW - HOUR, last_inbound_at: NOW - HOUR, last_preview: `${word} preview`, last_channel: 'sms', last_direction: 'in' })
  put('messages', { id: s.text, ...c, channel: 'sms', direction: 'in', status: 'received', body: `${word} wants a price`, from_address: PHONE[who], to_address: '+14155550100', provider: 'practice', source: 'contact', created_at: NOW - HOUR })
  put('messages', { id: s.email, ...c, channel: 'email', direction: 'out', status: 'sent', subject: `${word} subject`, body: `${word} email`, html: `<p>${word} email</p>`, to_address: mail, provider: 'practice', member_id: member, thread_id: `${word}-thread`, workflow_id: SHARED.workflow, step_id: SHARED.step, run_id: s.run, created_at: NOW - 2 * HOUR })
  put('messages', { id: s.planned, ...c, channel: 'sms', direction: 'out', status: 'scheduled', body: `${word} planned`, to_address: PHONE[who], provider: 'practice', member_id: member, scheduled_at: NOW + DAY })
  put('messages', { id: id(32), ...c, channel: 'call', direction: 'in', status: 'received', body: `${word} call`, member_id: member, created_at: NOW - 3 * HOUR })
  put('calls', { id: s.call, message_id: id(32), ...about, direction: 'in', status: 'missed', from_number: PHONE[who], to_number: '+14155550100', notes: `${word} call notes`, summary: `${word} summary`, transcript: `[0:00] Them: ${word} said`, member_id: member, recording_file_id: s.file, started_at: NOW - 3 * HOUR })
  put('email_sends', { message_id: s.email, token: `${word}-pixel`, ...about, workflow_id: SHARED.workflow, step_id: SHARED.step, variant_id: 'a', run_id: s.run, sent_at: NOW - 2 * HOUR, opened_at: NOW - HOUR, member_id: member })
  put('email_events', { id: id(33), message_id: s.email, type: 'click', at: NOW - HOUR, url: `https://example.com/${word}` })
  put('notes', { id: s.note, ...about, body: `${word} note`, member_id: member })
  put('activities', { id: id(34), type: 'note_created', title: `${word} activity`, ...about, member_id: member, meta: { preview: `${word} preview` } })
  for (const [key, folder, links] of [['file', null, about], ['export', 'Lead exports', {}], ['shown', 'Ask AI', {}]] as const) {
    put('files', { id: s[key], name: `${key === 'shown' ? secret : word} ${key}.csv`, mime: 'text/csv', size: 60, path: s[key], folder, member_id: member, ...links })
  }
  put('workflow_runs', { id: s.run, workflow_id: SHARED.workflow, version_id: SHARED.version, ...about, opportunity_id: s.deal, status: 'waiting', step_id: SHARED.wait, resume_at: NOW + DAY, trigger: { type: 'manual' }, vars: { said: word } })
  put('workflow_people', { id: s.person, workflow_id: SHARED.workflow, ...about, run_id: s.run, source: `${word} list`, member_id: member, started_at: NOW - DAY, first_email_at: NOW - 2 * HOUR, last_email_at: NOW - 2 * HOUR, last_answer_at: NOW - HOUR, first_answer_at: NOW - HOUR, interest: 'interested', interest_at: NOW - HOUR })
  put('workflow_logs', { id: id(35), run_id: s.run, workflow_id: SHARED.workflow, step_id: SHARED.step, type: 'send_email', name: 'Send email', status: 'done', detail: `${word} got it` })
  if (member) put('ai_threads', { id: s.thread, title: `${secret} chat`, member_id: member })
  put('ai_runs', { id: s.chat, kind: 'assistant', thread_id: s.thread, title: `${secret} question`, status: 'done', prompt: `${secret} asked`, output: `${secret} answered`, member_id: member, cost_usd: 1, value_usd: 1, finished_at: NOW })
  put('ai_runs', { id: s.brief, kind: 'brief', ...about, title: `${word} brief`, status: 'done', prompt: `${word} brief prompt`, output: `${word} brief answer`, member_id: member, cost_usd: 1, finished_at: NOW })
  put('ai_runs', { id: s.agentRun, kind: 'agent', agent_id: SHARED.agent, ...about, title: `${word} agent run`, status: 'needs_approval', prompt: `${word} agent prompt`, output: `${word} agent answer`, member_id: member, cost_usd: 1 })
  put('approvals', { id: s.question, run_id: s.agentRun, agent_id: SHARED.agent, ...about, tool: 'send_sms', args: { contactId: s.contact, body: `${word} draft` }, title: `Text ${word}`, asked_id: member })
  put('notifications', { id: s.notice, title: `${secret} notice`, body: `${secret} news`, link: `/contacts/${s.contact}`, member_id: member })
  put('smart_lists', { id: s.list, name: `${secret} list`, filters: { match: 'all', conditions: [{ field: 'contact.first_name', op: 'is', value: word }] }, member_id: member })
  put('dashboards', { id: s.dashboard, name: `${secret} numbers`, widgets: [], member_id: member })
  put('templates', { id: s.template, name: `${secret} template`, channel: 'sms', body: `${secret} words`, member_id: member })
  if (member) { put('mailboxes', { id: s.box, email: `${who}@example.com`, name: who, member_id: member }); put('google_calendars', { id: s.googleCalendar, account_id: s.box, calendar_id: 'primary', name: `${who}@example.com`, on: true }) }
  answered(s.answer, word, s.contact)
  put('google_events', { id: `${s.googleCalendar}/event`, title: who === 'nobody' ? 'Team day' : `${secret} doctor`, link: `https://example.com/${secret}`, attendees: [mail], start_at: NOW + 5 * HOUR, end_at: NOW + 6 * HOUR, calendar_id: s.googleCalendar })
  // Somebody they deleted, and who can still come back.
  put('contacts', { id: s.deleted, first_name: `${word}deleted`, email: `gone.${mail}`, assigned_id: member })
  put('trash', { id: s.deleted, contact_id: s.deleted, member_id: member ?? FIRST_ID, deleted_at: NOW - HOUR })
  return s
}

/** What is in the files. Taking a change back in the database does not bring back one that was deleted. */
export function putFiles() {
  for (const who of Object.keys(SETS) as Owner[]) for (const key of ['file', 'export', 'shown'] as const) {
    const at = path.join(FILES_DIR, SETS[who][key])
    if (!fs.existsSync(at)) fs.writeFileSync(at, `First name,Email\n${WORD[who]},${WORD[who].toLowerCase()}@example.com\n`)
  }
}

/** Signed in, as the browser would be. */
const tokens = new Map<string, string>()
export function signIn(memberId: string) {
  const { token, row } = newSession(memberId, { device: 'A test', ip: '127.0.0.1' })
  put('sessions', { id: row.id, member_id: memberId, seen_at: row.seenAt, ends_at: row.endsAt, proved_at: row.provedAt, created_at: row.createdAt })
  tokens.set(memberId, token)
  return token
}
/** Six digits for everybody, which signing in takes once the CRM has an address on the internet. */
export const withDigits = () => sqlite.exec(`insert into member_logins (member_id, totp, recovery) select id, 'set', '[]' from members where true on conflict (member_id) do update set totp = 'set'`)
/** Every right there is, for whoever is only held back by what they see. */
export const ALL = Object.fromEntries(Object.keys(RIGHTS).map(r => [r, true]))
/** `sees`: how much Kim sees. */
export function makeTeam(sees: Sees = 'own') {
  sqlite.transaction(() => {
    put('members', { id: FIRST_ID, role: 'owner', status: 'active', short: '0' })
    put('members', { id: ADA, name: 'Ada Admin', email: 'ada@example.com', role: 'admin', status: 'active', short: 'ada111', created_at: 1 })
    put('members', { id: KIM, name: 'Kim Lee', email: 'kim@example.com', phone: '+14155550111', role: 'member', sees, rights: ALL, status: 'active', short: 'kim222', created_at: 2 })
    put('members', { id: SAM, name: 'Sam Rivera', email: 'sam@example.com', phone: '+14155550121', role: 'member', sees: 'own', rights: ALL, status: 'active', short: 'sam333', created_at: 3 })
    put('mailboxes', { id: 'main', email: 'info@example.com', name: 'Acme' }); put('google_calendars', { id: 'main/primary', account_id: 'main', calendar_id: 'primary', name: 'info@example.com', primary: true, on: true })
    put('settings', { key: 'account', value: { businessName: 'Acme', ownerName: 'Olive Owner', ownerEmail: 'olive@example.com', ownerPhone: '+14155550101', timezone: 'America/Los_Angeles' } })
    // Without a phone nothing could be sent or called, and half of the routes would only say so.
    setSetting('practice_mode', true)
    put('pipelines', { id: SHARED.pipeline, name: 'Sales' }); put('stages', { id: SHARED.stage, pipeline_id: SHARED.pipeline, name: 'New' }); put('stages', { id: SHARED.later, pipeline_id: SHARED.pipeline, name: 'Later', position: 1 })
    put('calendars', { id: SHARED.calendar, name: 'Demo', slug: 'demo', availability: Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map(d => [d, [{ start: '00:00', end: '24:00' }]])) })
    put('tags', { id: SHARED.tag, name: 'warm' }); put('tags', { id: SHARED.otherTag, name: 'cold' }); put('custom_fields', { id: SHARED.field, object: 'contact', key: 'budget', name: 'Budget' }); put('custom_values', { id: SHARED.value, name: 'Offer', key: 'offer', value: 'Ten percent' })
    put('knowledge', { id: SHARED.knowledge, title: 'Prices', body: 'From 100 a month' })
    put('workflows', { id: SHARED.workflow, name: 'Follow up', status: 'published', draft: GRAPH, settings: { allowReentry: false, stopOnResponse: true }, version_id: SHARED.version, launched_at: NOW - DAY })
    put('workflow_versions', { id: SHARED.version, workflow_id: SHARED.workflow, version: 1, graph: GRAPH, settings: {} })
    put('agents', { id: SHARED.agent, name: 'Helper', instructions: 'Help', trigger: { type: 'manual' }, enabled: true })
    const settings = DEFAULT_SITE_SETTINGS, page = { path: '/about', name: 'About', html: `<section data-section="text" data-look="plain" class="section-space"><div class="wrap"><h1 data-slot="title">About us</h1><div data-homou="form" data-id="${SHARED.form}"></div></div></section>`, settings: DEFAULT_PAGE_SETTINGS }, home = { ...page, path: '/', name: 'Home' }, look = { theme: DEFAULT_THEME, header: '<header data-part="header"><nav data-homou="menu"></nav></header>', footer: '<footer data-part="footer"></footer>', settings }
    put('sites', { id: SHARED.site, name: 'Acme online', ...look })
    put('site_pages', { id: SHARED.home, site_id: SHARED.site, ...home }); put('site_pages', { id: SHARED.page, site_id: SHARED.site, ...page, position: 1 }); put('site_files', { id: SHARED.siteFile, site_id: SHARED.site, path: '/styles.css', mime: 'text/css', text: 'h1 { color: red }', size: 17 })
    put('site_versions', { id: SHARED.siteVersion, site_id: SHARED.site, why: 'hand', name: 'Before', content: { ...look, pages: [{ id: SHARED.home, ...home, position: 0 }], files: [] } }); put('domains', { id: SHARED.domain, host: 'acme.example.com', site_id: SHARED.site })
    put('forms', { id: SHARED.form, name: 'Quote', kind: 'form', content: START.form, live: { at: NOW - DAY, content: START.form }, settings: DEFAULT_FORM_SETTINGS })
    SETS.kim = fillFor('kim', 1000); SETS.sam = fillFor('sam', 2000); SETS.nobody = fillFor('nobody', 3000)
    answered(uuid(119), WORD.sam, null); put('files', { id: uuid(120), name: `${WORD.sam} roof.jpg`, mime: 'image/jpeg', size: 60, path: uuid(120), folder: 'Form answers' })
    putFiles()
    // Settings hold a few things about people too.
    put('settings', { key: 'phone_transcripts', value: Object.fromEntries(Object.values(SETS).map(s => [s.call, { callId: s.call, at: NOW, parts: [{ recording: 'RE1', seconds: 9, us: 2 }], failed: 'It failed' }])) })
    put('settings', { key: 'task_repeats', value: { [SETS.sam.task]: { every: 'week', n: 1 } } })
    put('settings', { key: `pref_home_brief:${SAM}`, value: { text: `${WORD.sam}private brief of the day` } }); put('settings', { key: `pref_home_brief:${KIM}`, value: { text: `${WORD.kim} brief of the day` } })
    for (const box of ['main', SETS.kim.box, SETS.sam.box]) setSecret(box === 'main' ? 'google_tokens' : `google_tokens:${box}`, { refreshToken: 'example', accessToken: 'example', expiresAt: NOW + DAY })
    put('settings', { key: `google_left:${SETS.sam.box}`, value: [{ mailbox: SETS.sam.box, gmailId: 'g1', threadId: 't1', from: 'stranger@example.com', name: 'A stranger', subject: `${WORD.sam} left out`, at: NOW, why: 'unknown' }] })
    for (const id of [FIRST_ID, ADA, KIM, SAM]) signIn(id)
  })()
}
export const changeKim = (patch: Row) => { for (const [k, v] of Object.entries(patch)) sqlite.prepare(`update members set ${k} = ? where id = ?`).run(typeof v === 'object' ? JSON.stringify(v) : v, KIM) }

/** A request at the door for the team. `as`: whose sign-in, or nobody's. */
export async function ask(as: string | null, method: string, address: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  const token = as && tokens.get(as), raw = body instanceof Uint8Array
  return app.request(`http://localhost:4749/api${address}`, {
    method, headers: { host: 'localhost:4749', ...(method !== 'GET' && { 'x-crm': '1', 'content-type': raw ? 'application/octet-stream' : 'application/json' }), ...(token && { cookie: `crm=${token}` }), ...headers },
    body: body === undefined ? undefined : raw ? body as BodyInit : typeof body === 'string' ? body : JSON.stringify(body),
  }, { door: 'team' })
}
export const kimsEyes = (): Eyes => eyesOf(memberOf(KIM)!)
/** The table of something in this list that Kim does not see. */
export const hiddenFromKim = (ids: string[]) => hiddenFrom(ids, kimsEyes())

/** Not about anybody, or changes by itself. */
const PASSING = ['sessions', 'sync_log', 'sync_state', 'message_facts']
type Shot = Map<string, string>
/** Everything in the database, row by row. `hidden`: only what Kim does not see. */
export function snapshot(hidden = false): Shot {
  const out: Shot = new Map(), eyes = kimsEyes()
  for (const [t, rule] of Object.entries(RULES)) {
    if (PASSING.includes(t) || (hidden && typeof rule !== 'function')) continue
    const only = hidden && typeof rule === 'function' ? rule(eyes) : null
    if (hidden && only === null) continue
    for (const { rowid, ...row } of sqlite.prepare(`select rowid, * from main.${t}${only ? ` where not coalesce((${only}), 0)` : ''}`).all() as Row[]) out.set(`${t} ${row.id ?? row.key ?? rowid}`, JSON.stringify(row))
  }
  return out
}
/** What of the first is different in the second. With `also`, rows that are new count too. */
export function changedRows(before: Shot, after: Shot, also = false): string[] {
  return [...[...before].filter(([k, row]) => after.get(k) !== row).map(([k]) => k), ...(also ? [...after.keys()].filter(k => !before.has(k)) : [])]
}
