import { isDeepStrictEqual } from 'node:util'
import { and, count, countDistinct, desc, eq, inArray, isNull, lt, sql } from 'drizzle-orm'
import { z } from 'zod'
import { boxesOf, DEFAULT_EMAIL, DEFAULT_SENDING, LIST_EMAIL, openTo, sendsAs, type EmailStats } from '../../shared/campaigns.ts'
import { conditionGroup, settingsPatchInput } from '../../shared/inputs.ts'
import type { SettingsPatch, Workflow, WorkflowGraph, WorkflowSettings, WorkflowStep, WorkflowTrigger } from '../../shared/types.ts'
import { FIRST_ID, type Stale } from '../../shared/team.ts'
import type { WorkflowSummary } from '../../shared/views.ts'
import { DEFAULT_WORKFLOW_SETTINGS, eachStep, emailsAList, resultsOf, stepDef, triggerDef, visible, type ConfigField, type ExtractField, type FieldValue, type Problem } from '../../shared/workflows.ts'
import { agents, blocklist, contacts, db, forms, smartLists, turns, workflowLogs, workflowPeople, workflowRuns, workflows, workflowVersions, withDeleted } from '../db/index.ts'
import { asCrm, changed, currentActor, inAllProjects } from '../lib/bus.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { getAccount, getSetting, removeSetting, setSetting } from '../lib/settings.ts'
import { notify } from '../services/activity.ts'
import { listAccounts } from '../services/accounts.ts'
import { listAppointments, listCalendars } from '../services/calendars.ts'
import { listResults } from '../services/call-results.ts'
import { statsByWorkflow } from '../services/email-report.ts'
import { getContact, setDnd } from '../services/contacts.ts'
import { listFields, listValues } from '../services/fields.ts'
import { listFiles } from '../services/files.ts'
import { sourceOfTag } from '../services/knowledge.ts'
import { listSmartLists } from '../services/lists.ts'
import { forgiveBounces, listMailboxes } from '../services/mailboxes.ts'
import { acting, isAdmin, nameOf } from '../services/members.ts'
import { listMessages } from '../services/conversations.ts'
import { listOpportunities, listPipelines } from '../services/opportunities.ts'
import { protection } from '../services/protection.ts'
import { sections } from '../services/step-sections.ts'
import { listTags } from '../services/tags.ts'
import { companyFields, contactFields, opportunityFields } from '../../shared/fields.ts'
import { dealAgain } from './boxes.ts'
import { borrowsAccounts, checkWorkflow } from './check.ts'
import { checkClock } from './clock.ts'
import { advance, insertRun, stopRuns } from './engine.ts'
import { locate } from './graph.ts'
import { moveAll, rewait } from './live.ts'
import { aheadOf, outlook } from './outlook.ts'
import { checkDomains, resumeHoles } from './people.ts'
import { getVersion, getWorkflow, runWithLogs, setWorkflow, stepName } from './runs.ts'
import { PERSON_STATUS, REACHED } from './status.ts'
import { dripKey } from './steps.ts'
import { keepers } from './team.ts'
import { KNOWLEDGE_TAG } from './text.ts'

// ---- What the builder may send ----

const id = z.string().min(1).max(64), short = z.string().max(500), config = z.record(z.string(), z.any())
const step: z.ZodType<WorkflowStep> = z.lazy(() => z.object({
  id, type: id, name: short.optional(), disabled: z.boolean().optional(), config,
  branches: z.array(z.object({ id, name: short, description: z.string().max(5_000).optional(), percent: z.number().min(0).max(100).optional(), filters: conditionGroup.optional(), steps: z.array(step).max(500) })).max(20).optional(),
})) as z.ZodType<WorkflowStep>
const graph = z.object({ triggers: z.array(z.object({ id, type: id, config, filters: conditionGroup.optional() })).max(50), steps: z.array(step).max(500) }) as unknown as z.ZodType<WorkflowGraph>
export const workflowInput = z.object({
  name: z.string().trim().min(1, 'Give it a name').max(200), description: z.string().max(2_000).nullish(), folder: z.string().trim().max(80).nullish(), graph,
  settings: settingsPatchInput, wordingsOff: z.array(z.string().max(130)).max(1_000), list: z.literal(true),
  /** What it looked like when it was opened. When somebody else saved the steps since, nothing is saved. */
  openedAt: z.number().int().min(0),
}).partial()
/** `list`: it starts with what fits emails to a list of people. */
export type WorkflowInput = { name: string; description?: string | null; folder?: string | null; graph?: WorkflowGraph; settings?: SettingsPatch; wordingsOff?: string[]; list?: true; openedAt?: number }

