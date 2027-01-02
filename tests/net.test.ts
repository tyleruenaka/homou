import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { strToU8, zipSync } from 'fflate'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { TOOLS } from '../server/ai/all-tools.ts'
import { saveAiSettings, spentThisMonth, useFakeModel } from '../server/ai/client.ts'
import { resumeForApproval } from '../server/ai/loop.ts'
import type { ModelRequest } from '../server/ai/models.ts'
import { useAs } from '../server/ai/use-as.ts'
import { app } from '../server/app.ts'
import { idsIn, RULES } from '../server/db/eyes.ts'
import { sqlite } from '../server/db/index.ts'
import { asCrm, eventsSettled, runAs } from '../server/lib/bus.ts'
import { ruleOf, TOOL_RIGHTS, TOOLS_THAT_LOOK } from '../server/lib/rights.ts'
import { takeForm } from '../server/services/forms.ts'
import { HOLDS } from '../server/services/leave.ts'
import { eyesOf, memberOf } from '../server/services/members.ts'
import { catalogInfo } from '../server/services/metrics.ts'
import { START } from '../shared/form-kit/templates.ts'
import { FIRST_ID, type Eyes, type Sees } from '../shared/team.ts'
import { ADA, ALL, ask, changedRows, changeKim, DAY, hiddenFromKim, HOUR, KIM, kimsEyes, makeTeam, NOW, put, putFiles, SAM, SETS, SHARED, snapshot, WORD, type Set as Records, signIn } from './team-world.ts'

/**
 * The net under the rights of a team. It walks through every route and every AI tool there is as Kim, who may do everything and only sees some of it. A new route or tool
 * is in it by itself. What is still open is on the lists below, each with the letter of who closes it, and the test fails as soon as one is closed and still listed. The
 * lists may only get shorter. The letters are in docs/api.md.
 */
type Gap = [letter: string, why: string]

/** Routes that answer Kim with something of Sam's. */
const LEAKS: Record<string, Gap> = {}
/** Changes of Kim's own things that change something she does not see. */
const REACHES: Record<string, Gap> = {
}
/** The same, and it is meant to be like that: what belongs to everybody goes for everybody. */
const MEANT: Record<string, string> = {
  'DELETE /ai/agents/:id': 'What an agent did and asked goes with it', 'DELETE /tags/:id': 'A tag that is deleted is off everybody', 'POST /tags/:id/merge': 'The same, and they get the other one', 'DELETE /workflows/:id': 'Everybody in an automation is out of it when it is deleted',
}
/** Tells on purpose that there is somebody and whose contact it is, without a name and an id: "A contact of Sam's" is calling. The words of it are in tests/team-c.test.ts. */
const SAYS_WHOSE = ['/phone/caller?']
/** Taking a list away as a file stands in the log of the team, and nothing else is written down by it. */
const LOGS: Record<string, RegExp> = { 'POST /contacts/pick': /^audit \S+$/, 'GET /forms/:id/answers.csv': /^audit \S+$/ }
/** A look that writes something down. */
const WRITES: Record<string, Gap> = {}
/** Tools that tell Kim something of Sam's. */
const TOOL_LEAKS: Record<string, Gap> = {}
/** Agreed on in docs/api.md, and still being made. They answer 501. */
const COMING: Record<string, Gap> = {}

/**
 * What says no to Kim here also with everything of her own, so the net does not see what it would tell or change. Each needs something this team does not have. A new route or
 * tool that is not really asked fails the test: give it something in QUERIES, LOOKS, BODIES or ARGS, and only if that is not possible a line here.
 */
const NOT_REACHED: Record<string, string> = {
  'POST /google/open': 'needs a Google app, tried in team-d.test.ts', 'POST /me/push/test': 'Needs a phone that is signed in, see tests/push.test.ts',
  'GET /phone/token': 'Needs Twilio', 'PUT /phone/greetings/:who': 'Needs Twilio, see tests/handover.test.ts', 'DELETE /phone/greetings/:who': 'The same', 'POST /phone/handover': 'Needs a call that goes on, see tests/handover.test.ts', 'POST /phone/handover/talk': 'The same', 'POST /phone/handover/now': 'The same', 'POST /phone/handover/back': 'The same', 'DELETE /phone/bluebox/calls/:sid': 'Needs a call of hers that waits in Bluebox, see tests/bluebox-calling.test.ts', 'PATCH /phone/lines/:sid': 'Needs Twilio and a number of her own, see tests/team-c.test.ts', 'GET /knowledge/:id/page': 'Needs a website that was read', 'GET /leads/sites/check': 'Looks on the internet', 'GET /leads/frame/:id': 'Needs a lead platform',
  'POST /contacts/message/going/:id': 'Needs a send that is under way, see below', 'POST /contacts/:id/merge': 'Needs a second person of hers', 'DELETE /pipelines/:id': 'It is the only one', 'DELETE /calendars/:id': 'It is the only one',
  'POST /conversations/left-out/person': 'Needs an email in her mailbox', 'POST /conversations/:id/not-a-contact': 'Needs somebody who wrote and is not a contact yet', 'DELETE /conversations/:id/not-a-contact': 'The same', 'POST /messages/:id/retry': 'None of hers failed', 'PATCH /messages/:id': 'Only for a comment, see tests/team-fix.test.ts', 'DELETE /messages/:id': 'The same',
  'POST /workflows/runs/:runId/retry': 'None of hers failed', 'POST /workflows/:id/test-email': 'Needs Google', 'POST /workflows/:id/test-notification': 'Needs Google or Twilio, see tests/internal-notification.test.ts', 'POST /mailboxes/:id/inbox-check': 'Needs Google', 'PATCH /mailboxes/:id/credentials': 'Needs a Resend or SMTP mailbox, see tests/email-providers.test.ts', 'POST /ai/threads/:id/restore': 'Only right after it was deleted', 'POST /widget/check': 'Looks on the internet',
  'GET /sites/fonts/:file': 'Fetches the font from the internet', 'GET /sites/:id/stats': 'Needs the public page', 'POST /sites/scan': 'Looks on the internet', 'POST /sites/:id/publish': 'Needs the public page, see tests/site-online.test.ts', 'GET /domains/search': 'Needs the public page', 'POST /forms/:id/publish': 'The same, see tests/forms.test.ts', site_stats: 'Needs the public page',
  'DELETE /tokens/:id': 'Needs a token owned by Kim, see tests/token-limits.test.ts', 'GET /mcp': 'Needs a token, see tests/token-limits.test.ts', 'POST /mcp': 'The same', 'POST /locks/renew': 'Needs an active lock held by Kim, see tests/agentic-api.test.ts',
  read_knowledge_page: 'Needs a website that was read', read_code: 'Needs GitHub', share: 'An agent needs something to share', get_booking_link: 'Needs the public page',
}

const routes = [...new Set(app.routes.filter(r => r.method !== 'ALL' && r.path.startsWith('/api/') && !r.path.startsWith('/api/inside/')).map(r => `${r.method} ${r.path.slice(4)}`))]
const sams = new RegExp(WORD.sam, 'i')

// ---- What goes into an address ----

