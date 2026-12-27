import { isDeepStrictEqual } from 'node:util'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import type { CompanyKey } from '../shared/models.ts'
import { pick } from '../server/ai/catalog.ts'
import type { Driver, ModelReply, ModelRequest } from '../server/ai/models.ts'
import type { Spec } from '../server/ai/providers/talk.ts'

/**
 * Stand-ins for every AI company, on this computer. They are as strict as the documentation of each: a field they do not know is refused,
 * what the model thought has to come back unchanged, and answers arrive in odd pieces, cut in the middle of a letter or a line.
 * What is said is up to a `Brain`, which is the same kind of function that stands in for Claude, so one test runs against all of them.
 */
type Json = Record<string, any>
export type Brain = (req: ModelRequest) => Promise<ModelReply>
export type FakeCompany = Exclude<CompanyKey, 'claude'>
export const FAKES: FakeCompany[] = ['openai', 'gemini', 'grok', 'openrouter', 'mistral', 'deepseek', 'groq', 'perplexity', 'ollama']

export const GOOD_KEYS: Record<FakeCompany, string> = {
  openai: 'sk-proj-made-up-0000000000001111', gemini: 'made-up-gemini-key-00002222', grok: 'xai-made-up-000000000000003333', openrouter: 'sk-or-v1-made-up-00000000000004444', mistral: 'madeupmistralkey0000000000005555',
  deepseek: 'sk-made-up-deepseek-0000000000006666', groq: 'gsk_made_up_00000000000000007777', perplexity: 'pplx-made-up-000000000000008888', ollama: '',
}

/** The everyday model of each of them. Ollama has whatever somebody downloaded. */
export const specFor = (company: FakeCompany): Spec => (company === 'ollama' ? { company, id: 'gemma4:latest', name: 'gemma4', can: { tools: true, pictures: true, pdf: false }, context: 131_072, price: { input: 0, output: 0 }, efforts: [false, true] } : pick(company, 'smart')!)

class No extends Error { status: number; body: unknown; headers: Record<string, string>; constructor(status: number, body: unknown, headers: Record<string, string> = {}) { super(JSON.stringify(body)); this.status = status; this.body = body; this.headers = headers } }
const openaiNo = (message: string, code: string | null = null, status = 400, type = 'invalid_request_error') => new No(status, { error: { message, type, param: null, code } })
/** How each of them says that it does not know a field. */
const unknown = (company: FakeCompany, field: string) => (company === 'mistral' ? new No(422, { detail: [{ type: 'extra_forbidden', loc: ['body', field], msg: 'Extra inputs are not permitted' }] })
  : company === 'gemini' ? new No(400, { error: { code: 'parameter_unknown', message: `Unknown parameter '${field}'` } }) : company === 'grok' ? new No(422, { code: 'invalid-request', error: `unknown field ${field}` })
  : company === 'perplexity' ? new No(400, { error: { message: `invalid request body: json: unknown field "${field}"`, type: 'invalid_request_error' } }) : company === 'openrouter' ? new No(400, { error: { code: 400, message: `Unrecognized key: ${field}` } })
  : company === 'ollama' ? new No(400, { error: `json: unknown field "${field}"` }) : openaiNo(`Unknown parameter: '${field}'.`, 'unknown_parameter'))
const only = (company: FakeCompany, body: Json, fields: string[], where = '') => { for (const k of Object.keys(body)) if (!fields.includes(k)) throw unknown(company, where + k) }
const need = (yes: unknown, why: string, company: FakeCompany = 'openai') => { if (!yes) throw company === 'gemini' ? new No(400, { error: { code: 'invalid_request', message: why } }) : company === 'grok' ? new No(400, { code: 'invalid-argument', error: why }) : company === 'ollama' ? new No(400, { error: why }) : openaiNo(why, 'invalid_value') }

/** What a model writes for a tool when it gets it wrong: not JSON at all. Some hand it on like that, others say themselves that it went wrong. */
export class Broken { text: string; constructor(text = '{"contactId": "abc", "body": "Hi') { this.text = text } }
const argsText = (args: unknown) => (args instanceof Broken ? args.text : JSON.stringify(args ?? {}))
/** One question as the company understood it. */
type Heard = { system: string; prompt: string; pictures: string[]; pdfs: string[]; tools: { name: string; description: string; parameters: Json }[]; schema: Json | null; effort: unknown; body: Json }
type Said = { think: string; sign: string; text: string; calls: { id: string; name: string; args: unknown }[]; used: { input: number; output: number; cached: number } }
/** `after`: what the CRM has to bring back, exactly as it was said. */
type Talk = { sign: string; items: Json[]; resume: (results: { id: string; name?: string; text: string; failed: boolean }[]) => void; next: () => Promise<Said>; calls: Said['calls']; heard: Heard }

let count = 0
/** Runs a brain so that every tool it uses becomes a question to the CRM over the wire. */
function think(brain: Brain, heard: Heard, original: ModelRequest | undefined, signal: AbortSignal): Pick<Talk, 'next' | 'resume'> & { failed: () => unknown } {
  let text = '', pending: { id: string; name: string; args: unknown; done: (r: { text: string; failed?: boolean }) => void }[] = [], wake = () => {}, end: ModelReply | undefined, wrong: unknown
  const usage: ModelRequest['usage'] = original?.usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  const tools = heard.tools.map(t => ({ ...(original?.tools?.find(x => x.name === t.name) ?? { name: t.name, description: t.description, input: undefined as never }), run: (args: unknown) => new Promise<{ text: string; failed?: boolean }>(done => { pending.push({ id: `call_${++count}`, name: t.name, args, done }); wake() }) }))
  void brain({ model: 'smart', effort: 'low', maxTurns: 1, ...original, system: original?.system ?? heard.system, prompt: original?.prompt ?? heard.prompt, tools, signal, usage, onText: d => { text += d } } as ModelRequest).then(r => { end = r; wake() }, err => { wrong = err; wake() })
  return {
    failed: () => wrong,
    resume: results => { for (const r of results) { const p = pending.find(x => x.id === r.id)!; p.done({ text: r.text, failed: r.failed }) } pending = [] },
    async next() {
      while (!end && !wrong && !pending.length) await new Promise<void>((ok, no) => { wake = ok; signal.addEventListener('abort', () => no(new Error('gone')), { once: true }) })
      // Several looked up at once are asked for together.
      if (pending.length) await new Promise(r => setImmediate(r))
      if (wrong) throw new No(500, { error: { message: 'The brain failed', code: 'server_error' } }, { 'x-should-retry': 'false' })
      const said = text
      text = ''
      const last = end && !pending.length ? end.data !== undefined ? JSON.stringify(end.data) : end.text.startsWith(said) ? end.text : end.text || said : said, n = ++count
      return { think: `Let me see, that is thought ${n}.`, sign: `sign_${n}`, text: last, calls: pending.map(({ id, name, args }) => ({ id, name, args })), used: { input: 40, output: 8, cached: 0 } }
    },
  }
}