// ---- Workflows ----

/** Someone with two appointments has two runs and is still one person. */
const WHO = sql`coalesce(${workflowRuns.contactId}, ${workflowRuns.id})`
/** It failed and that is where they still stand. Whoever went through again since is counted by that. */
const FAILED = sql`${workflowRuns.status} = 'failed' and (${workflowRuns.contactId} is null or exists (select 1 from workflow_people p where p.workflow_id = ${workflowRuns.workflowId} and p.run_id = ${workflowRuns.id}))`

export const listWorkflows = () => db.select().from(workflows).orderBy(desc(workflows.updatedAt)).all()
export function listSummaries(one?: string): WorkflowSummary[] {
  const now = currentActor()
  if (!now.looks || !now.project) return summaries(one)
  const shown = new Map(summaries(one).map(({ id, people, opened, answered }) => [id, { people, opened, answered }]))
  return inAllProjects(() => summaries(one)).map(w => ({ ...w, shown: shown.get(w.id)! }))
}
function summaries(one?: string): WorkflowSummary[] {
  const only = one ? sql`and p.workflow_id = ${one}` : sql``
  const totals = new Map(db.select({ id: workflowRuns.workflowId, active: sql<number>`count(distinct iif(${workflowRuns.status} in ('active', 'waiting'), ${WHO}, null))`, failed: sql<number>`sum(${FAILED})`, total: count(), last: sql<number>`max(${workflowRuns.createdAt})` }).from(workflowRuns).where(and(eq(workflowRuns.test, false), one ? eq(workflowRuns.workflowId, one) : undefined)).groupBy(workflowRuns.workflowId).all().map(r => [r.id, r]))
  const emails = statsByWorkflow(one), groups = Map.groupBy(db.all<{ id: string; status: string; n: number; reached: number; answered: number; added: number }>(sql`select p.workflow_id id, ${sql.raw(PERSON_STATUS)} status, count(*) n, count(*) filter (where ${sql.raw(REACHED)}) reached, count(p.first_answer_at) answered, count(p.source) added from workflow_people p left join workflow_runs r on r.id = p.run_id where true ${only} group by 1, 2`), g => g.id)
  let known: ReturnType<typeof listMailboxes> | undefined
  const all = one ? [getWorkflow(one)] : listWorkflows(), next = all.some(w => w.settings.sending) ? aheadOf(one) : new Map(), boxes = () => (known ??= listMailboxes())
  return all.map(w => {
    const t = totals.get(w.id), mine = groups.get(w.id) ?? [], sum = (which: (status: string) => boolean) => mine.reduce((n, g) => n + (which(g.status) ? g.n : 0), 0), e = emails.get(w.id)
    const total = sum(() => true), waiting = sum(s => s === 'waiting'), paused = sum(s => s === 'paused'), going = sum(s => s === 'active') + paused, reached = mine.reduce((n, g) => n + g.reached, 0), answers = mine.reduce((n, g) => n + g.answered, 0)
    return {
      ...w, activeRuns: t?.active ?? 0, failedRuns: t?.failed ?? 0, totalRuns: t?.total ?? 0, lastRunAt: t?.last ?? null, hasUnpublishedChanges: w.status !== 'draft' && !isLive(w), campaign: emailsAList(w), people: { total, waiting, going, over: total - waiting - going, added: mine.reduce((n, g) => n + g.added, 0) },
      opened: e?.openable ? e.opened / e.openable : null, answered: shareAnswered(w, e, answers, reached), ...outlook(w, next.get(w.id), { paused, total }, boxes),
    }
  })
}
function shareAnswered(w: Workflow, e: EmailStats | undefined, answers: number, reached: number) {
  const { emails, texts, calls, tasks, other } = sections(w.draft)
  if (emails.length && ![...texts, ...calls, ...tasks, ...other].length) return e?.contacted ? e.replied / e.contacted : null
  return reached && (answers || emails.length || texts.length || calls.length || other.some(o => o.step.type === 'ai_agent')) ? answers / reached : null
}
export const summaryOf = (id: string): WorkflowSummary => listSummaries(id)[0]
const isLive = (w: Workflow) => { const v = w.versionId ? getVersion(w.versionId) : null; return !!v && isDeepStrictEqual(v.graph, w.draft) }

