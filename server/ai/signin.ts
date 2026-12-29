import { createHash, createPublicKey, randomBytes, randomUUID, timingSafeEqual, verify } from 'node:crypto'
import { COMPANY } from '../../shared/models.ts'
import { forHere } from '../lib/address.ts'
import { currentActor } from '../lib/bus.ts'
import { AppError } from '../lib/errors.ts'
import { PORT } from '../lib/paths.ts'
import { getSetting, removeSetting, setSecret, setSetting } from '../lib/settings.ts'
import { note } from '../services/audit.ts'
import { keyName, plans, signIns, take, urls, type Other } from './companies.ts'
import { ClaudeProblem as Problem } from './models.ts'
import type { Access } from './providers/drive.ts'
import { getJson, SaidNo, type Json } from './providers/wire.ts'

/**
 * Connecting without copying a key: a page of the company opens, you say yes there, and it sends the browser back to this computer.
 * OpenRouter makes a key for the CRM that way. OpenAI lets the CRM use the ChatGPT plan you already have, which it offers to open source
 * tools that run on people's own computers (developers.openai.com/siwc/token-sharing-open-source). Both use PKCE, so there is no secret of ours.
 */
export const signInUrls = { openai: 'https://auth.openai.com', openaiKeys: 'https://auth.openai.com/.well-known/jwks.json', openrouter: 'https://openrouter.ai/auth' }
signIns.push('openai', 'openrouter')

const base64 = (b: Buffer) => b.toString('base64url'), fresh = () => base64(randomBytes(32))
type Waiting = { company: 'openai' | 'openrouter'; verifier: string; nonce: string; clientId: string; back: string; at: number; /** Whoever began it. */ by: string | null }
const waiting = new Map<string, Waiting>()
const PATIENCE = 15 * 60_000

type Plan = { clientId: string; email: string; idToken: string; access: string; refresh: string; until: number }
const PLAN = 'ai_plan_openai', KNOWN_AS = 'ai_plan_openai_client'
const plan = () => getSetting<Plan>(PLAN)
/** One name for this computer, which OpenAI wants to see again each time. */
function thisHost() {
  const had = getSetting<string>('ai_host')
  if (had) return had
  const made = `urn:uuid:${randomUUID()}`
  setSetting('ai_host', made)
  return made
}
const NEW_CLIENT = 'dynamic_agent_client', RESOURCE = 'https://api.openai.com/v1', USE = 'chatgpt.tokens.use.direct'

/** The page to open. It comes back to /auth/callback, on the address OpenAI insists on. */
export function startSignIn(company: Other): string {
  if (company !== 'openai' && company !== 'openrouter') throw new AppError(`${COMPANY[company].name} has no sign-in for this. Use a key.`)
  for (const [state, w] of waiting) if (Date.now() - w.at > PATIENCE) waiting.delete(state)
  const state = forHere(fresh()), nonce = fresh(), verifier = fresh(), code_challenge = base64(createHash('sha256').update(verifier).digest()), back = `http://127.0.0.1:${PORT}/auth/callback`
  const clientId = getSetting<string>(KNOWN_AS) ?? NEW_CLIENT, before = plan()
  waiting.set(state, { company, verifier, nonce, clientId, back, at: Date.now(), by: currentActor().by })
  if (company === 'openrouter') return `${signInUrls.openrouter}?${new URLSearchParams({ callback_url: `http://localhost:${PORT}/auth/callback?state=${state}`, code_challenge, code_challenge_method: 'S256' })}`
  return `${signInUrls.openai}/api/accounts/authorize?${new URLSearchParams({
    client_id: clientId, ...(clientId === NEW_CLIENT && { agent_name_hint: 'Homou' }), ext_agent_host_id: thisHost(), ...(before && { id_token_hint: before.idToken, login_hint: before.email }),
    response_type: 'code', redirect_uri: back, scope: `openid profile email offline_access resource.invoke ${USE}`, resource: RESOURCE, state, nonce, code_challenge, code_challenge_method: 'S256',
  })}`
}

type Result = { title: string; text: string }
const FAILED = 'This did not work yet'
export async function finishSignIn(q: Record<string, string | undefined>): Promise<Result> {
  const w = waiting.get(q.state ?? '')
  if (!w || Date.now() - w.at > PATIENCE) return { title: FAILED, text: 'This page is from an earlier try. Go back to the CRM and start again there.' }
  waiting.delete(q.state!)
  const { name } = COMPANY[w.company]
  if (!q.code) return { title: FAILED, text: q.error === 'access_denied' ? `You did not say yes at ${name}, so nothing was connected. You can try again in the CRM.` : `${name} did not let the CRM in. Go back to the CRM and try again, or use a key.` }
  try {
    if (w.company === 'openrouter') await withOpenRouter(w, q.code); else await withChatGpt(w, q.code, q.client_id)
    note('connected', { memberId: w.by, detail: { name } })
    return { title: `${name} is connected`, text: 'You can close this page and go back to the CRM.' }
  } catch (err) {
    if (err instanceof AppError) return { title: FAILED, text: err.message }
    console.error(`[${name}]`, err instanceof SaidNo ? `sign-in answered ${err.status}` : err instanceof Error ? err.message : err)
    return { title: FAILED, text: `${name} did not answer as it should. Go back to the CRM and try again, or use a key.` }
  }
}

