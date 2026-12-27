import { gte, sql, sum } from 'drizzle-orm'
import { z } from 'zod'
import { FIRST_ID } from '../../shared/team.ts'
import { COMPANIES, COMPANY, companyOf, fullName, isModelChoice, isTier, nameAt, TIERS, type AiProblem, type CompanyKey, type CompanyState, type ConnectInput, type Model, type ModelChoice, type ModelErrorData, type ModelId, type ModelsView, type ModelTier } from '../../shared/models.ts'
import { aiRuns, db, withDeleted } from '../db/index.ts'
import { asCrm, changed, currentActor } from '../lib/bus.ts'
import { AppError } from '../lib/errors.ts'
import { otherKey } from '../lib/keys.ts'
import { getSetting, removeSetting, setSecret, setSetting } from '../lib/settings.ts'
import { getFile } from '../services/files.ts'
import { alone, firstPerson, memberOf } from '../services/members.ts'
import { forgetList, keepList, KNOWN, listedAt, pick, readList, specOf, specsOf, tierOf } from './catalog.ts'
import { ClaudeProblem as Problem, MODELS, type ModelRequest } from './models.ts'
import { cannotSee, viaCompany, type Access } from './providers/drive.ts'
import { explain } from './providers/problems.ts'
import type { Spec } from './providers/talk.ts'
import { getJson } from './providers/wire.ts'
import { asking } from './whose.ts'

/**
 * Which AI companies are connected on this computer, and which model does what. Claude keeps its own settings, in client.ts, as it
 * always had. Everything about the others is here.
 */
export type Other = Exclude<CompanyKey, 'claude'>
/** One of the three words, or a model by its id. */
export const modelChoice = z.custom<ModelChoice>(isModelChoice, 'That is not a model')
type State = { mode: 'signin' | 'key' | 'local'; keyHint: string | null; address: string | null; problem: AiProblem | null }
type Saved = { companies: Partial<Record<Other, State>>; smart: ModelId | null; fast: ModelId | null }
const SETTING = 'ai_companies'
const saved = (): Saved => ({ companies: {}, smart: null, fast: null, ...getSetting<Partial<Saved>>(SETTING) })
/** Agents wait for an AI. What is missing is not the same for everybody in a team. */
export const aiChanged = () => changed('ai', 'agents', ...(alone() ? [] : ['needs']))
const save = (patch: Partial<Saved>) => { setSetting(SETTING, { ...saved(), ...patch }); aiChanged() }
export const keyName = (company: Other) => `ai_key_${company}`

export const urls: Record<Other, string> = {
  openai: 'https://api.openai.com/v1', gemini: 'https://generativelanguage.googleapis.com/v1beta', grok: 'https://api.grok.com/v1', openrouter: 'https://openrouter.ai/api/v1', mistral: 'https://api.mistral.ai/v1',
  deepseek: 'https://api.deepseek.com', groq: 'https://api.groq.com/openai/v1', perplexity: 'https://api.perplexity.ai/orchestrator/v1', ollama: 'http://127.0.0.1:11434',
}
/** Tests only: sends every question to stand-ins on this computer. */
export function pointAtFakes(base: string) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base)) throw new Error('The stand-ins must run on this machine')
  for (const key of Object.keys(urls) as Other[]) urls[key] = `${base}/${key}`
}
const withKey = (company: Other, key: string, address?: string | null): Access => ({
  base: address ?? urls[company], headers: company === 'ollama' ? {} : company === 'gemini' ? { 'x-goog-api-key': key } : { authorization: `Bearer ${key}` },
})
/** Signing in with a plan instead of a key puts its own way in here, because that one runs out every hour. */
export const plans: Partial<Record<Other, { access: () => Promise<Access>; end: () => void }>> = {}
export const accessOf = (company: Other) => {
  const s = saved().companies[company]
  return async (): Promise<Access> => (s?.mode === 'signin' ? plans[company]!.access() : withKey(company, getSetting<string>(keyName(company)) ?? '', s?.address))
}