/** What a list of people starts with: every mailbox that can send, spread over the day, and over as soon as someone answers. */
function forAList(): WorkflowSettings {
  const { trackOpens, trackClicks, ...pace } = protection().defaults
  return {
    ...DEFAULT_WORKFLOW_SETTINGS, allowReentry: false, stopOnResponse: true, sending: { ...DEFAULT_SENDING, timezone: getAccount().timezone, ...pace },
    email: { ...DEFAULT_EMAIL, ...LIST_EMAIL, mailboxes: listMailboxes().filter(m => m.connected && !m.paused && openTo(m, currentActor().by ?? FIRST_ID)).map(m => m.id), ...(trackOpens !== undefined && { trackOpens }), ...(trackClicks !== undefined && { trackClicks }) },
  }
}
function merged(before: WorkflowSettings, { email, sending, ...own }: SettingsPatch): WorkflowSettings {
  const look = email && { ...before.email, ...email }
  // Shares count from the moment they or the mailboxes were last changed.
  if (look && (['mailboxes', 'mailboxTags', 'shares', 'sendAs'] as const).some(k => !isDeepStrictEqual(before.email?.[k] ?? DEFAULT_EMAIL[k], look[k] ?? DEFAULT_EMAIL[k]))) look.sharesSince = Date.now()
  return { ...before, ...own, ...(look && { email: look }), ...(sending !== undefined && { sending: sending && { ...DEFAULT_SENDING, timezone: getAccount().timezone, ...before.sending, ...sending } }) }
}
/** Shares only make sense when they name exactly the mailboxes it sends from and add up. */
function assertShares({ email }: WorkflowSettings) {
  if (!email?.shares || sendsAs(email)) return
  const sum = Object.values(email.shares).reduce((n, x) => n + x, 0), picked = boxesOf(email, listMailboxes()), named = Object.keys(email.shares)
  if (sum !== 100) throw new AppError(`The shares add up to ${sum}, not to 100`)
  if (named.length !== picked.length || named.some(id => !picked.includes(id))) throw new AppError('Give every mailbox it sends from a share, and no other one')
}