// ---- Reading what the CRM sends, one way for each kind ----

/** What is said about a tool may use only words the company knows. */
function checkSchema(company: FakeCompany, node: unknown, top = true): void {
  if (Array.isArray(node)) return node.forEach(n => checkSchema(company, n, false))
  if (!node || typeof node !== 'object') return
  for (const [k, v] of Object.entries(node)) {
    if (k === '$schema' || k === 'propertyNames' || (company === 'gemini' && k === 'const') || (k === 'pattern' && /\\b|\\p/.test(String(v)))) throw company === 'gemini' ? new No(400, { error: { code: 'invalid_request', message: `Schema keyword ${k} is not supported` } }) : openaiNo(`Invalid schema: ${k}`, 'invalid_function_parameters')
    if (k === 'properties') Object.values(v as Json).forEach(p => checkSchema(company, p, false)); else if (!['enum', 'required', 'const', 'default'].includes(k)) checkSchema(company, v, false)
  }
  if (top) need((node as Json).type === 'object', 'The root of a schema must be an object', company)
}
/** With `strict` everything has to be required and nothing may be open. */
function checkStrict(node: any): void {
  if (Array.isArray(node)) return node.forEach(checkStrict)
  if (!node || typeof node !== 'object') return
  if (node.type === 'object') need(node.additionalProperties === false && Object.keys(node.properties ?? {}).every(k => node.required?.includes(k)), 'Invalid schema for response_format: every property has to be in required, and additionalProperties has to be false')
  Object.entries(node).forEach(([k, v]) => { if (k === 'properties') Object.values(v as Json).forEach(checkStrict); else checkStrict(v) })
}
const NAME = /^[a-zA-Z0-9_-]{1,64}$/
function readTools(company: FakeCompany, list: Json[]): Heard['tools'] {
  return list.map(t => { need(NAME.test(t.name) && t.type === 'function', `Invalid tool name ${t.name}`, company); checkSchema(company, t.parameters); return { name: t.name, description: t.description, parameters: t.parameters } })
}
const base64 = (url: string, kinds: RegExp, company: FakeCompany) => { const m = /^data:([\w/+-]+);base64,([A-Za-z0-9+/=]+)$/.exec(url); need(m && kinds.test(m[1]), `Unsupported file ${url.slice(0, 40)}`, company); return m![2] }

type Kind = {
  /** Where it is asked. */
  path: string
  read: (company: FakeCompany, body: Json, plan?: boolean) => { heard: Heard; items: Json[]; /** Results at the end of what was sent. */ results: { id: string; name?: string; text: string; failed: boolean }[]; again: boolean }
  /** What was said, as the pieces of a stream, and the items that have to come back. */
  write: (company: FakeCompany, s: Said, h: Heard, plan?: boolean) => { events: unknown[]; items: Json[] }
}
const pieces = (text: string, size: number) => (text ? [...text].reduce<string[]>((all, ch, i) => { if (i % size) all[all.length - 1] += ch; else all.push(ch); return all }, []) : [])