// ---- What is connected ----

const claudeMode = () => getSetting<{ mode?: 'signin' | 'key' | null }>('ai')?.mode ?? null
const chosenMode = (company: CompanyKey): CompanyState['mode'] => (company === 'claude' ? claudeMode() : saved().companies[company]?.mode ?? null)
/** The sign-in of Claude Code and models on a computer only exist on that computer. Online they are as good as not connected, and stay saved for when the CRM comes back. */
export const onlyAtHome = (company: CompanyKey) => (company === 'claude' ? chosenMode(company) === 'signin' : chosenMode(company) === 'local')
export const modeOf = (company: CompanyKey): CompanyState['mode'] => (process.env.CRM_HOST && onlyAtHome(company) ? null : chosenMode(company))
export const isConnected = (company: CompanyKey) => !!modeOf(company)

// ---- For whom ----

/** A plan is for one person alone, and here that is the first one. Everybody else needs a key, or a model on this computer (docs/api.md, "Whose AI pays"). */
const worksFor = (company: CompanyKey, who: string) => isConnected(company) && (who === FIRST_ID || modeOf(company) !== 'signin')
/** Any of them. The CRM works with one alone, whichever it is. `who`: for whom, by id. */
export const anyConnected = (who = asking()) => COMPANIES.some(c => worksFor(c, who))
export const dictationCompany = (who = asking()) => (['openai', 'groq'] as const).find(c => modeOf(c) === 'key' && worksFor(c, who)) ?? null
/** Why there is no AI for this person. Null: there is, or they can connect one themselves. `you`: they read it themselves. */
export function whyOff(who = asking(), you = currentActor().actor === 'me' && who === (currentActor().by ?? FIRST_ID)): string | null {
  if (anyConnected(who)) return null
  const p = memberOf(who), owner = firstPerson().name.split(' ')[0] || 'the owner', mine = p?.role === 'owner'
  if (!COMPANIES.some(isConnected)) return mine ? null : you ? `Your team has no AI yet. Ask ${owner} to connect one.` : null
  const why = `AI is connected with ${owner === 'the owner' ? 'the' : `${owner}'s`} own plan, and that may only work for ${owner}.`
  return you ? `${why} For you it needs an API key.${mine ? '' : ` Ask ${owner} to add one.`}` : `${why} What ${p?.name || 'a teammate'} asks or makes needs an API key.`
}
export const stateOf = (company: Other) => saved().companies[company] ?? null
export function setProblem(company: Other, problem: AiProblem | null) {
  const { companies } = saved(), state = companies[company]
  if (state && state.problem !== problem) save({ companies: { ...companies, [company]: { ...state, problem } } })
}

// ---- Which model does what ----

export const claudeId = (tier: ModelTier): ModelId => `claude/${MODELS[tier]}`
/** An old name of a Claude model means the one that has taken its place since. */
const claudeTier = (id: ModelId): ModelTier => (/haiku/.test(id) ? 'fast' : /opus|fable/.test(id) ? 'best' : 'smart')
/** The model of one company for a kind of work. */
export function modelAt(company: CompanyKey, tier: ModelTier): ModelId | null {
  if (company === 'claude') return claudeId(tier)
  const m = pick(company, tier)
  return m && `${company}/${m.id}`
}
const chosen = (what: 'smart' | 'fast', who: string) => { const id = saved()[what], company = id && companyOf(id); return company && worksFor(company, who) ? id : null }
/** The model a choice stands for right now, for this person. Null: nothing is connected, or that company has no model. */
export function idOf(choice: ModelChoice, who = asking()): ModelId | null {
  if (!isTier(choice)) return choice
  const first = COMPANIES.find(c => worksFor(c, who)), smart = chosen('smart', who) ?? (first ? modelAt(first, 'smart') : null)
  if (choice === 'smart' || !smart) return smart
  return (choice === 'fast' && chosen('fast', who)) || modelAt(companyOf(smart)!, choice)
}
/** What goes in the log. Claude's models keep the name they always had there. */
export const runName = (choice: ModelChoice, who = asking()): string => { const id = idOf(choice, who); return !id || companyOf(id) === 'claude' ? MODELS[id ? claudeTier(id) : 'smart'] : id }
/** The same model for the whole of a run, also when it waits for a yes and the default is another one by then. */
export const pin = (choice: ModelChoice, who = asking()): ModelChoice => idOf(choice, who) ?? choice
/** The strongest one was chosen, so it may think longer. */
export const isBest = (choice: ModelChoice) => choice === 'best' || (!isTier(choice) && (companyOf(choice) === 'claude' ? claudeTier(choice) : tierOf(companyOf(choice)!, nameAt(choice))) === 'best')