/** Somebody else's own mailbox or number is only for admins to use, unless its person opened it to all. "The assigned person" is for everybody: that is what it is for. */
function assertOurs(now: Pick<Workflow, 'draft' | 'settings'>, was?: Pick<Workflow, 'draft' | 'settings'>) {
  const me = acting()
  if (!me || isAdmin(me)) return
  const speakers = ({ draft, settings: { email } }: Pick<Workflow, 'draft' | 'settings'>) => { const out = email?.sendAs ? [email.sendAs] : []; eachStep(draft.steps, s => { if (s.type === 'send_sms' && s.config.sendAs) out.push(s.config.sendAs) }); return out.flatMap(as => (as.kind === 'member' ? [as.id] : as.kind === 'assigned' && typeof as.otherwise === 'object' ? [as.otherwise.id] : [])) }
  const before = was ? speakers(was) : [], other = speakers(now).find(id => id !== me.id && !before.includes(id))
  if (other) throw new AppError(`Only an admin can have it send as ${nameOf(other)}`, { status: 403, code: 'no_right' })
  const all = listMailboxes(), box = now.settings.email?.mailboxes?.find(id => !was?.settings.email?.mailboxes?.includes(id) && all.some(m => m.id === id && !openTo(m, me.id)))
  if (box) throw new AppError(`Only an admin can have it send from ${all.find(m => m.id === box)!.email}`, { status: 403, code: 'no_right' })
}
/** A list that starts an automation is everybody's, or the others would see it as missing and could not turn it on. */
function openLists(graph: WorkflowGraph) {
  const ids = graph.triggers.flatMap(t => (typeof t.config.smartListId === 'string' ? [t.config.smartListId] : []))
  if (ids.length && db.update(smartLists).set({ memberId: null }).where(and(inArray(smartLists.id, ids), sql`${smartLists.memberId} is not null`)).run().changes) changed('lists')
}

/** `was`: what it is a copy of. It may send from wherever that one does. */
export function createWorkflow(input: WorkflowInput, was?: Workflow): Workflow {
  const settings = merged(input.list ? forAList() : DEFAULT_WORKFLOW_SETTINGS, input.settings ?? {}), draft = input.graph ?? { triggers: [], steps: [] }
  assertShares(settings)
  assertOurs({ draft, settings }, was)
  const row = db.insert(workflows).values({ memberId: currentActor().by, name: input.name, description: input.description, folder: input.folder || null, draft, settings, wordingsOff: input.wordingsOff ?? [] }).returning().get()
  openLists(draft)
  changed('workflows', 'tags', 'projects', 'segments', 'mailboxes')
  return row
}
const rhythm = ({ sending: s }: WorkflowSettings) => (s ? JSON.stringify([s.windows, s.timezone, s.startDate, s.endDate]) : null)
/** `graph` is the draft. Settings and switched-off wordings count at once, for everyone who is in it. */
export function saveWorkflow(id: string, { graph, settings: change, list: _list, openedAt, folder, ...input }: Partial<WorkflowInput>): Workflow {
  const before = getWorkflow(id), settings = change && merged(before.settings, change), { by } = currentActor(), now = Date.now()
  if (graph && openedAt && by && before.editedId && before.editedId !== by && (before.editedAt ?? 0) > openedAt) {
    const data: Stale = { by: nameOf(before.editedId), at: before.editedAt! }
    throw new AppError(`${data.by} changed the steps a moment ago`, { status: 409, code: 'stale', data })
  }
  assertOurs({ draft: graph ?? before.draft, settings: settings ?? before.settings }, before)
  if (settings) {
    if (change.email && ['shares', 'mailboxes', 'mailboxTags'].some(k => k in change.email!)) assertShares(settings)
    if (before.settings.sending && !settings.sending && db.get<{ n: number }>(sql`select count(*) n from workflow_people p left join workflow_runs r on r.id = p.run_id where p.workflow_id = ${id} and ((p.run_id is null and p.left_out is null) or (r.status in ('active', 'waiting') and json_extract(r."trigger", '$.type') in ('manual', 'workflow')))`).n) throw new AppError('People are still in it, and their emails would all go out at once. Take them out first, or wait until they are through.')
  }
  const patch = Object.fromEntries(Object.entries({ ...input, draft: graph, settings, ...(graph && by && { editedId: by, editedAt: now, updatedAt: now }) }).filter(([, v]) => v !== undefined))
  if (Object.keys(patch).length) db.update(workflows).set(patch).where(eq(workflows.id, id)).run()
  if (folder !== undefined) setWorkflow(id, { folder: folder || null })
  if (graph) openLists(graph)
  if (settings) {
    if (rhythm(settings) !== rhythm(before.settings)) rewait(id)
    if (settings.email?.sharesSince !== before.settings.email?.sharesSince) dealAgain(getWorkflow(id))
  }
  changed('workflows', 'tags', 'projects', 'segments', ...(settings ? ['mailboxes', 'workflow-runs'] : []))
  return getWorkflow(id)
}
export function duplicateWorkflow(id: string) {
  const was = getWorkflow(id), { name, description, folder, draft, settings, wordingsOff } = was
  return createWorkflow({ name: `${name} copy`.slice(0, 200), description, folder, graph: draft, settings: { ...settings, sending: settings.sending && { ...settings.sending, startDate: null, endDate: null } }, wordingsOff }, was)
}