const RESPONSES: Kind = {
  path: '/responses',
  read(company, b, plan) {
    // On a ChatGPT plan it takes less, and tools only in a group.
    only(company, b, ['model', 'instructions', 'input', 'store', 'stream', 'include', 'prompt_cache_key', ...(plan ? [] : ['max_output_tokens']), 'reasoning', 'tools', 'text'])
    if (plan) need(!b.tools || (b.tools.length === 1 && b.tools[0].type === 'namespace' && b.tools[0].tools.length && b.input.every((i: Json) => !/^function_call/.test(i.type) || i.namespace === 'crm')), 'subscription_sharing_unsupported_capability')
    need(b.store === false && b.stream === true && Array.isArray(b.input), 'This stand-in is only asked without storing, and as a stream', company)
    need(b.include?.includes('reasoning.encrypted_content'), 'Without this the thinking cannot come back', company)
    const list: Json[] = plan ? b.tools?.[0].tools ?? [] : b.tools ?? []
    for (const t of list) { only(company, t, ['type', 'name', 'description', 'parameters', 'strict'], 'tools.'); need(t.strict === false, 'strict has to be said, or optional fields turn into required ones', company) }
    const f = b.text?.format
    if (f) { only(company, f, ['type', 'name', 'schema', 'strict'], 'text.format.'); checkSchema(company, f.schema); if (f.strict) checkStrict(f.schema) }
    const [first] = b.input as Json[], heard: Heard = { system: b.instructions, prompt: '', pictures: [], pdfs: [], tools: readTools(company, list), schema: f?.schema ?? null, effort: b.reasoning?.effort, body: b }
    for (const c of first.content) {
      if (c.type === 'input_text') heard.prompt += `${heard.prompt && '\n\n'}${c.text}`
      else if (c.type === 'input_image') heard.pictures.push(base64(c.image_url, company === 'grok' ? /png|jpeg|webp/ : /png|jpeg|webp|gif/, company))
      else { need(c.type === 'input_file' && company === 'openai', `${c.type} is not supported`, company); need(c.filename, 'A file needs a name'); heard.pdfs.push(base64(c.file_data, /pdf/, company)) }
    }
    const after = (b.input as Json[]).slice(1), results = tail(after, i => i.type === 'function_call_output')
    for (const i of after) need(['reasoning', 'message', 'function_call', 'function_call_output', undefined].includes(i.type), `Unknown item ${i.type}`, company)
    return { heard, items: after, results: results.map(r => ({ id: r.call_id, text: r.output, failed: /^This did not work: /.test(r.output) })), again: after.at(-1)?.role === 'user' }
  },
  write(company, s, _, plan) {
    const items: Json[] = [{ type: 'reasoning', id: `rs_${s.sign}`, summary: [], encrypted_content: s.sign }], events: unknown[] = [{ type: 'response.created', response: { id: 'resp_1', status: 'in_progress', error: null } }]
    if (s.text) items.push({ type: 'message', id: `msg_${s.sign}`, role: 'assistant', status: 'completed', ...(company === 'openai' && { phase: s.calls.length ? 'commentary' : 'final_answer' }), content: [{ type: 'output_text', text: s.text, annotations: [] }] })
    for (const c of s.calls) items.push({ type: 'function_call', id: `fc_${c.id}`, call_id: c.id, name: c.name, arguments: argsText(c.args), status: 'completed', ...(plan && { namespace: 'crm' }) })
    items.forEach((item, output_index) => {
      events.push({ type: 'response.output_item.added', output_index, item: { ...item, ...(item.type === 'message' && { content: [] }) } })
      if (item.type === 'message') for (const delta of pieces(s.text, 5)) events.push({ type: 'response.output_text.delta', output_index, content_index: 0, item_id: item.id, delta, obfuscation: 'x' })
      if (item.type === 'function_call' && company === 'openai') for (const delta of pieces(item.arguments, 9)) events.push({ type: 'response.function_call_arguments.delta', output_index, item_id: item.id, delta })
      events.push({ type: 'response.output_item.done', output_index, item })
    })
    events.push({ type: 'response.completed', response: { id: 'resp_1', status: 'completed', error: null, incomplete_details: null, output: items, usage: { input_tokens: s.used.input + s.used.cached, input_tokens_details: { cached_tokens: s.used.cached }, output_tokens: s.used.output, output_tokens_details: { reasoning_tokens: 2 }, ...(company === 'grok' && { cost_in_usd_ticks: 12_345_000 }) } } })
    return { events: company === 'grok' ? [...events, '[DONE]'] : events, items }
  },
}

const INTERACTIONS: Kind = {
  path: '/interactions',
  read(company, b) {
    only(company, b, ['model', 'system_instruction', 'input', 'store', 'stream', 'generation_config', 'tools', 'response_format'])
    only(company, b.generation_config ?? {}, ['max_output_tokens', 'thinking_level'], 'generation_config.')
    need(b.store === false && b.stream === true, 'This stand-in is only asked without storing, and as a stream', company)
    for (const t of b.tools ?? []) only(company, t, ['type', 'name', 'description', 'parameters'], 'tools.')
    if (b.response_format) { only(company, b.response_format, ['type', 'mime_type', 'schema'], 'response_format.'); checkSchema(company, b.response_format.schema) }
    const [first, ...after] = b.input as Json[], heard: Heard = { system: b.system_instruction, prompt: '', pictures: [], pdfs: [], tools: readTools(company, b.tools ?? []), schema: b.response_format?.schema ?? null, effort: b.generation_config?.thinking_level, body: b }
    need(first.type === 'user_input', 'Input has to start with a step of the user', company)
    for (const c of first.content) { if (c.type === 'text') heard.prompt += `${heard.prompt && '\n\n'}${c.text}`; else if (c.type === 'image') { need(/png|jpeg|webp/.test(c.mime_type), 'Unsupported picture', company); heard.pictures.push(c.data) } else { need(c.type === 'document' && c.mime_type === 'application/pdf', 'Unsupported file', company); heard.pdfs.push(c.data) } }
    for (const s of after) need(['thought', 'model_output', 'function_call', 'function_result', 'user_input'].includes(s.type), `Unknown step ${s.type}`, company)
    return { heard, items: after, results: tail(after, s => s.type === 'function_result').map(r => { need(r.name && Array.isArray(r.result), 'A result needs the name of the function', company); return { id: r.call_id, name: r.name, text: r.result[0].text, failed: r.is_error } }), again: after.at(-1)?.type === 'user_input' }
  },
  write(_, s) {
    const items: Json[] = [{ type: 'thought', signature: s.sign, summary: [{ type: 'text', text: s.think }] }], e = (event_type: string, more: Json) => ({ event_type, ...more })
    if (s.text) items.push({ type: 'model_output', content: [{ type: 'text', text: s.text }] })
    for (const c of s.calls) items.push({ type: 'function_call', id: c.id, name: c.name, arguments: c.args ?? {} })
    const events: unknown[] = [e('interaction.created', { interaction: { id: 'v1_1', status: 'in_progress' } }), e('interaction.status_update', { interaction_id: 'v1_1', status: 'in_progress' })]
    items.forEach((item, index) => {
      const delta = (d: Json) => events.push(e('step.delta', { index, delta: d }))
      events.push(e('step.start', { index, step: item.type === 'function_call' ? { ...item, arguments: {} } : { type: item.type } }))
      if (item.type === 'thought') { delta({ type: 'thought_summary', content: item.summary[0] }); delta({ type: 'thought_signature', signature: s.sign }) }
      if (item.type === 'model_output') for (const text of pieces(s.text, 6)) delta({ type: 'text', text })
      if (item.type === 'function_call') for (const a of pieces(JSON.stringify(item.arguments), 11)) delta({ type: 'arguments_delta', arguments: a })
      events.push(e('step.stop', { index }))
    })
    return { items, events: [...events, e('interaction.completed', { interaction: { id: 'v1_1', status: s.calls.length ? 'requires_action' : 'completed', usage: { total_input_tokens: s.used.input + s.used.cached, total_cached_tokens: s.used.cached, total_output_tokens: s.used.output - 2, total_thought_tokens: 2, total_tool_use_tokens: 0 } } }), '[DONE]'] }
  },
}