async function withOpenRouter(w: Waiting, code: string) {
  const { key } = await getJson(`${urls.openrouter}/auth/keys`, {}, { code, code_verifier: w.verifier, code_challenge_method: 'S256' })
  if (typeof key !== 'string' || !key) throw new Error('No key came back')
  await take('openrouter', { base: urls.openrouter, headers: { authorization: `Bearer ${key}` } }, { mode: 'key', keyHint: key.slice(-4), address: null, problem: null }, () => setSecret(keyName('openrouter'), key), 'OpenRouter did not accept the key it just made. Try again.')
}

// ---- The ChatGPT plan ----

async function askToken(fields: Record<string, string>): Promise<Json> {
  const res = await fetch(`${signInUrls.openai}/api/accounts/oauth/token`, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(30_000), body: new URLSearchParams({ ...fields, resource: RESOURCE }) })
  const answer = await res.json().catch(() => ({})) as Json
  if (!res.ok) throw new SaidNo(res.status, answer, res.headers)
  return answer
}
const same = (a: unknown, b: string) => typeof a === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))
/** Whether OpenAI itself wrote this, for this CRM, just now. */
async function checkId(token: string, clientId: string, nonce: string): Promise<{ email: string }> {
  const [head, claims, signature] = token.split('.'), read = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString()) as Json
  const { alg, kid } = read(head), { keys } = await getJson(signInUrls.openaiKeys, {}), jwk = (keys as Json[]).find(k => k.kid === kid)
  if (alg !== 'RS256' || !jwk || !verify('RSA-SHA256', Buffer.from(`${head}.${claims}`), createPublicKey({ key: jwk as Parameters<typeof createPublicKey>[0] & object, format: 'jwk' } as Parameters<typeof createPublicKey>[0]), Buffer.from(signature, 'base64url'))) throw new Error('The sign-in is not signed by OpenAI')
  const c = read(claims)
  if (c.iss !== 'https://auth.openai.com' || ![c.aud].flat().includes(clientId) || c.exp * 1000 < Date.now() || !same(c.nonce, nonce)) throw new Error('The sign-in is not for this CRM')
  return { email: String(c.email ?? '') }
}
async function withChatGpt(w: Waiting, code: string, issued: string | undefined) {
  const clientId = w.clientId === NEW_CLIENT ? issued : w.clientId
  if (!clientId || (issued && issued !== clientId)) throw new AppError('OpenAI did not finish setting this up. Go back to the CRM and try again.')
  setSetting(KNOWN_AS, clientId)
  const t = await askToken({ grant_type: 'authorization_code', client_id: clientId, code, code_verifier: w.verifier, redirect_uri: w.back })
  const { email } = await checkId(t.id_token, clientId, w.nonce)
  if (!String(t.scope).split(' ').includes(USE)) throw new AppError('You signed in, but did not allow the CRM to use your ChatGPT plan. Try again and say yes to that, or use a key.')
  const made: Plan = { clientId, email, idToken: t.id_token, access: t.access_token, refresh: t.refresh_token, until: Date.now() + t.expires_in * 1000 }
  await take('openai', planAccess(made), { mode: 'signin', keyHint: null, address: null, problem: null }, () => setSecret(PLAN, made), '')
}
const planAccess = (p: Plan): Access => ({ base: urls.openai, headers: { authorization: `Bearer ${p.access}` }, plan: true })

let renewing: Promise<Plan> | null = null
/** A renewed sign-in replaces the one before it for good, so only one is asked for at a time and it is saved at once. */
async function renew(old: Plan): Promise<Plan> {
  try {
    const t = await askToken({ grant_type: 'refresh_token', client_id: old.clientId, refresh_token: old.refresh }), next: Plan = { ...old, access: t.access_token, refresh: t.refresh_token ?? old.refresh, idToken: t.id_token ?? old.idToken, until: Date.now() + t.expires_in * 1000 }
    // It was disconnected while OpenAI was answering.
    if (plan()) setSecret(PLAN, next)
    return next
  } catch (err) {
    if (err instanceof SaidNo && /invalid_grant|refresh_token|token_expired/.test(JSON.stringify(err.body))) throw new Problem('signin', 'Your ChatGPT sign-in has ended. Sign in again in Settings.')
    throw err
  }
}
plans.openai = {
  async access() {
    const now = plan()
    if (!now) throw new Problem('signin', 'Your ChatGPT sign-in has ended. Sign in again in Settings.')
    return planAccess(now.until - Date.now() > 60_000 ? now : await (renewing ??= renew(now).finally(() => { renewing = null })))
  },
  /** Ends it over there too. When that does not work, it runs out by itself, and it can be ended in ChatGPT's own settings. */
  end() {
    const now = plan()
    if (!now) return
    removeSetting(PLAN)
    void fetch(`${signInUrls.openai}/api/accounts/oauth/revoke`, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(30_000), body: new URLSearchParams({ token: now.refresh, token_type_hint: 'refresh_token', client_id: now.clientId }) }).catch(() => {})
  },
}