export const BOUNCES = 'Too many emails bounced', BOUNCES_FROM = 'campaign_bounces_from'
/**
 * Turn on, carry on and make changes live. `practice`: nothing leaves this computer. Left out, it stays the way it is. `people`: whether the ones in it
 * get the changes too. `finished`: also the ones who went through to the end.
 */
export type PublishInput = { practice?: boolean; people?: 'move' | 'stay'; finished?: boolean }
export function publish(id: string, how: PublishInput = {}): Workflow {
  const w = getWorkflow(id), who = db.get<{ all: number; made: number; runs: number }>(sql`select count(*) "all", coalesce(sum(c.sample), 0) made, (select count(*) from all_workflow_runs where workflow_id = ${id} and test = 0) runs from workflow_people p join contacts c on c.id = p.contact_id where p.workflow_id = ${id}`), real = !w.practice && who.runs > 0
  // Nobody made up can get a real email, so with only them on the list there is nothing but practice.
  const practice = how.practice ?? (w.practice || (!real && !!w.settings.sending && who.all > 0 && who.all === who.made))
  if (practice && real) throw new AppError('People already went through it for real. Make a copy to practice with')
  const check = checkWorkflow(id, practice), { problems } = check
  if (problems.length) throw new AppError(`Fix ${problems.length === 1 ? 'one thing' : `${problems.length} things`} before turning it on`, { status: 422, code: 'problems', data: check })
  if (w.status === 'published' && isLive(w) && w.practice === practice) { if (how.people === 'move') moveAll(id, w.versionId!, !!how.finished); return getWorkflow(id) }
  // Anything due under the old version up to this second starts first, because the new one only counts from now.
  if (w.status === 'published') checkClock()
  db.transaction(() => {
    if (w.practice && !practice) forgetPractice(w)
    if (/^Too many emails (bounced|came back)/.test(w.pausedReason ?? '')) { setSetting(BOUNCES_FROM, { ...getSetting<Record<string, number>>(BOUNCES_FROM), [id]: Date.now() }); forgiveBounces(boxesOf(w.settings.email, listMailboxes())) }
    let { versionId } = w
    if (!isLive(w)) {
      const last = db.select({ n: sql<number>`coalesce(max(${workflowVersions.version}), 0)` }).from(workflowVersions).where(eq(workflowVersions.workflowId, id)).get()!.n
      newShares(id, w.versionId ? getVersion(w.versionId)?.graph : undefined, w.draft)
      versionId = db.insert(workflowVersions).values({ workflowId: id, version: last + 1, graph: w.draft, settings: w.settings, memberId: currentActor().by }).returning().get().id
    }
    db.update(workflows).set({ status: 'published', versionId, practice, pausedReason: null, launchedAt: w.practice === practice ? w.launchedAt ?? Date.now() : Date.now(), ...(w.practice !== practice && { finishedAt: null }) }).where(eq(workflows.id, id)).run()
    if (how.people === 'move') moveAll(id, versionId!, !!how.finished)
    // The words may be other ones now. Whoever still has a blank in them is held again.
    resumeHoles(eq(workflowPeople.workflowId, id))
    if (how.finished) db.run(sql`update workflows set finished_at = null where id = ${id} and exists (select 1 from workflow_runs where workflow_id = ${id} and test = 0 and status in ('active', 'waiting'))`)
  })
  void checkDomains(id)
  changed('workflows', 'workflow-runs')
  return getWorkflow(id)
}
/** Whoever's share was changed starts level with the others, or somebody who went from 50 percent to 10 got nobody for the next hundred. */
function newShares(id: string, before: WorkflowGraph | undefined, now: WorkflowGraph) {
  const listOf = (g: WorkflowGraph | undefined) => { const out = new Map<string, unknown>(); eachStep(g?.steps ?? [], s => { if (s.type === 'assign') out.set(s.id, s.config.to); else if (s.type === 'split') out.set(s.id, s.branches?.map(b => b.id)) }); return out }
  const was = listOf(before), is = listOf(now)
  for (const [step, to] of was) if (!isDeepStrictEqual(to, is.get(step))) db.delete(turns).where(eq(turns.listId, `${id}/${step}`)).run()
}
/** From practice to real: everyone starts over, and nobody pays for an answer the owner made up. */
function forgetPractice(w: Workflow) {
  withDeleted(() => { for (const { contactId, outcome, email } of db.select({ contactId: contacts.id, email: contacts.email, outcome: workflowRuns.outcome }).from(workflowPeople).innerJoin(contacts, eq(contacts.id, workflowPeople.contactId)).innerJoin(workflowRuns, eq(workflowRuns.id, workflowPeople.runId)).where(and(eq(workflowPeople.workflowId, w.id), inArray(workflowRuns.outcome, ['unsubscribed', 'bounced']))).all()) {
    db.delete(blocklist).where(and(eq(blocklist.value, email ?? ''), sql`${blocklist.reason} <> 'manual'`, eq(blocklist.sticky, 0), sql`${blocklist.createdAt} >= ${w.launchedAt ?? 0}`)).run()
    if (outcome === 'bounced') db.update(contacts).set({ emailStatus: null }).where(eq(contacts.id, contactId)).run()
    else setDnd(contactId, { email: false }, 'Emails turned back on. It was only practice')
  } })
  db.delete(workflowRuns).where(and(eq(workflowRuns.workflowId, w.id), eq(workflowRuns.test, false))).run()
  // A new id, because the labels of the practice run go by the old one.
  db.update(workflowPeople).set({ id: sql`lower(hex(randomblob(16)))`, runId: null, startedAt: null, leftOut: null, pausedAt: null, pausedReason: null, mailboxId: null, mailboxAt: null, awayUntil: null, firstEmailAt: null, lastEmailAt: null, firstAnswerAt: null, lastAnswerAt: null, interest: null, interestAt: null }).where(eq(workflowPeople.workflowId, w.id)).run()
  removeSetting(dripKey(w.id))
}
/** Everybody stays where they are, and nobody new starts. With a `reason` it was the CRM and not the owner, who is told. */
export function pauseWorkflow(id: string, reason: string | null = null, news: { title?: string; body?: string } = {}): Workflow {
  const w = getWorkflow(id)
  if (w.status === 'published') {
    db.update(workflows).set({ status: 'paused', pausedReason: reason }).where(eq(workflows.id, id)).run()
    if (reason) notify(news.title ?? `"${w.name}" was paused`, { body: news.body ?? `${reason}.`, link: `/workflows/${id}`, to: keepers(w) })
  }
  changed('workflows', 'workflow-runs')
  return getWorkflow(id)
}
export function unpublish(id: string, stop: boolean): Workflow {
  getWorkflow(id)
  db.update(workflows).set({ status: 'draft', pausedReason: null }).where(eq(workflows.id, id)).run()
  if (stop) stopRuns(r => r.workflowId === id, 'The automation was turned off')
  changed('workflows', 'workflow-runs')
  return getWorkflow(id)
}
export function deleteWorkflow(id: string) {
  getWorkflow(id)
  stopRuns(r => r.workflowId === id, 'The automation was deleted')
  db.delete(workflows).where(eq(workflows.id, id)).run()
  removeSetting(dripKey(id))
  db.delete(turns).where(sql`${turns.listId} like ${`${id}/%`}`).run()
  changed('workflows', 'workflow-runs', 'tags', 'projects', 'segments')
}