const COMMON = ['model', 'messages', 'stream', 'tools', 'response_format', 'reasoning_effort']
const CHAT_FIELDS: Partial<Record<FakeCompany, string[]>> = { openrouter: ['model', 'messages', 'stream', 'tools', 'response_format', 'reasoning', 'provider', 'max_tokens', 'plugins'], mistral: COMMON, deepseek: COMMON, groq: [...COMMON, 'stream_options', 'reasoning_format'], perplexity: [...COMMON, 'stream_options'] }
/** Where each of them puts what the model thought. */
const THOUGHT: Partial<Record<FakeCompany, (s: Said) => Json>> = {
  openrouter: s => ({ reasoning_details: [{ type: 'reasoning.text', text: s.think, signature: s.sign, id: 'r1', format: 'x', index: 0 }] }), deepseek: s => ({ reasoning_content: `${s.think} ${s.sign}` }), perplexity: s => ({ reasoning_content: `${s.think} ${s.sign}` }), groq: s => ({ reasoning: `${s.think} ${s.sign}` }), mistral: () => ({}),
}
const CHAT: Kind = {
  path: '/chat/completions',
  read(company, b) {
    only(company, b, CHAT_FIELDS[company]!)
    for (const t of b.tools ?? []) { only(company, t, ['type', 'function'], 'tools.'); only(company, t.function, ['name', 'description', 'parameters'], 'tools.function.') }
    const f = b.response_format
    if (company === 'groq' && b.reasoning_format) need(!/gpt-oss/.test(b.model), 'reasoning_format is not supported with this model')
    if (company === 'groq' && f?.type === 'json_schema') need(!b.stream && !b.tools, 'Streaming and tools are not supported with structured outputs')
    if (company === 'deepseek' && f) { need(f.type === 'json_object', 'This response_format type is unavailable now'); need(/json/i.test(JSON.stringify(b.messages)), "Prompt must contain the word 'json' in some form to use 'response_format' of type 'json_object'.") }
    if (company === 'openrouter') need(b.provider?.data_collection === 'deny' && b.provider.require_parameters, 'What is sent must not be learned from')
    if (f?.type === 'json_schema') { only(company, f.json_schema, ['name', 'schema', 'strict'], 'json_schema.'); checkSchema(company, f.json_schema.schema); if (f.json_schema.strict) checkStrict(f.json_schema.schema) }
    const [sys, first, ...after] = b.messages as Json[], heard: Heard = { system: sys.content, prompt: '', pictures: [], pdfs: [], tools: readTools(company, (b.tools ?? []).map((t: Json) => ({ type: t.type, ...t.function }))), schema: f?.json_schema?.schema ?? null, effort: b.reasoning_effort ?? b.reasoning?.effort, body: b }
    need(sys.role === 'system' && first.role === 'user', 'A question starts with the instructions and what the user says')
    for (const c of typeof first.content === 'string' ? [{ type: 'text', text: first.content }] : first.content as Json[]) {
      if (c.type === 'text') heard.prompt += `${heard.prompt && '\n\n'}${c.text}`
      else if (c.type === 'image_url') heard.pictures.push(base64(c.image_url.url, /png|jpeg|webp|gif/, company))
      else { need(c.type === 'file' && company === 'openrouter' && b.plugins?.[0]?.pdf?.engine === 'native', 'Files are not supported'); heard.pdfs.push(base64(c.file.file_data, /pdf/, company)) }
    }
    if (company === 'groq') need(heard.pictures.length <= 3, 'Too many images provided. This model supports up to 3 images')
    for (const m of after) { need(['assistant', 'tool', 'user'].includes(m.role), `Unknown role ${m.role}`); if (m.role === 'tool') only(company, m, ['role', 'tool_call_id', 'content'], 'messages.') }
    return { heard, items: after, results: tail(after, m => m.role === 'tool').map(m => ({ id: m.tool_call_id, text: m.content, failed: /^This did not work: /.test(m.content) })), again: after.at(-1)?.role === 'user' }
  },
  write(company, s, { body }) {
    const chunk = (delta: Json, finish_reason: string | null = null, more: Json = {}) => ({ id: 'c1', object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta, finish_reason }], ...more })
    const calls = s.calls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: argsText(c.args) } })), thinking = { type: 'thinking', thinking: [{ type: 'text', text: s.think }], signature: s.sign, closed: true }
    // Groq puts the thinking into the answer unless it is told not to, or there are tools or a shape.
    const raw = company === 'groq' && !/gpt-oss/.test(body.model) && body.reasoning_effort !== 'none' && body.reasoning_format !== 'parsed' && !body.tools && !body.response_format
    const content = company === 'mistral' ? [thinking, ...(s.text ? [{ type: 'text', text: s.text }] : [])] : raw ? `<think>\n${s.think} ${s.sign}\n</think>\n\n${s.text}` : s.text || (calls.length ? null : ''), thought = raw ? {} : THOUGHT[company]!(s)
    // What was not JSON comes back as an empty object, because most of them refuse to read it again.
    const item = { role: 'assistant', content, ...thought, ...(calls.length && { tool_calls: calls.map((c, i) => (s.calls[i].args instanceof Broken ? { ...c, function: { ...c.function, arguments: '{}' } } : c)) }) }, end = s.calls.length ? 'tool_calls' : 'stop'
    const usage: Json = { prompt_tokens: s.used.input + s.used.cached, completion_tokens: s.used.output, total_tokens: 0, ...(company === 'deepseek' ? { prompt_cache_hit_tokens: s.used.cached } : { prompt_tokens_details: { cached_tokens: s.used.cached } }), ...(company === 'openrouter' && { cost: 0.00123 }) }
    if (!body.stream) return { items: [item], events: [{ whole: { id: 'c1', object: 'chat.completion', choices: [{ index: 0, message: item, finish_reason: end }], usage } }] }
    const events: unknown[] = company === 'openrouter' ? [': OPENROUTER PROCESSING'] : [], [half] = [Math.ceil(s.think.length / 2)]
    if (company === 'mistral') events.push(chunk({ role: 'assistant', content: '' }), chunk({ content: [{ type: 'thinking', thinking: [{ type: 'text', text: s.think.slice(0, half) }] }] }), chunk({ content: [{ ...thinking, thinking: [{ type: 'text', text: s.think.slice(half) }] }, ...(s.text ? [{ type: 'text', text: s.text.slice(0, 1) }] : [])] }), ...pieces(s.text.slice(1), 4).map(t => chunk({ content: t })))
    else {
      if (company === 'openrouter') { const { text: _, signature, ...r } = thought.reasoning_details[0]; events.push(chunk({ role: 'assistant', content: '', reasoning: s.think.slice(0, half), reasoning_details: [{ ...r, text: s.think.slice(0, half), signature: null }] }), chunk({ content: '', reasoning: s.think.slice(half), reasoning_details: [{ ...r, text: s.think.slice(half), signature: null }] }), chunk({ content: '', reasoning_details: [{ ...r, text: '', signature }] })) }
      else { const [[k, v] = ['', '']] = Object.entries(thought) as [string, string][]; events.push(chunk({ role: 'assistant', content: null }), ...pieces(v, 7).map(t => chunk({ [k]: t }))) }
      events.push(...pieces(raw ? String(content) : s.text, 4).map(t => chunk({ content: t })))
    }
    // Mistral and Groq give a call whole. The others give it in pieces, and only the first has its name.
    if (calls.length && (company === 'mistral' || company === 'groq')) events.push(chunk({ content: company === 'mistral' ? '' : null, tool_calls: calls.map((c, index) => ({ index, ...c })) }))
    else calls.forEach((c, index) => { events.push(chunk({ tool_calls: [{ index, id: c.id, type: 'function', function: { name: c.function.name, arguments: '' } }] }), ...pieces(c.function.arguments, 8).map(a => chunk({ tool_calls: [{ index, function: { arguments: a } }] }))) })
    if (company === 'perplexity') events.push(chunk({}, end), ...(body.stream_options?.include_usage ? [{ id: 'c1', object: 'chat.completion.chunk', choices: [], usage }] : []))
    else events.push(chunk({ content: '' }, end, company === 'groq' ? { x_groq: { usage } } : { usage }))
    return { items: [item], events: [...events, '[DONE]'] }
  },
}