/** Which record stands for the parameter of a route. The first one that fits. Without a line it is something everybody has together. */
const PARAMS: [RegExp, (s: Records) => string][] = [
  [/^\/contacts\/:id\/followers\/:memberId/, s => s.member], [/^\/assign/, s => `given-${s.member}`],
  [/^\/(contacts\/:id|ai\/brief|ai\/updates|widget\/consent|widget\/ai-call-consent|workflows\/contact)/, s => s.contact], [/^\/companies/, s => s.company], [/^\/opportunities|^\/workflows\/source/, s => s.deal], [/^\/tasks/, s => s.task],
  [/^\/notes/, s => s.note], [/^\/leads\/files/, s => s.export], [/^\/files/, s => s.file], [/^\/conversations/, s => s.conversation], [/^\/messages\/:id\/scheduled/, s => s.planned], [/^\/messages/, s => s.text], [/^\/appointments/, s => s.meeting],
  [/^\/ai\/runs/, s => s.agentRun], [/^\/ai\/threads/, s => s.thread], [/^\/ai\/approvals/, s => s.question], [/^\/phone\/(calls|recordings)/, s => s.call], [/^\/phone\/greetings/, s => s.member], [/^\/lists/, s => s.list], [/^\/dashboards/, s => s.dashboard], [/^\/templates/, s => s.template],
  [/^\/workflows\/runs/, s => s.run], [/^\/mailboxes/, s => s.box], [/^\/calendars\/google/, s => encodeURIComponent(s.googleCalendar)], [/^\/team/, s => s.member], [/^\/forms\/:id\/answers\/:/, s => s.answer],
]
const OURS: [RegExp, string][] = [
  [/^\/calendars/, SHARED.calendar], [/^\/pipelines/, SHARED.pipeline], [/^\/stages/, SHARED.stage], [/^\/projects/, SHARED.project], [/^\/segments/, SHARED.segment], [/^\/workflows/, SHARED.workflow], [/^\/ai\/agents/, SHARED.agent], [/^\/tags/, SHARED.tag], [/^\/fields/, SHARED.field], [/^\/values/, SHARED.value], [/^\/knowledge/, SHARED.knowledge],
  [/^\/sites\/pic/, 'house.svg'], [/^\/sites/, SHARED.site], [/^\/domains/, SHARED.domain], [/^\/forms/, SHARED.form],
]
const INSIDE: Record<string, string> = { ':pageId': SHARED.page, ':versionId': SHARED.siteVersion }
const personal = (path: string) => PARAMS.find(([fits]) => fits.test(path))?.[1]
/** The address with the records of this person in it. */
function addressOf(path: string, s: Records) {
  const own = personal(path), ours = OURS.find(([fits]) => fits.test(path))?.[1]
  // A follower is somebody of a contact.
  if (path.includes('/followers/')) return path.replace(':id', s.contact).replace(':memberId', s.member)
  if (path.includes('/answers/:')) return path.replace(':id', SHARED.form).replace(':answerId', s.answer)
  return path.replace(/\/\*$/, '/styles.css').replace(/:\w+/g, name => INSIDE[name] ?? own?.(s) ?? ours ?? 'nothing')
}
/** What a screen asks along with it, and what somebody curious would try. `who`: whose records are named in it. */
const QUERIES: Record<string, (s: Records, word: string) => string[]> = {
  '/contacts': (s, w) => [`search=${w}`, `companyId=${s.company}`], '/contacts/existing': (_, w) => [`email=${w}@example.com`, 'phone=%2B14155550120', `name=${w} Person`], '/companies': (_, w) => [`search=${w}`], '/companies/existing': (_, w) => [`name=${w} Works`, `website=${w}.example.com`],
  '/opportunities': (s, w) => [`contactId=${s.contact}`, `companyId=${s.company}`, `search=${w}`, 'status=lost', 'who=none'], '/tasks': s => ['done=true', 'done=false', `contactId=${s.contact}`, 'who=both'], '/notes': s => [`contactId=${s.contact}`, `companyId=${s.company}`, `opportunityId=${s.deal}`],
  '/files': s => [`contactId=${s.contact}`], '/activities': s => [`contactId=${s.contact}`, `companyId=${s.company}`, `opportunityId=${s.deal}`, 'limit=1000', `by=${s.member}`, 'hand=true&skip=1'], '/conversations': (_, w) => ['view=all', 'view=unread', 'view=needs_reply', 'channel=campaign', `search=${w}`, 'mailbox=main', 'number=%2B14155550100', 'view=all&mention=me', 'view=all&follower=me', 'direction=in', 'outbound=auto', 'call=missed', `view=all&tag=${SHARED.tag}`],
  '/conversations/counts': () => ['who=me'], '/messages': s => [`conversationId=${s.conversation}`, `contactId=${s.contact}`], '/messages/scheduled': s => [`contactId=${s.contact}`], '/search': (_, w) => [`q=${w}`, 'q=555-0120', 'q=price'], '/appointments': s => ['upcoming=true', `contactId=${s.contact}`, `calendarId=${SHARED.calendar}`],
  '/appointments/google': () => [`from=${NOW - DAY}&to=${NOW + DAY}`], '/calendars/:id/link': s => [`contactId=${s.contact}`], '/calendars/:id/slots': s => [`from=${NOW}&to=${NOW + DAY}`, `ignore=${s.meeting}`, `from=${NOW}&to=${NOW + DAY}&who=${s.member}`], '/calendars/:id/why': () => [8, 5, 12].map(h => `at=${NOW + h * HOUR}`), '/lists': () => ['object=contact'], '/templates': () => ['channel=sms'],
  '/ai/runs': s => [`contactId=${s.contact}`, `agentId=${SHARED.agent}`, 'kind=assistant'], '/ai/approvals': () => ['status=pending'], '/ai/threads': (_, w) => [`search=${w}`], '/ai/screen': s => ['/', '/contacts', `/contacts/${s.contact}`, `/conversations/${s.conversation}`, `/companies/${s.company}`, '/opportunities', `/opportunities?deal=${s.deal}`, '/tasks', '/calendar', '/reports', '/files', `/workflows/${SHARED.workflow}`, '/review'].map(p => `path=${encodeURIComponent(p)}`),
  '/ai/agents/:id/report': () => ['days=30'], '/phone/caller': () => ['phone=%2B14155550120', 'phone=%2B14155550110', 'phone=%2B14155550120&line=%2B14155550100'], '/phone/calls': (s, w) => [`contactId=${s.contact}`, 'since=1', 'who=me', `who=${s.member}`, `search=${w}`, 'search=555-0120', 'missed=1&limit=900', 'number=%2B14155550100'], '/phone/from': s => [`contactId=${s.contact}`, `contactId=${s.contact}&for=call`], '/phone/list': () => ['tab=a'], '/mailboxes/from': s => [`contactId=${s.contact}`], '/speaker': s => [`contactId=${s.contact}&channel=sms`, `contactId=${s.contact}&channel=email`],
  '/reports/today': s => ['who=me', 'who=none', `who=${s.member}`], '/reports/overview': s => ['range=30d', 'range=30d&who=me', 'range=30d&who=both', `range=30d&who=${s.member}`], '/dashboards/work': s => ['call', 'sms', 'email', 'answer', 'task', 'meeting', 'won'].map(what => `member=${s.member}&what=${what}&range=all`), '/dashboards/:id/data': s => ['range=30d', `range=30d&who=${s.member}`], '/workflows/:id/people': (s, w) => ['show=answered', `search=${w}`, `ids=${s.person}`], '/workflows/:id/activity': s => [`personId=${s.person}`], '/workflows/:id/runs': () => ['status=waiting', `stepId=${SHARED.step}`], '/workflows/:id/stats': () => ['range=30d'], '/workflows/email-stats': () => ['kind=all&range=30d'],
  '/trash': (_, w) => [`search=${w}`], '/knowledge/search': () => ['q=price'], '/widget/preview': () => ['show=page'],
  '/projects': (_, w) => [`search=${w}`, 'status=active'],
  '/segments': (_, w) => [`projectId=${SHARED.project}`, `pipelineId=${SHARED.pipeline}`, `search=${w}`, 'includeIgnored=true'],
  '/sites/icons': () => ['q=phone', 'names=phone'], '/sites/:id/file': () => ['path=/styles.css'], '/domains/search': () => ['q=acme'], '/forms/:id/answers': (_, w) => [`search=${w}`], '/forms/:id/stats': () => ['range=all'], '/forms/:id/preview': () => ['theme=dark'],
}
/** The same for whoever asks, whatever they see: a time that somebody has is not free. They only ever tell times, and "Busy". */
const FOR_EVERYBODY = /^\/calendars\/[^/]+\/(slots|why)|^free_times /
/** Everything reports can count, each split by the name it belongs to. */
const REPORTS = () => catalogInfo().map(({ key, fields }) => ({ source: key, measures: [{ op: 'count' }], groupBy: { field: fields.some(f => f.path === 'contact.name') ? 'contact.name' : 'company.name' } }))
/** The same for each teammate. */
const PER_PERSON = () => catalogInfo().flatMap(({ key, fields }) => fields.filter(f => /\.(assigned|member|decided)_id$/.test(f.path)).map(f => ({ source: key, measures: [{ op: 'count' }], groupBy: { field: f.path } })))
/** Looks that are sent as a POST, because what they ask is long. */
const LOOKS: Record<string, (s: Records, word: string) => unknown[]> = {
  '/contacts/query': (s, w) => [{}, { search: w, cold: 'last' }, { companyId: s.company }, { filters: { match: 'any', conditions: [{ field: 'contact.source', op: 'contains', value: w }, { field: 'contact.assigned_id', op: 'includes_any', value: [SAM] }] } }, { who: SAM }, { sort: 'companyName', dir: 'desc' }],
  '/contacts/pick': s => [{ ids: [s.contact], consent: true }], '/contacts/many/check': s => [{ ids: [s.contact], values: { 'contact.city': null } }], '/opportunities/many/check': s => [{ ids: [s.deal], values: { 'opportunity.status': 'won' } }], '/companies/query': (_, w) => [{}, { search: w }, { sort: 'openValueCents', dir: 'desc' }], '/opportunities/query': (s, w) => [{}, { search: w }, { contactId: s.contact }, { who: 'none' }], '/opportunities/counts': () => [{}, { status: 'open' }],
  '/messages/fill': s => [{ contactId: s.contact, texts: ['Hello {{contact.first_name}}, {{contact.budget}}, {{appointment.title}}'] }], '/contacts/message/check': s => [{ ids: [s.contact], channel: 'sms', body: 'Hello {{contact.first_name}}' }], '/phone/list/check': s => [{ ids: [s.contact] }], '/assign/check': s => [{ what: 'contacts', ids: [s.contact], to: { kind: 'nobody' } }],
  '/dashboards/run': s => [...REPORTS().map(query => ({ type: 'table', query, range: 'all' })), ...PER_PERSON().map(query => ({ type: 'table', query, range: 'all' })), ...REPORTS().map(query => ({ type: 'table', query, range: 'all', who: s.member }))], '/workflows/:id/preview': s => [{ stepId: SHARED.step, wordingId: 'a' }, { stepId: SHARED.step, wordingId: 'a', personId: s.person }],
  '/sites/:id/embed': () => [{ kind: 'form', attrs: { id: SHARED.form } }, { kind: 'menu' }],
}

// ---- What a change sends ----