/** Tags, stages, calendars and so on that a workflow still points to after they were deleted. */
export function deletedThings(g: WorkflowGraph): Problem[] {
  const pipelines = listPipelines(), tags = listTags(), out: Problem[] = []
  const all = { customFields: listFields(), tags, pipelines }
  const ids = (rows: { id: string }[]) => new Set(rows.map(r => r.id))
  const paths = new Set([...contactFields(all), ...companyFields(all), ...opportunityFields(all)].map(f => f.path))
  const allForms = db.select({ id: forms.id, content: forms.content, live: forms.live }).from(forms).where(isNull(forms.deletedAt)).all()
  const known: Partial<Record<ConfigField['input'], Set<string>>> = {
    tags: ids(tags), pipeline: ids(pipelines), stage: ids(pipelines.flatMap(p => p.stages)), calendar: ids(listCalendars()), workflow: ids(listWorkflows()), agent: ids(db.select({ id: agents.id }).from(agents).all()),
    smart_list: ids(asCrm(() => listSmartLists('contact'))), files: ids(listFiles()), custom_value: new Set(listValues().map(v => v.key)), date_field: paths, fields: paths, field_values: paths, extract_fields: paths, call_results: ids(listResults().filter(r => !r.gone)), accounts: ids(listAccounts()),
    form: ids(allForms), form_end: ids(allForms.flatMap(f => [...f.content.ends, ...f.live?.content.ends ?? []])),
  }
  const check = (item: WorkflowTrigger | WorkflowStep, name: string, fields: ConfigField[], at: Pick<Problem, 'stepId' | 'triggerId'>) => {
    for (const f of fields) {
      const value = item.config[f.key], set = known[f.input]
      if (!set || !value || !visible(f, item.config)) continue
      const used: string[] = f.input === 'field_values' ? (value as FieldValue[]).map(v => v.field) : f.input === 'extract_fields' ? (value as ExtractField[]).map(v => v.saveTo ?? '') : [value].flat()
      if (used.some(v => v && !set.has(v))) out.push({ ...at, message: `${name}: "${f.label}" uses something that was deleted` })
    }
  }
  for (const t of g.triggers) { const def = triggerDef(t.type); if (def) check(t, def.label, def.config, { triggerId: t.id }) }
  eachStep(g.steps, s => { const def = stepDef(s.type); if (def && !s.disabled) check(s, stepName(s), def.config, { stepId: s.id })
    if (!s.disabled) for (const [, key] of JSON.stringify(s.config).matchAll(KNOWLEDGE_TAG)) if (!def?.ai) out.push({ stepId: s.id, message: `${stepName(s)}: company knowledge can only be used in AI steps` }); else if (!sourceOfTag(key)) out.push({ stepId: s.id, message: `${stepName(s)} uses something from Company knowledge that was removed or turned off` })
    if (def?.branching === 'results' && !s.disabled) for (const b of s.branches ?? []) if (resultsOf(b).some(r => !known.call_results!.has(r))) out.push({ stepId: s.id, message: `${stepName(s)}: "${b.name}" is for a call result that was removed. Pick another one` }) })
  return out
}