export type Target = { id: ModelId; company: CompanyKey; name: string; /** For Claude, and where only the kind of model counts. */ tier: ModelTier; /** Null for Claude. */ spec: Spec | null }
const problem = (message: string, code: string, data: ModelErrorData) => new AppError(message, { status: code === 'not_connected' ? 409 : 404, code, data })
/** Null when nothing at all is connected for them. Throws when this one model cannot be used, and never takes another one instead. */
export function target(choice: ModelChoice = 'smart', who = asking()): Target | null {
  if (!isModelChoice(choice)) throw new AppError('That is not a model', { code: 'invalid' })
  const id = idOf(choice, who), company = id && companyOf(id)
  if (!id || !company) {
    if (!anyConnected(who)) return null
    throw problem('There is no model in Ollama yet. Download one there, then look again in Settings.', 'model_gone', { company: 'ollama', model: null })
  }
  const { name } = COMPANY[company]
  if (!isConnected(company)) throw problem(`Connect ${name} in Settings first, or choose another model`, 'not_connected', { company, model: id })
  if (!worksFor(company, who)) throw problem(whyOff(who) ?? `${name} is connected with a plan of its own here, which only works for ${firstPerson().name || 'the owner'}. Choose another model.`, 'not_connected', { company, model: id })
  if (company === 'claude') { const tier = claudeTier(id); return { id: claudeId(tier), company, name, tier, spec: null } }
  const spec = specOf(company, nameAt(id))
  if (!spec) throw problem(`${name} does not offer ${fullName(id)} any more. Choose another model.`, 'model_gone', { company, model: id })
  return { id, company, name, tier: isTier(choice) ? choice : tierOf(company, spec.id) ?? 'smart', spec }
}
/** Why this model cannot be used right now, when another one could. Null when it can, and when there is no AI at all. `who`: whose automation or agent it is for. */
export function whyNot(choice?: ModelChoice, who: string | null = FIRST_ID): string | null {
  if (!anyConnected(who ?? FIRST_ID)) return null
  try { target(choice, who ?? FIRST_ID); return null } catch (err) { if (err instanceof AppError) return err.message; throw err }
}
export const cannotUseTools = (name: string) => new AppError(`${name} cannot look things up or change anything here, so it only works for writing. Choose another model for chats and agents.`, { code: 'model_closed' })
/** Said before the question is asked: what this model cannot do for a chat with these files. */
export function assertCan(choice: ModelChoice, fileIds: string[]) {
  const { spec } = target(choice) ?? {}
  if (spec && !spec.can.tools) throw cannotUseTools(spec.name)
  if (spec) for (const id of fileIds) {
    const { name, mime } = getFile(id), why = /^image\//.test(mime) && cannotSee(spec, { kind: 'image', mime })
    if (why) throw new AppError(`${why}, so "${name}" is of no use to it. Choose another model, or take the picture out.`, { code: 'file_type' })
  }
}
export const driverFor = ({ company, spec }: Target) => viaCompany(spec!, accessOf(company as Other))