const later = NOW + 2 * DAY
/** The body of every change, with the records of one person. A route without a line gets an empty one, which is refused. */
const BODIES: Record<string, (s: Records) => unknown> = {
  'POST /contacts': s => ({ name: 'New Person', companyId: s.company, tags: ['warm'] }), 'PATCH /contacts/:id': s => ({ jobTitle: 'Boss', companyId: s.company }), 'POST /contacts/type': s => ({ ids: [s.contact], from: 'lead', to: 'customer' }), 'POST /contacts/delete': s => ({ ids: [s.contact] }), 'POST /contacts/tags': s => ({ ids: [s.contact], add: ['new tag'], remove: ['warm'] }),
  'POST /contacts/many': s => ({ ids: [s.contact], values: { 'contact.city': 'Oakland', 'contact.company_id': s.company } }), 'POST /companies/many': s => ({ changes: [{ id: s.company, city: 'Oakland' }] }), 'POST /opportunities/many': s => ({ ids: [s.deal], values: { 'opportunity.stage_id': SHARED.later } }),
  'POST /contacts/:id/merge': s => ({ otherId: s.contact }), 'POST /contacts/import': s => ({ rows: [{ name: 'File Person', email: 'file@example.com', companyId: s.company }] }), 'POST /contacts/duplicates/dismiss': s => ({ ids: [s.contact] }), 'POST /contacts/message': s => ({ ids: [s.contact], channel: 'sms', body: 'Hello' }), 'POST /contacts/message/stop': s => ({ ids: [s.contact] }),
  'POST /companies': () => ({ name: 'New Works' }), 'PATCH /companies/:id': () => ({ industry: 'Health' }),
  'POST /opportunities': s => ({ name: 'New deal', contactId: s.contact, companyId: s.company, stageId: SHARED.stage }), 'PATCH /opportunities/:id': s => ({ stageId: SHARED.later, contactId: s.contact, companyId: s.company }),
  'POST /tasks': s => ({ title: 'New task', contactId: s.contact, companyId: s.company, opportunityId: s.deal, repeat: { every: 'week', n: 1 } }), 'PATCH /tasks/:id': s => ({ completedAt: NOW, contactId: s.contact }), 'POST /tasks/many': s => ({ changes: [{ id: s.task, title: 'Another' }, { id: s.loose, dueAt: later }] }), 'POST /tasks/delete': s => ({ ids: [s.task, s.loose] }),
  'POST /notes': s => ({ body: 'New note', contactId: s.contact, companyId: s.company, opportunityId: s.deal }), 'PATCH /notes/:id': () => ({ body: 'Other words' }), 'PATCH /files/:id': s => ({ name: 'other.csv', contactId: s.contact }),
  'PATCH /conversations/:id': () => ({ status: 'closed' }), 'POST /conversations/:id/keep': () => ({ as: 'lead' }), 'POST /messages': s => ({ contactId: s.contact, channel: 'sms', body: 'Hello', fileIds: [s.file], seenId: s.text }), 'POST /messages/practice-reply': s => ({ contactId: s.contact, channel: 'sms', body: 'Yes please' }), 'PATCH /messages/:id/scheduled': s => ({ body: 'Other words', fileIds: [s.file] }),
  'POST /templates': () => ({ name: 'New', channel: 'sms', body: 'Hi' }), 'PATCH /templates/:id': () => ({ body: 'Hi there' }), 'POST /lists': () => ({ name: 'New', object: 'contact', filters: { match: 'all', conditions: [] } }), 'PATCH /lists/:id': () => ({ name: 'Other' }), 'POST /lists/order': s => ({ ids: [s.list] }),
  'POST /appointments': s => ({ calendarId: SHARED.calendar, contactId: s.contact, opportunityId: s.deal, startAt: later }), 'PATCH /appointments/:id': s => ({ startAt: later, endAt: later + HOUR, contactId: s.contact, opportunityId: s.deal }), 'POST /appointments/:id/tell': () => ({ channel: 'sms', body: 'It moved' }),
  'POST /notifications/read': s => ({ id: s.notice }), 'PUT /prefs/:key': () => ({ value: 'x' }), 'PATCH /me': () => ({ title: 'Sales' }), 'POST /me/password': () => ({ password: 'purple cactus on tuesdays' }), 'POST /me/code': () => ({}), 'POST /me/push': () => ({ endpoint: 'https://web.push.apple.com/kim', keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } }), 'POST /assign': s => ({ what: 'contacts', ids: [s.contact], to: { kind: 'member', id: s.member } }), 'POST /contacts/:id/followers': s => ({ ids: [s.member] }),
  'POST /phone/dial': s => ({ phone: '+14155550110', contactId: s.contact, taskId: s.task, again: true }), 'POST /phone/line': () => ({ tab: 'a', on: true }), 'POST /phone/calls': s => ({ phone: '+14155550110', contactId: s.contact, direction: 'out', taskId: s.task }), 'PATCH /phone/calls/:id': s => ({ outcome: 'answered', taskId: s.task, notes: 'Went well' }), 'POST /phone/list': s => ({ ids: [s.contact] }), 'POST /phone/results': () => ({ name: 'Mine', then: 'done' }),
  'POST /trash/back': s => ({ ids: [s.deleted] }), 'POST /workflows': () => ({ name: 'New' }), 'PATCH /workflows/:id': () => ({ name: 'Other' }), 'POST /workflows/:id/people': s => ({ contactIds: [s.contact] }), 'POST /workflows/:id/people/update': s => ({ ids: [s.person], action: 'pause' }), 'POST /workflows/:id/people/remove': s => ({ ids: [s.person] }),
  'POST /workflows/:id/test': s => ({ contactId: s.contact, stepId: SHARED.wait }), 'POST /workflows/:id/test-email': s => ({ stepId: SHARED.step, wordingId: 'a', to: 'kim@example.com', personId: s.person }), 'POST /workflows/:id/publish': () => ({}), 'POST /workflows/:id/unpublish': () => ({}),
  'POST /dashboards': () => ({ name: 'New' }), 'PATCH /dashboards/:id': () => ({ name: 'Other' }), 'POST /dashboards/order': s => ({ ids: [s.dashboard] }), 'POST /ai/action': s => ({ tool: 'add_note', args: { body: 'Hi', contactId: s.contact }, contactId: s.contact }), 'POST /ai/runs/:id/done': () => ({ done: true }), 'PATCH /ai/threads/:id': () => ({ pinned: true }),
  'PATCH /ai/approvals/:id': () => ({ args: { body: 'Other words' } }), 'POST /ai/approvals/:id/approve': () => ({}), 'PATCH /ai/agents/:id': () => ({ name: 'Other' }), 'POST /ai/agents/:id/run': s => ({ contactId: s.contact, test: true }), 'POST /ai/chat': s => ({ message: 'Who is there?', threadId: s.thread, fileIds: [s.shown], replaces: s.chat, context: { path: `/contacts/${s.contact}` } }), 'POST /ai/reply': s => ({ contactId: s.contact, channel: 'sms' }),
  'POST /ai/rewrite': () => ({ text: 'Hi', how: 'shorter' }), 'POST /ai/listen': () => ({ audio: 'AAAA', mime: 'audio/webm', seconds: 2 }), 'POST /ai/workflow-draft': () => ({ prompt: 'Text everybody who is new' }), 'POST /blocklist': () => ({ values: ['stop@example.com'] }), 'PATCH /leads/files/:id': () => ({ seen: true }), 'POST /leads/files': () => new TextEncoder().encode('First name,Email\nNew,new@example.com\n'), 'POST /files': () => new TextEncoder().encode('hello'),
  'PATCH /pipelines/:id': () => ({ name: 'Selling' }), 'POST /pipelines': () => ({ name: 'New' }), 'POST /tags': () => ({ name: 'another' }), 'PATCH /tags/:id': () => ({ name: 'hot' }), 'POST /tags/:id/merge': () => ({ intoId: SHARED.otherTag }), 'POST /fields': () => ({ object: 'contact', name: 'Size' }), 'PATCH /fields/:id': () => ({ name: 'Money' }), 'POST /fields/order': () => ({ ids: [SHARED.field] }),
  'POST /values': () => ({ name: 'New' }), 'PATCH /values/:id': () => ({ value: 'Other' }), 'POST /calendars': () => ({ name: 'New' }), 'PATCH /calendars/:id': () => ({ name: 'Other' }), 'PATCH /calendars/google/:id': () => ({ on: false }), 'PATCH /calendars/rules': () => ({ daysOff: [] }), 'PATCH /mailboxes/:id': () => ({ name: 'Kim' }), 'PATCH /widget': () => ({}), 'PATCH /phone/results': () => ({ results: [{ id: 'answered', name: 'Answered', then: 'done' }] }),
  'POST /widget/consent/:contactId': () => ({ how: 'On the phone', marketing: false }), 'POST /widget/ai-call-consent/:contactId': () => ({ how: 'On the phone' }), 'POST /contacts/message/going/:id': () => ({ do: 'pause' }), 'POST /workflows/write': () => ({ workflowId: SHARED.workflow, stepId: SHARED.step, prompt: 'Shorter' }), 'PUT /leads/sites': () => ({ sites: [] }),
  'POST /ai/agents': () => ({ name: 'New', instructions: 'Help', trigger: { type: 'manual' } }), 'POST /ai/agents/draft': () => ({ prompt: 'Answers everybody' }), 'POST /ai/agents/:id/missed': () => ({ look: false }), 'POST /knowledge': () => ({ title: 'New', body: 'Words' }), 'PATCH /knowledge/:id': () => ({ title: 'Other' }),
  'POST /tokens': () => ({ name: 'Script token' }), 'POST /ai/approvals': s => ({ tool: 'add_note', input: { contactId: s.contact, body: 'Draft note' }, summary: 'Add a note', contactId: s.contact }),
  'POST /locks/acquire': s => ({ targetKey: `contact:${s.contact}`, ttlSeconds: 60 }), 'POST /locks/release': s => ({ targetKey: `contact:${s.contact}` }),
  'POST /projects': () => ({ name: 'New Project', domain: 'project.example.com' }), 'PATCH /projects/:id': () => ({ status: 'paused' }),
  'POST /segments': () => ({ name: 'New Segment', projectId: SHARED.project, pipelineId: SHARED.pipeline }), 'PATCH /segments/:id': () => ({ notes: 'Updated notes' }), 'POST /segments/:id/status': () => ({ status: 'paused' }),
  'POST /contacts/import-csv': () => new TextEncoder().encode('first_name,last_name,email\nFile,Person,file-csv@example.com\n'),
  'POST /companies/import-csv': () => new TextEncoder().encode('name,website\nNew CSV Works,https://csv-works.example.com\n'),
  'POST /sites': () => ({ name: 'New' }), 'POST /sites/:id/pages/back': () => ({ page: { id: 'gone', path: '/gone', name: 'Gone', html: '', settings: {}, position: 9 } }), 'PATCH /sites/:id': () => ({ name: 'Other', settings: { chat: false } }), 'POST /sites/:id/pages': () => ({ name: 'Prices' }), 'PATCH /sites/:id/pages/:pageId': () => ({ name: 'Us', path: '/us' }), 'POST /sites/:id/pages/order': () => ({ ids: [SHARED.page, SHARED.home] }), 'PUT /sites/:id/file': () => ({ path: '/styles.css', text: 'h1 { color: blue }' }), 'POST /sites/:id/file/move': () => ({ from: '/styles.css', to: '/look.css' }),
  'POST /sites/:id/upload': () => new TextEncoder().encode('hello'), 'POST /sites/:id/import': () => zipSync({ 'team.html': strToU8('<!doctype html><title>Team</title><h1>Team</h1>') }), 'POST /sites/:id/versions': () => ({ name: 'Mine' }), 'POST /sites/:id/scan/fix': () => ({ key: 'all' }),
  'POST /sites/write': () => ({ name: 'Acme', about: 'We repair roofs', place: 'Reno', goal: 'call', services: ['Repairs'], from: '', template: 'blank' }), 'POST /sites/:id/write': () => ({ pageId: SHARED.page, html: '<section data-section="text"><p>Hi</p></section>', ask: 'Shorter' }),
  'POST /forms': () => ({ kind: 'form' }), 'PATCH /forms/:id': () => ({ name: 'Other' }), 'POST /forms/write': () => ({ ask: 'Ask for a quote', kind: 'form' }),
}
/** A second body for the ones where leaving something out means all of it. */
const ALL_OF: Record<string, unknown> = { 'POST /notifications/read': {} }
const QUERY_OF: Record<string, (s: Records) => string> = { 'POST /files': s => `?name=a.txt&contactId=${s.contact}`, 'POST /leads/files': () => '?name=a.csv', 'POST /sites/:id/upload': () => '?name=notes.txt', 'DELETE /sites/:id/file': () => '?path=/styles.css' }