// ---- Numbers and tests ----

/** How many did each step, stand at it or failed there. `paths`: how many took each path of a split. Whoever comes by several times counts once, as in the stats. */
export type StepCounts = Record<string, { done: number; waiting: number; failed: number; paths?: Record<string, number> }>
export function counts(workflowId: string): StepCounts {
  const out: StepCounts = {}
  const at = (stepId: string) => (out[stepId] ??= { done: 0, waiting: 0, failed: 0 })
  for (const r of db.select({ stepId: workflowLogs.stepId, n: countDistinct(workflowLogs.runId) }).from(workflowLogs).innerJoin(workflowRuns, eq(workflowRuns.id, workflowLogs.runId)).where(and(eq(workflowLogs.workflowId, workflowId), eq(workflowLogs.status, 'done'), eq(workflowRuns.test, false))).groupBy(workflowLogs.stepId).all()) at(r.stepId).done = r.n
  for (const r of db.all<{ stepId: string; path: string; n: number }>(sql`select l.step_id stepId, json_extract(l.output, '$.path') path, count(distinct l.run_id) n from workflow_logs l join workflow_runs r on r.id = l.run_id where l.workflow_id = ${workflowId} and r.test = 0 and l.status = 'done' and l.type in ('if_else', 'split', 'ai_decide', 'wait_reply', 'wait_call', 'wait_until') and json_extract(l.output, '$.path') is not null group by 1, 2`)) (at(r.stepId).paths ??= {})[r.path] = r.n
  for (const r of db.select({ stepId: workflowRuns.stepId, status: workflowRuns.status, n: countDistinct(WHO) }).from(workflowRuns).where(and(eq(workflowRuns.workflowId, workflowId), sql`(${workflowRuns.status} in ('active', 'waiting') or ${FAILED})`, eq(workflowRuns.test, false))).groupBy(workflowRuns.stepId, workflowRuns.status).all()) if (r.stepId) at(r.stepId)[r.status === 'failed' ? 'failed' : 'waiting'] += r.n
  return out
}