/** `null` goes back to choosing by itself. */
export function choose(patch: { smart?: ModelId | null; fast?: ModelId | null }) {
  for (const [what, id] of Object.entries(patch)) if (id) {
    const { spec, name } = target(id, FIRST_ID)!
    if (what === 'smart' && spec && !spec.can.tools) throw new AppError(`${spec.name} by ${name} cannot look things up or change anything here, so it cannot be the default for everything. It can do the small quick jobs.`, { code: 'invalid' })
  }
  save(patch)
}
/** Connecting one company never changes which model works, and disconnecting one only does when it was that one. */
export function keeping(change: () => void) {
  const before = idOf('smart', FIRST_ID)
  change()
  const patch: Partial<Saved> = {}, now = saved()
  for (const what of ['smart', 'fast'] as const) if (now[what] && !isConnected(companyOf(now[what])!)) patch[what] = null
  if (Object.keys(patch).length) save(patch)
  if (before && idOf('smart', FIRST_ID) !== before && isConnected(companyOf(before)!)) save({ smart: before })
}

// ---- Connecting ----

/** How the keys look that can be told apart, in the words of lib/keys.ts. */
const OWN: Record<Other, string[]> = { openai: ['an OpenAI key'], gemini: ['a Google API key'], grok: ['a Grok key'], openrouter: ['an OpenRouter key'], mistral: [], deepseek: ['an OpenAI key'], groq: ['a Groq key'], perplexity: ['a Perplexity key'], ollama: [] }
/** What is wrong with a pasted key, as far as its shape says. Checked here, so a password or a key for something else is not sent to anyone. */
function wrongKey(company: Other, key: string): string | null {
  const { by, keyLooks } = COMPANY[company], looks = /…$/.test(keyLooks) ? ` It starts with ${keyLooks.replace('…', '')}.` : '', other = otherKey(key, ...OWN[company])
  if (other) return `${other} Copy the one from ${by} instead.${looks}`
  if (company === 'openai' && /^sk-admin-/.test(key)) return 'That is an admin key, which only manages your OpenAI account. Make an ordinary key on the page API keys.'
  return /^[\x21-\x7e]{16,400}$/.test(key) ? null : `That is not a whole key. Make a new one at ${by} and copy all of it.${looks}`
}
const failed = (message: string, data?: unknown) => new AppError(message, { code: 'connect_failed', data })
const tiny = (company: Other): ModelRequest => ({ system: 'Answer with one word.', prompt: 'Say ready.', model: 'fast', effort: 'low', maxTurns: 1, signal: AbortSignal.timeout(company === 'ollama' ? 300_000 : 60_000), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } })
/** What their own pages about a key say, before anything is asked that costs something. */
async function look(company: Other, { base, headers }: Access) {
  if (company === 'grok') { const k = await getJson(`${base}/api-key`, headers); if (k.api_key_blocked || k.api_key_disabled || k.team_blocked) throw failed('This key is switched off at xAI. Switch it on there, or make a new one.') }
  if (company === 'openrouter') { const { data: k } = await getJson(`${base}/key`, headers); if (k.is_management_key || k.is_provisioning_key) throw failed('That is a management key, which only manages your OpenRouter account. Make an ordinary key on the page Keys.') }
  if (company === 'deepseek') { const b = await getJson(`${base}/user/balance`, headers); if (b.is_available === false) throw new Problem('credits', 'Your DeepSeek account is out of credit. Top up a few dollars there, then connect again.') }
}
/**
 * Google learns from what is sent with a key that has no billing, and says itself that personal details do not belong there. It says
 * nowhere which kind of key it is, but one of its models only answers the paid kind.
 */