// ---- Walking ----

const [methodOf, pathOf] = [(r: string) => r.split(' ')[0], (r: string) => r.split(' ')[1]]
/** Whether Kim has the right to it at all. The rest is refused at the door, and walked too. */
const forKim = (route: string) => { const rule = ruleOf(methodOf(route), pathOf(route))!; return !rule.rights.every(r => ['owner', 'admin', 'home', 'open', 'ours'].includes(r)) }
const isLook = (route: string) => methodOf(route) === 'GET' || ruleOf('POST', pathOf(route))?.mark === 'look'
const asking = (route: string) => ruleOf(methodOf(route), pathOf(route))?.mark === 'asks'
/** Live updates never end and only name topics. Google's own page is behind the other. */
const NOT_WALKED = ['GET /events', 'GET /events/stream', 'GET /google/open']
const looks = routes.filter(r => isLook(r) && !NOT_WALKED.includes(r)), changes = routes.filter(r => !isLook(r) && !asking(r))
/** Everything it changes is taken back afterwards, so each one finds the same world. */
async function andBack<T>(fn: () => Promise<T>): Promise<T> {
  sqlite.exec('savepoint walk')
  try { return await fn() } finally { await eventsSettled(); sqlite.exec('rollback to walk; release walk'); putFiles() }
}
/** Whether something of Sam's is in there: his word, or an id Kim does not see. */
function tells(text: string): string | null {
  if (sams.test(text)) return `"${text.slice(Math.max(0, text.search(sams) - 60), text.search(sams) + 40).replace(/\s+/g, ' ')}"`
  let json: unknown
  try { json = JSON.parse(text) } catch { return null }
  return hiddenFromKim(idsIn(json))
}
/** Every way to ask it, with the records of one person in it. */
function waysToLook(route: string, s: Records, word: string): [address: string, body?: unknown][] {
  const path = pathOf(route), at = addressOf(path, s)
  if (methodOf(route) === 'POST') return (LOOKS[path] ?? (() => [{}]))(s, word).map(b => [at, b])
  return [[at], ...(QUERIES[path]?.(s, word) ?? []).map((q): [string] => [`${at}?${q}`])]
}
/** The same body with one of Kim's ids after the other replaced by Sam's. */
function withSams(body: unknown): unknown[] {
  const text = JSON.stringify(body) ?? ''
  return Object.keys(SETS.kim).map(k => k as keyof Records).filter(k => k !== 'member' && text.includes(`"${SETS.kim[k]}"`)).map(k => JSON.parse(text.replace(`"${SETS.kim[k]}"`, `"${SETS.sam[k]}"`)))
}
const compare = (found: Record<string, string>, known: Record<string, Gap | string>, what: string) => {
  expect(Object.fromEntries(Object.entries(found).filter(([r]) => !(r in known))), `${what}. Close it, or see docs/api.md, "Teams"`).toEqual({})
  expect(Object.keys(known).filter(r => !(r in found)), 'These are closed. Take them off the list').toEqual([])
}

/** What was refused and never answered, apart from what is still being made. */
const without = (refused: Record<string, string>, answered: Set<string>) => Object.fromEntries(Object.entries(refused).filter(([r]) => !answered.has(r) && !(r in COMING)))
const only = (names: string[]) => Object.fromEntries(Object.entries(NOT_REACHED).filter(([r]) => names.includes(r)))