const OLLAMA: Kind = {
  path: '/api/chat',
  read(company, b) {
    only(company, b, ['model', 'messages', 'stream', 'think', 'format', 'tools', 'options'])
    need(b.options?.num_ctx >= JSON.stringify({ ...b, messages: b.messages.map(({ images: _, ...m }: Json) => m) }).length / 4, 'The start of the question would be forgotten', company)
    for (const t of b.tools ?? []) only(company, t.function, ['name', 'description', 'parameters'], 'tools.')
    const [sys, first, ...after] = b.messages as Json[]
    for (const m of b.messages) { only(company, m, ['role', 'content', 'images', 'thinking', 'tool_calls', 'tool_name'], 'messages.'); need(typeof m.content === 'string', 'content has to be text', company); if (m.role === 'tool') need(m.tool_name, 'A result needs the name of its tool', company) }
    const heard: Heard = { system: sys.content, prompt: first.content, pictures: first.images ?? [], pdfs: [], tools: readTools(company, (b.tools ?? []).map((t: Json) => ({ type: t.type, ...t.function }))), schema: b.format ?? null, effort: b.think, body: b }
    return { heard, items: after, results: tail(after, m => m.role === 'tool').map(m => ({ id: '', name: m.tool_name, text: m.content, failed: /^This did not work: /.test(m.content) })), again: after.at(-1)?.role === 'user' }
  },
  write(_, s, { body }) {
    const tool_calls = s.calls.map(c => ({ function: { name: c.name, arguments: c.args ?? {} } })), thinking = `${s.think} ${s.sign}`, line = (message: Json, more: Json = { done: false }) => ({ model: body.model, message: { role: 'assistant', content: '', ...message }, ...more })
    return { items: [{ role: 'assistant', content: s.text, thinking, ...(tool_calls.length && { tool_calls }) }], events: [...pieces(thinking, 10).map(t => line({ thinking: t })), ...pieces(s.text, 5).map(content => line({ content })), ...tool_calls.map(c => line({ tool_calls: [c] })), line({}, { done: true, done_reason: 'stop', prompt_eval_count: s.used.input, eval_count: s.used.output })] }
  },
}
const kindOf = (company: FakeCompany) => (company === 'openai' || company === 'grok' ? RESPONSES : company === 'gemini' ? INTERACTIONS : company === 'ollama' ? OLLAMA : CHAT)
const tail = (list: Json[], is: (x: Json) => boolean) => { let n = list.length; while (n > 0 && is(list[n - 1])) n--; return list.slice(n) }

// ---- Their lists of models ----