/** Runs the draft, or one step of it, on someone right away, skipping the waits. Nothing is sent and nothing is changed. */
export function startTest(workflowId: string, contactId: string, stepId?: string) {
  const w = getWorkflow(workflowId), contact = getContact(contactId)
  if (!w.draft.steps.length) throw new AppError('Add at least one step first')
  const only = stepId ? locate(w.draft, stepId)?.step : null
  if (stepId && !only) throw notFound('Step')
  const graph = only ? { ...w.draft, steps: [{ ...only, disabled: false, branches: only.branches?.map(b => ({ ...b, steps: [] })) }] } : w.draft
  if (borrowsAccounts(graph)) throw new AppError('Only an owner can try an automation that uses signed-in accounts', { status: 403, code: 'no_right' })
  // Version 0 is never live. Old ones go, along with their test runs.
  db.delete(workflowVersions).where(and(eq(workflowVersions.workflowId, workflowId), eq(workflowVersions.version, 0), lt(workflowVersions.createdAt, Date.now() - 86_400_000))).run()
  const version = db.insert(workflowVersions).values({ workflowId, version: 0, graph, settings: w.settings }).returning().get()
  // Stands in for what the trigger would have brought along.
  const brings = new Set(w.draft.triggers.flatMap(t => triggerDef(t.type)?.scopes ?? []))
  const deals = brings.has('opportunity') ? listOpportunities({ contactId }).sort((a, b) => b.createdAt - a.createdAt) : []
  const visits = brings.has('appointment') ? listAppointments({ contactId }) : []
  return insertRun(workflowId, version.id, {
    contactId: contact.id, opportunityId: (deals.find(o => o.status === 'open') ?? deals[0])?.id, appointmentId: (visits.find(a => a.startAt > Date.now()) ?? visits.at(-1))?.id,
    messageId: brings.has('message') ? listMessages({ contactId, limit: 100 }).findLast(m => m.direction === 'in' && m.channel !== 'call')?.id : null,
  }, { type: 'test', label: 'Test' }, { depth: 1, test: true })
}
export async function testWorkflow(workflowId: string, contactId: string, stepId?: string) {
  const run = startTest(workflowId, contactId, stepId)
  await advance(run.id)
  return runWithLogs(run.id)
}