const prompts: string[] = [], standIn = async (r: ModelRequest) => { prompts.push(`${r.system}\n${r.prompt}`); return { text: '{}' } }
beforeAll(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('fetch', () => Promise.reject(new Error('No test reaches the internet')))
  makeTeam()
  for (const s of [SETS.kim, SETS.sam]) put('assign_log', { id: `given-${s.member}`, at: NOW, by_id: s.member, to_id: s.member, items: { contacts: [[s.contact, ADA, s.member]] } })
  saveAiSettings({ mode: 'key', paused: false, monthlyCapUsd: 1000, problem: null })
  useFakeModel(standIn)
})
afterAll(() => { useFakeModel(null); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('looking', () => {
  it('shows the owner what is Sam\'s, or the rest of this proves nothing', async () => {
    const seen: string[] = []
    for (const route of looks) for (const [address, body] of waysToLook(route, SETS.sam, WORD.sam)) if (sams.test(await (await ask(FIRST_ID, methodOf(route), address, body)).text())) { seen.push(pathOf(route)); break }
    for (const needed of ['/contacts/query', '/contacts/:id', '/contacts/pick', '/contacts/existing', '/companies/query', '/companies/:id', '/opportunities', '/opportunities/query', '/opportunities/:id', '/opportunities/lost-reasons', '/tasks', '/notes', '/files', '/files/:id/content', '/activities', '/conversations', '/conversations/:id', '/messages', '/messages/:id',
      '/messages/scheduled', '/messages/fill', '/appointments', '/appointments/:id', '/search', '/reports/today', '/phone/calls', '/phone/caller', '/phone/list', '/ai/runs', '/ai/runs/:id', '/ai/approvals', '/workflows/:id/people', '/workflows/:id/runs', '/workflows/:id/activity', '/workflows/runs/:runId', '/workflows/:id/preview', '/leads/files', '/trash', '/dashboards/run', '/forms/:id/answers', '/forms/:id/answers.csv']) expect.soft(seen, needed).toContain(needed)
  })
  for (const sees of ['own', 'open'] as Sees[]) it(`gives Kim nothing of Sam's, seeing "${sees}"`, async () => {
    changeKim({ sees })
    const found: Record<string, string> = {}, broken: string[] = [], refused: Record<string, string> = {}, answered = new Set<string>()
    for (const route of looks.filter(forKim)) for (const s of [SETS.kim, SETS.sam]) for (const [address, body] of waysToLook(route, s, WORD.sam)) {
      const res = await ask(KIM, methodOf(route), address, body), text = await res.text(), told = tells(text)
      if (res.status < 400) answered.add(route); else refused[route] ??= `${address} ${text.slice(0, 120)}`
      if (told) found[route] ??= `${address} ${JSON.stringify(body ?? '')}: ${told}`
      if (res.status === 500) broken.push(address)
      // Whatever carries an id of Sam's is not even asked.
      if (s === SETS.sam && res.ok && hiddenFromKim(idsIn([address, body]))) found[route] ??= `${address} was answered`
    }
    compare(found, LEAKS, 'Kim gets something of Sam\'s')
    expect(broken).toEqual([])
    compare(without(refused, answered), only(looks), 'Kim gets no answer from these, so nobody knows what they would tell')
    changeKim({ sees: 'own' })
  }, 120_000)
  it.each(['own', 'open'] as Sees[])('gives Kim the same without everything she does not see, down to every number, seeing "%s"', async sees => {
    changeKim({ sees })
    const walk = async () => {
      const said = new Map<string, unknown>(), keep = (key: string, text: string) => { try { said.set(key, JSON.parse(text)) } catch { said.set(key, text) } }
      for (const route of looks.filter(forKim)) for (const [address, body] of waysToLook(route, SETS.kim, WORD.sam)) keep(`${address} ${JSON.stringify(body ?? '')}`, await (await ask(KIM, methodOf(route), address, body)).text())
      for (const t of TOOLS.filter(t => t.risk === 'read')) for (const args of ARGS[t.name]?.(SETS.kim, WORD.sam) ?? [{}]) keep(`${t.name} ${JSON.stringify(args)}`, await useTool(t, args, KIM))
      return said
    }
    /** Where two answers differ. */
    const apart = (a: any, b: any, at = ''): string[] => (isDeepStrictEqual(a, b) ? [] : a && b && typeof a === 'object' && typeof b === 'object' ? [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(k => apart(a[k], b[k], `${at}.${k}`)) : [`${at}: ${JSON.stringify(a)?.slice(0, 80)}, and then ${JSON.stringify(b)?.slice(0, 80)}`])
    await andBack(async () => {
      const first = await walk(), again = await walk(), eyes = kimsEyes()
      // What is deleted is hidden from her too, but without its row in there it would be back.
      const theirs = Object.entries(RULES).flatMap(([t, rule]) => { const only = typeof rule === 'function' && !['trash', 'message_facts'].includes(t) ? rule(eyes) : null; return only ? [[t, sqlite.prepare(`select rowid from main.${t} where not coalesce((${only}), 0)`).pluck().all()] as const] : [] })
      expect(theirs.reduce((n, [, rows]) => n + rows.length, 0)).toBeGreaterThan(30)
      sqlite.pragma('defer_foreign_keys = on')
      for (const [t, rows] of theirs) sqlite.prepare(`delete from main.${t} where rowid in (select value from json_each(?))`).run(JSON.stringify(rows))
      const without = await walk(), wrong: string[] = []
      for (const [key, said] of first) {
        if (SAYS_WHOSE.some(k => key.startsWith(k)) || FOR_EVERYBODY.test(key)) continue
        // Times that go on by themselves.
        const moves = new Set(apart(said, again.get(key)).map(d => d.split(':')[0]))
        for (const d of apart(said, without.get(key))) if (!moves.has(d.split(':')[0])) wrong.push(`${key} ${d}`)
      }
      expect(wrong).toEqual([])
    })
    changeKim({ sees: 'own' })
  }, 120_000)
  it.each(['own', 'all'] as Sees[])('gives Kim nothing of a pipeline that is not for her, seeing "%s", and an admin all of it', async sees => {
    changeKim({ sees })
    await andBack(async () => {
      const about = { contact_id: SETS.kim.contact, company_id: SETS.kim.company, opportunity_id: 'secret-deal' }, secret = /shutmarker/i, wrong: string[] = []
      put('pipelines', { id: 'secret', name: 'Shutmarker sales', position: 5 }); put('stages', { id: 'secret-stage', pipeline_id: 'secret', name: 'Shutmarker stage' })
      put('settings', { key: 'pipeline_people', value: { secret: [SAM] } })
      put('opportunities', { id: 'secret-deal', name: 'Shutmarker deal', contact_id: SETS.kim.contact, company_id: SETS.kim.company, pipeline_id: 'secret', stage_id: 'secret-stage', value_cents: 99_00, assigned_id: KIM, created_at: NOW - 20 * DAY, stage_changed_at: NOW - 20 * DAY })
      put('opportunities', { id: 'secret-lost', name: 'Shutmarker lost', contact_id: SETS.kim.contact, pipeline_id: 'secret', stage_id: 'secret-stage', status: 'lost', lost_reason: 'Shutmarker reason', closed_at: NOW - HOUR, assigned_id: KIM })
      put('notes', { id: 'secret-note', ...about, body: 'Shutmarker note', member_id: ADA }); put('activities', { id: 'secret-line', type: 'opportunity_created', title: 'Opportunity added: Shutmarker deal', ...about, meta: { stage: 'Shutmarker stage' } }); put('tasks', { id: 'secret-task', title: 'Shutmarker task', ...about, assigned_id: ADA, member_id: ADA, due_at: NOW - HOUR }); put('files', { id: 'secret-file', name: 'shutmarker.csv', mime: 'text/csv', size: 1, path: 'x', ...about, member_id: ADA })
      let admins = 0
      for (const route of looks.filter(forKim)) for (const [address, body] of waysToLook(route, SETS.kim, 'Shutmarker')) {
        // What was searched for stands in some answers.
        const said = (text: string) => secret.test(text.replaceAll(/"(q|search|query)":"[^"]*"/g, ''))
        if (said(await (await ask(KIM, methodOf(route), address, body)).text())) wrong.push(address)
        if (said(await (await ask(ADA, methodOf(route), address, body)).text())) admins++
      }
      for (const t of TOOLS.filter(t => t.risk === 'read')) for (const args of ARGS[t.name]?.(SETS.kim, 'x') ?? [{}]) if (secret.test(await useTool(t, args, KIM))) wrong.push(t.name)
      expect(wrong).toEqual([])
      expect(admins).toBeGreaterThan(15)
      for (const [method, at, body] of [['GET', '/opportunities/secret-deal'], ['PATCH', '/opportunities/secret-deal', { name: 'x' }], ['PATCH', '/pipelines/secret', { name: 'x' }], ['DELETE', '/pipelines/secret'], ['POST', '/opportunities', { name: 'x', stageId: 'secret-stage' }], ['PATCH', `/opportunities/${SETS.kim.deal}`, { stageId: 'secret-stage' }]] as const) expect((await ask(KIM, method, at, body)).status, at).toBe(404)
      expect((await ask(KIM, 'PATCH', `/pipelines/${SHARED.pipeline}`, { people: [KIM] })).status).toBe(403)
      // A new one without a pipeline never ends up in there, even when it is the first of all.
      sqlite.prepare('update pipelines set position = -1 where id = ?').run('secret')
      expect(await (await ask(KIM, 'POST', '/opportunities', { name: 'New one' })).json()).toMatchObject({ pipelineId: SHARED.pipeline })
      expect(await (await ask(ADA, 'PATCH', '/pipelines/secret', { people: [SAM, KIM, 'nobody-here'] })).json()).toMatchObject({ people: [SAM, KIM] })
      expect((await ask(KIM, 'GET', '/opportunities/secret-deal')).status).toBe(200)
      expect(await (await ask(ADA, 'PATCH', '/pipelines/secret', { people: null })).json()).not.toHaveProperty('people')
    })
    changeKim({ sees: 'own' })
  }, 120_000)
  it.each([['an admin', ADA], ['the owner', FIRST_ID], ['a teammate who sees everything', KIM]])('keeps chats, notices, own lists and a calendar of Sam\'s from %s', async (_, who) => {
    changeKim({ sees: 'all' })
    const wrong: string[] = []
    for (const route of looks) for (const s of [SETS.kim, SETS.sam]) for (const [address, body] of waysToLook(route, s, `${WORD.sam}private`)) if (/sammarkerprivate/i.test(await (await ask(who, methodOf(route), address, body)).text())) wrong.push(address)
    for (const t of TOOLS.filter(t => t.risk === 'read')) for (const args of ARGS[t.name]?.(SETS.sam, `${WORD.sam}private`) ?? [{}]) if (/sammarkerprivate/i.test(await useTool(t, args, who))) wrong.push(t.name)
    changeKim({ sees: 'own' })
    expect(wrong).toEqual([])
  }, 60_000)
  it('keeps them from the owner also while looking at it as Sam, who is meant by "me" then', async () => {
    const as = { cookie: `crm=${signIn(FIRST_ID)}; crm-as=${SAM}` }, wrong: string[] = []
    let answered = 0
    for (const route of looks) for (const [address, body] of waysToLook(route, SETS.sam, `${WORD.sam}private`)) { const res = await ask(FIRST_ID, methodOf(route), address, body, as); if (res.ok) answered++; if (/sammarkerprivate/i.test(await res.text())) wrong.push(address) }
    expect(wrong).toEqual([])
    expect(answered).toBeGreaterThan(60)
    const mine = async (headers = {}) => ((await (await ask(FIRST_ID, 'GET', '/tasks?who=me', undefined, headers)).json()) as { id: string }[]).map(t => t.id)
    expect(await mine(as)).toContain(SETS.sam.task); expect(await mine()).not.toContain(SETS.sam.task)
  }, 60_000)
  it('changes nothing', async () => {
    const found: Record<string, string> = {}
    for (const route of looks.filter(forKim)) for (const [address, body] of waysToLook(route, SETS.kim, WORD.kim)) await andBack(async () => {
      const before = snapshot()
      await ask(KIM, methodOf(route), address, body)
      await eventsSettled()
      const changed = changedRows(before, snapshot(), true)
      if (changed.length && !LOGS[route]?.test(changed.join())) found[route] ??= changed.join()
    })
    compare(found, WRITES, 'A look writes something down')
  }, 240_000)
})

describe('changing', () => {
  it('leaves everything alone that Kim does not see, when she changes her own things', async () => {
    const found: Record<string, string> = {}, did = new Set<string>(), refused: Record<string, string> = {}
    for (const route of changes.filter(forKim)) for (const body of [BODIES[route]?.(SETS.kim) ?? {}, ...(route in ALL_OF ? [ALL_OF[route]] : [])]) await andBack(async () => {
      const before = snapshot(true), s = SETS.kim
      const res = await ask(KIM, methodOf(route), addressOf(pathOf(route), s) + (QUERY_OF[route]?.(s) ?? ''), methodOf(route) === 'DELETE' ? undefined : body), text = await res.text()
      await eventsSettled()
      const changed = changedRows(before, snapshot(true)), told = tells(text)
      if (changed.length && !(route in MEANT)) found[route] = changed.join()
      if (told) found[route] ??= told
      if (res.ok) did.add(route); else refused[route] ??= text.slice(0, 120)
    })
    compare(found, REACHES, 'A change of Kim\'s reaches something she does not see')
    compare(without(refused, did), only(changes), 'Kim cannot do these even with her own things, so nobody knows what they would change')
  }, 240_000)
  it('refuses every change that names something of Sam\'s, wherever it stands', async () => {
    const wrong: string[] = []
    let tried = 0
    for (const route of [...changes, ...routes.filter(asking)].filter(forKim)) {
      const method = methodOf(route), path = pathOf(route), own = BODIES[route]?.(SETS.kim) ?? {}, raw = own instanceof Uint8Array, query = QUERY_OF[route]
      const ways: [string, unknown][] = [
        ...(personal(path) && path.includes(':') && !path.startsWith('/team') ? [[addressOf(path, SETS.sam), own] as [string, unknown]] : []),
        ...(raw ? [] : withSams(own).map((b): [string, unknown] => [addressOf(path, SETS.kim), b])), ...(query?.(SETS.sam) !== query?.(SETS.kim) ? [[addressOf(path, SETS.kim) + query!(SETS.sam), own] as [string, unknown]] : []),
      ]
      for (const [address, body] of ways) for (const type of raw ? ['application/octet-stream'] : ['application/json', 'text/plain', '']) await andBack(async () => {
        tried++
        const before = snapshot(), asked = prompts.length, res = await ask(KIM, method, address, method === 'DELETE' ? undefined : body, { 'content-type': type }), text = await res.text(), changed = changedRows(before, snapshot(), true)
        if (![403, 404].includes(res.status) || changed.length || tells(text) || prompts.length > asked) wrong.push(`${route} ${address} ${JSON.stringify(body)} as "${type}": ${res.status} ${changed.join()} ${text.slice(0, 100)}`)
      })
    }
    expect(wrong).toEqual([])
    expect(tried).toBeGreaterThan(250)
  }, 240_000)
  it('is nothing for somebody who may only look, apart from what is about nobody but themselves', async () => {
    changeKim({ rights: { ...ALL, write: false }, sees: 'all' })
    const wrong: string[] = [], did: string[] = []
    for (const route of changes.filter(forKim)) await andBack(async () => {
      const before = snapshot(), s = SETS.kim, res = await ask(KIM, methodOf(route), addressOf(pathOf(route), s) + (QUERY_OF[route]?.(s) ?? ''), methodOf(route) === 'DELETE' ? undefined : BODIES[route]?.(s) ?? {}), text = await res.text()
      await eventsSettled()
      if (res.ok) did.push(route); else if (changedRows(before, snapshot(), true).length) wrong.push(`${route} ${res.status} ${text.slice(0, 80)}`)
    })
    changeKim({ rights: ALL, sees: 'own' })
    expect(wrong).toEqual([])
    expect(did.filter(r => !/ \/(me|prefs|notifications|tokens|ai\/threads|ai\/runs)(\/|$)/.test(r))).toEqual([])
    expect(did.length).toBeGreaterThan(3)
  }, 120_000)
  it('says no at the door to everything that is not for a member', async () => {
    const wrong: string[] = []
    for (const route of routes.filter(r => !forKim(r) && !ruleOf(methodOf(r), pathOf(r))!.rights.includes('open'))) {
      const res = await ask(KIM, methodOf(route), addressOf(pathOf(route), SETS.kim), methodOf(route) === 'GET' ? undefined : {})
      if (res.status !== 403) wrong.push(`${route} ${res.status}`)
    }
    expect(wrong).toEqual([])
  }, 60_000)
  it('lets nobody in without a sign-in, on any route', async () => {
    const wrong: string[] = []
    for (const route of routes.filter(r => !ruleOf(methodOf(r), pathOf(r))!.rights.includes('open'))) for (const cookie of ['', 'crm=made-up', 'crm-as=owner', 'crm-step=made-up']) {
      const res = await ask(null, methodOf(route), addressOf(pathOf(route), SETS.kim), methodOf(route) === 'GET' ? undefined : {}, { cookie })
      if (res.status !== 401 || (await res.json() as { code: string }).code !== 'signed_out') wrong.push(`${route} ${res.status}`)
    }
    expect(wrong).toEqual([])
  }, 60_000)
  it('knows which ones are still being made', async () => {
    const found: Record<string, string> = {}
    for (const route of changes) await andBack(async () => { const res = await ask(FIRST_ID, methodOf(route), addressOf(pathOf(route), SETS.kim), methodOf(route) === 'DELETE' ? undefined : SOON[route] ?? BODIES[route]?.(SETS.kim) ?? {}); if (res.status === 501) found[route] = 'answers 501' })
    for (const route of looks) await andBack(async () => { const [[address, body]] = waysToLook(route, SETS.kim, WORD.kim); if ((await ask(FIRST_ID, methodOf(route), address, body)).status === 501) found[route] = 'answers 501' })
    compare(found, COMING, 'These answer that they are not made yet')
  }, 120_000)
})
/** Bodies of routes that only answer when there is something in them. */
const SOON: Record<string, unknown> = {
  'POST /team': { people: [{ name: 'New' }] }, 'PATCH /team/:id': { title: 'Sales' }, 'POST /team/:id/leave': { to: { kind: 'nobody' } }, 'POST /in/password': { email: 'a@example.com', password: 'x' }, 'POST /in/code': { code: '123456' }, 'POST /in/link': { token: 'x'.repeat(43) }, 'POST /in/accept': { token: 'x'.repeat(43), password: 'x' },
}

// ---- AI ----

/** So many days from today, as a calendar day. */
const day = (n: number) => new Date(NOW + n * DAY).toLocaleDateString('en-CA')
/** What each tool is asked with, for the ones that need something. */
const ARGS: Record<string, (s: Records, word: string) => Record<string, unknown>[]> = {
  search_crm: (_, w) => [{ query: w }], find_contacts: (_, w) => [{}, { search: w }], get_contact: s => [{ contactId: s.contact }], read_conversation: s => [{ contactId: s.contact }], find_conversations: (_, w) => [{ view: 'all' }, { view: 'all', search: w }], find_companies: (s, w) => [{ search: w }, { companyId: s.company }],
  find_opportunities: (s, w) => [{}, { contactId: s.contact }, { search: w }, { status: 'lost' }], list_tasks: s => [{}, { contactId: s.contact }, { done: true }], list_appointments: s => [{}, { contactId: s.contact }], free_times: () => [{ calendarId: SHARED.calendar, from: `${day(0)}T00:00`, to: `${day(3)}T00:00` }], list_options: () => ['pipelines', 'tags', 'custom_fields', 'calendars', 'templates', 'workflows', 'custom_values'].map(kind => ({ kind })),
  get_report: () => [{ from: day(-400), to: day(30) }], list_notes: (s, w) => [{}, { contactId: s.contact }, { search: w }], find_files: (_, w) => [{}, { search: w }], read_file: s => [{ fileId: s.file }], get_activity: s => [{}, { contactId: s.contact, days: 30 }], find_scheduled: s => [{}, { contactId: s.contact }], get_agents: () => [{}, { agentId: SHARED.agent }],
  open_screen: s => [{ path: '/contacts' }, { path: `/contacts/${s.contact}` }], get_workflow: () => [{ workflowId: SHARED.workflow }], workflow_stats: () => [{ workflowId: SHARED.workflow }, {}], get_booking_link: s => [{ calendarId: SHARED.calendar, contactId: s.contact }], run_report: () => REPORTS().map(q => ({ ...q, range: 'all' })), list_dashboards: s => [{}, { dashboardId: s.dashboard }],
  search_knowledge: () => [{ query: 'price' }], read_knowledge_page: () => [{ page: 'Prices' }], search_code: () => [{ query: 'price' }], read_code: () => [{ path: 'src' }], share: () => [{ title: 'Prices' }], list_metrics: () => [{}, { source: 'contacts' }],
  list_team: s => [{}, { person: s.member }], get_site: () => [{ siteId: SHARED.site }], read_site_file: () => [{ siteId: SHARED.site, path: 'header' }], get_site_guide: () => [{}, { forms: true }], site_stats: () => [{ siteId: SHARED.site }], list_forms: () => [{}, { formId: SHARED.form }],
}
const useTool = async (t: (typeof TOOLS)[number], args: Record<string, unknown>, who: string) => {
  const parsed = t.input.safeParse(args), person = memberOf(who)!
  if (!parsed.success) return `(not asked: ${parsed.error.issues[0].message})`
  // The way a question to Ask AI runs.
  try { return await runAs({ actor: 'agent', by: who, eyes: eyesOf(person), looks: true, depth: 1 }, () => useAs(t, parsed.data as Record<string, unknown>)) } catch (err) { return `(${(err as Error).message})` }
}
describe('AI tools', () => {
  const reading = () => TOOLS.filter(t => t.risk === 'read')
  it('each have a right, and no right is for a tool that is gone', () => { expect(TOOLS.map(t => t.name).sort()).toEqual(Object.keys(TOOL_RIGHTS).sort()) })
  it('only read for somebody who may only look', async () => {
    expect([...TOOLS_THAT_LOOK].sort()).toEqual(reading().map(t => t.name).sort())
    changeKim({ rights: { ...ALL, write: false } })
    const said = await Promise.all(TOOLS.map(async t => [t.risk === 'read', /^\(You need the right "Write/.test(await useTool(t, {}, KIM))] as const))
    changeKim({ rights: ALL })
    // Some are asked nothing they understand, and never get that far.
    expect(said.filter(([reads, no]) => reads && no)).toEqual([]); expect(said.filter(([reads, no]) => !reads && no).length).toBeGreaterThan(3)
  })
  it('tell the owner about Sam, and Kim nothing', async () => {
    const found: Record<string, string> = {}, owner: string[] = [], refused: Record<string, string> = {}, answered = new Set<string>()
    for (const t of reading()) for (const s of [SETS.kim, SETS.sam]) for (const args of ARGS[t.name]?.(s, WORD.sam) ?? [{}]) {
      const said = await useTool(t, args, KIM)
      if (said.startsWith('(')) refused[t.name] ??= said; else answered.add(t.name)
      if (sams.test(said) || hiddenFromKim(said.match(/[0-9a-f-]{36}/g) ?? [])) found[t.name] ??= said.slice(0, 200)
      if (sams.test(await useTool(t, args, FIRST_ID))) owner.push(t.name)
    }
    compare(found, TOOL_LEAKS, 'A tool tells Kim something of Sam\'s')
    compare(without(refused, answered), only(TOOLS.map(t => t.name)), 'These tools were not really asked')
    for (const needed of ['search_crm', 'find_contacts', 'get_contact', 'read_conversation', 'find_companies', 'find_opportunities', 'list_tasks', 'list_appointments', 'get_today', 'list_notes', 'find_files', 'read_file', 'get_activity', 'find_scheduled', 'run_report']) expect.soft(owner, needed).toContain(needed)
  }, 60_000)
  it('never touch anything of Sam\'s, whatever field his id is in', async () => {
    const before = snapshot(), wrong: string[] = []
    let tried = 0
    for (const t of TOOLS.filter(t => t.risk !== 'read')) for (const [field, id] of Object.entries({ contactId: SETS.sam.contact, companyId: SETS.sam.company, opportunityId: SETS.sam.deal, taskId: SETS.sam.task, appointmentId: SETS.sam.meeting, messageId: SETS.sam.planned, id: SETS.sam.contact, keepId: SETS.sam.contact, otherId: SETS.sam.contact, templateId: SETS.sam.template, dashboardId: SETS.sam.dashboard })) {
      if (!(field in t.input.shape)) continue
      tried++
      const said = await runAs({ actor: 'agent', by: KIM, eyes: eyesOf(memberOf(KIM)!), looks: true, depth: 1 }, () => useAs(t, { [field]: id, body: 'x', title: 'x', name: 'x', tag: 'x', type: 'contact' })).catch((err: Error) => err.message)
      if (!/not found/.test(said)) wrong.push(`${t.name} ${field}: ${said}`)
    }
    expect(changedRows(before, snapshot(), true)).toEqual([])
    // With her own things they do something. What they say about it names nobody else, and nobody else is touched.
    const s = SETS.kim, all = { match: 'any', conditions: [{ field: 'contact.first_name', op: 'contains', value: 'marker' }] }
    const own = { contactId: s.contact, contactIds: [s.contact], companyId: s.company, opportunityId: s.deal, taskId: s.task, appointmentId: s.meeting, messageId: s.planned, workflowId: SHARED.workflow, agentId: SHARED.agent, siteId: SHARED.site, formId: SHARED.form, body: 'Hello', title: 'New', name: 'New', tag: 'cold', add: ['cold'], channel: 'sms', object: 'contact', type: 'note', id: s.note, filters: all }
    let did = 0
    for (const t of TOOLS.filter(t => t.risk !== 'read')) for (const left of [[], ['filters'], ['contactIds']]) await andBack(async () => {
      const seen = snapshot(true), said = await useTool(t, Object.fromEntries(Object.entries(own).filter(([k]) => k in t.input.shape && !left.includes(k))), KIM)
      if (!said.startsWith('(')) did++
      if (sams.test(said) || hiddenFromKim(said.match(/[0-9a-f-]{36}/g) ?? []) || changedRows(seen, snapshot(true)).length) wrong.push(`${t.name}: ${said.slice(0, 200)} ${changedRows(seen, snapshot(true)).join()}`)
    })
    expect(wrong).toEqual([])
    expect(tried).toBeGreaterThan(30)
    expect(did).toBeGreaterThan(40)
  }, 60_000)
  it('only reach the people Kim sees when she names them by a filter, a tag or a list', () => andBack(async () => {
    const all = { match: 'any', conditions: [{ field: 'contact.first_name', op: 'contains', value: 'marker' }] }, sees = kimsEyes()
    /** The way a yes or a button runs it: a change sees everything. */
    const change = (tool: string, args: Record<string, unknown>) => runAs({ actor: 'agent', by: KIM, eyes: sees, looks: false, depth: 1 }, () => useAs(TOOLS.find(t => t.name === tool)!, args)).catch((err: Error) => err.message)
    sqlite.exec('delete from workflow_people; delete from workflow_runs')
    put('smart_lists', { id: 'everyone', name: 'Everyone', filters: all })
    for (const by of [{ filters: all }, { list: 'Everyone' }]) {
      expect(await change('tag_people', { ...by, add: ['cold'] })).toMatch(/of 1 people changed/)
      expect(await change('message_people', { ...by, channel: 'sms', body: 'Hello you' })).toMatch(/^1 on their way/)
    }
    expect(await change('add_people_to_workflow', { tag: 'warm', workflowId: SHARED.workflow })).toMatch(/^1 person added/)
    const reached = [...sqlite.prepare('select contact_id from contact_tags where tag_id = ?').pluck().all(SHARED.otherTag), ...sqlite.prepare("select contact_id from messages where body like 'Hello you%'").pluck().all(), ...sqlite.prepare('select contact_id from workflow_people').pluck().all()]
    expect([...new Set(reached)]).toEqual([SETS.kim.contact])
    // Somebody's own list or template is not found by its name either, and what is everybody's needs the right to set things up.
    expect(await change('tag_people', { list: `${WORD.sam}private list`, add: ['cold'] })).toMatch(/no contact list/i)
    const before = snapshot(true)
    for (const [tool, args] of [['save_list', { list: `${WORD.sam}private list`, name: 'Taken' }], ['delete_setup', { type: 'list', id: `${WORD.sam}private list` }], ['delete_setup', { type: 'template', id: `${WORD.sam}private template` }]] as const) await change(tool, args)
    expect(changedRows(before, snapshot(true))).toEqual([])
  }))
  it('need for each kind of thing they delete what the button for it needs', () => andBack(async () => {
    sqlite.prepare('update notes set contact_id = ? where id = ?').run(SETS.kim.contact, SETS.sam.note)
    sqlite.prepare('update files set contact_id = ? where id = ?').run(SETS.kim.contact, SETS.sam.file)
    put('templates', { id: 'ours', name: 'Ours', channel: 'sms', body: 'Hi' })
    const may = async (rights: object, tool: string, args: Record<string, unknown>) => { changeKim({ rights }); return !/^\((You need the right|Only an admin)/.test(await andBack(() => useTool(TOOLS.find(t => t.name === tool)!, args, KIM))) }
    for (const [right, tool, args] of [['setup', 'delete_record', { type: 'tag', id: 'warm' }], ['automations', 'delete_setup', { type: 'workflow', id: SHARED.workflow }], ['automations', 'delete_setup', { type: 'agent', id: SHARED.agent }]] as const) expect([await may({ ...ALL, [right]: false }, tool, args), await may(ALL, tool, args)], `${args.type}`).toEqual([false, true])
    expect([await may(ALL, 'delete_record', { type: 'note', id: SETS.sam.note }), await may(ALL, 'delete_record', { type: 'note', id: SETS.kim.note })]).toEqual([false, true])
    expect([await may(ALL, 'delete_setup', { type: 'file', id: SETS.sam.file }), await may(ALL, 'delete_setup', { type: 'file', id: SETS.kim.file })]).toEqual([false, true])
    expect([await may({}, 'save_template', { templateId: 'ours', body: 'x' }), await may({ setup: true }, 'save_template', { templateId: 'ours', body: 'x' })]).toEqual([false, true])
    changeKim({ rights: ALL })
  }))
  it('are refused without the right, also from a button', async () => {
    changeKim({ rights: {} })
    const wrong: string[] = []
    for (const t of TOOLS) {
      const said = await useTool(t, { ...ARGS[t.name]?.(SETS.kim, WORD.kim)[0] }, KIM), free = ['any', 'reports'].includes(TOOL_RIGHTS[t.name])
      if (free === /^\((You need the right|Only an admin)/.test(said) && !said.startsWith('(not asked')) wrong.push(`${t.name}: ${said.slice(0, 80)}`)
    }
    expect(wrong).toEqual([])
    expect((await ask(KIM, 'POST', '/ai/action', { tool: 'tag_people', args: { contactIds: [SETS.kim.contact], add: ['x'] } })).status).toBe(403)
    changeKim({ rights: ALL })
  })
  it('sees nothing of Sam\'s in what is asked for Kim', async () => {
    prompts.length = 0
    for (const route of routes.filter(asking)) await andBack(async () => { await (await ask(KIM, 'POST', addressOf(pathOf(route), SETS.kim), BODIES[route]?.(SETS.kim) ?? {})).text() })
    expect(prompts.length).toBeGreaterThan(0)
    expect(prompts.filter(p => sams.test(p)).map(p => p.slice(p.search(sams) - 100, p.search(sams) + 60))).toEqual([])
  }, 60_000)
})

describe('answers to a form', () => {
  const send = async (email: string) => { await takeForm({ id: crypto.randomUUID(), formId: SHARED.form, answers: { name: 'New Person', ...(email && { email }) }, files: [], score: null, end: START.form.ends[0].id, agreed: null, timezone: '', visit: null }, NOW) }
  const told = (since: number) => (sqlite.prepare('select member_id from notifications where rowid > ?').pluck().all(since) as (string | null)[]).map(id => id ?? FIRST_ID).sort(), last = () => sqlite.prepare('select max(rowid) from notifications').pluck().get() as number
  it.each([['of Kim\'s contact', `${WORD.kim}@example.com`, [KIM]], ['of Sam\'s contact', `${WORD.sam}@example.com`, [SAM]], ['of somebody new', 'somebody.new@example.com', [ADA, FIRST_ID]], ['without an address', '', [ADA, FIRST_ID]]])('are only news for whoever sees them: %s', (_, email, who) => andBack(async () => {
    const before = last()
    await send(email)
    expect(told(before)).toEqual([...who].sort())
  }))
  it('are counted the same for Kim before and after she changes the form', () => andBack(async () => {
    const said = async (method: string, body?: unknown) => ((await (await ask(KIM, method, `/forms/${SHARED.form}`, body)).json()) as { answers: number }).answers
    expect([await said('GET'), await said('PATCH', { name: 'Other' })]).toEqual([1, 1])
  }))
  it('are written down in the log when somebody takes them away as a file', () => andBack(async () => {
    await ask(KIM, 'GET', `/forms/${SHARED.form}/answers.csv`)
    expect(sqlite.prepare("select member_id, json_extract(detail, '$.text') text from main.audit where what = 'exported' order by at desc").get()).toEqual({ member_id: KIM, text: 'the answers to "Quote"' })
  }))
})

// ---- Around the filters ----

/** A question that is put together once and kept never looks at who asks. Fine for these, and only for these. */
const KEPT: Record<string, [n: number, why: string]> = {
  'ai/agents.ts': [1, 'Which agents listen to an event'], 'lib/settings.ts': [1, 'Settings are for the whole team'], 'services/never-email.ts': [1, 'The never-email list counts for everybody'], 'services/protection.ts': [1, 'How long ago a mailbox sent'],
  'workflows/events.ts': [2, 'Which automations hear of an event, and the runs of the contact it is about'], 'workflows/people.ts': [1, 'Why a run was skipped, by its id'], 'workflows/runs.ts': [3, 'An automation, a run and a person in it, by their id'],
}
it('no question is kept that should look at who asks', () => {
  const root = path.join(import.meta.dirname, '../server'), found = Object.fromEntries(fs.readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.ts') && !/^(db|sync)[\\/]/.test(f)).map(f => [f.replaceAll('\\', '/'), fs.readFileSync(path.join(root, f), 'utf8').split('\n').filter(l => /\.prepare\(\)/.test(l)).length] as const).filter(([, n]) => n))
  expect(found, 'Ask it anew each time, or say here why everybody may get the same').toEqual(Object.fromEntries(Object.entries(KEPT).map(([f, [n]]) => [f, n])))
})

// ---- Every place that can name a person ----

/** What somebody has. It goes to somebody else when they leave, by `HOLDS` in services/leave.ts, under these names. */
const MOVES = [
  'contacts.assigned_id', 'companies.assigned_id', 'opportunities.assigned_id', 'tasks.assigned_id', 'appointments.assigned_id', 'appointments.with_ids', 'contact_followers.member_id', 'numbers.member_id', 'numbers.ring', 'mailboxes.member_id', 'calendars.team', 'approvals.asked_id',
  'agents.member_id', 'agents.hand_to', 'agents.scope', 'agents.trigger', 'workflows.member_id', 'workflows.draft', 'workflows.settings', 'workflow_versions.graph', 'workflow_runs.wait_for', 'smart_lists.filters', 'turns.member_id', 'messages.scheduled',
  'approvals.args', 'ai_runs.waiting', 'contacts.custom', 'companies.custom', 'opportunities.custom', 'assign_log.items', 'settings.new_contacts', 'settings.widget', 'settings.to_many', 'settings.pipeline_people',
]
/** What somebody did stays in their name. So does what is only theirs, which nobody else ever sees, and what is about signing in. */
const STAYS_THEIRS = [
  ...['tasks', 'appointments', 'messages', 'notes', 'calls', 'files', 'activities', 'ai_runs', 'ai_threads', 'smart_lists', 'dashboards', 'templates', 'workflow_versions', 'workflow_people', 'email_sends', 'notifications', 'trash', 'conversation_marks', 'member_logins', 'sessions', 'links', 'sign_in_steps', 'audit'].map(t => `${t}.member_id`),
  'messages.mention_ids', 'notes.mention_ids', 'approvals.decided_id', 'pipelines.edited_id', 'templates.edited_id', 'dashboards.edited_id', 'workflows.edited_id', 'links.by_id', 'assign_log.by_id', 'assign_log.from_id', 'assign_log.to_id', 'members.leaving',
]
describe('places that name a person', () => {
  it('are all on one of the two lists, so a new one is decided on', () => {
    const found = Object.keys(RULES).flatMap(t => (sqlite.pragma(`table_info(${t})`) as { name: string }[]).map(c => `${t}.${c.name}`)).filter(c => /\.(assigned|member|asked|decided|edited|by|from|to)_id$|\.(with|mention)_ids$/.test(c))
    expect(found.length).toBeGreaterThan(40)
    expect(found.filter(c => Number(MOVES.includes(c)) + Number(STAYS_THEIRS.includes(c)) !== 1), 'Does it go to somebody else when that person leaves?').toEqual([])
  })
  it('are left by whoever leaves, every one of them', () => { expect(HOLDS.flatMap(h => h.places).sort()).toEqual([...MOVES].sort()) })
})

// ---- Known to be open, one by one ----

const asKim = <T>(fn: () => T, eyes: Eyes = kimsEyes()) => runAs({ actor: 'me', by: KIM, eyes, looks: true, depth: 0 }, fn)
const one = <T = Record<string, any>>(q: string, ...values: unknown[]) => sqlite.prepare(q).get(...values) as T
/**
 * Each of these fails today, and says who makes it work. `it.fails` turns red as soon as it does: take the word `fails` away then, and it stays as a test.
 * Write down what you find in the same way.
 */
describe('still open', () => {
  /** What Kim made has to say so, or it counts as the first person's: his chats, his notes, his calls. */
  const STAMPED: [route: string, table: string, letter: string][] = [
    ['POST /notes', 'notes', 'B'],
    ['POST /tasks', 'tasks', 'B'],
    ['POST /files', 'files', 'B'],
    ['POST /leads/files', 'files', 'B'],
    ['POST /phone/calls', 'calls', 'C'],
    ['POST /messages', 'messages', 'D'],
    ['POST /workflows', 'workflows', 'F'],
    ['POST /workflows/:id/people', 'workflow_people', 'F'],
    ['POST /ai/agents/:id/run', 'ai_runs', 'G'],
    ['POST /ai/chat', 'ai_runs', 'G'],
    ['POST /dashboards', 'dashboards', 'H'],
  ]
  for (const [route, table, letter] of STAMPED) it(`${letter}: ${route} writes down that it was Kim`, () => andBack(async () => {
    // A person who is not in the automation yet, and a chat of her own that has no question.
    if (table === 'workflow_people') for (const t of ['workflow_people', 'workflow_runs']) sqlite.prepare(`delete from ${t} where contact_id = ?`).run(SETS.kim.contact)
    const before = new Set(sqlite.prepare(`select rowid from ${table}`).pluck().all()), body = route === 'POST /ai/chat' ? { message: 'Hello' } : BODIES[route](SETS.kim)
    await (await ask(KIM, 'POST', addressOf(pathOf(route), SETS.kim) + (QUERY_OF[route]?.(SETS.kim) ?? ''), body)).text()
    const made = (sqlite.prepare(`select rowid, member_id from ${table}`).all() as { rowid: number; member_id: string | null }[]).filter(r => !before.has(r.rowid))
    expect(made.length).toBeGreaterThan(0)
    expect(made.map(r => r.member_id)).toEqual(made.map(() => KIM))
  }))
  it('E: POST /appointments writes down that it was Kim', () => andBack(async () => {
    const { id } = await (await ask(KIM, 'POST', '/appointments', BODIES['POST /appointments'](SETS.kim))).json() as { id: string }
    expect(one('select member_id, assigned_id from appointments where id = ?', id)).toEqual({ member_id: KIM, assigned_id: KIM })
  }))
  it('B: somebody Kim adds is hers, or she would not see them any more', () => andBack(async () => {
    expect(await (await ask(KIM, 'POST', '/contacts', { name: 'New Person' })).json()).toMatchObject({ assignedId: KIM })
  }))
  it('B: typing the name of a company Kim does not see makes no link to it, or she would see it from then on', () => andBack(async () => {
    await ask(KIM, 'PATCH', `/contacts/${SETS.kim.contact}`, { companyName: `${WORD.sam} works` })
    expect((await ask(KIM, 'GET', `/companies/${SETS.sam.company}`)).status).toBe(404)
  }))
  it('B: a file with the address of somebody Kim does not see changes nothing about them', () => andBack(async () => {
    await ask(KIM, 'POST', '/contacts/import', { updateExisting: true, rows: [{ name: 'Other Name', email: `${WORD.sam}@example.com` }] })
    expect(one('select first_name from contacts where id = ?', SETS.sam.contact)).toEqual({ first_name: WORD.sam })
  }))
  it('B: nobody ends what somebody else is sending to many', () => andBack(async () => {
    const run = 'many:11111111-0000-4000-8000-000000000000'
    sqlite.prepare('update messages set run_id = ? where id = ?').run(run, SETS.sam.planned)
    await ask(KIM, 'POST', `/contacts/message/going/${run}`, { do: 'stop' })
    expect(one('select status from messages where id = ?', SETS.sam.planned)).toEqual({ status: 'scheduled' })
  }))
  it('B: a file may not be kept by the browser after signing out (trap 13)', async () => {
    expect((await ask(KIM, 'GET', `/files/${SETS.kim.file}/content`)).headers.get('cache-control')).toBe('private, no-cache')
  })
  it('C: a call to somebody Kim does not see starts, and does not say who it is (trap 35)', () => andBack(async () => {
    const res = await ask(KIM, 'POST', '/phone/dial', { phone: '+14155550120' })
    expect([res.status, await res.json()]).toMatchObject([200, { contactId: null, name: null }])
  }))
  it('D: reading is for each person, so what Kim opens stays new for the others', () => andBack(async () => {
    await ask(KIM, 'PATCH', `/conversations/${SETS.kim.conversation}`, { unread: 0 })
    expect(one('select unread from conversations where id = ?', SETS.kim.conversation)).toEqual({ unread: 1 })
    expect(await (await ask(KIM, 'GET', `/conversations/${SETS.kim.conversation}`)).json()).toMatchObject({ unread: 0 })
  }))
  it('D: when Sam wrote since, Kim is asked before hers goes out', () => andBack(async () => {
    changeKim({ sees: 'all' })
    const { id } = await (await ask(SAM, 'POST', '/messages', { contactId: SETS.sam.contact, channel: 'sms', body: 'From Sam' })).json() as { id: string }
    expect(id).toBeTruthy()
    expect((await ask(KIM, 'POST', '/messages', { contactId: SETS.sam.contact, channel: 'sms', body: 'From Kim', seenId: SETS.sam.text })).status).toBe(409)
  }))
  it('E: the free times are the same for everybody, also when the meeting in the way is one Kim does not see (trap 3)', async () => {
    const at = `/calendars/${SHARED.calendar}/slots?from=${NOW}&to=${NOW + DAY}`
    expect(await (await ask(KIM, 'GET', at)).json()).toEqual(await (await ask(FIRST_ID, 'GET', at)).json())
  })
  it('E: a teammate who may not set things up still loads the calendar, and may not make a type for others', () => andBack(async () => {
    changeKim({ rights: {} })
    const said = [(await ask(KIM, 'GET', '/calendars')).status, (await ask(KIM, 'POST', '/calendars', { name: 'For all' })).status]
    changeKim({ rights: ALL })
    expect(said).toEqual([200, 403])
  }))
  it('E: open times can be asked for certain teammates', async () => {
    const at = `/calendars/${SHARED.calendar}/slots?from=${NOW}&to=${NOW + DAY}`, [any, kims] = await Promise.all([at, `${at}&who=${KIM}`].map(async a => (await ask(ADA, 'GET', a)).json()))
    expect(kims).not.toEqual(any)
  })
  it('G: the monthly limit counts what everybody spent, also when Kim asks (trap 3)', () => { expect(asKim(() => spentThisMonth())).toBe(spentThisMonth()) })
  it('G: a question of Kim\'s never goes through the owner\'s own plan, and she is told why', () => andBack(async () => {
    saveAiSettings({ mode: 'signin' })
    prompts.length = 0
    const said = await (await ask(KIM, 'POST', '/ai/reply', { contactId: SETS.kim.contact, channel: 'sms' })).text()
    expect(prompts).toEqual([])
    expect(said).toMatch(/key/)
  }))
  it('G: after her yes a chat of Kim\'s goes on with what she sees, and not with everything', () => andBack(async () => {
    const found: string[] = []
    let turn = 0
    useFakeModel(async (r: ModelRequest) => {
      const use = (name: string, input: Record<string, unknown>) => { const t = r.tools!.find(x => x.name === name); return (t ? t.run(input) : r.tools!.find(x => x.name === 'use_tool')!.run({ name, input })) as Promise<{ text: string }> }
      if (r.tools?.length) { if (turn++) found.push((await use('find_contacts', {})).text); else await use('delete_record', { type: 'note', id: SETS.kim.note }) }
      return { text: 'Done' }
    })
    try {
      await (await ask(KIM, 'POST', '/ai/chat', { message: 'Delete that note' })).text()
      const { id } = one<{ id: string }>("select id from approvals where tool = 'delete_record' and status = 'pending'")
      await ask(KIM, 'POST', `/ai/approvals/${id}/approve`, {})
      // The way ai/index.ts does it when it hears of the yes.
      await runAs({ actor: 'me', by: KIM, depth: 0 }, () => asCrm(() => resumeForApproval(id)))
      expect(found.join()).toMatch(WORD.kim)
      expect(found.join()).not.toMatch(sams)
    } finally { useFakeModel(standIn) }
  }))
  it('H: two people who open the same dashboard at the same moment each get their own numbers (trap 6)', () => andBack(async () => {
    put('dashboards', { id: 'ours', name: 'Ours', widgets: [{ id: 'w', title: 'People', type: 'number', w: 3, h: 2, query: { source: 'contacts', measures: [{ op: 'count' }] } }] })
    const [owner, kims] = await Promise.all([FIRST_ID, KIM].map(async who => ((await (await ask(who, 'GET', '/dashboards/ours/data?range=all')).json()) as any).w.columns[0].total))
    expect([owner, kims]).toEqual([3, 1])
  }))
  it('H: a dashboard that is everybody\'s is only changed with the right to set things up', () => andBack(async () => {
    put('dashboards', { id: 'ours', name: 'Ours', widgets: [] })
    changeKim({ rights: { reports: true } })
    const said = [(await ask(KIM, 'PATCH', '/dashboards/ours', { name: 'x' })).status, (await ask(KIM, 'DELETE', '/dashboards/ours')).status]
    changeKim({ rights: ALL })
    expect(said).toEqual([403, 403])
  }))
  it('G: a question of the owner\'s goes on through it, as before there was a team', () => andBack(async () => {
    saveAiSettings({ mode: 'signin' })
    prompts.length = 0
    await (await ask(FIRST_ID, 'POST', '/ai/reply', { contactId: SETS.kim.contact, channel: 'sms' })).text()
    expect(prompts).not.toEqual([])
  }))
})