const openrouterModel = (id: string, name: string, prompt: string, completion: string, more: Json = {}) => ({ id, name, context_length: 1_000_000, architecture: { input_modalities: ['text', 'image', 'file'], output_modalities: ['text'] }, pricing: { prompt, completion, input_cache_read: '0.0000001' }, supported_parameters: ['tools', 'structured_outputs', 'response_format', 'reasoning', 'max_tokens'], reasoning: { supported_efforts: ['high', 'medium', 'low'] }, expiration_date: null, ...more })
const mistralModel = (id: string, aliases: string[] = [], more: Json = {}) => ({ id, object: 'model', aliases, max_context_length: 262_144, capabilities: { completion_chat: true, function_calling: true, vision: true }, archived: false, ...more })
const grokModel = (id: string, i: number, o: number, more: Json = {}) => ({ id, aliases: [`${id}-latest`], input_modalities: ['text', 'image'], output_modalities: ['text'], prompt_text_token_price: i, cached_prompt_text_token_price: 5000, completion_text_token_price: o, prompt_text_token_price_long_context: i * 2, completion_text_token_price_long_context: o * 2, long_context_threshold: 200_000, capabilities: { reasoning_effort: ['low', 'medium', 'high'] }, ...more })
/** Tests may put others here. */
export const LISTS: Record<FakeCompany, Json> = {
  openai: { object: 'list', data: ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-7-nova', 'gpt-6.2-sol-2026-11-01', 'gpt-image-2', 'gpt-6.2-sol-pro', 'gpt-4o', 'text-embedding-4', 'gpt-realtime-2'].map((id, i) => ({ id, object: 'model', created: 1_790_000_000 + i, owned_by: 'openai', shutdown_date: null })).concat([{ id: 'gpt-5.1', object: 'model', created: 1, owned_by: 'openai', shutdown_date: '2027-04-01' as never }]) },
  gemini: { models: [['gemini-4-carbon', 'Gemini Carbon'], ['gemini-4-neon', 'Gemini Neon'], ['gemini-helium', 'Gemini Helium'], ['gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite'], ['gemini-2.5-pro', 'Gemini 2.5 Pro'], ['gemini-nano-banana-3', 'Nano Banana 3'], ['gemini-embedding-2', 'Embedding']].map(([id, displayName]) => ({ name: `models/${id}`, displayName, inputTokenLimit: 1_048_576, outputTokenLimit: 65_536, supportedGenerationMethods: [id.includes('embed') ? 'embedContent' : 'generateContent'], thinking: true })) },
  grok: { models: [grokModel('grok-4.7', 20_000, 60_000), grokModel('grok-4.3', 12_500, 25_000), grokModel('grok-4.6', 20_000, 60_000), grokModel('grok-4.20-multi-agent', 20_000, 60_000)] },
  openrouter: { data: [openrouterModel('anthropic/claude-sonnet-5.6', 'Anthropic: Claude Sonnet 5.6', '0.000002', '0.00001'), openrouterModel('openai/gpt-6-luna', 'OpenAI: GPT-6 Luna', '0.0000001', '0.0000005'), openrouterModel('anthropic/claude-opus-5.6', 'Anthropic: Claude Opus 5.6', '0.000004', '0.00002'), openrouterModel('someone/words-only', 'Someone: Words Only', '0', '0', { supported_parameters: ['max_tokens'], architecture: { input_modalities: ['text'] }, context_length: 8000 }), openrouterModel('openrouter/auto', 'Auto Router', '-1', '-1')] },
  mistral: { object: 'list', data: [mistralModel('mistral-5-flash', ['mistral-5-0-flash']), mistralModel('mistral-5-0-flash', ['mistral-5-flash']), mistralModel('mistral-5-nano'), mistralModel('mistral-large-latest', ['mistral-large-4-0', 'mistral-large']), mistralModel('ministral-8b-2512'), mistralModel('mistral-embed', [], { capabilities: { completion_chat: false } }), mistralModel('mistral-small-2603')] },
  deepseek: { object: 'list', data: [{ id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', context_window: 1_048_576, input_modalities: ['text', 'image'], effort: { supported_levels: ['low', 'high', 'max'] } }, { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro', context_window: 1_048_576, input_modalities: ['text'], effort: { supported_levels: ['low', 'high', 'max'] } }] },
  groq: { object: 'list', data: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b', 'whisper-large-v3', 'meta-models/muse-spark-open'].map(id => ({ id, object: 'model', active: true, context_window: 131_072 })) },
  perplexity: { object: 'list', data: [['perplexity/glm-5.3', 1.4, 4.4], ['perplexity/glm-5.3-flash', 0.15, 0.5], ['openai/gpt-6.2-sol', 2, 10], ['bytedance/seedream-5', 0, 0]].map(([id, input, output]) => ({ id, object: 'model', created: 1, owned_by: 'x', pricing: { input, output, cache_read: 0.03, unit: 'usd_per_1m_tokens' } })) },
  ollama: { models: [{ name: 'gemma4:latest' }, { name: 'tiny:1b' }, { name: 'gemma4:cloud', remote_host: 'https://ollama.com', remote_model: 'gemma4' }] },
}
const SHOW: Record<string, Json> = { 'gemma4:latest': { capabilities: ['completion', 'tools', 'vision', 'thinking'], thinking: { values: [false, true] }, model_info: { 'gemma4.context_length': 131_072 } }, 'tiny:1b': { capabilities: ['completion'], model_info: { 'tiny.context_length': 8192 } } }

// ---- The server ----

type Ticket = { brain: Brain; original: ModelRequest; failed?: unknown; outOfTurns?: boolean }
type Rude = { status: number; body: unknown; headers?: Record<string, string>; /** Sends this much of a good answer first, then `event`. */ after?: number; event?: unknown }
/** Uneven on purpose, and never the same twice in a row. */
const SIZES = [1, 7, 3, 64, 2, 19, 5, 211]

export class FakeModels {
  brain: Brain = async r => ({ text: r.tools?.length || !r.schema ? 'Ready' : '', data: r.schema ? {} : undefined })
  /** Everything that was asked, newest last. */
  asked: { company: FakeCompany; path: string; heard: Heard | null; headers: http.IncomingHttpHeaders }[] = []
  /** What the next questions to a company get instead of an answer, one after the other. */
  rude: Partial<Record<FakeCompany, Rude[]>> = {}
  keys = { ...GOOD_KEYS }
  /** What a ChatGPT sign-in gets in with, instead of a key. */
  plan: string | null = null
  /** Leaves out how much was used, as some do now and then. */
  countless = false
  /** Groq notices a broken use of a tool at once, or only after the answer has begun. */
  late = false
  /** Milliseconds between the pieces of an answer, to have a middle of it. */
  slow = 0
  /** Closed connections, so a test can see that stopping really stops. */
  hungUp = 0
  sounds: Buffer[] = []
  said = ' Call Maya tomorrow at ten. '
  private talks: Talk[] = []
  private tickets = new Map<string, Ticket>()
  private server!: http.Server
  base = ''

  async start(port = 0) {
    this.server = http.createServer((q, s) => { const parts: Buffer[] = []; q.on('data', d => { parts.push(d) }).on('end', () => void this.answer(q, s, Buffer.concat(parts))) }).listen(port, '127.0.0.1')
    await new Promise(ok => this.server.once('listening', ok))
    this.base = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
    return this
  }
  stop() { this.server.closeAllConnections(); this.server.close() }
  forget() { this.sounds = []; this.asked = []; this.rude = {}; this.talks = []; this.hungUp = 0; this.countless = false; this.late = false; this.slow = 0 }
  reqs = (company?: FakeCompany) => this.asked.filter(a => a.heard && (!company || a.company === company)).map(a => a.heard!)

  /** Lets what stands in for Claude in a test speak through one company, over the wire and back. */
  through(driverOf: (company: FakeCompany, base: string) => Driver, company: FakeCompany, brain: Brain): Driver {
    return async req => {
      const ticket = `~${++count}`, t: Ticket = { brain: async r => { const reply = await brain(r); t.outOfTurns ||= !!reply.outOfTurns; return reply }, original: { ...req, usage: { ...req.usage } } }
      this.tickets.set(ticket, t)
      const own = { ...req, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }
      try {
        const reply = await driverOf(company, `${this.base}/${company}/${ticket}`)(own)
        return t.outOfTurns ? { text: '', outOfTurns: true } : reply
      } catch (err) { throw t.failed ?? err } finally {
        this.tickets.delete(ticket)
        // What it used is for the test to say. What it cost on the wire has tests of its own.
        Object.assign(req.usage, t.original.usage)
      }
    }
  }

  private async answer(q: http.IncomingMessage, s: http.ServerResponse, sent: Buffer) {
    const [, company, ...rest] = new URL(q.url!, 'http://x').pathname.split('/') as [string, FakeCompany, ...string[]], ticket = rest[0]?.startsWith('~') ? this.tickets.get(rest.shift()!) : undefined, path = `/${rest.join('/')}`
    const json = (status: number, body: unknown, headers = {}) => { if (!s.destroyed) s.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body)) }
    const gone = new AbortController()
    s.on('close', () => { if (!s.writableFinished) { this.hungUp++; gone.abort() } })
    try {
      const key = q.headers.authorization?.replace('Bearer ', '') ?? q.headers['x-goog-api-key'] ?? ''
      const plan = company === 'openai' && !!this.plan && key === this.plan
      if (!ticket && company !== 'ollama' && !plan && key !== this.keys[company] && path !== '/auth/keys') throw company === 'mistral' ? new No(401, { detail: 'Invalid API Key' }) : company === 'grok' ? new No(400, { code: 'invalid-argument', error: 'Incorrect API key provided' }) : company === 'openrouter' ? new No(401, { error: { code: 401, message: 'User not found.' } }) : company === 'gemini' ? new No(401, { error: { code: 'authentication', message: 'API key not valid' } }) : openaiNo('Incorrect API key provided', 'invalid_api_key', 401)
      if (path === '/audio/transcriptions') {
        this.asked.push({ company, path, heard: null, headers: q.headers })
        const rude = this.rude[company]?.shift(), form = await new Response(new Uint8Array(sent), { headers: { 'content-type': q.headers['content-type']! } }).formData(), file = form.get('file')
        if (rude) throw new No(rude.status, rude.body, rude.headers)
        if (plan || !['openai', 'groq'].includes(company)) throw openaiNo('Unknown request URL', null, 404)
        if ([...form.keys()].some(k => !['file', 'model'].includes(k))) throw openaiNo('Unrecognized request argument supplied')
        if (form.get('model') !== { openai: 'gpt-transcribe', groq: 'whisper-large-v3-turbo' }[company as string]) throw openaiNo('The model does not exist', 'model_not_found', 404)
        if (!(file instanceof File) || !/\.(webm|mp4|ogg)$/.test(file.name)) throw openaiNo('Invalid file format.')
        this.sounds.push(Buffer.from(await file.arrayBuffer()))
        return json(200, { text: this.said })
      }
      const text = sent.toString(), body = text ? JSON.parse(text) as Json : {}, kind = kindOf(company)
      if (path !== kind.path) { this.asked.push({ company, path, heard: null, headers: q.headers }); return json(200, plan && path === '/models' ? { models: [{ slug: 'gpt-6.2-sol', display_name: 'GPT-6.2 Sol', visibility: 'list' }, { slug: 'gpt-6-luna', display_name: 'GPT-6 Luna', visibility: 'list' }, { slug: 'hidden', display_name: 'Hidden', visibility: 'hide' }] } : this.other(company, path, body)) }
      const rude = this.rude[company]?.shift()
      if (rude && !rude.after) throw new No(rude.status, rude.body, rude.headers)
      const { heard, items, results, again } = kind.read(company, body, plan)
      this.asked.push({ company, path, heard, headers: q.headers })
      if (ticket) {
        const { original: o } = ticket, pictures = (o.files ?? []).filter(f => f.kind === 'image').length
        need(heard.system.startsWith(o.system) && (heard.prompt.includes(o.prompt) || o.files?.length), 'The question got lost on the way', company)
        need(isDeepStrictEqual(heard.tools.map(t => [t.name, t.description]), (o.tools ?? []).map(t => [t.name, t.description])), 'The tools got lost on the way', company)
        need(heard.pictures.length === pictures || pictures > 3 || heard.prompt.includes('A picture that you cannot see'), 'A picture got lost on the way', company)
      }
      let talk: Talk
      if (!results.length) {
        // Asked again in the same conversation, for example because an answer did not fit. What was said has to be there word for word.
        if (again) need(this.talks.some(t => isDeepStrictEqual(t.items, items.slice(0, t.items.length)) && items.length === t.items.length + 1), 'What was said before is not the same any more', company)
        const run = think(ticket?.brain ?? this.brain, { ...heard, prompt: again ? `${heard.prompt}\n\n${JSON.stringify(items.at(-1))}` : heard.prompt }, ticket?.original, gone.signal)
        talk = { sign: '', items: again ? items : [], calls: [], heard, ...run, next: async () => { try { return await run.next() } catch (err) { if (ticket && run.failed()) ticket.failed = run.failed(); throw err } } }
        this.talks.push(talk)
      } else {
        const before = items.slice(0, items.length - results.length), found = this.talks.find(t => t.calls.length && JSON.stringify(before).includes(t.sign))
        if (!found) throw company === 'deepseek' ? openaiNo('The `reasoning_content` in the thinking mode must be passed back to the API.') : company === 'gemini' ? new No(400, { error: { code: 'missing_thought_signature', message: 'A thought signature is missing' } }) : openaiNo('The thinking that belongs to this call is missing')
        need(isDeepStrictEqual(before, found.items), `What was said before is not the same any more:\n${JSON.stringify(before)}\n${JSON.stringify(found.items)}`, company)
        // Exactly one answer for every call, and nothing for calls that were never made.
        const open = [...found.calls], matched = results.map(r => { const i = open.findIndex(c => (r.id ? c.id === r.id : c.name === r.name)); need(i >= 0, `No tool call found for ${r.id || r.name}`, company); return { ...r, id: open.splice(i, 1)[0].id, text: r.text.replace(/^This did not work: /, '') } })
        need(!open.length, `No tool output found for function call ${open[0]?.id}`, company)
        talk = found
        found.items = items
        found.resume(matched)
      }
      const said = await talk.next(), whole = kind.write(company, said, heard, plan), { items: made } = whole
      // Three of them do not hand on a use of a tool that is not JSON. They say no, each in its own way.
      const wrong = said.calls.map(c => c.args).find(a => a instanceof Broken)
      if (wrong && company === 'groq' && !this.late) throw new No(400, { error: { message: 'Invalid tool call generated', type: 'invalid_request_error', failed_generation: { reason: 'Tool call arguments are not valid JSON', tool_call_id: 'call_abc123', attempted_arguments: wrong.text } } })
      const events = !wrong ? whole.events : company === 'groq' ? [whole.events[0], { error: { message: 'Failed to call a function. Please adjust your prompt.', type: 'invalid_request_error', code: 'tool_use_failed', failed_generation: wrong.text } }]
        : company === 'gemini' ? [...whole.events.slice(0, 2), { event_type: 'error', error: { code: 'malformed_function_call', message: 'The model produced a function call that could not be parsed.' } }]
          : company === 'ollama' ? [whole.events[0], { error: `error parsing tool call: raw='${wrong.text}', err=unexpected end of JSON input` }] : whole.events
      if (this.countless) for (const e of events as Json[]) { delete e.usage; delete e.x_groq; delete e.prompt_eval_count; delete e.eval_count; if (e.response) delete e.response.usage; if (e.interaction) delete e.interaction.usage; if (e.whole) delete e.whole.usage }
      Object.assign(talk, { sign: said.sign, calls: said.calls, items: [...talk.items, ...made] })
      const [only1] = events as Json[]
      if (only1?.whole) return json(200, only1.whole)
      const lines = company === 'ollama' ? events.map(e => `${JSON.stringify(e)}\n`) : events.map(e => (typeof e === 'string' && e.startsWith(':') ? `${e}\r\n\r\n` : `${(e as Json).type ?? (e as Json).event_type ? `event: ${(e as Json).type ?? (e as Json).event_type}\r\n` : ''}data: ${typeof e === 'string' ? e : JSON.stringify(e)}\r\n\r\n`))
      s.writeHead(200, { 'content-type': company === 'ollama' ? 'application/x-ndjson' : 'text/event-stream; charset=utf-8' })
      let bytes = Buffer.from(rude?.after ? lines.slice(0, rude.after).join('') + (rude.event ? company === 'ollama' ? `${JSON.stringify(rude.event)}\n` : `data: ${JSON.stringify(rude.event)}\r\n\r\n` : '') : lines.join(''))
      for (let i = 0; bytes.length && !s.destroyed; i++) { const n = SIZES[i % SIZES.length] * (bytes.length > 4000 ? 40 : 1); s.write(bytes.subarray(0, n)); bytes = bytes.subarray(n); if (this.slow) await new Promise(r => setTimeout(r, this.slow)); else if (i % 6 === 0) await new Promise(r => setImmediate(r)) }
      s.end()
    } catch (err) {
      if (gone.signal.aborted) return
      if (!(err instanceof No)) { console.error('[stand-in]', err); return json(500, { error: { message: String(err) } }) }
      json(err.status, err.body, err.headers)
    }
  }
  /** Everything that is not a question to a model. */
  private other(company: FakeCompany, path: string, body: Json): unknown {
    if (company === 'ollama' && path === '/api/tags') return LISTS.ollama
    if (company === 'ollama' && path === '/api/show') return SHOW[body.model] ?? { capabilities: [] }
    if (company === 'grok' && path === '/api-key') return { api_key_blocked: false, api_key_disabled: false, team_blocked: false, acls: ['api-key:model:*'] }
    if (company === 'openrouter' && path === '/key') return { data: { is_management_key: false, limit_remaining: 10 } }
    if (company === 'openrouter' && path === '/auth/keys') return { key: this.keys.openrouter }
    if (company === 'deepseek' && path === '/user/balance') return { is_available: true, balance_infos: [] }
    const list: Record<FakeCompany, string> = { openai: '/models', gemini: '/models', grok: '/language-models', openrouter: '/models/user', mistral: '/models', deepseek: '/models', groq: '/models', perplexity: '/models', ollama: '' }
    if (path === list[company]) return LISTS[company]
    throw openaiNo(`Unknown request URL: ${path}`, null, 404)
  }
}