async function assertPaid(access: Access) {
  const paid = specsOf('gemini').find(m => m.id === 'gemini-4-neon')
  if (!paid) return
  try { await viaCompany(paid, async () => access)(tiny('gemini')) } catch (err) {
    if (err instanceof Problem && ['credits', 'plan_limit', 'key'].includes(err.code)) throw failed('This key has no billing yet, so Google may read what is sent with it and learn from it. Your contacts do not belong there. Click "Set up billing" next to the key, wait a minute, then connect again.')
  }
}
/** Tries it with one tiny question, and only saves it when that works. */
export async function connectCompany(company: Other, input: ConnectInput) {
  const { by } = COMPANY[company], local = company === 'ollama'
  if (input.mode === 'signin' || (input.mode === 'local') !== local) throw failed('That is not a way to connect this one')
  const key = input.mode === 'key' ? input.key.trim() : '', wrong = input.mode === 'key' && wrongKey(company, key)
  if (wrong) throw failed(wrong)
  const address = input.mode === 'local' && input.address?.trim() ? localAddress(input.address.trim()) : null
  await take(company, withKey(company, key, address), { mode: input.mode, keyHint: local ? null : key.slice(-4), address, problem: null }, () => { if (local) removeSetting(keyName(company)); else setSecret(keyName(company), key) }, `${by} does not accept this key. Copy all of it again, or make a new one.`)
}
/** Only this computer, so nothing that is asked can leave it. */
function localAddress(text: string) {
  let url: URL
  try { url = new URL(/^https?:\/\//.test(text) ? text : `http://${text}`) } catch { throw failed('That is not an address. It looks like http://127.0.0.1:11434.') }
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw failed('Ollama has to run on this computer, so that nothing you ask leaves it. Its address starts with http://127.0.0.1.')
  return url.origin
}
/** The part that is the same for a key and for a sign-in. */
export async function take(company: Other, access: Access, state: State, keep: () => void, refused: string) {
  try {
    await look(company, access)
    const models = await readList(company, access)
    if (!models.length) throw failed(company === 'ollama' ? 'Ollama is running, but there is no model in it yet. Download one that can use tools, then connect again.' : `${COMPANY[company].by} does not let this key use any model. Allow some in your account there.`)
    const before = listedAt(company) ? specsOf(company) : null
    keepList(company, models)
    try {
      await viaCompany(specOf(company, pick(company, 'fast')!.id)!, async () => access)(tiny(company))
      if (company === 'gemini') await assertPaid(access)
    } catch (err) { if (before) keepList(company, before); else forgetList(company); throw err }
  } catch (err) {
    const why = explain(company, err, undefined, state.mode === 'signin') ?? err
    // While a key is being pasted, sending someone to Settings for a new one makes no sense.
    if (why instanceof Problem) throw failed(state.mode === 'key' && /did not accept/.test(why.message) ? refused : why.message)
    if (why instanceof AppError) throw failed(why.message, why.data)
    console.error(`[${COMPANY[company].name}]`, why instanceof Error ? why.message : why)
    throw failed(`${COMPANY[company].name} did not answer as it should. Try again in a minute.`)
  }
  // One way in at a time.
  if (state.mode === 'signin') removeSetting(keyName(company)); else plans[company]?.end()
  keeping(() => { keep(); save({ companies: { ...saved().companies, [company]: state } }) })
}
export function disconnectCompany(company: Other) {
  const { [company]: _, ...companies } = saved().companies
  keeping(() => { plans[company]?.end(); removeSetting(keyName(company)); forgetList(company); save({ companies }) })
}

/** Reads the list of a company again, and says how many there are. Throws why it could not. */
export async function refreshCompany(company: Other): Promise<number> {
  let models: Spec[]
  try { models = await readList(company, await accessOf(company)()) } catch (err) {
    const why = explain(company, err, undefined, modeOf(company) === 'signin')
    // Not reached for a moment says nothing about the next question.
    if (why instanceof Problem && !['offline', 'overloaded'].includes(why.code)) setProblem(company, { code: why.code, message: why.message, until: why.until })
    throw why instanceof AppError ? why : new AppError(why?.message ?? `${COMPANY[company].name} did not give its list of models. Try again in a minute.`, { status: 502, code: 'ai_failed', data: { company, model: null } satisfies ModelErrorData })
  }
  if (stateOf(company)?.problem?.code === 'offline') setProblem(company, null)
  // An empty list is more likely a slip over there than the end of every model.
  if (models.length) keepList(company, models)
  changed('ai')
  return models.length
}
const DAY = 86_400_000
/** Once a day, so new models show up by themselves and ones that are gone do not stay. What is in Ollama changes more often. */
export async function refreshLists(now = Date.now()) {
  for (const company of COMPANIES) if (company !== 'claude' && isConnected(company) && now - (listedAt(company) ?? 0) > (company === 'ollama' ? DAY / 24 : DAY)) await refreshCompany(company).catch(err => console.error(`[${COMPANY[company].name}]`, err.message))
}

// ---- For the screens ----

const CLAUDE: [ModelTier, name: string][] = [['smart', 'Sonnet 5.6'], ['fast', 'Haiku 5.5'], ['best', 'Opus 5.6']]
const CLAUDE_PRICES: Record<ModelTier, Model['price']> = { fast: { input: 0.1, output: 0.5 }, smart: { input: 2, output: 10 }, best: { input: 4, output: 20 } }
function modelsAt(company: CompanyKey): Model[] {
  if (company === 'claude') return CLAUDE.map(([tier, name]) => ({ id: claudeId(tier), company, name, top: true, tier, price: CLAUDE_PRICES[tier], can: { tools: true, pictures: true, pdf: true }, context: 1_000_000 }))
  return specsOf(company).map(({ id, name, can, context, price, endsOn }) => ({ id: `${company}/${id}` as ModelId, company, name, top: company === 'ollama' || KNOWN[company].some(k => k.id === id && !k.quiet), tier: tierOf(company, id), price: price && { input: price.input, output: price.output }, can, context, ...(endsOn && { endsOn }) }))
}
/** What was billed this month, for each company. */
export function spentBy(since: number): Partial<Record<CompanyKey, number>> {
  const out: Partial<Record<CompanyKey, number>> = {}
  for (const r of asCrm(() => withDeleted(() => db.select({ model: aiRuns.model, usd: sum(aiRuns.costUsd) }).from(aiRuns).where(gte(aiRuns.createdAt, since)).groupBy(sql`${aiRuns.model}`).all()))) { const company = companyOf(r.model ?? '') ?? 'claude'; out[company] = (out[company] ?? 0) + Number(r.usd ?? 0) }
  return out
}
export const stillOn = (p: AiProblem | null) => (p && (!p.until || p.until > Date.now()) ? p : null)
/** Whoever may not connect anything only gets to know which ones work for them. */
export function modelsView(claude: Pick<CompanyState, 'keyHint' | 'signin' | 'login' | 'problem'>, since: number): ModelsView {
  const who = asking(), owner = memberOf(who)?.role === 'owner', spent = owner ? spentBy(since) : {}, { companies } = saved()
  return {
    companies: COMPANIES.map((key): CompanyState => {
      const s = key === 'claude' ? null : companies[key]
      if (!owner) { const works = worksFor(key, who); return { key, connected: works, mode: works ? modeOf(key) : null, keyHint: null, signin: null, address: null, problem: works ? stillOn(key === 'claude' ? claude.problem : s?.problem ?? null) : null, listedAt: listedAt(key), spentThisMonthUsd: 0 } }
      return {
        key, connected: isConnected(key), mode: modeOf(key), keyHint: s?.keyHint ?? null, signin: key !== 'claude' && signIns.includes(key) ? 'browser' : null, address: key === 'ollama' ? s?.address ?? urls.ollama : null,
        problem: stillOn(s?.problem ?? null), listedAt: listedAt(key), spentThisMonthUsd: spent[key] ?? 0, ...(key === 'claude' && claude),
      }
    }),
    models: COMPANIES.filter(c => worksFor(c, who)).flatMap(modelsAt).sort((a, b) => Number(b.top) - Number(a.top)),
    uses: Object.fromEntries(TIERS.map(t => [t, idOf(t, who)])) as ModelsView['uses'], chosen: { smart: chosen('smart', who), fast: chosen('fast', who) }, listens: dictationCompany(who),
  }
}
/** The ones with a page of their own to sign in on. signin.ts adds itself. */
export const signIns: Other[] = []
